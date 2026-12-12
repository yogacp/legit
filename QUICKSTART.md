# Quick start

Run Legit from source in your browser. You need **Node.js 22+** and **git**. For the desktop app or Docker, see [INSTALLATION.md](INSTALLATION.md).

## 1. Run the setup

Clone the repository, then run the setup for your system. It checks git and Node.js, installs the dependencies, builds, runs the doctor and opens Legit in your browser.

```bash
git clone https://github.com/yogacp/legit.git
cd legit
./setup.sh          # macOS, Linux
setup.cmd           # Windows (Command Prompt, or double-click)
```

The setup asks before it installs anything missing.

## 2. Choose your workspace

In the browser, pick the folder that holds your repositories. Legit lists every repository inside it, up to two folders deep.

## 3. Open it again later

```bash
npm start
```

It prints a link like `http://localhost:4317/?t=<token>` and opens it. The token is your session. If Legit is already running, `npm start` prints the same link again.

## Setup options

| Option | What it does |
|---|---|
| `--root <folder>` | Sets the workspace folder before the browser opens |
| `--no-start` | Stops after the doctor, without starting Legit |
| `--yes` | Accepts the defaults without asking |

## Something wrong?

```bash
npm run doctor
```

The doctor checks your setup and tells you the command that fixes each problem.
