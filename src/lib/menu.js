// What the desktop app's menu bar can ask the page to do. Each name is an id of a menu item in
// src-tauri/src/main.rs (MENU_ACTIONS); tests/menu.test.js keeps both lists the same.
export const MENU_ACTIONS = ['new', 'open', 'close-tab'];

// Handled by the app shell; every other action is for the repository in the active tab
export const APP_ACTIONS = new Set(['new', 'open', 'close-tab']);

export function isMenuAction(value) {
  return typeof value === 'string' && MENU_ACTIONS.includes(value);
}
