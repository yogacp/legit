const KEY = 'legit-theme';
// Name used before the rename to Legit; read once so the chosen theme survives
const LEGACY_KEY = 'lazygit-ui-theme';
const MODES = ['system', 'light', 'dark'];

function readStored() {
  try {
    const value = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY);
    return MODES.includes(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

export const theme = $state({ mode: readStored(), persisted: true });

export function applyTheme() {
  document.documentElement.dataset.theme = theme.mode;
}

export function cycleTheme() {
  setTheme(MODES[(MODES.indexOf(theme.mode) + 1) % MODES.length]);
}

export function setTheme(mode) {
  if (!MODES.includes(mode)) return;
  theme.mode = mode;
  try {
    localStorage.setItem(KEY, theme.mode);
  } catch {
    theme.persisted = false;
  }
  applyTheme();
}
