# Security Policy

## Supported versions

Only the latest release (currently 0.1.x) and the `main` branch are supported. Fixes land on `main` and are not back-ported to older releases.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately: on this repository's **Security** tab, choose **Report a vulnerability**. Only the maintainers can see the report.

Include:

- The file concerned (for example `server/open.js` or `src-tauri/src/menu.rs`) and the version or commit.
- What an attacker could do, and what they would need first (a crafted repository, a hostile remote, a malicious web page, a second user on the same computer, and so on).
- Steps to reproduce, and the output you saw.
- Whether you have already shared the issue with anyone else.

Do not include real tokens, passwords or other credentials in the report. If one was exposed, say where and what kind, and rotate it.

## What to expect

This is a small project with few maintainers. We aim to acknowledge a report as soon as we can, to confirm whether it is a vulnerability, and to agree on a fix and a disclosure date with you. We cannot promise fixed response times.

## Scope and design notes

- The server listens on `127.0.0.1` by default. Docker publishes the port on `127.0.0.1` only. Every request needs the session token, and the desktop app generates a new token on each start.
- Git, `ssh-keygen`, `ssh-keyscan` and `ssh-add` run with argument arrays, never through a shell string. Clone, fetch, pull and push accept only the configured protocols.
- Account tokens for GitLab or GitHub are kept in the system keychain. They reach git only through `GIT_ASKPASS` and a helper that holds no secret, and only for the host the account belongs to.
- The "open in" buttons start only a fixed list of programs, and only for a request from the token holder.
- Reports are welcome in particular where a repository, a remote, a file name or a web page could make Legit run or change something the user did not ask for.
