export function classify(text, limit = 4000) {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();

  let inHunk = false;
  const rows = lines.slice(0, limit).map((line) => {
    if (line.startsWith('diff --git')) {
      inHunk = false;
      return { kind: 'meta', text: line };
    }
    if (line.startsWith('@@')) {
      inHunk = true;
      return { kind: 'hunk', text: line };
    }
    if (!inHunk || line.startsWith('\\')) return { kind: 'meta', text: line };
    if (line.startsWith('+')) return { kind: 'add', text: line };
    if (line.startsWith('-')) return { kind: 'del', text: line };
    return { kind: 'ctx', text: line };
  });

  return { rows, hidden: Math.max(0, lines.length - limit) };
}
