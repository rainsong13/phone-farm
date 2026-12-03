# Contributing to Phone Farm iOS

Thanks for considering a contribution. Phone Farm iOS is a fork of [Git-Agni/prod-FARM-IOS-Core](https://github.com/Git-Agni/prod-FARM-IOS-Core) (Apache-2.0). Keep the upstream attribution in `NOTICE` and `LICENSE` when you modify or redistribute.

## Before you start

- Read [SECURITY.md](SECURITY.md). Never attach production devices, Apple signing material, real UDIDs, device passcodes, TikTok accounts, or deployment credentials to an issue or pull request.
- Run `npm run check` before opening a pull request.

## Development setup

Requirements: Node.js 22+, PostgreSQL 14+, Xcode, and a physical iPhone. See [docs/getting-started.md](docs/getting-started.md).

## Making a change

1. Open an issue first for anything non-trivial.
2. Fork the repository and create a branch.
3. Make the change. Keep plugins decoupled from core routing/scheduler code — see [PLUGIN_DEVELOPMENT.md](PLUGIN_DEVELOPMENT.md).
4. Add or update tests under `test/`.
5. Run `npm run check` and fix failures.
6. Open a pull request with a clear description and screenshots where relevant.

## Task-versioning rule

Never change the meaning of a released `(pluginId, taskType, taskVersion)` tuple. Add a new version and keep the previous executor installed while old schedules still exist. See [PLUGIN_DEVELOPMENT.md](PLUGIN_DEVELOPMENT.md).

## Code of conduct

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
