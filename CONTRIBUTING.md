# Contributing to Legit

Thanks for helping. Legit is a local git client with a Svelte interface, a dependency-free Node server and a Tauri desktop shell. A change is usually one of: the interface in `src/`, the server in `server/`, the desktop shell in `src-tauri/`, or the docs.

## Before you start

- Open an issue to describe the change, unless it is a small fix or a typo.
- Read [QUICKSTART.md](QUICKSTART.md) to run Legit, and [docs/REFERENCE.md](docs/REFERENCE.md) for what each part does.
- Security problems go through the private report, not an issue. See [SECURITY.md](SECURITY.md).

## Setup

You need Node.js 22 or newer. For the desktop shell you also need Rust 1.88 or newer and the Tauri prerequisites (see [INSTALLATION.md](INSTALLATION.md)).

```sh
npm ci
npm test                 # the test suite (vitest); it runs without a browser or Tauri
npm run build            # builds the interface into dist/
npm run doctor           # checks this computer and your repositories
cd src-tauri && cargo check && cargo test    # when you change the desktop shell
```

Line endings are fixed by `.gitattributes`: keep `setup.sh` as LF and `setup.cmd` as CRLF.

## Making a change

1. Branch from `main`. Do not commit directly to `main`.
2. Keep one logical change per commit, with a subject in the form `type(scope): summary`, for example `fix(server): ...` or `docs(readme): ...`.
3. Add or update tests for the change, and run `npm test` and `npm run build`.
4. If you changed `src-tauri/`, run `cargo check` and `cargo test` there.
5. Open a pull request into `main`, and say what you checked and how. Name anything you could not run.

## Rules for the code

- Run external programs with argument arrays, never with a shell string. Pass paths and hosts as arguments.
- Fail closed: if a security check errors, deny the action. Do not swallow errors silently.
- Do not add a dependency without saying why in the pull request.
- Do not commit credentials, tokens, `.env` files, personal paths or company names.
- Windows and Linux are not verified yet. Changes there are welcome; say in the pull request what you ran on which system.

## Docs and screenshots

Update [docs/REFERENCE.md](docs/REFERENCE.md) when behaviour changes, and [CHANGELOG.md](CHANGELOG.md) under `[Unreleased]` for anything a user would notice.

## Code of conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
