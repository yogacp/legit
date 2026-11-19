import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeRepo, makeRoot, sh, startServer, write } from './helpers.js';

let repo;
let server;
const json = async (res) => res.json();
const head = (dir, ref = 'HEAD') => sh(dir, 'rev-parse', ref).trim();

function buildHistory(dir) {
  sh(dir, 'tag', 'v0.1');
  sh(dir, 'switch', '-q', '-c', 'feature/x');
  write(dir, 'feature.txt', 'f\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-q', '-m', 'feature work');
  sh(dir, 'switch', '-q', 'main');
  write(dir, 'a.txt', 'one\ntwo\n');
  sh(dir, 'commit', '-qam', 'main work');
  sh(dir, 'merge', '-q', '--no-ff', '-m', 'Merge feature/x', 'feature/x');
  sh(dir, 'tag', '-a', 'v1.0', '-m', 'release one');
}

beforeEach(async () => {
  repo = makeRepo();
  buildHistory(repo);
  server = await startServer(repo);
});
afterEach(() => server.close());

describe('history timeline', () => {
  it('lists commits newest first with parents, branches and tags', async () => {
    const { commits, hasMore } = await json(await server.get('/api/history'));
    expect(hasMore).toBe(false);
    expect(commits).toHaveLength(4);
    const [merge] = commits;
    expect(merge.subject).toBe('Merge feature/x');
    expect(merge.parents).toHaveLength(2);
    expect(merge.refs).toEqual(
      expect.arrayContaining([{ type: 'head' }, { type: 'branch', name: 'main', current: true }, { type: 'tag', name: 'v1.0' }]),
    );
    const root = commits.at(-1);
    expect(root.parents).toEqual([]);
    expect(root.refs).toContainEqual({ type: 'tag', name: 'v0.1' });
  });

  it('pages with skip and limit and reports hasMore', async () => {
    const first = await json(await server.get('/api/history?limit=3'));
    expect(first.commits).toHaveLength(3);
    expect(first.hasMore).toBe(true);
    const rest = await json(await server.get('/api/history?limit=3&skip=3'));
    expect(rest.commits).toHaveLength(1);
    expect(rest.hasMore).toBe(false);
  });

  it('limits to the current branch and validates parameters', async () => {
    sh(repo, 'switch', '-q', 'feature/x');
    const { commits } = await json(await server.get('/api/history?scope=current'));
    expect(commits.map((c) => c.subject)).toEqual(['feature work', 'initial']);
    expect((await server.get('/api/history?scope=everything')).status).toBe(400);
    expect((await server.get('/api/history?limit=0')).status).toBe(400);
    expect((await server.get('/api/history?skip=-1')).status).toBe(400);
  });

  it('returns an empty history for a repository without commits', async () => {
    const root = makeRoot();
    makeRepo({ root, name: 'empty', commit: false });
    const other = await startServer(join(root, 'empty'));
    try {
      expect(await json(await other.get('/api/history'))).toEqual({ commits: [], hasMore: false });
    } finally {
      await other.close();
    }
  });
});

describe('commit details and files', () => {
  it('shows metadata and the files changed against the first parent', async () => {
    sh(repo, 'mv', 'a.txt', 'renamed.txt');
    write(repo, 'new.txt', 'n\n');
    rmSync(join(repo, 'feature.txt'));
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'shuffle files\n\nwith a body');
    const details = await json(await server.get(`/api/commit/details?hash=${head(repo)}`));
    expect(details.message).toBe('shuffle files\n\nwith a body');
    expect(details.author.name).toBe('Test User');
    expect(details.files).toEqual(
      expect.arrayContaining([
        { status: 'R', orig: 'a.txt', path: 'renamed.txt' },
        { status: 'A', orig: null, path: 'new.txt' },
        { status: 'D', orig: null, path: 'feature.txt' },
      ]),
    );
  });

  it('diffs a merge commit against its first parent and a root commit against the empty tree', async () => {
    const merge = await json(await server.get(`/api/commit/details?hash=${head(repo)}`));
    expect(merge.files).toEqual([{ status: 'A', orig: null, path: 'feature.txt' }]);
    const rootHash = sh(repo, 'rev-list', '--max-parents=0', 'HEAD').trim();
    const root = await json(await server.get(`/api/commit/details?hash=${rootHash}`));
    expect(root.files).toEqual([{ status: 'A', orig: null, path: 'a.txt' }]);
    const diff = await json(await server.get(`/api/commit/file?hash=${rootHash}&path=a.txt`));
    expect(diff.text).toContain('+one');
    expect(diff.hunks).toHaveLength(1);
  });

  it('returns the file diff with hunk ids, and follows renames with orig', async () => {
    sh(repo, 'mv', 'a.txt', 'b.txt');
    write(repo, 'b.txt', 'one\ntwo\nthree\n');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'rename and edit');
    const hash = head(repo);
    const diff = await json(await server.get(`/api/commit/file?hash=${hash}&path=b.txt&orig=a.txt`));
    expect(diff.text).toContain('rename from a.txt');
    expect(diff.text).toContain('+three');
    expect(diff.hunks[0]).toMatchObject({ index: 0 });
    expect(diff.hunks[0].id).toMatch(/^[0-9a-f]{16}$/);
  });

  it('rejects unknown, malformed and option-like commits and paths', async () => {
    expect((await server.get('/api/commit/details?hash=deadbeef0000')).status).toBe(404);
    expect((await server.get('/api/commit/details?hash=--all')).status).toBe(400);
    expect((await server.get(`/api/commit/file?hash=${head(repo)}&path=../x`)).status).toBe(400);
  });
});

describe('tags, remotes and downloads', () => {
  it('lists tags with the commit they point to', async () => {
    const tags = await json(await server.get('/api/tags'));
    const byName = Object.fromEntries(tags.map((t) => [t.name, t]));
    expect(byName['v1.0']).toMatchObject({ annotated: true, hash: head(repo), subject: 'release one' });
    expect(byName['v0.1']).toMatchObject({ annotated: false });
  });

  it('lists remotes and remote branches without origin/HEAD', async () => {
    const bareRoot = makeRoot();
    sh(bareRoot, 'clone', '-q', '--bare', repo, join(bareRoot, 'origin.git'));
    sh(repo, 'remote', 'add', 'origin', join(bareRoot, 'origin.git'));
    sh(repo, 'fetch', '-q', 'origin');
    sh(repo, 'remote', 'set-head', 'origin', 'main');
    const { remotes, branches } = await json(await server.get('/api/remotes'));
    expect(remotes).toEqual(['origin']);
    expect(branches.map((b) => b.name).sort()).toEqual(['origin/feature/x', 'origin/main']);
  });

  it('downloads a patch and a zip archive as attachments', async () => {
    const hash = head(repo, 'feature/x');
    const patch = await server.get(`/api/commit/patch?hash=${hash}`);
    expect(patch.status).toBe(200);
    expect(patch.headers.get('content-disposition')).toBe(`attachment; filename="${hash.slice(0, 7)}.patch"`);
    expect(await patch.text()).toContain('Subject: [PATCH] feature work');

    const archive = await server.get(`/api/commit/archive?hash=${hash}`);
    expect(archive.status).toBe(200);
    expect(archive.headers.get('content-type')).toBe('application/zip');
    const bytes = new Uint8Array(await archive.arrayBuffer());
    expect([bytes[0], bytes[1]]).toEqual([0x50, 0x4b]);
  });

  it('requires the token for downloads', async () => {
    expect((await server.get(`/api/commit/patch?hash=${head(repo)}`, { token: null })).status).toBe(401);
  });
});
