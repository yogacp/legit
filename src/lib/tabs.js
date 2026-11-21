export const RECENT_LIMIT = 8;
const MODES = new Set(['working', 'history', 'worktrees']);

// A worktree outside the workspace is named by its absolute path; its folder name is enough on a tab
export function repoLabel(repo, rootName) {
  if (repo === '.') return rootName;
  if (repo.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(repo)) return repo.split(/[\\/]/).filter(Boolean).pop() ?? repo;
  return repo;
}

// A tab is one repository; the commit draft and the Working copy / History choice ride along
function cleanTab(value) {
  if (typeof value?.repo !== 'string' || value.repo === '') return null;
  return {
    repo: value.repo,
    mode: MODES.has(value.mode) ? value.mode : 'working',
    draft: typeof value.draft === 'string' ? value.draft : '',
  };
}

// Storage is per browser profile and can hold anything; keep what is valid and start empty otherwise
export function parseTabs(raw) {
  try {
    const data = JSON.parse(raw ?? '');
    const tabs = [];
    for (const tab of Array.isArray(data?.tabs) ? data.tabs.map(cleanTab) : []) {
      if (tab && !tabs.some((t) => t.repo === tab.repo)) tabs.push(tab);
    }
    const active = tabs.some((t) => t.repo === data.active) ? data.active : null;
    return { tabs, active };
  } catch {
    return { tabs: [], active: null };
  }
}

export function openTab(state, repo) {
  const tabs = state.tabs.some((t) => t.repo === repo) ? state.tabs : [...state.tabs, { repo, mode: 'working', draft: '' }];
  return { tabs, active: repo };
}

// Closing the active tab moves to its right neighbour, else its left one, else to no tab
export function closeTab(state, repo) {
  const index = state.tabs.findIndex((t) => t.repo === repo);
  if (index < 0) return state;
  const tabs = state.tabs.filter((t) => t.repo !== repo);
  if (state.active !== repo) return { tabs, active: state.active };
  return { tabs, active: (tabs[index] ?? tabs[index - 1])?.repo ?? null };
}

export function updateTab(state, repo, changes) {
  return { ...state, tabs: state.tabs.map((t) => (t.repo === repo ? { ...t, ...changes } : t)) };
}

// The tab before (-1) or after (+1) the active one, wrapping around; the first or last tab when none is active
export function neighbourTab(state, step) {
  const { tabs } = state;
  if (tabs.length === 0) return null;
  const index = tabs.findIndex((t) => t.repo === state.active);
  if (index < 0) return (step < 0 ? tabs[tabs.length - 1] : tabs[0]).repo;
  return tabs[(index + step + tabs.length) % tabs.length].repo;
}

export function tabAt(state, number) {
  return state.tabs[number - 1]?.repo ?? null;
}

export function parseRecent(raw) {
  try {
    const list = JSON.parse(raw ?? '');
    return Array.isArray(list) ? [...new Set(list.filter((r) => typeof r === 'string' && r !== ''))].slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

export function pushRecent(recent, repo) {
  return [repo, ...recent.filter((r) => r !== repo)].slice(0, RECENT_LIMIT);
}

// Picker sections: recent repositories that still exist, then every repository grouped by its top folder
export function pickerSections(repos, recent, query = '') {
  const needle = query.trim().toLowerCase();
  const matches = (repo) => needle === '' || repo.toLowerCase().includes(needle);
  const known = new Set(repos);
  const groups = new Map();
  for (const repo of [...repos].sort((a, b) => a.localeCompare(b))) {
    if (!matches(repo)) continue;
    const slash = repo.indexOf('/');
    const folder = slash < 0 ? null : repo.slice(0, slash);
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push(repo);
  }
  const ordered = [...groups.entries()].sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)));
  return {
    recent: recent.filter((r) => known.has(r) && matches(r)),
    groups: ordered.map(([folder, list]) => ({ folder, repos: list })),
  };
}
