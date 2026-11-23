# Changelog

All notable changes to Legit. Versions follow [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added

- **Clone with a connected account**: a clone over https from the host of a connected GitLab or GitHub account signs in with that account's token (through a private local socket, never a command line, environment variable or file), so private repositories clone without saving a login in git. Failed clones say what to check. The clone form shows when the account is used.
- **SSH keys** in Settings (and **Legit › SSH Keys…**): list the public keys in `~/.ssh`, copy one, open the add-a-key page of gitlab.com, github.com or a connected GitLab host, and create an Ed25519 or RSA 4096 key with an optional passphrase. Existing keys are never replaced.

- **Retry fetch, pull and push with a connected account**: when one of them fails to log in and the remote's https host matches a connected GitLab or GitHub account, the failure area offers **Retry with your <host> account**. Only your click uses the token, with the same private-socket mechanism as cloning; your own credential helpers are not used during the retry. A push needs a token with write access.
- **Retry submodule and subtree jobs with a connected account**: a failed submodule add or update, or subtree add, pull or push, offers the same **Retry with your <host> account** in its tab. A submodule update can also sign in to a nested submodule's host when a connected account belongs to it. A subtree push needs a token with write access.
- **A clearer SSH clone error**: a failed SSH clone now shows the reason ssh gave (for example "Host key verification failed" or "Permission denied (publickey)") and a hint that points to Settings › SSH keys.
- **Trust a host** in Settings › SSH keys: scan a host, compare its SHA256 fingerprints with the ones it publishes (checked automatically for github.com), and add the shown keys to `~/.ssh/known_hosts`. Existing entries are never replaced; a changed host key is refused.
- **Windows support code for the sign-in broker, off by default**: a named pipe instead of the private folder and a `.cmd` helper, only active with `LEGIT_WINDOWS_ASKPASS=1`, and `npm run verify:windows`, a script that checks on a Windows computer that git, `ssh-add` and `ssh-keygen` can call the helper (made-up secrets, temporary folder, a summary safe to paste back).
- **Add to ssh-agent** in Settings › SSH keys: see which keys are loaded and load one, with its passphrase, so SSH clones work for keys that have a passphrase. On macOS an optional checkbox also remembers the passphrase in the keychain.

### Fixed

- Fetching several remotes on the same host with the connected account used to fail after the second remote: every remote is its own git process asking for a login, and only two answers were allowed. A host is now allowed as many answers as the git processes that ask there.

### Changed

- When a fetch, pull or push over https fails to log in, the error now says what to do: connect your account in Remote or save a login in git, or, when an account was used, which token scope to check.
- Hosted account tokens need the `read_repository` scope (GitLab) or contents access (GitHub) to clone; `read_api` alone only lists repositories.

### Known limitations

- Fetch, pull, push, submodules and subtrees use the connected account only when you press the retry button. Cloning with an account, the retry button, passphrases for new SSH keys, host trust and Add to ssh-agent are off on Windows. The Windows sign-in code is off unless `LEGIT_WINDOWS_ASKPASS=1` and has not been verified on Windows (run `npm run verify:windows` there). The macOS keychain option has not been verified end to end. Not tested against gitlab.com or github.com with real tokens (clone, fetch, pull, push, submodule or subtree) or a real SSH clone, nor in the packaged desktop app.

## [1.2.0] - 2026-11-22

### Added

- **Settings page** (the gear next to Help; **Legit › Settings…** in the desktop app) with the theme, workspace folder, About (Legit, Node.js and git versions), the default commit template and the AI model settings. The footer shows the Legit version.
- **Commit only some files**: select files in Files (`⌘`/`Ctrl` click, `Shift` click or `Shift ↑↓`) and commit just those.
- **Choose the remote to push to** when a repository has several, and **push any branch** from its menu.
- **History**:
  - Select several commits (`⌘`/`Ctrl` click, `Shift` click) to cherry-pick, reverse, rebase interactively with them marked, create one patch series, or copy their SHA-1s.
  - A menu on every branch: merge it into the current branch, rebase onto it, push, track a remote branch, diff against current, rename, delete, copy its name, and create a pull request or merge request on the host.
  - Branches show `2↑` and `7↓` against their upstream.
  - An **AI** label on commits made or edited with an assistant, with the model: from commit trailers, from git notes, and (off by default, in Settings) from Claude Code's session logs, exact or estimated. An optional post-commit hook records the model in git notes.
- **Worktrees**: add, open in a tab or window, lock, remove and clean up worktrees from a Worktrees view that appears once a repository has a second one; switching to a branch another worktree holds offers to open that worktree.
- **Repository settings** (the gear next to the branch button): a commit template (none, the default, or one for the repository) and the remotes (add, change address, remove).
- **Open the remote's page, the folder in Finder, Explorer or the file manager, and a terminal** from buttons next to the branch button (desktop app or a server on your own computer; never in Docker).
- **Stop Tracking** and **Ignore** for files.
- **Hosted accounts** in the desktop app: connect GitLab or GitHub with an access token kept in the system keychain, list your repositories in the picker's Remote view and clone from there.
- An **empty state** with a drop area when no workspace is chosen: drop a folder on the desktop app, or press **Scan a directory**.
- **Blame** (annotate): who last changed each line of a file, from Working copy or History; picking a commit opens it.
- **Apply Patch**: check a patch file or pasted text, then apply it to the working copy, to the index, or as commits (`git am`).
- **Submodules and subtrees** in the repository settings: list, add, update and remove submodules; add, link, pull and push subtrees.
- **Git LFS** tab: set up LFS for a repository and track or untrack patterns (needs git-lfs installed).
- **Git flow** tab: set up the branching model (compatible with the git-flow AVH settings) and start and finish features, releases and hotfixes.
- A real **menu bar** in the desktop app (File, Edit, View, Repository, Actions, Window, Help) whose items follow what you are doing and are greyed out when they do not apply, with Open Recent.

### Changed

- Building the desktop app needs Rust 1.88 or newer (the keychain library).
- The desktop app's pages may now call three named commands (menu state, connect and disconnect an account) and nothing else; see the security model in the README.

### Upgrading

- Nothing to do. Existing settings, tabs and the workspace stay as they are.

### Known limitations

- Same as before: the installers are not notarized or code-signed, there is no auto-update, and the Windows and Linux installers are built on those systems.
- Git LFS was tested against a stand-in `git-lfs` command, not the real one. Submodule and subtree remotes were tested with local repositories, not over https or ssh.
- The menu bar, hosted accounts and opening programs were tested on macOS only. On Linux, hosted accounts need a Secret Service such as GNOME Keyring or KWallet.

## [1.1.1] - 2026-11-20

### Fixed

- In the macOS desktop app, the repository search box for a new tab or a new window collapsed to the search field, hiding the repository list and the clone form. The list now shows and scrolls as intended.
- The right-click menu on a repository now says **Open in a new tab** (`Enter`) next to **Open in a new window** (`Shift Enter`); it used to say only "Open", although it already opened a tab.

## [1.1.0] - 2026-11-20

### Changed

- The workspace can now be any folder you can write to, also outside your home folder, for example `/mnt/data/Code`, `/var/www`, `/srv`, `/opt`, `/data` or `D:\Code`. The folder picker goes up to the top of the disk, and it suggests the shared places that exist on your computer: `/srv`, `/var/www`, `/opt`, `/data`, the disks under `/mnt` and `/media`, `/Volumes` on macOS and other drives on Windows.
- Still refused, with the reason shown in the picker: your home folder itself, the top of a disk (`/`, `C:\`), and operating system folders such as `/etc`, `/usr`, `/var` itself, macOS `/System` and `/Library`, `C:\Windows` and `C:\Program Files`. The checks follow symlinks to the real folder.

### Upgrading

- Nothing to do: your current workspace stays. To move it to a folder outside your home folder, use **Change** next to the folder name on the Repositories screen.

### Known limitations

- Same as 1.0.0: the installers are not notarized or code-signed, there is no auto-update yet, and the Windows and Linux installers are built on those systems.

## [1.0.0] - 2026-11-20

The first stable release of Legit: a local interface for git in the spirit of lazygit. Run it as a desktop app on macOS, Windows or Linux, or from source in your browser. It does not need the lazygit CLI; it runs `git` directly.

### Install

- **Desktop app**: download it from this release. It needs only git.
  - macOS 11+: `Legit_1.0.0_universal.dmg` (Apple Silicon and Intel). The app is not notarized; the first time, right-click Legit in Applications and choose **Open**.
  - Windows 10/11: `.msi` or `setup.exe`. If SmartScreen appears, choose **More info › Run anyway**.
  - Linux: `.AppImage` or `.deb` (needs WebKitGTK 4.1).
- **From source** (Node.js 22+): `./setup.sh` or `setup.cmd`, then `npm start`. **Docker:** `docker compose up`.

### Highlights

- **Desktop app** (Tauri v2) with a bundled Node.js 26.13.1 LTS. It runs its own server on a random local port with a fresh token, and stops it when you quit.
- **Tabs and windows**: numbered tabs, `Shift 1`–`9`, a search box with Recent repositories and repositories grouped by folder, open in a new window, and clone straight from the search box.
- **Branches**: a searchable branch menu (local and remote) that also creates branches. Switching with uncommitted changes offers **Stash**, **Commit** or **Cancel**.
- **History**: commit graph and commit actions (checkout, merge, rebase, tag, branch, zip, reset, revert, patch, cherry-pick, copy SHA). **Interactive rebase** supports pick, reword, edit, squash, fixup and drop, reordered by dragging or with the keyboard.
- **Working copy**: stage, unstage and discard files or single hunks; commit; stash and pop.
- **Fetch, pull and push**: pull fast-forwards first, then offers merge or rebase when the branches diverged. Force push uses `--force-with-lease` and is never allowed on main or master.
- **Workspace**: repository folder tree, workspace folder chosen in the UI, clone over HTTPS or SSH with progress.
- **Doctor** (command line and UI) checks git, your commit identity, credentials and repositories.
- Light and warm dark themes, keyboard shortcuts for everything, and a layout that works on small screens.

### Security

- The server listens on loopback only and needs a per-start token, with Host and Origin checks and a strict CSP.
- Desktop windows can only show the app's own server and get no Tauri commands.
- Destructive actions need confirmation on the server.
- git runs without a shell, network protocols are allowlisted, and credentials are masked in every message.

### Fixed

- Stash now removes untracked files from the working tree, so `stash pop` no longer fails with "already exists".
- An invalid branch name gets a clear message instead of git's exit code.
- Doctor no longer shows a deprecation warning when no workspace is chosen.

### Known limitations

- The installers are not notarized or code-signed, and there is no auto-update yet. Get new versions from Releases.
- The Windows and Linux installers are built on those systems. Interactive rebase on Windows has not been tested yet.
- The universal macOS app takes about 300 MB on disk, because it contains two Node.js runtimes.
- Not in this version: rebasing merge commits, line-level staging, deleting tags or remote branches, and submodules.

### Upgrading from earlier builds

- Settings are now `LEGIT_*`; the old `LAZYGIT_UI_*` names are still read.
- The desktop app keeps its own workspace setting, separate from the `.env` of a source checkout.

[1.2.0]: https://git.eigerindo.co.id/yogacp/legit-app/-/releases/v1.2.0
[1.1.1]: https://git.eigerindo.co.id/yogacp/legit-app/-/releases/v1.1.1
[1.1.0]: https://git.eigerindo.co.id/yogacp/legit-app/-/releases/v1.1.0
[1.0.0]: https://git.eigerindo.co.id/yogacp/legit-app/-/releases/v1.0.0
