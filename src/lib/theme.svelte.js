const KEY = 'lazygit-ui-theme';
const MODES = ['system', 'light', 'dark'];

function readStored() {
  try {
    const value = localStorage.getItem(KEY);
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
  theme.mode = MODES[(MODES.indexOf(theme.mode) + 1) % MODES.length];
  try {
    localStorage.setItem(KEY, theme.mode);
  } catch {
    theme.persisted = false;
  }
  applyTheme();
}
