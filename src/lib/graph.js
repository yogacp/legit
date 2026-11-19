function firstFree(lanes) {
  const index = lanes.indexOf(null);
  return index < 0 ? lanes.length : index;
}

/*
 * Lays out a commit graph for commits in --date-order (children before parents).
 * Each lane keeps its column until it ends, so a line that passes a row stays straight.
 * Per row: `lane` is the commit's column, `through` the columns passing by,
 * `incoming` the other columns that end in this commit (merges into it from above),
 * `outgoing` the columns its parents continue in, `top` whether a child line arrives.
 */
export function layoutGraph(commits) {
  const lanes = [];
  const rows = [];
  let width = 1;

  for (const commit of commits) {
    const before = lanes.slice();
    const expecting = [];
    before.forEach((hash, i) => hash === commit.hash && expecting.push(i));

    let lane = expecting[0];
    if (lane === undefined) {
      lane = firstFree(lanes);
      lanes[lane] = commit.hash;
    }
    for (const i of expecting) if (i !== lane) lanes[i] = null;

    const [first, ...others] = commit.parents;
    lanes[lane] = first ?? null;
    const outgoing = first ? [lane] : [];
    for (const parent of others) {
      let column = lanes.indexOf(parent);
      if (column < 0) {
        column = firstFree(lanes);
        lanes[column] = parent;
      }
      outgoing.push(column);
    }
    while (lanes.length > 0 && lanes.at(-1) === null) lanes.pop();

    const through = [];
    before.forEach((hash, i) => {
      if (hash !== null && hash !== undefined && hash !== commit.hash && lanes[i] === hash) through.push(i);
    });

    const rowWidth = Math.max(before.length, lanes.length, lane + 1, ...outgoing.map((c) => c + 1));
    width = Math.max(width, rowWidth);
    rows.push({
      hash: commit.hash,
      lane,
      top: expecting.length > 0,
      incoming: expecting.filter((i) => i !== lane),
      outgoing,
      through,
      width: rowWidth,
    });
  }
  return { rows, width };
}
