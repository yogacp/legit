#!/usr/bin/env bash
# Setup for macOS and Linux: checks git and Node.js, installs dependencies,
# writes .env, builds, runs the doctor and starts lazygit-ui.
set -euo pipefail
cd "$(dirname "$0")"

MIN_NODE=22

ask() {
  local reply
  read -r -p "$1 [y/N] " reply </dev/tty || return 1
  [[ "$reply" =~ ^[Yy]([Ee][Ss])?$ ]]
}

offer() {
  local what="$1" command="$2"
  echo "$what is missing. It can be installed with:"
  echo "    $command"
  if ask "Run this command now?"; then
    bash -c "$command"
  else
    echo "Install $what, then run ./setup.sh again."
    exit 1
  fi
}

os="$(uname -s)"

if ! command -v git >/dev/null 2>&1; then
  if [ "$os" = "Darwin" ]; then
    if command -v brew >/dev/null 2>&1; then offer "git" "brew install git"
    else echo "git is missing. Run: xcode-select --install"; exit 1; fi
  elif command -v apt-get >/dev/null 2>&1; then offer "git" "sudo apt-get update && sudo apt-get install -y git"
  elif command -v dnf >/dev/null 2>&1; then offer "git" "sudo dnf install -y git"
  elif command -v pacman >/dev/null 2>&1; then offer "git" "sudo pacman -S --needed git"
  else echo "git is missing. Install it with your package manager, then run ./setup.sh again."; exit 1; fi
fi

node_major() { node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }

if ! command -v node >/dev/null 2>&1 || [ "$(node_major)" -lt "$MIN_NODE" ]; then
  found="$(node -v 2>/dev/null || echo none)"
  if [ "$os" = "Darwin" ] && command -v brew >/dev/null 2>&1; then
    offer "Node.js $MIN_NODE or newer (found: $found)" "brew install node"
    hash -r
    if [ "$(node_major)" -lt "$MIN_NODE" ]; then
      echo "An older node is still first on PATH ($(command -v node)). Fix PATH, then run ./setup.sh again."
      exit 1
    fi
  else
    # Distribution packages often ship an older Node, so point to the official sources instead
    echo "Node.js $MIN_NODE or newer is required (found: $found)."
    echo "Install it from https://nodejs.org or with a version manager such as fnm or nvm, then run ./setup.sh again."
    exit 1
  fi
fi

echo "== Installing dependencies (npm ci)"
npm ci --no-audit --no-fund

npm run --silent setup -- "$@"
