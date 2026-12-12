import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { HttpError, safeBranchName } from './validate.js';

const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const PATH = /^[A-Za-z0-9._~%+@-]+(\/[A-Za-z0-9._~%+@-]+)*$/;

// The web page of a remote, from its clone URL: https or ssh style, credentials and port dropped, ".git" removed.
// Anything else (file paths, git://, odd characters) gives null, so nothing but a plain http(s) page is ever opened.
export function webUrlOf(remoteUrl) {
  if (typeof remoteUrl !== 'string') return null;
  const text = remoteUrl.trim();
  let scheme;
  let host;
  let path;
  const url = /^([a-z][a-z0-9+.-]*):\/\/(?:[^/@\s]*@)?([^/:\s]+)(?::\d+)?\/(.+)$/i.exec(text);
  if (url) {
    scheme = url[1].toLowerCase();
    host = url[2];
    path = url[3];
    if (!['https', 'http', 'ssh'].includes(scheme)) return null;
  } else {
    const scp = /^(?:[^/@\s:]+@)?([^/:\s]+):(?!\/\/)(.+)$/.exec(text);
    if (!scp || /^[A-Za-z]$/.test(scp[1])) return null;
    scheme = 'ssh';
    host = scp[1];
    path = scp[2];
  }
  path = path.replace(/\/+$/, '').replace(/\.git$/, '');
  if (!HOST.test(host) || !PATH.test(path)) return null;
  return `${scheme === 'http' ? 'http' : 'https'}://${host.toLowerCase()}/${path}`;
}

// A page to start a pull or merge request for a branch; GitHub and Bitbucket have their own, everything else is treated as GitLab
export function pullRequestUrl(webUrl, branch) {
  const { hostname } = new URL(webUrl);
  const slashed = branch.split('/').map(encodeURIComponent).join('/');
  if (hostname === 'github.com') return `${webUrl}/compare/${slashed}?expand=1`;
  if (hostname === 'bitbucket.org') return `${webUrl}/pull-requests/new?source=${encodeURIComponent(branch)}`;
  return `${webUrl}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}`;
}

// Every program is started with execFile-style arguments (no shell), the target as its own argument or as the working folder
export function candidatesFor(kind, target, platform = process.platform) {
  const folder = { cwd: target };
  if (platform === 'darwin') {
    return {
      url: [['open', [target]]],
      folder: [['open', [target]]],
      file: [['open', ['-t', target]]],
      terminal: [['open', ['-a', 'Terminal', target]]],
    }[kind];
  }
  if (platform === 'win32') {
    return {
      url: [['rundll32', ['url.dll,FileProtocolHandler', target]]],
      folder: [['explorer.exe', [target]]],
      file: [['notepad.exe', [target]]],
      terminal: [
        ['wt.exe', ['-d', '.'], folder],
        ['cmd.exe', ['/c', 'start', 'cmd.exe'], folder],
      ],
    }[kind];
  }
  return {
    url: [['xdg-open', [target]]],
    folder: [['xdg-open', [target]]],
    file: [['xdg-open', [target]]],
    terminal: [
      ['x-terminal-emulator', [], folder],
      ['gnome-terminal', [`--working-directory=${target}`], folder],
      ['konsole', ['--workdir', target], folder],
      ['xfce4-terminal', [`--working-directory=${target}`], folder],
      ['xterm', [], folder],
    ],
  }[kind];
}

function start([command, args, options = {}]) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

// Tries each candidate until one starts; a missing program moves on to the next
export async function launch(candidates) {
  let last = null;
  for (const candidate of candidates ?? []) {
    try {
      await start(candidate);
      return;
    } catch (error) {
      last = error;
    }
  }
  throw new HttpError(501, last ? 'Could not start a program for this on this computer' : 'This is not supported on this computer');
}

export const systemOpener = (kind, target) => launch(candidatesFor(kind, target));

export function openRoutes({ repo, run, out, opener, canOpen }) {
  async function remoteNames() {
    return (await out(['remote'])).split('\n').filter(Boolean);
  }

  async function config(key) {
    const res = await run(['config', '--get', key], { ok: [0, 1] });
    return res.code === 0 ? res.stdout.trim() : null;
  }

  async function localBranch(named) {
    if (named === undefined) {
      const head = await run(['symbolic-ref', '-q', '--short', 'HEAD'], { ok: [0, 1] });
      if (head.code !== 0) throw new HttpError(409, 'Check out a branch first (HEAD is detached)');
      return head.stdout.trim();
    }
    const name = safeBranchName(named);
    if ((await run(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`], { ok: [0, 1] })).code !== 0) throw new HttpError(404, 'Branch not found');
    return name;
  }

  // chosen: a remote named in the request; the rest falls back to the branch's own remote, origin, then the first one
  async function pickRemote(chosen, branch) {
    const names = await remoteNames();
    if (chosen !== undefined && !names.includes(chosen)) throw new HttpError(400, 'Choose one of the configured remotes');
    const own = branch ? await config(`branch.${branch}.remote`) : null;
    const name = chosen ?? (own && names.includes(own) ? own : names.includes('origin') ? 'origin' : names[0]);
    if (!name) throw new HttpError(409, 'This repository has no remote');
    const url = webUrlOf((await out(['remote', 'get-url', name])).trim());
    if (!url) throw new HttpError(409, `The remote ${name} has no web page Legit can open`);
    return { name, url };
  }

  const refuse = () => {
    if (!canOpen || !opener) throw new HttpError(403, 'Opening other programs is only available when Legit runs on this computer');
  };

  return {
    // Whether the buttons can work here, and the web page of the remote they would open
    'GET /api/open/info': async () => {
      const remotes = await remoteNames();
      const head = (await run(['symbolic-ref', '-q', '--short', 'HEAD'], { ok: [0, 1] })).stdout.trim() || null;
      const remote = await pickRemote(undefined, head).catch(() => null);
      return { enabled: Boolean(canOpen && opener), remote, remotes };
    },

    'POST /api/open': async ({ body }) => {
      refuse();
      if (body.target === 'folder') await opener('folder', realpathSync(repo));
      else if (body.target === 'terminal') await opener('terminal', realpathSync(repo));
      else if (body.target === 'config') await opener('file', realpathSync((await out(['rev-parse', '--path-format=absolute', '--git-path', 'config'])).trim()));
      else if (body.target === 'remote') await opener('url', (await pickRemote(body.remote, await localBranch(undefined).catch(() => null))).url);
      else if (body.target === 'pull-request') {
        const branch = await localBranch(body.branch);
        const { url } = await pickRemote(body.remote, branch);
        await opener('url', pullRequestUrl(url, branch));
      } else throw new HttpError(400, 'target must be remote, folder, terminal, config or pull-request');
      return { ok: true };
    },
  };
}

// A fixed address, never taken from the request, so the page cannot choose what the system opens
export const PROJECT_PAGE = 'https://github.com/yogacp/legit';

export function projectRoutes({ opener }) {
  return {
    'POST /api/about/open-project': async () => {
      if (!opener) throw new HttpError(403, 'Opening other programs is only available when Legit runs on this computer');
      await opener('url', PROJECT_PAGE);
      return { ok: true };
    },
  };
}
