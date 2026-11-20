// Local branches first, then remote branches that have no local branch of the same name yet
export function branchOptions(local, remote, query = '') {
  const needle = query.trim().toLowerCase();
  const matches = (name) => needle === '' || name.toLowerCase().includes(needle);
  const localNames = new Set(local.map((b) => b.name));
  return {
    local: local.filter((b) => matches(b.name)),
    remote: remote.filter((b) => !localNames.has(localNameOf(b)) && matches(b.name)),
  };
}

// The name to offer for "Create branch", or null when the text already names a branch you can switch to
export function newBranchName(local, remote, query = '') {
  const name = query.trim();
  if (name === '') return null;
  const taken = local.some((b) => b.name === name) || remote.some((b) => b.name === name || localNameOf(b) === name);
  return taken ? null : name;
}

export function localNameOf(remoteBranch) {
  return remoteBranch.name.slice(remoteBranch.remote.length + 1);
}
