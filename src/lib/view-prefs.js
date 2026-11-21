export const DEFAULT_VIEW_PREFS = { tabBar: true, sidebar: true, branchLabels: true, tagLabels: true };

// Storage can hold anything; keep the booleans we know and use the defaults for the rest
export function parseViewPrefs(raw) {
  try {
    const data = JSON.parse(raw ?? '');
    return Object.fromEntries(Object.entries(DEFAULT_VIEW_PREFS).map(([key, fallback]) => [key, typeof data?.[key] === 'boolean' ? data[key] : fallback]));
  } catch {
    return { ...DEFAULT_VIEW_PREFS };
  }
}
