# lazygit-ui

A local browser interface for git, in the spirit of [lazygit](https://github.com/jesseduffield/lazygit): Files, Branches, Commits and Stash panels, a diff viewer, and lazygit-style keys. Svelte 5 frontend, a dependency-free Node server that runs `git`. Visual design follows the Cursor `DESIGN.md` (warm cream canvas, hairlines, one orange action) with a warm dark variant.

## Run

```bash
npm install
npm start -- ~/path/to/repo      # builds, then serves the repo
```

The server prints a link like `http://127.0.0.1:4317/?t=<token>`. Open that exact link; the token is the session credential and is removed from the address bar after load.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4317` | Listen port |
| `HOST` | `127.0.0.1` | Listen address |
| `ALLOWED_HOSTS` | `127.0.0.1:PORT,localhost:PORT` | `Host` header allowlist (DNS-rebinding guard) |
| `LAZYGIT_UI_TOKEN` | random per start | Fixed token, at least 16 characters |

## Run with Docker

```bash
echo "LAZYGIT_UI_REPO=$HOME/path/to/repo" > .env    # compose reads .env; every compose command needs this variable
docker compose up --build -d
docker compose logs lazygit-ui                      # shows the link with the token
docker compose down                                 # stop
```

- Only `127.0.0.1` on the host can reach the port (`LAZYGIT_UI_PORT` changes it, default 4317).
- The repository is mounted read-write at `/repo`; `~/.gitconfig` is mounted read-only so commits use your identity (the file must exist on the host).
- The container runs as the non-root `node` user with a read-only root filesystem and all capabilities dropped. On Linux, the repository files must be writable by uid 1000, or set `user:` in `compose.yaml`.
- Hooks in the repository (for example `pre-commit`) run inside the container, which has only `git` and Node.

## Keys

`j`/`k` move, `1`–`4` focus a panel, `space` stage/unstage or check out, `a` stage all, `d` discard or drop (asks first), `n` new branch or stash, `g` pop stash, `c` write a message, `Ctrl/⌘ Enter` commit, `r` refresh, `t` theme, `?` help.

## Security model

The server can run git in your repository, so treat it like a terminal.

- Binds to loopback by default; Docker publishes to `127.0.0.1` only.
- Every `/api` call needs the per-start token (constant-time compare), an allowed `Host`, an allowed or absent `Origin`, and `Content-Type: application/json` on writes.
- Git is started with `execFile` (no shell). Paths, hashes, stash refs and branch names are validated; paths follow `--` and are matched literally (`GIT_LITERAL_PATHSPECS`).
- Destructive actions (`discard`, `stash drop`) require `confirm: true` server-side as well as a dialog in the UI.
- Responses carry a strict CSP, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; API responses are `no-store`.
- No rate limiter: the only client is the token holder on loopback. Not for exposure beyond localhost.

## Not in this version

Push, pull and fetch (they need credentials), rebase, cherry-pick, hunk-level staging, remote branches. Use lazygit or git in a terminal for those.

## Develop

```bash
npm test          # vitest: parsers, validation, security negatives, git integration
npm run build     # vite build to dist/
```
