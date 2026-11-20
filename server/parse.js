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
      const [head, name, short, upstream, track, subject, date, hash] = line.split('\0');
      return { name, short, hash: hash ?? null, upstream: upstream || null, track: track || '', subject, date, current: head === '*' };
    });
}

export function parseRef(decoration) {
  if (decoration === 'HEAD') return [{ type: 'head' }];
  if (decoration.startsWith('HEAD -> ')) return [{ type: 'head' }, ...parseRef(decoration.slice(8)).map((r) => ({ ...r, current: true }))];
  if (decoration.startsWith('tag: refs/tags/')) return [{ type: 'tag', name: decoration.slice(15) }];
  if (decoration.startsWith('refs/heads/')) return [{ type: 'branch', name: decoration.slice(11) }];
  if (decoration.startsWith('refs/remotes/')) {
    const name = decoration.slice(13);
    return name.endsWith('/HEAD') ? [] : [{ type: 'remote', name }];
  }
  return [];
}

export function parseHistory(raw) {
  return raw
    .split('\x1e')
    .map((chunk) => chunk.replace(/^\n/, ''))
    .filter(Boolean)
    .map((chunk) => {
      const [hash, parents, author, email, time, decorations, subject] = chunk.split('\x1f');
      return {
        hash,
        parents: parents ? parents.split(' ') : [],
        author,
        email,
        time: Number(time),
        refs: decorations ? decorations.split(', ').flatMap(parseRef) : [],
        subject,
      };
    });
}

export function parseTags(raw) {
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, object, peeled, subject, date] = line.split('\0');
      return { name, hash: peeled || object, annotated: Boolean(peeled), subject, date };
    });
}

export function parseRemoteBranches(raw) {
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\0'))
    .filter(([ref, , symref]) => ref.startsWith('refs/remotes/') && !symref)
    .map(([ref, hash, , date]) => {
      const name = ref.slice('refs/remotes/'.length);
      return { name, remote: name.split('/')[0], hash, date };
    });
}

export function parseNameStatus(raw) {
  const parts = raw.split('\0');
  const files = [];
  for (let i = 0; i < parts.length; i += 1) {
    const status = parts[i];
    if (!status) continue;
    const letter = status[0];
    if (letter === 'R' || letter === 'C') {
      files.push({ status: letter, orig: parts[i + 1], path: parts[i + 2] });
      i += 2;
    } else {
      files.push({ status: letter, orig: null, path: parts[i + 1] });
      i += 1;
    }
  }
  return files;
}

export function parseCommitMeta(raw) {
  const [hash, parents, author, email, authorDate, committer, committerEmail, commitDate, ...body] = raw.split('\0');
  return {
    hash,
    parents: parents ? parents.split(' ') : [],
    author: { name: author, email, date: authorDate },
    committer: { name: committer, email: committerEmail, date: commitDate },
    message: body.join('\0').replace(/\n+$/, ''),
  };
}

// git worktree list --porcelain: "key value" fields, an empty field ends each worktree
export function parseWorktrees(raw, separator = '\0') {
  const list = [];
  let current = null;
  for (const field of raw.split(separator)) {
    if (field === '') {
      current = null;
      continue;
    }
    const space = field.indexOf(' ');
    const key = space < 0 ? field : field.slice(0, space);
    const value = space < 0 ? null : field.slice(space + 1);
    if (key === 'worktree') {
      current = { path: value, head: null, branch: null, detached: false, bare: false, locked: null, prunable: null };
      list.push(current);
    } else if (!current) {
      continue;
    } else if (key === 'HEAD') current.head = value;
    else if (key === 'branch') current.branch = value?.replace(/^refs\/heads\//, '') ?? null;
    else if (key === 'detached') current.detached = true;
    else if (key === 'bare') current.bare = true;
    else if (key === 'locked') current.locked = value ?? '';
    else if (key === 'prunable') current.prunable = value ?? '';
  }
  return list;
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
