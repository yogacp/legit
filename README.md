# Legit

![Legit: a clean, keyboard-first desktop Git client](docs/images/legit-poster.png)

**Git, without the guesswork.** Legit is a local, keyboard-first Git client that runs in a desktop app or in your browser. Work with many repositories in tabs, read the history as a graph, and rebase, cherry-pick or stash in a click.

## Highlights

- Many repositories open as tabs, listed as a tree
- Commit graph and history, with a diff viewer
- Stage, commit, stash, and switch or create branches from a searchable menu
- Interactive rebase, cherry-pick, blame, worktrees, submodules, Git LFS and Git flow
- Fetch, pull and push, with sign-in for connected GitLab or GitHub accounts (desktop app)
- A built-in doctor that checks your setup
- Runs `git` directly; the lazygit CLI is not needed
- Light on memory: the desktop app uses about 50–75 MB of RAM when idle, and it drops back after heavy use

## Fully local

Legit runs entirely on your computer. There is no Legit server anywhere: no host, no backend, and no cloud service run by the authors. Legit does not collect, copy, or report your repositories, your code, or your usage. A repository you clone with Legit stays on your disk.

Git itself still talks to the remote you choose when you clone, fetch, pull, or push, which is standard git behavior. Legit only reaches the addresses listed in the [wiki's Security page](https://github.com/yogacp/legit/wiki/Security).

If you clone this repository and run a modified version, or host it on a server of your own, you are solely responsible for that version. The authors of Legit are not responsible for it.

## Get started

| If you want to | Read |
|---|---|
| Run it from source in your browser, quickly | [QUICKSTART.md](QUICKSTART.md) |
| Install the desktop app, build it yourself, or run it in Docker | [INSTALLATION.md](INSTALLATION.md) |
| Look up a feature in detail | [docs/REFERENCE.md](docs/REFERENCE.md) |

Downloads for the desktop app are on the [Releases](https://github.com/yogacp/legit/releases) page. macOS is available now; Windows and Linux builds are not verified yet.

## Screenshots

| | |
|---|---|
| ![Repositories](docs/images/01-repositories.png) | ![Doctor](docs/images/02-doctor.png) |
| Repositories, as a tree with a clone form | The doctor checks your setup |
| ![Working copy](docs/images/03-working-copy.png) | ![History](docs/images/04-history.png) |
| Changed files, commit message and stash | Commit graph and history |

## Built with

Svelte 5 for the interface, a dependency-free Node.js server, and a Tauri shell for the desktop app.

## Feedback

Found a bug, or have an idea? Open an [issue](https://github.com/yogacp/legit/issues). Report security problems privately through the repository's **Security** tab, not in a public issue.

## Licence

MIT. See [LICENSE](LICENSE).
