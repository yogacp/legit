import { parseViewPrefs } from './view-prefs.js';

const KEY = 'legit-view';

function read() {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

// What the View menu shows or hides; kept for the next start where the browser allows it
export const viewPrefs = $state(parseViewPrefs(read()));

export function togglePref(name) {
  if (!Object.hasOwn(viewPrefs, name)) return;
  viewPrefs[name] = !viewPrefs[name];
  try {
    localStorage.setItem(KEY, JSON.stringify(viewPrefs));
  } catch {
    // the choice then lasts until the page is closed
  }
}
