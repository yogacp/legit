import { cap } from './patch.js';
import { HttpError, requireConfirm, safeBranchName } from './validate.js';

const PROTECTED = new Set(['main', 'master']);

export function branchRoutes({ run, out, exclusive, currentBranch, checkRefName, branchRef }) {
  const ok = { ok: true };

  async function requireLocal(name) {
    const exists = await run(['rev-parse', '--verify', '--quiet', branchRef(name)], { ok: [0, 1] });
    if (exists.code !== 0) throw new HttpError(404, 'Branch not found');
    return name;
  }

  async function refOf(name) {
    safeBranchName(name);
    for (const ref of [`refs/heads/${name}`, `refs/remotes/${name}`]) {
      if ((await run(['rev-parse', '--verify', '--quiet', ref], { ok: [0, 1] })).code === 0) return ref;
    }
    throw new HttpError(404, 'Branch not found');
  }

  return {
    'POST /api/branch/rename': ({ body }) =>
      exclusive(async () => {
        const name = await requireLocal(body.name);
        const next = await checkRefName('heads', body.newName);
        if (next === name) throw new HttpError(400, 'Choose a different name');
        await run(['branch', '-m', name, next]);
        return ok;
      }),

    // The current branch is never deleted; main and master (and any unmerged branch) need their name typed
    'POST /api/branch/delete': ({ body }) =>
      exclusive(async () => {
        requireConfirm(body);
        const name = await requireLocal(body.name);
        if (name === (await currentBranch())) throw new HttpError(409, 'Switch to another branch before deleting this one');
        const force = body.force === true;
        if ((force || PROTECTED.has(name)) && body.confirmName !== name) throw new HttpError(400, `Type the branch name (${name}) to confirm`);
        try {
          await run(['branch', force ? '-D' : '-d', name]);
        } catch (error) {
          if (!force && /not fully merged/.test(error.message)) {
            throw new HttpError(409, `${name} has commits that are not merged anywhere else`, { code: 'unmerged' });
          }
          throw error;
        }
        return ok;
      }),

    // upstream: a remote-tracking branch such as origin/main, or null to stop tracking
    'POST /api/branch/upstream': ({ body }) =>
      exclusive(async () => {
        const name = await requireLocal(body.name);
        if (body.upstream === null) {
          await run(['branch', '--unset-upstream', name]);
          return ok;
        }
        safeBranchName(body.upstream);
        const known = await run(['rev-parse', '--verify', '--quiet', `refs/remotes/${body.upstream}`], { ok: [0, 1] });
        if (known.code !== 0) throw new HttpError(404, 'Remote branch not found. Fetch first.');
        await run(['branch', `--set-upstream-to=${body.upstream}`, name]);
        return ok;
      }),

    // What checking out the branch would change compared with the current commit
    'GET /api/branch/diff': async ({ query }) => {
      const ref = await refOf(query.get('name') ?? '');
      return cap(await out(['diff', '--no-color', '--no-ext-diff', '--stat', '--patch', 'HEAD', ref, '--']));
    },
  };
}
