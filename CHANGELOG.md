# Changelog

All notable changes to Legit. Versions follow [Semantic Versioning](https://semver.org).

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

[1.1.1]: https://git.eigerindo.co.id/yogacp/legit-app/-/releases/v1.1.1
[1.1.0]: https://git.eigerindo.co.id/yogacp/legit-app/-/releases/v1.1.0
[1.0.0]: https://git.eigerindo.co.id/yogacp/legit-app/-/releases/v1.0.0
