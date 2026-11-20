const HTTPS = /^https?:\/\/([^/\s@]+)\/(.+?)(?:\.git)?\/?$/;
const SCP = /^[\w.-]+@([^:/\s]+):(?!\/)(.+?)(?:\.git)?\/?$/;
const SSH_URL = /^ssh:\/\/[\w.-]+@([^:/\s]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/;

export function protocolOf(url) {
  const value = url.trim();
  if (/^https:\/\//i.test(value)) return 'https';
  if (/^http:\/\//i.test(value)) return 'http';
  if (SCP.test(value) || /^ssh:\/\//i.test(value)) return 'ssh';
  return null;
}

export function toSsh(url) {
  const match = HTTPS.exec(url.trim());
  return match ? `git@${match[1]}:${match[2]}.git` : null;
}

export function toHttps(url) {
  const match = SCP.exec(url.trim()) ?? SSH_URL.exec(url.trim());
  return match ? `https://${match[1]}/${match[2]}.git` : null;
}

// Search text that is a clonable URL; credentials in the URL are refused like the server does
export function cloneUrlFromQuery(query, protocols) {
  const value = query.trim();
  const protocol = protocolOf(value);
  if (!protocol || !protocols.includes(protocol)) return null;
  if (/^https?:\/\/[^/]*@/i.test(value) || /\s/.test(value)) return null;
  return value;
}

export function folderFromUrl(url) {
  const last = url.trim().replace(/\/+$/, '').split(/[/:]/).pop() ?? '';
  const name = last.replace(/\.git$/, '');
  return /^[A-Za-z0-9._-]+$/.test(name) && !name.startsWith('.') && !name.startsWith('-') ? name : '';
}
