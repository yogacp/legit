const MAX_PATHS = 20;

// The desktop app reports a drop as the list of paths from the operating system; only the first one is used
export function droppedFolder(detail) {
  if (!Array.isArray(detail)) return null;
  const paths = detail.filter((p) => typeof p === 'string' && p !== '' && p.length <= 4096 && !p.includes('\0')).slice(0, MAX_PATHS);
  return paths.length > 0 ? { path: paths[0], extra: paths.length - 1 } : null;
}
