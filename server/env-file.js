import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';

export function upsertEnv(text, key, value) {
  if (/[\r\n]/.test(value)) throw new Error(`${key} must be a single line`);
  const line = `${key}=${value}`;
  const lines = text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/);
  const index = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (index >= 0) lines[index] = line;
  else lines.push(line);
  return `${lines.join('\n')}\n`;
}

export function readEnvValue(text, key) {
  const line = text.split(/\r?\n/).find((l) => l.startsWith(`${key}=`));
  return line ? line.slice(key.length + 1).trim() : undefined;
}

export function removeEnvKeys(text, keys) {
  if (text === '') return text;
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/).filter((l) => !keys.some((key) => l.startsWith(`${key}=`)));
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

// Write to a temporary file and rename, so a crash never leaves a half-written .env.
// `replaces` drops older names of the same setting.
export function setEnvValue(path, key, value, { replaces = [] } = {}) {
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, upsertEnv(removeEnvKeys(text, replaces), key, value), { mode });
  renameSync(temp, path);
}
