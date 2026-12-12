// What the desktop app's menu bar can ask the page to do. Each name is an id of a menu item in
// src-tauri/src/main.rs (MENU_ACTIONS); tests/menu.test.js keeps both lists the same.
// The File menu lists up to eight recent repositories; item N asks for the Nth name the page sent
export const RECENT_ACTIONS = Array.from({ length: 8 }, (_, index) => `open-recent-${index}`);

export const MENU_ACTIONS = [
  'new',
  'open',
  'close-tab',
  'toggle-tabbar',
  'theme-system',
  'theme-light',
  'theme-dark',
  'toggle-sidebar',
  'toggle-branch-labels',
  'toggle-tag-labels',
  'view-working',
  'view-history',
  'view-worktrees',
  'repo-settings',
  'refresh',
  'commit',
  'stash',
  'push',
  'pull',
  'fetch',
  'checkout',
  'branch',
  'merge',
  'tag',
  'archive',
  'rebase',
  'add-remote',
  'add-submodule',
  'add-subtree',
  'git-lfs',
  'git-flow',
  'view-remote',
  'pull-request',
  'show-folder',
  'open-terminal',
  'create-patch',
  'blame',
  'apply-patch',
  'stage',
  'unstage',
  'untrack',
  'ignore',
  'reset',
  'continue',
  'abort',
  'resolve-ours',
  'resolve-theirs',
  'show-repositories',
  'prev-tab',
  'next-tab',
  'move-tab',
  'help',
  'about',
  'show-hosted',
  'ssh-keys',
  ...RECENT_ACTIONS,
  'clear-recent',
];

// Handled by the app shell; the others are for the repository in the active tab
export const APP_ACTIONS = new Set([
  ...RECENT_ACTIONS,
  'clear-recent',
  'show-hosted',
  'ssh-keys',
  'show-repositories',
  'prev-tab',
  'next-tab',
  'move-tab',
  'help',
  'about',
  'new',
  'open',
  'close-tab',
  'toggle-tabbar',
  'theme-system',
  'theme-light',
  'theme-dark',
  'toggle-sidebar',
  'toggle-branch-labels',
  'toggle-tag-labels',
]);

export const REPO_ACTIONS = new Set(MENU_ACTIONS.filter((action) => !APP_ACTIONS.has(action)));

// Which stored view choice a toggle action flips
export const TOGGLES = {
  'toggle-tabbar': 'tabBar',
  'toggle-sidebar': 'sidebar',
  'toggle-branch-labels': 'branchLabels',
  'toggle-tag-labels': 'tagLabels',
};

export function isMenuAction(value) {
  return typeof value === 'string' && MENU_ACTIONS.includes(value);
}
