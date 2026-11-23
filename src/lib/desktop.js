// The desktop app lets its own pages call a few named commands; in a browser there are none.
export const MENU_STATE_KEYS = ['repoOpen', 'working', 'tabs', 'operation', 'worktrees', 'canOpen', 'hasRemote', 'commit', 'file', 'tracked', 'untracked', 'conflict', 'blame', 'recent'];
const MAX_RECENT = 8;
const MAX_LABEL = 80;

export const isDesktop = () => typeof window !== 'undefined' && typeof window.__TAURI_INTERNALS__?.invoke === 'function';

// Exactly the fields the app accepts: booleans, a tab count up to 255 and at most eight short names
export function cleanMenuState(input = {}) {
  const flag = (key) => input[key] === true;
  const tabs = Number.isInteger(input.tabs) ? Math.min(Math.max(input.tabs, 0), 255) : 0;
  const recent = Array.isArray(input.recent)
    ? input.recent.filter((name) => typeof name === 'string' && name !== '').slice(0, MAX_RECENT).map((name) => name.slice(0, MAX_LABEL))
    : [];
  return {
    repoOpen: flag('repoOpen'),
    working: flag('working'),
    tabs,
    operation: flag('operation'),
    worktrees: flag('worktrees'),
    canOpen: flag('canOpen'),
    hasRemote: flag('hasRemote'),
    commit: flag('commit'),
    file: flag('file'),
    tracked: flag('tracked'),
    untracked: flag('untracked'),
    conflict: flag('conflict'),
    blame: flag('blame'),
    recent,
  };
}

export async function sendMenuState(state) {
  if (!isDesktop()) return;
  try {
    await window.__TAURI_INTERNALS__.invoke('menu_state', { state: cleanMenuState(state) });
  } catch {
    // The menu simply keeps what it had
  }
}

// Hosted accounts: the token goes from the form straight to the app, which keeps it in the system keychain.
// Nothing ever hands a token back.
async function call(command, args) {
  if (!isDesktop()) throw new Error('Hosted accounts are available in the desktop app');
  try {
    return await window.__TAURI_INTERNALS__.invoke(command, args);
  } catch (error) {
    throw new Error(typeof error === 'string' ? error : (error?.message ?? 'The app refused'));
  }
}

export const connectHosted = ({ kind, url, token }) => call('hosted_connect', { kind, url, token });
export const disconnectHosted = (id) => call('hosted_disconnect', { id });
