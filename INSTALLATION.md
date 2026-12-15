# Installation

Legit runs in three ways. Pick one:

| Way | Who it is for | Needs |
|---|---|---|
| **Desktop app** from [Releases](https://github.com/yogacp/legit/releases) | Most people. No Node.js needed. | Git, and the system requirements below |
| **From source, in the browser** (`setup.sh` or `setup.cmd`) | Developers, or anyone who wants to read or change the code | Git, Node.js 22+ |
| **Docker**, opened at `http://localhost:4317` | Running it as a container | Docker, Git, `~/.gitconfig` |

> **Platform status.** Legit is built and tested on **macOS** (Apple silicon). **Windows** and **Linux** are not verified yet: the Windows code paths for signing in with an account are off by default, and the Docker and Linux container runs have not been checked in this release. If you find a bug on either, please open an issue (see [Reporting a problem](#reporting-a-problem)).

## Hardware and disk

Measured on the maintainer's Mac (Apple silicon, macOS 26) unless marked as an estimate.

| | Minimum | Recommended | Notes |
|---|---|---|---|
| **RAM, browser server** | 512 MB free | 4 GB total | **Measured:** the Legit server uses about 59 MB when idle. Git commands and large repositories add to this while they run. The recommendation is an estimate for the whole system. |
| **RAM, desktop app** | 4 GB total | 8 GB total | **Measured** on the maintainer's Mac (one session): about 50–75 MB when idle, counting all Legit processes including the WebKit helpers. About 210 MB during heavy use (several repositories, a clone, history), and it drops back to about 75 MB after idle. Windows and Linux are not measured. The recommendation is an estimate. |
| **RAM, building the desktop app** | 8 GB total | 16 GB total | Estimate. The Rust compile is the heavy step. Not measured. |
| **Disk, running from a release** | 300 MB | 1 GB | **Measured:** the universal macOS app takes about 300 MB on disk; the Apple silicon DMG is 47 MB. |
| **Disk, from source (browser)** | 1 GB free | 2 GB free | **Measured:** `node_modules` is about 122 MB and the Node.js runtime cache is about 396 MB after a desktop build. Without the desktop build the cache is not needed. |
| **Disk, building the desktop app** | 5 GB free | 10 GB free | **Measured:** `src-tauri/target` is about 1.1 GB after one build. The toolchains (Xcode, Rust, Visual Studio, WebKitGTK) are extra and were not measured. |
| **Disk, Docker** | 2 GB free | 4 GB free | Estimate. The image and build cache were not measured. |

The workspace folder is separate: Legit reads your repositories where they are and needs no extra disk for them.

## What you need before you start

| | macOS | Windows 10/11 | Linux (Debian, Ubuntu, Fedora, Arch) |
|---|---|---|---|
| **Git** | Xcode Command Line Tools (`xcode-select --install`) or Homebrew (`brew install git`) | [Git for Windows](https://git-scm.com/download/win) | Your package manager |
| **Node.js 22+** (source only) | [nodejs.org](https://nodejs.org) or Homebrew | [nodejs.org](https://nodejs.org) | Your package manager, or nodejs.org |
| **Rust 1.88+** (desktop build only) | [rustup](https://rustup.rs) | [rustup](https://rustup.rs) | [rustup](https://rustup.rs) |
| **Tauri prerequisites** (desktop build only) | Xcode Command Line Tools | Microsoft C++ Build Tools and WebView2 | `libwebkit2gtk-4.1-dev`, `build-essential`, `libssl-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev` (Debian/Ubuntu) |
| **Docker** (Docker route only) | Docker Desktop | Docker Desktop | Docker Engine with the Compose plugin |

Details for Tauri: [v2.tauri.app/start/prerequisites](https://v2.tauri.app/start/prerequisites/).

## 1. Desktop app

1. Open [Releases](https://github.com/yogacp/legit/releases) and download the file for your system.
2. **macOS (Apple silicon and Intel):** open `Legit_<version>_universal.dmg` and drag Legit to Applications. The app is not notarized yet, so macOS blocks the first start. On macOS 15 or later: try to open Legit once, then go to **System Settings › Privacy & Security** and choose **Open Anyway**. On macOS 14 or earlier: right-click Legit, choose **Open**, then **Open** again.
3. **Windows:** run the `.exe` or `.msi`. The installer is not signed. If SmartScreen appears, choose **More info › Run anyway**. *Not verified on Windows yet.*
4. **Linux:** make the `.AppImage` executable, or install the `.deb`. It needs WebKitGTK 4.1, which current Ubuntu, Debian and Fedora install with the desktop. *Not verified on Linux yet.*

Git must be installed. Your workspace choice is saved per user in the app data folder: `~/Library/Application Support/io.github.yogacp.legit` (macOS), `%APPDATA%\io.github.yogacp.legit` (Windows), `~/.local/share/io.github.yogacp.legit` (Linux).

## 2. From source, in the browser

Clone the repository, then run the setup for your system. The setup checks git and Node.js 22+ (and offers to install what is missing, asking first), installs the dependencies, builds, runs the doctor, and opens Legit in your browser, where you choose your workspace folder.

```bash
git clone https://github.com/yogacp/legit.git
cd legit
./setup.sh          # macOS, Linux
```

```bat
git clone https://github.com/yogacp/legit.git
cd legit
setup.cmd           # Windows (Command Prompt, or double-click it)
```

Next time, run `npm start`. It prints a link like `http://localhost:4317/?t=<token>` and opens it. The token is the session credential and is removed from the address bar after load.

### Building the desktop app from source

Requires Node.js 22+, Rust 1.88+, and the Tauri prerequisites from the table above.

```bash
npm ci
npm run desktop:dev           # run the desktop app from source
npm run desktop:build         # this computer's architecture: .dmg, .msi, .exe, .AppImage or .deb
npm run desktop:build:macos   # macOS universal app (needs both Rust targets: aarch64-apple-darwin and x86_64-apple-darwin)
```

Each system's installers are built on that system. Outputs go to `src-tauri/target/release/bundle/` (or `src-tauri/target/universal-apple-darwin/release/bundle/` for the universal macOS build).

## 3. Docker, in the browser

Docker runs the Legit server in a container and publishes it on `127.0.0.1` only, so it is reachable from your own computer and nothing else.

1. Make sure `~/.gitconfig` exists. Compose refuses to start without it, so that commits use your identity.
2. Create a `.env` file next to `compose.yaml` and set the workspace folder as an absolute path:

   ```bash
   echo "LEGIT_ROOT=/absolute/path/to/your/workspace" > .env
   ```

   On Windows, use a path such as `C:\Users\you\work`.
3. Start it:

   ```bash
   docker compose up --build -d
   docker compose logs legit     # shows the link with the token
   ```

4. Open the link. Stop it with `docker compose down`.

Limits in Docker: private HTTPS clones do not work (there is no credential manager in the container). For SSH clones, see the Docker section of the [reference](docs/REFERENCE.md#run-with-docker). Opening the repository in your Finder or terminal is not available there.

## Check your installation

```bash
npm run doctor                          # this computer and every repository in the workspace
npm run doctor -- --repo team/app       # one repository
```

The doctor checks the Node and git versions, your commit identity, the workspace folder, HTTPS credentials, SSH keys, the build, the port, and each repository. Each problem comes with the command that fixes it. In Docker: `docker compose exec legit node scripts/doctor.js`.

## Troubleshooting

- **"port 4317 is already in use"**: stop the other program (`lsof -i :4317` finds it), or set `PORT` in `.env`.
- **Node.js is too old**: run `node -v`. Legit needs 22 or newer.
- **Docker says `LEGIT_ROOT` is missing**: create `.env` as in step 2 above.
- **Docker cannot write to the workspace (Linux)**: the container user is uid 1000, so the workspace must be writable by that user.

## Reporting a problem

Found a bug, especially on Windows or Linux? Open an issue at [github.com/yogacp/legit/issues](https://github.com/yogacp/legit/issues). For a change you want to make, fork the repository and open a pull request. Security problems must not go into a public issue: report them privately through the **Security** tab of the repository.
