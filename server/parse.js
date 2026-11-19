function fileEntry(xy, path, orig) {
  return {
    path,
    orig: orig ?? null,
    index: xy[0],
    worktree: xy[1],
    untracked: false,
    conflict: false,
  };
}

export function parseStatus(raw) {
  const parts = raw.split('\0');
  const result = { branch: null, oid: null, upstream: null, ahead: 0, behind: 0, files: [] };

  for (let i = 0; i < parts.length; i += 1) {
    const record = parts[i];
    if (!record) continue;

    if (record.startsWith('# branch.head ')) {
      result.branch = record.slice('# branch.head '.length);
    } else if (record.startsWith('# branch.oid ')) {
      result.oid = record.slice('# branch.oid '.length);
    } else if (record.startsWith('# branch.upstream ')) {
      result.upstream = record.slice('# branch.upstream '.length);
    } else if (record.startsWith('# branch.ab ')) {
      const match = /\+(\d+) -(\d+)/.exec(record);
      if (match) {
        result.ahead = Number(match[1]);
        result.behind = Number(match[2]);
      }
    } else if (record[0] === '1') {
      const fields = record.split(' ');
      result.files.push(fileEntry(fields[1], fields.slice(8).join(' ')));
    } else if (record[0] === '2') {
      const fields = record.split(' ');
      i += 1;
      result.files.push(fileEntry(fields[1], fields.slice(9).join(' '), parts[i]));
    } else if (record[0] === 'u') {
      const fields = record.split(' ');
      result.files.push({ ...fileEntry(fields[1], fields.slice(10).join(' ')), conflict: true });
    } else if (record[0] === '?') {
      result.files.push({ ...fileEntry('..', record.slice(2)), untracked: true });
    }
  }
  return result;
}

export function parseLog(raw) {
  return raw
    .split('\x1e')
    .map((chunk) => chunk.replace(/^\n/, ''))
    .filter(Boolean)
    .map((chunk) => {
      const [hash, short, author, date, refs, subject] = chunk.split('\x1f');
      return {
        hash,
        short,
        author,
        date,
        refs: refs ? refs.split(', ').filter(Boolean) : [],
        subject,
      };
    });
}

export function parseBranches(raw) {
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [head, name, short, upstream, track, subject, date] = line.split('\0');
      return { name, short, upstream: upstream || null, track: track || '', subject, date, current: head === '*' };
    });
}

export function parseStash(raw) {
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [ref, subject, date] = line.split('\x1f');
      return { ref, subject, date };
    });
}
