import { HttpError } from './validate.js';

export const REBASE_ACTIONS = ['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'];
const MELD = new Set(['squash', 'fixup']);
export const MAX_REBASE_COMMITS = 200;
const MAX_MESSAGE = 20_000;

function message(value, label) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_MESSAGE) {
    throw new HttpError(400, `${label} needs a commit message`);
  }
  return value.replace(/\s+$/, '');
}

/*
 * Turns the client's steps into a git todo and the messages git's editor should receive.
 * Git opens the editor for a reword, and once at the end of a squash/fixup chain that holds a
 * squash; the editor script finds the current commit on the last line of rebase-merge/done,
 * so messages are keyed by the SHA of the commit that is current at that moment.
 */
export function buildRebasePlan(range, steps) {
  if (!Array.isArray(steps) || steps.length !== range.length) {
    throw new HttpError(400, `The plan must list each of the ${range.length} commits exactly once`);
  }
  const expected = new Set(range);
  const seen = new Set();
  const clean = steps.map((step, i) => {
    if (step === null || typeof step !== 'object') throw new HttpError(400, `Step ${i + 1} is not valid`);
    const { hash, action } = step;
    if (typeof hash !== 'string' || !expected.has(hash) || seen.has(hash)) {
      throw new HttpError(400, 'The plan must list each commit of the range exactly once');
    }
    if (!REBASE_ACTIONS.includes(action)) throw new HttpError(400, `Unknown action "${String(action).slice(0, 20)}"`);
    seen.add(hash);
    return { hash, action, message: step.message };
  });

  const kept = clean.filter((s) => s.action !== 'drop');
  if (kept.length === 0) throw new HttpError(400, 'Keep at least one commit, or reset the branch instead');
  if (MELD.has(kept[0].action)) throw new HttpError(400, 'The first kept commit cannot be squash or fixup: there is nothing before it to meld into');

  const messages = {};
  for (let i = 0; i < kept.length; i += 1) {
    const head = kept[i];
    if (MELD.has(head.action)) continue;
    let end = i;
    while (end + 1 < kept.length && MELD.has(kept[end + 1].action)) end += 1;
    const chain = kept.slice(i, end + 1);
    const hasSquash = chain.some((s) => s.action === 'squash');
    if (head.action === 'reword' || hasSquash) {
      const text = message(head.message, hasSquash ? 'The squashed commit' : 'A reworded commit');
      if (head.action === 'reword') messages[head.hash] = text;
      if (hasSquash) messages[chain.at(-1).hash] = text;
    }
  }

  const todo = `${clean.map((s) => `${s.action} ${s.hash}`).join('\n')}\n`;
  return { todo, messages };
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}
