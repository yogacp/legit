import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseBlame, UNCOMMITTED } from '../server/blame.js';
import { makeRepo, sh, startServer, write } from './helpers.js';

let repo;
let server;
const json = async (res) => res.json();

function commitAs(name, seconds, message) {
  sh(repo, 'add', '-A');
  sh(repo, '-c', `user.name=${name}`, '-c', `user.email=${name.toLowerCase()}@example.com`, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message, '--date', `@${seconds} +0000`);
  return sh(repo, 'rev-parse', 'HEAD').trim();
}

beforeEach(async () => {
  repo = makeRepo();
  server = await startServer(repo);
});
afterEach(() => server.close());

describe('parseBlame', () => {
  const sha = (c) => c.repeat(40);

  it('reads the commit of every line, once per commit, and keeps the text as it is', () => {
    const text = [
      `${sha('a')} 1 1 1`, 'author Ann', 'author-mail <ann@example.com>', 'author-time 1700000000', 'summary first', 'boundary', 'filename f.txt', '\tone\twith tab',
      `${sha('b')} 2 2 1`, 'author Bob', 'author-time 1700000100', 'summary second', 'filename f.txt', '\t',
      `${sha('a')} 3 3 1`, 'author Ann', 'author-time 1700000000', 'summary first', 'filename f.txt', '\tthree: "x" \\ end',
      '',
    ].join('\n');
    const { lines, commits } = parseBlame(text);
    expect(lines).toEqual([{ hash: sha('a'), text: 'one\twith tab' }, { hash: sha('b'), text: '' }, { hash: sha('a'), text: 'three: "x" \\ end' }]);
    expect(commits[sha('a')]).toEqual({ author: 'Ann', time: 1700000000, summary: 'first', boundary: true });
    expect(commits[sha('b')]).toMatchObject({ author: 'Bob', boundary: false });
  });

  it('gives nothing for text that is not blame output', () => {
    expect(parseBlame('')).toEqual({ lines: [], commits: {} });
    expect(parseBlame('fatal: no such path')).toEqual({ lines: [], commits: {} });
  });
});

describe('GET /api/blame', () => {
  it('shows who last changed each line, with commits that are not made yet', async () => {
    write(repo, 'story.txt', 'one\ntwo\nthree\n');
    const first = commitAs('Ann', 1_700_000_000, 'start the story');
    write(repo, 'story.txt', 'one\nTWO\nthree\n');
    const second = commitAs('Bob', 1_700_000_100, 'shout two');
    writeFileSync(join(repo, 'story.txt'), 'one\nTWO\nthree\nfour\n');

    const result = await json(await server.get('/api/blame?path=story.txt'));
    expect(result.truncated).toBe(false);
    expect(result.lines.map((l) => [l.text, l.hash])).toEqual([['one', first], ['TWO', second], ['three', first], ['four', UNCOMMITTED]]);
    expect(result.commits[first]).toMatchObject({ author: 'Ann', summary: 'start the story', time: 1_700_000_000 });
    expect(result.commits[second]).toMatchObject({ author: 'Bob', summary: 'shout two' });
    expect(result.commits[UNCOMMITTED].author).toMatch(/Not Committed/i);
  });

  it('blames the file as it was at a commit', async () => {
    write(repo, 'story.txt', 'one\ntwo\n');
    const first = commitAs('Ann', 1_700_000_000, 'start');
    write(repo, 'story.txt', 'one\nTWO\n');
    commitAs('Bob', 1_700_000_100, 'change');
    const result = await json(await server.get(`/api/blame?path=story.txt&hash=${first}`));
    expect(result.lines.map((l) => [l.text, l.hash])).toEqual([['one', first], ['two', first]]);
  });

  it('refuses unsafe paths and says plainly when a file has no history', async () => {
    write(repo, 'untracked.txt', 'x\n');
    expect((await server.get('/api/blame?path=untracked.txt')).status).toBe(404);
    expect((await server.get('/api/blame?path=ghost.txt')).status).toBe(404);
    expect((await server.get('/api/blame?path=../x')).status).toBe(400);
    expect((await server.get('/api/blame?path=/etc/passwd')).status).toBe(400);
    expect((await server.get('/api/blame')).status).toBe(400);
    expect((await server.get('/api/blame?path=a.txt&hash=--all')).status).toBe(400);
    expect((await server.get('/api/blame?path=a.txt&hash=fffffff')).status).toBe(404);
  });

  it('treats a name that looks like an option or a pathspec literally', async () => {
    write(repo, '--help', 'x\n');
    write(repo, '*.txt', 'star\n');
    commitAs('Ann', 1_700_000_000, 'odd names');
    expect((await json(await server.get('/api/blame?path=*.txt'))).lines).toHaveLength(1);
    expect((await json(await server.get('/api/blame?path=--help'))).lines[0].text).toBe('x');
  });

  it('cuts very long files at 5000 lines and says so', async () => {
    write(repo, 'long.txt', `${Array.from({ length: 5200 }, (_, i) => `line ${i}`).join('\n')}\n`);
    commitAs('Ann', 1_700_000_000, 'long file');
    const result = await json(await server.get('/api/blame?path=long.txt'));
    expect(result).toMatchObject({ truncated: true, total: 5200 });
    expect(result.lines).toHaveLength(5000);
  });
});
