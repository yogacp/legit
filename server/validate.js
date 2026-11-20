export class HttpError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function requireConfirm(body) {
  if (body.confirm !== true) throw new HttpError(400, 'This action requires confirm: true');
}

export function one(query, name) {
  const values = query.getAll(name);
  if (values.length !== 1) throw new HttpError(400, `Query parameter "${name}" must appear exactly once`);
  return values[0];
}

const HASH = /^[0-9a-f]{7,40}$/;
const STASH = /^stash@\{\d{1,4}\}$/;

export function safePath(value) {
  if (typeof value !== 'string' || value === '' || value.length > 4096 || value.includes('\0')) {
    throw new HttpError(400, 'Invalid path');
  }
  const segments = value.split('/');
  if (value.startsWith('/') || value.startsWith(':') || segments.includes('..')) {
    throw new HttpError(400, 'Path must stay inside the repository');
  }
  return value;
}

export function safeHash(value) {
  if (typeof value !== 'string' || !HASH.test(value)) throw new HttpError(400, 'Invalid commit hash');
  return value;
}

export function safeStash(value) {
  if (typeof value !== 'string' || !STASH.test(value)) throw new HttpError(400, 'Invalid stash reference');
  return value;
}

export function safeBranchName(value) {
  if (typeof value !== 'string' || value === '' || value.length > 255 || value.startsWith('-') || value.includes('\0')) {
    throw new HttpError(400, 'Invalid branch name');
  }
  return value;
}
