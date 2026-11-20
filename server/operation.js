import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { git } from './git.js';

export const OPERATION_FILES = [
  { file: 'MERGE_HEAD', kind: 'merge', label: 'A merge', fix: 'git merge --continue or git merge --abort' },
  { file: 'rebase-merge', kind: 'rebase', label: 'A rebase', fix: 'git rebase --continue or git rebase --abort' },
  { file: 'rebase-apply', kind: 'rebase', label: 'A rebase or am', fix: 'git rebase --continue / --abort (or git am --abort)' },
  { file: 'CHERRY_PICK_HEAD', kind: 'cherry-pick', label: 'A cherry-pick', fix: 'git cherry-pick --continue or --abort' },
  { file: 'REVERT_HEAD', kind: 'revert', label: 'A revert', fix: 'git revert --continue or --abort' },
  { file: 'BISECT_LOG', kind: 'bisect', label: 'A bisect', fix: 'git bisect reset' },
];

export async function detectOperations(repo) {
  const args = ['rev-parse', ...OPERATION_FILES.flatMap(({ file }) => ['--git-path', file])];
  const { stdout, code } = await git(repo, args, { raw: true });
  if (code !== 0) return [];
  const paths = stdout.split('\n');
  return OPERATION_FILES.filter((_, i) => paths[i] && existsSync(resolve(repo, paths[i].trim())));
}

export async function gitPath(repo, name) {
  const { stdout, code } = await git(repo, ['rev-parse', '--git-path', name], { raw: true });
  return code === 0 && stdout.trim() !== '' ? resolve(repo, stdout.trim()) : null;
}

// A rebase that stopped on an "edit" line (not on a conflict) leaves rebase-merge/amend behind
export async function detectEditStop(repo) {
  const amend = await gitPath(repo, 'rebase-merge/amend');
  if (!amend || !existsSync(amend)) return null;
  const stopped = await gitPath(repo, 'rebase-merge/stopped-sha');
  const hash = stopped && existsSync(stopped) ? readFileSync(stopped, 'utf8').trim() : readFileSync(amend, 'utf8').trim();
  return { hash };
}

export async function lockExists(repo) {
  const { stdout, code } = await git(repo, ['rev-parse', '--git-path', 'index.lock'], { raw: true });
  return code === 0 && stdout.trim() !== '' && existsSync(resolve(repo, stdout.trim()));
}
