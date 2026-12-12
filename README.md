# Legit

![Legit: a clean, keyboard-first desktop Git client](docs/images/legit-poster.png)

Legit ("le git") is a local browser interface for git, in the spirit of [lazygit](https://github.com/jesseduffield/lazygit): pick a repository from your workspace folder or clone a new one, then work in Files, Commits and Stash panels with a diff viewer, switch or create branches from a searchable branch menu and lazygit-style keys, browse the history as a commit graph, and fetch, pull and push. It does not need the lazygit CLI; it runs `git` directly.

Svelte 5 frontend, dependency-free Node server. Visual design follows the Cursor `DESIGN.md` (warm cream canvas, hairlines, one orange action) with a warm dark variant.

## Screenshots

**Repositories:** every repository in your workspace, as a tree, with a clone form.

![Repositories](docs/images/01-repositories.png)

**Doctor:** checks Node.js, git, your commit identity, credentials and SSH.

![Doctor](docs/images/02-doctor.png)

**Working copy:** the changed files, the commit message and the stash.

![Working copy](docs/images/03-working-copy.png)

**History:** the commit graph, with a right-click menu on each commit.

![History](docs/images/04-history.png)

## Desktop app

Legit also comes as a desktop app for macOS (Apple Silicon and Intel), Windows and Linux, so you do not need to clone this repository or install Node.js. Download the installer for your system from the project's [Releases](https://github.com/yogacp/legit/releases) page on GitHub:

| System | File | First start |
|---|---|---|
| macOS 11+ | `Legit_<version>_universal.dmg`: drag Legit to Applications | The app is not notarized. The first time, right-click Legit in Applications and choose **Open**, then **Open** again (or allow it in **System Settings › Privacy & Security**). |
| Windows 10/11 | `Legit_<version>_x64-setup.exe` or `.msi` | The installer is not signed. If SmartScreen appears, choose **More info › Run anyway**. |
| Linux | `Legit_<version>_amd64.AppImage` (make it executable) or `.deb` | Needs WebKitGTK 4.1, which current Ubuntu, Debian and Fedora install with the desktop. |

Git must be installed (Xcode Command Line Tools or Homebrew on macOS, Git for Windows, your package manager on Linux). The app starts its own Legit server on a random loopback port with a new token and closes it when you quit (or if the app crashes). Your workspace choice is kept per user in the app data folder (`~/Library/Application Support/io.github.yogacp.legit` on macOS, `%APPDATA%\io.github.yogacp.legit` on Windows, `~/.local/share/io.github.yogacp.legit` on Linux), not in the app. Downloads (patch, zip) go to your Downloads folder.

### Build the installers

Each system's installers are built on that system:

```bash
npm ci
npm run desktop:build:macos   # macOS: universal .app and .dmg in src-tauri/target/universal-apple-darwin/release/bundle/
npm run desktop:build         # Windows: .msi and setup .exe; Linux: .AppImage and .deb (in src-tauri/target/release/bundle/)
npm run desktop:dev           # run the app from source
```

Requirements: Node.js 22+, Rust 1.88 or newer via [rustup](https://rustup.rs) (for the universal macOS build also `rustup target add x86_64-apple-darwin`), and the Tauri prerequisites for your system (Xcode Command Line Tools on macOS; Microsoft C++ Build Tools and WebView2 on Windows; `libwebkit2gtk-4.1-dev`, `build-essential`, `libssl-dev`, `libayatana-appindicator3-dev` and `librsvg2-dev` on Debian or Ubuntu). See [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

The build downloads the official Node.js runtime pinned in `scripts/fetch-node.js` for the target (checked against nodejs.org's `SHASUMS256.txt`, cached in `.cache/node`) and bundles it with `server/`, `dist/` and `scripts/rebase-editor.js`. The macOS app is ad-hoc signed with the hardened runtime; the bundled Node needs the two JIT entitlements in `src-tauri/Entitlements.plist`.

## Quick start

The full install guide for macOS, Windows and Linux, including Docker and the hardware you need, is in [INSTALLATION.md](INSTALLATION.md).


Clone this repository, then run the setup for your system. It checks git and Node.js 22+ (and offers to install them, asking first), installs dependencies, builds, runs the doctor and opens Legit in your browser, where you choose your workspace folder.

```bash
./setup.sh          # macOS, Linux
setup.cmd           # Windows (Command Prompt or double-click)
```

Next time, just run `npm start`. It prints a link like `http://localhost:4317/?t=<token>` and opens it; the token is the session credential and is removed from the address bar after load. If Legit is already running on that port, `npm start` prints the same link again (and opens it) instead of failing; the link is kept in `.legit/session-<port>.json`, readable only by you and removed when the server stops.

Setup options: `--root <folder>` sets the workspace folder up front, `--no-start` stops after the doctor, `--yes` accepts the defaults.

## Workspace and cloning

Legit shows every git repository inside the workspace folder, two levels deep, so both `app` and `team/app` layouts work. Hidden folders and `node_modules` are skipped. Repositories are shown as a tree: parent folders open and close with a click or the arrow keys (Right opens, Left closes, `*` opens all), the header has **Expand all** and **Collapse all**, and the browser remembers which folders you closed.

The first time, Legit shows an empty page with a dashed drop area: in the desktop app, drag a folder from Finder or Explorer onto it (the app tells Legit where the folder is; a browser cannot, and says so); or press **Scan a directory** to choose the folder in the browser: pick one of the common folders it finds (`~/Projects`, `~/Developer`, `~/Documents`, …, and shared places outside home such as `/srv`, `/var/www`, `/opt`, `/data`, the disks under `/mnt` and `/media`, or other drives on Windows) or browse to any folder, create a new one if you need to, and press **Use this folder**. The workspace can be any folder you can write to, inside or outside your home folder, except your home folder itself, the top of a disk (`/`, `C:\`) and operating system folders (`/etc`, `/usr`, `/var` itself, macOS `/System` and `/Library`, `C:\Windows`, `C:\Program Files`, …); the picker says why when a folder cannot be chosen. Change it later with **Change** next to the folder name on the Repositories screen. The choice is saved as `LEGIT_ROOT` in `.env`. When `LEGIT_ROOT` comes from the environment (as in Docker) or the folder is passed on the command line (`npm run serve -- ~/work`), it is fixed and marked as such in the UI.

### Signing in with a connected account

Git asks for a login through the program named in `GIT_ASKPASS`. For a clone from the host of a connected account Legit points it at a small helper that asks the Legit server over a socket in a private temporary folder (mode 0700); the server answers `oauth2` (GitHub: `x-access-token`) and the token, but only to a question about exactly that host and port, at most twice per kind, and only while that clone runs. The helper holds no secret; the git process gets a single-use random code, not the token, so the token is never in the URL, a command line, an environment variable, a file, `.git/config` or the logs. Git's credential helpers are switched off for that clone (through git's environment, not saved in the new repository) because git would otherwise offer the token to them to store after a successful login. A redirect to another host is refused. If the token is refused, the error says to check its scopes; if no account matches, it says to connect one or save a login in git. This is off on Windows for now (the clone then uses git's credential manager as before; see **Windows** below). Needs an account connected in the desktop app.

**Fetch, pull and push** keep using the credentials saved in git by default, exactly as before. When one of them fails with an authentication error and the https host of the remote it talks to (the push address, for a push) matches a connected account, the failure area offers **Retry with your <host> account**. Nothing is retried on its own: only your click uses the token. The retry works like the clone above: the token is only answered for the host or hosts of the remotes that job uses, as many times as the git processes that will ask there (two answers of each kind per process; a fetch of three remotes on one host is three processes), and only while the job runs; your own credential helpers are switched off for that job, so their saved logins are not used during the retry and nothing is stored in them; a redirect to another host never gets the token. For a fetch of several remotes, only the ones whose host matches a connected account get the token. A push needs a token with write access (GitLab `write_repository`; GitHub `repo`, or write access to Contents); a read-only token fails with a hint that names the scope. The existing force-push confirmation and the protection of `main` and `master` are unchanged. The button does not appear without a matching account, in a browser, or on Windows (the broker is not available there yet). **Submodules and subtrees** work the same way: a failed submodule add or update, or subtree add, pull or push, offers **Retry with your <host> account** in its tab when an https host of the job matches a connected account, and only your click uses the token. The hosts a job may sign in to: for a submodule add, the host of the address; for a submodule update, the hosts of the repository's remotes and of each submodule it touches (a relative submodule address is only used to learn the host) and, for that update only, any host that has a connected account, because a nested submodule can live on a host nobody knew at the start; a host without a connected account never gets the token. For a subtree add or pull, the host of the address; a subtree push needs a token with write access (GitLab `write_repository`; GitHub `repo`, or write access to Contents). One risk remains: an untrusted repository can point a submodule at another private repository on the same host, and with the retry that repository is checked out on your computer (it is not sent to the repository's author), which is why it only happens on a click. When an https job fails to log in, the error now also says what to do: connect your account in Remote or save a login in git, or, when the account was used, which scope to check. Each retry writes a `sync_account_used` log line with the job id, the kind and the hosts, never the token.

**Windows.** The pieces for Windows exist, but they are off and have not been verified on Windows: a named pipe (`\\.\pipe\legit-askpass-<random>`) takes the place of the private folder, and the helper is a small `.cmd` file that starts node. Without `LEGIT_WINDOWS_ASKPASS=1` in the environment of the app, nothing changes there: a clone, a fetch, a pull and a push use Git Credential Manager as before, and the retry button and the SSH passphrase prompt do not appear. To find out whether it works on a computer, install Node.js and Git for Windows, optionally start the OpenSSH `ssh-agent` service (in PowerShell as Administrator: `Set-Service ssh-agent -StartupType Manual; Start-Service ssh-agent`; the script does not change the system), open a terminal in the Legit folder and run `npm run verify:windows`. It uses made-up secrets in a temporary folder, never your keys or `known_hosts`, prints one `PASS`, `FAIL` or `SKIP` line per step (the helper program, git calling it, `ssh-add` calling it, `ssh-keygen` calling it) and a summary that is safe to paste into a bug report. A named pipe is weaker than the private folder: any user of the computer can see the name of a pipe, so what protects it is the single-use code that only the git process of the job carries; the code is bound to one list of hosts and expires. That is the reason it stays off until it has been verified. Windows has no `SSH_AUTH_SOCK`: the OpenSSH agent listens on a named pipe that `ssh-add` finds by itself, and its service is stopped by default.

### Tabs and windows

Open repositories appear as numbered tabs under the header, like terminal tabs. Opening a repository from the list opens a tab, or switches to its tab when it already has one. **+** at the end of the tab bar (or `o`) opens a search box with your **Recent** repositories (shared by all windows, with **Clear recent**) and every repository grouped by folder; `Enter` opens the choice in a new tab and `Shift Enter` in a new window. Its first row, **Clone a repository…**, opens the clone form inside the search box; paste a clone URL into the search field and the row becomes **Clone <url>** with the URL filled in. When the clone finishes, the repository opens in the new tab (or new window) on its own; if a clone was already running elsewhere, the box shows its progress instead. The window icon next to **+** opens the same search box for a new window. `Shift 1` … `Shift 9` go to tab 1 … 9; in the tab bar, `←` / `→` move, `Enter` opens and `Delete` closes; middle-click also closes. Many tabs scroll sideways. Each tab remembers its view (Working copy, History or Worktrees) and an unsent commit message; the tabs of a window come back after a reload. **‹ Repositories** in the header shows the repository list without closing tabs, and closing the last tab returns to it.

Right-click a repository (or select it and press `Shift F10`) and choose **Open in a new tab** (`Enter`) or **Open in a new window** (`Shift Enter`). Each window works on its own repository and branch, like a new terminal window; open the same repository twice if you want two views of it. The window title shows the repository and branch (`shop · main · Legit`). A window refreshes when you switch to it, so commits made in another window show up. If the browser blocks the window, allow pop-ups for the page and try again.

Clone, fetch, pull and push still run one at a time across all windows. While another window's job runs, the other windows say "Waiting for a fetch in another tab or window" and enable their buttons again when it finishes; only the window of that repository shows its progress, its **Cancel** and its result.

### Hosted accounts

In the desktop app the picker has **Local** and **Remote**. Remote connects a **GitLab** (any address, https only) or **GitHub** account with a personal access token and lists the repositories you can see, with search and **Load more**; pick one to open the clone form with its address filled in. Use a read-only token: GitLab `read_api` (to list) and `read_repository` (to clone); GitHub a fine-grained token with read access to metadata and contents, or a classic `repo` token.

The token goes from the form to the app, which keeps it in the system keychain (macOS Keychain, Windows Credential Manager, or the Secret Service on Linux, such as GNOME Keyring or KWallet; without one, connecting fails and nothing is stored). It is not written to a file, a log, an environment variable or a command line, and no command or page ever gets it back. The app hands each connected account to its own server over the server's standard input; the server keeps it in memory, uses it only to list repositories (the token is sent to that one host, a redirect is an error, answers are capped at 2 MB and cut off after 15 seconds), and forgets it on **Disconnect**, which also deletes the keychain entry. When you clone over https from the host of a connected account (the clone form says "Signs in with your connected … account"), the account's token signs git in; see **Signing in with a connected account** below. Fetch, pull and push use the credentials saved in git, and offer the same account as a retry when they fail to log in. In a browser, Remote explains that accounts need the desktop app.

To clone, paste a URL in **Clone a repository** and choose HTTPS or SSH (the switch converts the URL between both forms). The optional folder can be nested, like `team/app`, and always stays inside the workspace.

**Choose…** next to the folder field opens a folder picker limited to the workspace: breadcrumbs that start at the workspace folder, its subfolders (hidden folders and build folders such as `node_modules` are not listed, and a link is listed only when it points to a folder inside the workspace), **New folder** (letters, numbers, spaces, dots, dashes and underscores, starting with a letter or number, up to 100 characters; a name that already exists is refused) and **Use this folder**. Choosing fills the field with `<chosen folder>/<repository name>`, and the form shows where the repository will go ("Will be cloned into …"); you can still type in the field, which overrides the choice. The repository list shows repositories up to two folders deep, so a repository that ends up three folders below the workspace folder (for example `team/apps/app`) opens right after the clone but does not appear in the list later; the picker and the preview say so when you choose such a folder. Only folders inside the workspace can be chosen, as for a typed folder: `..`, absolute paths and links that lead out are refused. A repository outside the workspace would not show up or open in Legit, because Legit only works with repositories in the workspace; to keep repositories somewhere else, change the workspace folder in Settings. The picker lists up to 500 folders per folder.

- **HTTPS** uses the git credential manager already set up on your computer (macOS Keychain, Git Credential Manager on Windows). If a private clone fails with an authentication error, run any git command against that server once in a terminal so the credential manager saves your login.
- **SSH** uses your SSH key or ssh-agent. The server must accept SSH connections: Some hosts and networks block port 22, so HTTPS is the simpler choice there. Legit runs ssh without prompts, so two things must be done first: the host must be trusted (an unknown host fails with "Host key verification failed") and a key with a passphrase must be loaded in ssh-agent (otherwise "Permission denied (publickey)"). A failed SSH clone shows that reason, not only git's "Could not read from remote repository", and points to **Settings › SSH keys**, where **Trust a host** and **Add to ssh-agent** do both; see **SSH keys** below.
- URLs with a username or token inside (`https://user:token@…`) are refused, so tokens never land in `.git/config` or logs.

## Working copy and history

Each repository has two views (switch with `w` and `h`):

- **Working copy**: stage, unstage and discard whole files, or single hunks with the buttons on each hunk of the diff. Discarding always asks first.
  To commit only some files, select them in Files (`⌘`/`Ctrl`+click toggles a file, `Shift`+click or `Shift ↑`/`↓` selects a range, `Esc` clears); the button becomes **Commit N selected files**. It commits the whole current content of those files (also changes you have not staged), adds selected untracked files, keeps a rename together, and leaves other staged changes staged.
- **History**: every branch as a commit graph (or only the current branch), with local branches, remote branches and tags in the sidebar and a **Jump to** list. Select a commit to see its details, the files it changed and each file's diff. **Reverse hunk** and **Reverse file** undo part of an old commit in your working copy, without committing.

Right-click a commit, press `.` or `Shift F10`, or use **Actions** for: Checkout (detached HEAD), Merge into the current branch, Rebase the current branch onto it, Tag (annotated when you add a message), Branch, Archive (zip), Reset the current branch (soft, mixed, or hard, which asks you to type the branch name), Reverse commit (`git revert`), Create patch, Cherry pick and Copy SHA-1. Remote branches can be checked out as local tracking branches from the sidebar.

Right-click a branch in the History sidebar (or focus it and press `Shift F10`) for its own menu: Checkout, **Merge `<branch>` into the current branch**, Rebase the current branch onto it, Push (to its upstream, or to a chosen remote when there are several; this also works for a branch that is not checked out), Track remote branch, Diff against current, Rename, Delete, Copy branch name and, when the remote is a web host, **Create Pull Request…**. Delete asks first, never deletes the current branch, and wants the branch name typed for `main`, `master` and branches with commits that are not merged anywhere else; a branch that another worktree has checked out is refused. Remote branches offer Checkout, Merge, Diff and Copy. A branch that is ahead of or behind its upstream shows `2↑` / `7↓` in the sidebar and on its label in the graph, and `gone` when its upstream was deleted.

Next to the branch button, three buttons open **the remote's web page** (SSH and HTTPS addresses both work; credentials and ports are dropped), **the repository folder in Finder / Explorer / the file manager**, and **a terminal in that folder**. They appear only when Legit runs on the same computer as the browser (the desktop app, or `npm start` bound to this machine), never in Docker.

### Submodules and subtrees

The repository settings (the gear) have **Submodules** and **Subtrees** tabs, also opened by **Repository › Add Submodule…** and **Add/Link Subtree…** in the desktop app.

- **Submodules**: every submodule with its address, branch, commit and whether it is up to date, cloned, or on another commit; **Update** (one or all: `git submodule update --init --recursive`), **Add** (address, folder, optional branch) and **Remove** (asks first: deinit, then `git rm`; the removal is staged and the clone stays in `.git/modules`). Adding and updating clone over the network, so they run as background jobs like clone and fetch and only the https and ssh protocols are allowed, as for cloning; the address goes through the same check as a clone address. When an update or add fails to log in and a connected account matches, the tab offers a retry with that account (see Signing in with a connected account); the same goes for subtree add, pull and push.
- **Subtrees** (needs a git that includes `git subtree`): the folders added with it, found from the commits it leaves, with **Pull** and **Push**, and **Add or link** (folder, address, branch or tag, optional squash). The address and branch are remembered in the repository's git config (`legitsubtree.<folder>.url` and `.ref`) after a success, and asked for once when a folder has none. `git subtree` needs a clean working copy for add and pull.

### Git LFS

The **Git LFS** tab of the repository settings (or **Repository › Git LFS…**) needs git-lfs installed (`brew install git-lfs`, or from git-lfs.com) and says so when it is not. With it: whether LFS is set up for the repository (**Set up here** runs `git lfs install --local`, which touches this repository only), the tracked patterns with **Track** and **Untrack** (asks first; `.gitattributes` is changed and left for you to commit; files already in LFS are not moved back), and how many files are stored in LFS in the current commit. Patterns are plain file patterns (`*.psd`, `assets/*.bin`); anything that could be an option or a path trick is refused.

### Git flow

The **Git flow** tab of the repository settings (or **Repository › Git Flow…**) sets up the branching model and runs its steps; it writes the same `gitflow.*` settings as the git-flow (AVH) tool, so a repository set up by either keeps working with the other. **Set up** takes the production branch (default `main`, which must exist), the development branch (default `develop`, created from the production branch when missing), the three prefixes (`feature/`, `release/`, `hotfix/`) and the version tag prefix. After that: **Start feature** (from develop), **Start release** (from develop) and **Start hotfix** (from the production branch) need a clean working copy and no merge, rebase or similar in progress, and switch to the new branch. **Finish** merges with `--no-ff`: a feature into develop; a release or hotfix into the production branch, tags it (annotated, version prefix plus the name), and merges the production branch back into develop; the finished branch is deleted unless you keep it. A conflict stops the step with the files listed; resolve and commit, then press Finish again, and the steps already done are skipped. Nothing is pushed.

### Apply a patch

The patch button next to the gear (and **Actions › Apply Patch…** in the desktop app) takes a patch file or pasted text of up to 900 KB, lists the files it changes, and says whether it applies cleanly to the current files before anything is touched. Then choose **Apply to the working copy** (the changes appear as edits), **Apply and stage**, or, for a patch made by Create Patch or `git format-patch`, **Apply as commits** (`git am`: every commit keeps its author and message; the working copy must be clean, hooks run as in a terminal, and a series that stops half way is put back as it was). Paths outside the repository and inside `.git` are refused by git itself. Larger patches: use `git apply` in a terminal.

### Blame

**Blame** shows who last changed each line of a file, with the commit, author and date (shown once per run of lines from the same commit), and picking a commit opens it in History. It is a button above the diff in Working copy (for the working-copy file, where lines you changed and did not commit say "not committed") and above the file diff in History (the file as it was at that commit); in the desktop app also **Actions › Annotate (Git Blame)…** (`⌥⌘B`). Untracked files have no history to blame. Very long files show their first 5000 lines.

### Switching branches

The branch button next to **History** shows the current branch. Click it or press `b` (or focus it and press `↓`) to open a list of local branches and remote branches that have no local branch yet; type to filter, then click a branch or press `Enter` to switch. A remote branch becomes a local branch that tracks it. The sidebar in History switches the same way.

The last row, **Create branch**, creates a branch from the current one and switches to it: type the new name in the search field and pick that row (with an empty search it asks for a name). The row is hidden while the text names an existing branch.

When files have uncommitted changes (untracked files included), Legit asks first:

- **Stash and switch** stashes everything as "Legit: before switching to …"; it stays in the Stash list until you apply or drop it.
- **Commit…** asks for a message, commits every change on the current branch, then switches.
- **Cancel** leaves everything as it is.

Switching is not available while a merge, rebase, cherry-pick or revert is in progress.

Select several commits with `⌘`/`Ctrl`+click, `Shift`+click or `Shift ↑`/`↓` (`Esc` clears); the actions menu then offers **Cherry pick N commits** (oldest first onto the current branch), **Reverse N commits** (newest first), **Rebase interactively with these N commits** (opens the rebase editor from the parent of the oldest one, with a bar that sets the selected commits to Squash, Fixup, Drop or Pick), **Create patch** (one file with a patch per commit, which `git am` applies) and **Copy N SHA-1s**. The order follows the history, not the order you clicked in. Merge commits are cherry-picked and reversed one at a time.

When a merge, rebase, cherry-pick or revert stops on conflicts, a banner lists the conflicted files with **Keep current / Keep incoming** (named for upstream and your commit during a rebase), and **Continue**, **Skip** and **Abort** (abort and skip ask first).

### Interactive rebase

**Rebase children of `<sha>` interactively…** in the actions menu opens an editor with every commit after that one on the current branch, oldest first:

- Choose **Pick, Reword, Edit, Squash, Fixup** or **Drop** per commit, and change the order by dragging a row, with its arrow buttons, or with `Alt ↑` / `Alt ↓`.
- Reword shows a message box; a squash chain shows one box for the combined message, prefilled like git does (fixup messages are left out).
- **Edit** stops the rebase at that commit. Change and stage files, then **Amend and continue**; or commit extra pieces from Working copy to split it, then **Continue**.
- Conflicts on the way use the same banner, and planned messages still apply after you continue.
- It needs a clean working copy, and refuses ranges that contain merge commits. Commits that are already on a remote are marked, with a reminder that the result needs **Force push (with lease)**. Escape or Cancel ask before discarding a changed plan.
- Commit message lines that start with `#` are removed, as git does by default.

### Worktrees

A worktree is a second folder with another branch of the same repository checked out, so you can work on two branches at once without stashing. Open the branch menu (`b`) and choose **New worktree…**, or pick **Worktree…** on a commit in History. Choose a new branch (from the current branch, or from that commit) or an existing branch that no worktree uses yet, and a folder inside the workspace; Legit suggests `<repository>-<branch>` next to the repository. The new worktree opens in a new tab.

Once a repository has a second worktree, a **Worktrees** view appears next to **History**. It lists every worktree with its folder, branch and number of uncommitted changes. **Open** opens one in a new tab; the **…** menu also opens it in a new window, locks it with an optional reason (git then keeps it when it cleans up, for example while it lives on a removable disk) or unlocks it, and removes it. Removing deletes the folder but keeps the branch and its commits; a worktree with uncommitted changes asks you to type its folder name first. The main worktree and the one open in the current tab cannot be removed. When a worktree folder was deleted by hand, **Clean up N missing…** makes git forget it.

Switching to a branch that is checked out in another worktree offers to open that worktree instead. A worktree outside the workspace (made with `git worktree add` in a terminal) opens too, as long as a repository in the workspace lists it; its tab shows the folder name.

### AI model per commit

History marks commits made or edited with an AI assistant with a small **AI** label (its tooltip names the model); the commit details show the model and where it came from. Legit looks in this order:

1. **git notes** in `refs/notes/ai`, written by the optional hook below.
2. **The commit itself**: `Co-Authored-By` trailers of Claude Code (`noreply@anthropic.com`, with the model when the name carries it), GitHub Copilot, Cursor and Devin; `AI-Model:` / `Assisted-by:` trailers; "Generated with Claude Code"; aider's `(aider)` author.
3. **Claude Code's session logs**, only after you turn on **Settings › AI models › Use the logs** (off by default). Legit reads `~/.claude/projects` (or `$CLAUDE_CONFIG_DIR/projects`) on this computer and keeps only times, model names, the paths of edited files and the time span and printed hash of each `git commit` the agent ran, in `.legit/agent-index.json` in its data folder (deleted when you turn the setting off). Prompts, code and commands are not kept or shown. A commit made inside the agent's `git commit` call in this repository, or whose hash that call printed, is an exact match. A commit you made yourself is marked **estimated** (dashed label) when Claude Code edited some of its files after the previous commit, with how many. The first read of large logs takes a while and runs in the background; later reads only take what was added.

Claude Code deletes old logs, so to keep the model for good, right-click a repository on the Repositories screen and choose **Record AI models…**. Legit adds a `post-commit` hook that, when the commit comes from Claude Code (`CLAUDECODE=1`), reads the model from the end of that session's log and writes `AI-Agent` and `AI-Model` to `refs/notes/ai`. It never replaces a hook you already have or a shared hooks folder (`core.hooksPath`, husky); it shows the line to add instead. Notes stay local unless you push them (`git push origin refs/notes/ai`), and they are not carried over to rebased commits unless `notes.rewriteRef` includes `refs/notes/ai`. The hook calls Legit's Node and script by their full path; if Legit moves, turn recording off and on again.

## Fetch, pull and push

The buttons above every repository run in the background with progress and **Cancel**, one job at a time.

- **Fetch** runs `git fetch --all --prune`.
- **Pull** only fast-forwards. When the branches have diverged, choose **Pull with merge** or **Pull with rebase**.
- **Push** pushes the current branch to its upstream, or to `origin` with `--set-upstream` the first time. The menu next to it adds **Push with all tags** and **Force push (with lease)**, which uses `--force-with-lease`, needs you to type the branch name, and is never available for `main` or `master`.
- With more than one remote, the same menu lists **Push to <remote>** for each of them (the upstream's remote is marked). Pushing to another remote leaves the branch's upstream as it is; a branch without an upstream gets that remote as its upstream. Only configured remote names are accepted.
- Private remotes over HTTPS use your credential manager, exactly as in a terminal. A clone from the host of a connected hosted account signs in with that account; a fetch, pull or push that fails to log in offers **Retry with your account** (see **Signing in with a connected account**). Inside Docker there is none, so use SSH there.

## Settings

The gear button next to Help opens Settings; in the desktop app also **Legit › Settings…** (`⌘,`) on macOS and **File › Settings…** (`Ctrl+,`) on Windows and Linux, and **SSH Keys…** right below it, which opens the SSH keys section. It holds the theme (System, Light, Dark), the workspace folder with **Change** (unless it is fixed by the environment or the command line), the keyboard shortcuts, and **About**: the Legit, Node.js and git versions and the folder where Legit keeps its settings. It also holds the **default commit template**, the AI model settings, and the keyboard shortcuts. `Esc` or the close button returns to where you were; the address `?settings` opens it directly. The footer always shows the Legit version.

### SSH keys

The **SSH keys** section of Settings (also **Legit › SSH Keys…**, and a button in Doctor when no SSH key is found) helps you get a key onto GitLab, GitHub or another host. It lists the public keys in `~/.ssh` with their type and fingerprint; **Copy public key** puts one on the clipboard (**Show** displays the text to select by hand), and the host buttons open the page where a new key is pasted: gitlab.com, github.com, and the host of each connected GitLab account. Legit uploads nothing. **Create a new key…** runs `ssh-keygen` for you: Ed25519 (default) or RSA 4096, a file name like `id_ed25519_work` (it suggests a free one), a comment, and an optional passphrase (asked through the same private socket as above, so it is never in a command line, environment variable or log; Legit checks that the key really is encrypted and removes it otherwise).

- Only `*.pub` files are ever read, and no API returns private key content. An existing private or public file is never replaced, and Legit refuses to create a key when `~/.ssh` already holds 50 public keys. The private key is written by `ssh-keygen` with mode 0600; `~/.ssh` is created with 0700 when missing.
- Available only when Legit runs on your own computer (the desktop app, or the server started on this machine); never in Docker. Passphrases are not available on Windows yet (see **Windows** under **Signing in with a connected account**); create a protected key with `ssh-keygen` in a terminal there.

#### Trust a host

Legit runs ssh in batch mode, so it cannot ask whether to trust a new host. **Trust a host** does that step: pick gitlab.com, github.com or the host of a connected GitLab account, or type any host and an optional port, and press **Scan host**. Legit then connects to the host with `ssh-keyscan` (only when you press the button) and shows its key types and SHA256 fingerprints. Compare them with the fingerprints the host publishes (GitLab: its documented SSH host key fingerprints; GitHub: its SSH key fingerprints page), then press **Trust this host**. Only the keys shown are appended to `~/.ssh/known_hosts` (created with mode 0600, `~/.ssh` with 0700). The file is only appended to: existing lines are never edited or replaced. If a different key is already recorded for the host, Legit refuses and says the host may have been reinstalled or the connection intercepted. For github.com the fingerprints are also compared with what `api.github.com` publishes over https: a mismatch refuses, and if that API cannot be reached you compare by hand. GitLab is always compared by hand.

If you approve without comparing, a forged host key could be recorded; that is the one risk this step leaves. Legit never uses `StrictHostKeyChecking=no` or `accept-new` and never edits `~/.ssh/config`.

#### Add to ssh-agent

Each key in the list shows **Loaded in ssh-agent**, or an **Add to ssh-agent…** button with a passphrase field for a key that has one. The passphrase goes through the same private socket as when a key is created, never through a command line, environment variable or log, and a wrong passphrase loads nothing. Legit never starts an agent: one must be running and reachable through `SSH_AUTH_SOCK`, such as the macOS login agent, which the desktop app shares with Terminal. A loaded key stays until you log out, restart or run `ssh-add -D`.

On macOS an optional checkbox, **Remember the passphrase in the macOS keychain** (off by default), adds `--apple-use-keychain`; this has not been verified end to end. To have ssh load keys from the keychain on its own, you can add these lines to `~/.ssh/config` yourself (Legit never writes them):

```
Host *
  AddKeysToAgent yes
  UseKeychain yes
```

Host trust and Add to ssh-agent work on macOS and Linux first; ssh-agent and `known_hosts` handling on Windows has not been verified and is not enabled yet (the Windows SSH agent is the OpenSSH named pipe, which needs no `SSH_AUTH_SOCK`, and its service is stopped by default).

### Repository settings

The gear next to the branch button opens the settings of one repository, with two tabs:

- **Commit template**: None, Default (the template from Settings) or Custom (text for this repository only). The text fills the commit message box when it is empty, and again after each commit; Legit does not commit a message that is only the template. Lines are committed as written, including lines that start with `#`. The mode is saved in the repository's git config as `legit.commitTemplateMode`, and a custom text in `.git/legit/commit-template.txt`; `commit.template` is left alone, so a terminal's git is not changed.
- **Remotes**: every remote with its address, and **Add**, **Edit** (change the address) and **Remove** (asks first). Addresses must be `https://…` or `git@host:owner/repo.git`, never with a login or token in them; a login already in an address is hidden. **Edit config file…** opens `.git/config` in the system editor when Legit runs on your computer.

## Desktop menu bar

The desktop app has a menu bar whose items do what the buttons and keys in the page do. The menu reaches the page with a `legit:menu` event that carries one of a fixed list of action names (listed in `src/lib/menu.js` and `src-tauri/src/menu.rs`, which a test keeps identical). The page reaches the menu with one command, `menu_state`, to say which items apply (a repository is open, a file is selected, a merge is in progress, …) and which repositories are recent; items that do not apply are greyed out. In a browser the same things stay on the buttons and keys.

- **File**: **New…** (`⌘N`) opens the picker on the clone form, **Open…** (`⌘O`) opens the picker, **Close Tab** (`⌘W`) closes the active tab. Settings… and SSH Keys… are in the app menu on macOS and in File elsewhere. **Open Recent** lists the recent repositories of the window in front (with **Clear Menu**).

- **View**: **Toggle Tab Bar**, **Appearance** (System, Light, Dark), **Toggle Sidebar** (`⇧⌘K`, the branches, remotes and tags column in History), **Working Copy** / **History** / **Worktrees** (`⌘1` / `⌘2` / `⌘3`; Worktrees only exists with a second worktree), **Toggle Branch Labels** and **Toggle Tag Labels** on the commit graph, and full screen. The tab bar, sidebar and label choices are remembered in the browser storage of the app.
- **Repository**: **Repository Settings…** (`⇧⌘,`), **Refresh** (`⌘R`), **Commit…** (`⇧⌘C`, focuses the message box), **Stash Changes…** (`⇧⌘S`), **Push** (`⇧⌘P`), **Pull** (`⇧⌘L`), **Fetch** (`⇧⌘F`), **Checkout…** (`⌥⌘U`, the branch list), **Branch…** (`⇧⌘B`), **Merge…** (`⇧⌘M`, asks which branch), **Tag…** (`⇧⌘T`, the current commit), **Archive…**, **Interactive Rebase…** (switches to History and tells you where to start), **Add Remote…**, **Add Submodule…**, **Add/Link Subtree…**, **Git LFS…**, **View Remote** (`⇧⌘W`), **Git Flow…** and **Create Pull Request…** (`⌥⌘P`).
- **Actions** (for the selected or picked files, and the selected commit): **Show in Finder / Explorer / File Manager**, **Open in Terminal** (`⌥⌘T`), **Create Patch…** (the selected commit), **Apply Patch…**, **Annotate (Git Blame)…** (`⌥⌘B`), **Add to Index** and **Unstage from Index** (`⇧⌘=` / `⇧⌘-`), **Stop Tracking…** (`git rm --cached`; the file stays on disk), **Ignore…** (adds an exact `/path` rule to `.gitignore`; refused for tracked files), **Reset to Commit…** (`⌥⌘R`, the History reset dialog), **Continue**, **Abort** (ask first) and **Resolve Conflicts** (Keep Current / Keep Incoming Version). Opening a file in its default program, Quick Look, external diff, custom actions and file history are not included.
- **Window**: Minimize, Zoom (and on macOS the system's Move & Resize, Fill, Center, tiling, Bring All to Front and the window list), **Show Repository Browser** (`⌘0`, the Repositories page), **Show Previous Tab** / **Show Next Tab** (`⌃⇧⇥` / `⌃⇥`, wrapping around), and **Move Tab to New Window**. **Show Remote Hosted Repositories** (`⇧⌘H`) opens the picker on its Remote view. **Help** has **Keyboard Shortcuts**.

## Doctor

```bash
npm run doctor                          # this computer and every repository in the workspace
npm run doctor -- --repo team/app       # one repository
npm run doctor -- --deep                # also runs git fsck (slow on large repositories)
npm run doctor -- --remote <url>        # tests access to a remote (contacts that server)
```

It checks Node and git versions, your commit identity, the workspace folder, HTTPS credentials, SSH keys or agent, the build, the port, and per repository: dubious ownership, a stale `index.lock`, a merge, rebase, cherry-pick, revert or bisect in progress, detached HEAD and conflicts. Each problem comes with the command that fixes it. The exit code is 1 when something fails.

The same checks are behind the stethoscope button in the UI.

## Run with Docker

```bash
cat > .env <<'EOF'
LEGIT_ROOT=/absolute/path/to/your/workspace
EOF
docker compose up --build -d
docker compose logs legit                 # shows the link with the token
docker compose exec legit node scripts/doctor.js
docker compose down
```

- The port is published on `127.0.0.1` only (`LEGIT_PORT` changes it, default 4317).
- The workspace is mounted at `/workspace`; `~/.gitconfig` is mounted read-only so commits use your identity. Compose refuses to start if either is missing, instead of creating them as empty folders.
- The container runs as the non-root `node` user (uid 1000) with a read-only root filesystem and all capabilities dropped. On Linux, the workspace must be writable by uid 1000.
- **SSH clones in Docker**: add `COMPOSE_FILE=compose.yaml:compose.ssh.yaml` to `.env` (Windows: `;` instead of `:`). The container then uses your ssh-agent through its socket; private keys never enter the container, and `~/.ssh/known_hosts` is mounted read-only so host keys stay checked. Load your key with `ssh-add` first. On Linux, also set `LEGIT_SSH_AGENT=$SSH_AUTH_SOCK`. Docker Desktop's agent socket is owned by root, so this file adds group 0 to the container user; that is an accepted trade-off given the read-only filesystem and dropped capabilities.
- **Private HTTPS clones do not work in Docker** (there is no credential manager in the container). Use SSH there, or run Legit natively.

## Configuration

Set these in `.env` (setup writes `LEGIT_ROOT`) or in the environment. Each `LEGIT_*` setting also accepts its name from before the rename (`LAZYGIT_UI_ROOT`, `LAZYGIT_UI_TOKEN`, …); the new name wins when both are set, and choosing a workspace in the UI replaces an old `LAZYGIT_UI_ROOT` line in `.env` with `LEGIT_ROOT`.

| Variable | Default | Purpose |
|---|---|---|
| `LEGIT_ROOT` | none (chosen in the UI) | Workspace folder; repositories are listed and cloned here. Written by the UI; set in the environment to fix it |
| `PORT` | `4317` | Listen port |
| `HOST` | `127.0.0.1` | Listen address |
| `ALLOWED_HOSTS` | `127.0.0.1:PORT,localhost:PORT` | `Host` header allowlist (DNS-rebinding guard) |
| `LEGIT_TOKEN` | random per start | Fixed token, at least 16 characters |
| `LEGIT_CLONE_PROTOCOLS` | `https,ssh` | Protocols allowed for clone, fetch, pull and push; `http` can be added for a server without TLS (credentials then travel unencrypted) |
| `LEGIT_CLONE_TIMEOUT_MIN` | `30` | Time limit in minutes for clone, fetch, pull and push |
| `LEGIT_DATA_DIR` | the project folder | Folder for `.env` and the session file (the desktop app points it at the app data folder) |
| `LEGIT_EXIT_WITH_STDIN` | off | `1` makes the server stop when its stdin closes (used by the desktop app) |

## Keys

Anywhere: `?` help, `t` theme, `r` refresh, `o` open a repository in a new tab, `Shift 1`–`Shift 9` go to a tab. Repositories: `j`/`k` move, `Enter` open, `Shift Enter` open in a new window, `Shift F10` actions, `c` clone form. Inside a repository: `w`/`h` working copy or history (Worktrees has no key; it appears next to History once there is a second worktree), `1`–`3` focus a panel, `b` branch menu, `space` stage/unstage, `a` stage all, `d` discard or drop (asks first), `n` new stash, `g` pop stash, `c` write a message, `Ctrl/⌘ Enter` commit. History: `j`/`k` move, `.` or `Shift F10` actions, `Enter` changed files, `b` branch menu.

## Security model

The server can run git in your repositories, so treat it like a terminal.

- Binds to loopback by default; Docker publishes to `127.0.0.1` only.
- Every `/api` call needs the per-start token (constant-time compare), an allowed `Host`, an allowed or absent `Origin`, and `Content-Type: application/json` on writes.
- Repositories are resolved with `realpath` and must be top-level repositories inside the workspace; `..`, absolute paths and symlinks that leave the workspace are refused. The one exception is a linked worktree outside the workspace: it opens by its absolute path only when the repository its `.git` file names is inside the workspace and that repository's `git worktree list` names the folder, checked before git runs there. New worktrees are created inside the workspace only; removing one asks for confirmation on the server, and removing one with uncommitted changes also needs its folder name.
- The folder picker lists folder names only (no files, no hidden folders) and creates folders only with plain names. The workspace and new folders must be writable by you and are refused at the top of a disk, in your home folder itself and in operating system folders; these checks run on real paths, so a symlink cannot lead into a refused place. Legit runs as you, so it can never write where your account cannot. The clone destination picker (`GET /api/workspace/dirs`, `POST /api/workspace/mkdir`, local and token protected) works the same way inside the workspace only: it resolves every path with `realpath`, refuses `..`, absolute paths outside the workspace and links that lead out, and creates one plain-named folder at a time; `/api/clone` is unchanged. The workspace cannot be changed while a clone, fetch, pull or push runs, and never when it was fixed by the environment or the command line.
- Git runs through `execFile`/`spawn` without a shell. Paths, hashes, stash refs and branch names are validated; paths follow `--` and are matched literally (`GIT_LITERAL_PATHSPECS`).
- Clone, fetch, pull and push accept only the configured protocols (`GIT_ALLOW_PROTOCOL`), so `file://`, `ext::` and `fd::` transports are blocked even when a repository's own config names them; clone URLs starting with `-` or containing credentials are refused; SSH runs with `BatchMode=yes` so it never waits for a prompt. One network job runs at a time, with a time limit; cancelling stops git and its transport helpers. A repository window can only see whether the running job is its own (never the path of another one) and can only cancel its own job.
- A new window gets the session token in its link, like the link `npm start` prints, because browsers do not copy session storage to a window opened without an opener; the page removes it from the address bar on load, and `Referrer-Policy: no-referrer` keeps it out of outgoing requests.
- Credentials inside remote URLs (`https://user:token@…`) are masked in every error message, job status and log line.
- Commit hashes, branch, tag and remote names are checked with `git rev-parse` and `git check-ref-format`; refspecs are built on the server. Hunk actions carry a hunk id and are refused if the file changed since it was shown.
- Destructive actions (`discard`, discard hunk, `stash drop`, reset, abort and skip) require `confirm: true` server-side as well as a dialog in the UI; a hard reset and a force push also need the branch name. Force push uses `--force-with-lease` and is refused for `main` and `master`.
- Switching branches checks the working copy on the server, in the same locked step as the switch: uncommitted changes are never carried to another branch unless the request says to stash or commit them first.
- Interactive rebase builds the todo on the server from the commits in the range: only `pick`, `reword`, `edit`, `squash`, `fixup` and `drop`, each commit exactly once, so `exec` and the other sequencer commands cannot be injected. Git's editors point at `scripts/rebase-editor.js`, which reads the plan from a file in the repository's git dir (removed when the rebase ends); messages never appear on a command line.
- Hosted accounts: the access token is kept in the system keychain (the `keyring` crate, MIT or Apache-2.0, maintained by the Open Source Cooperative, whose store crates are used directly by the platform code) and travels only page → app command (`hosted_connect`, `hosted_disconnect`; no command returns a token) → keychain and the server's standard input. The server accepts account lines only when started by the desktop app, checks that the account id matches the address, accepts a GitLab address only as a bare https origin, never follows a redirect, and returns plain data about repositories with addresses that pass the clone check; errors name the host and never the token or the host's answer. Connecting is refused outright when the keychain is unavailable.
- SSH host trust: a scan runs `ssh-keyscan` only on your action (10 s timeout, one at a time) and only when Legit runs on your own computer. The result is kept in memory, can be used once, expires after 5 minutes, and at most 5 are kept. Trusting writes exactly the scanned keys that were shown, never data from the page, append-only to `~/.ssh/known_hosts`; a different key already recorded for the host is refused, and for github.com a mismatch with the fingerprints `api.github.com` publishes is refused. Host names and ports are validated and no shell is used.
- Add to ssh-agent: the key name must come from the listing of `~/.ssh`, never a path from the page. `ssh-add` gets its passphrase through the askpass broker, which answers exactly one time and only to the exact prompt for that key file; a missing or unreachable agent is an error (Legit never starts one).
- Clone, fetch, pull and push with a connected account: the token is given to git only through `GIT_ASKPASS` and a helper that holds no secret. It asks the server over a Unix socket in a 0700 temporary folder with a single-use 128-bit code (compared in constant time, bound to the list of hosts and ports the job may sign in to, which is one host for a clone, the matching remotes for a fetch, pull or push, and the hosts of the address, remotes or submodules for a submodule or subtree job; valid until the job ends or 35 minutes pass); the server parses git's question strictly, answers at most twice per kind of question per git process that will ask on that host (every process asks for a login of its own, so a host is not limited to a flat two), and answers nothing else, logging refusals without the token or the code. A submodule update also lets a host sign in that was unknown at the start (a nested submodule) when a connected account belongs to it, with a larger fixed limit; the token still only goes to the host its account belongs to. Anything other than a clone only gets the token when you press the retry button. The code is visible to other processes of the same user in the git process's environment; they could already read the keychain, so this is an accepted risk. A credential helper of your own that already has a login for that host is not consulted during such a job. The same broker carries the SSH key passphrase for `ssh-keygen`. On Windows the broker is off unless `LEGIT_WINDOWS_ASKPASS=1`: it would listen on a named pipe, which any local user can see and which has no equivalent of the 0700 folder, so only the single-use code in the job's environment (bound to the job's hosts, expiring) protects it; `npm run verify:windows` checks the pieces on a Windows computer, and it stays off until that has passed.
- Open-in buttons: the server starts a program only for a request from the token holder, only when it is bound to loopback (never in Docker), and only from a fixed list per operating system (`open`, `explorer.exe`, `xdg-open`, a few terminal programs), without a shell. The page opened is built on the server from the repository's own remote (`http`/`https` only, credentials and port removed; the request names only which remote); the folder is the validated repository path, given as a separate argument or as the working folder.
- Stop Tracking and Ignore take validated repository-relative paths (matched literally), need `confirm: true` (untrack), refuse paths that are not tracked or, for Ignore, are tracked, and write only an exact, escaped `/path` line to `.gitignore`.
- Hooks in the repository (`pre-commit`, `pre-push`, `post-checkout`, `pre-rebase`, …) run as they would in a terminal. Legit writes one hook only when asked (**Record AI models…**): a `post-commit` hook marked as Legit's, never over an existing hook or into a `core.hooksPath` folder, and removes only its own.
- Reading Claude Code logs is off until turned on in Settings. The index keeps times, model names and file paths only; prompt text, code and commands are dropped while reading and never stored, logged or sent to the page.
- Responses carry a strict CSP, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; API responses are `no-store`.
- No rate limiter: the only client is the token holder on loopback. Not for exposure beyond localhost.
- Desktop app: the windows show the app's own server only. Navigation to anything other than `http://localhost:<its port>/` (or the built-in start page) is cancelled and `window.open` to anything else is refused. The pages may call only the commands named in `src-tauri/capabilities/app-pages.json` (today `menu_state`, which takes a typed record of booleans, a tab count and up to eight names and rejects anything else); core, window and plugin commands are granted to no page, and each command also checks that its caller is a page of the app's own server. The token is 24 random bytes from the operating system, new on every start.

## Not in this version

Rebasing merge commits (`--rebase-merges`), line-level staging, and deleting tags or remote branches. Use lazygit or git in a terminal for those.

## Develop

```bash
npm test          # vitest: parsers, graph layout, validation, security negatives, workspace, clone, doctor, history, commit actions, hunks, sync, interactive rebase
npm run build     # vite build to dist/
npm run serve     # start without rebuilding or opening a browser
```

Line endings are fixed by `.gitattributes`: `setup.sh` stays LF and `setup.cmd` stays CRLF on every clone.
