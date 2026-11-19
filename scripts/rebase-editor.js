// Called by git as GIT_SEQUENCE_EDITOR ("todo <file>") and GIT_EDITOR ("message <file>") during a
// rebase started by lazygit-ui. The plan lives in the repository's git dir; no user text ever
// reaches a shell command line.
import { readFileSync, writeFileSync } from 'node:fs';

export function currentSha(doneText) {
  const lines = doneText.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  return lines.at(-1)?.split(/\s+/)[1] ?? null;
}

export function messageFor(plan, doneText) {
  const sha = currentSha(doneText);
  if (!sha || sha.length < 7) return null;
  const key = Object.keys(plan.messages ?? {}).find((full) => full.startsWith(sha) || sha.startsWith(full));
  return key ? `${plan.messages[key]}\n` : null;
}

function main() {
  const [mode, target] = process.argv.slice(2);
  const planPath = process.env.LAZYGIT_UI_REBASE_PLAN;
  if (!planPath || !target) process.exit(1);
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));

  if (mode === 'todo') {
    writeFileSync(target, plan.todo);
    return;
  }
  if (mode === 'message') {
    let done = '';
    try {
      done = readFileSync(plan.doneFile, 'utf8');
    } catch {
      return;
    }
    const text = messageFor(plan, done);
    // Commits without a planned message keep the text git proposed
    if (text) writeFileSync(target, text);
    return;
  }
  process.exit(1);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) main();
