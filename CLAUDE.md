# dev-config

The fleet's gate repo: the shared configs every Bun repo inherits, the CI gates their `check.yml` call runs, and the exports and commands they install as a package. A change here reaches a repo only when that repo's pin moves.

This file holds only what reading the repo cannot tell you. How something works belongs in the code, and a rule a check can hold belongs in the check.

## Safety

- The suites drop databases on `TEST_DATABASE_URL` and `TEST_MYSQL_URL` and flush `TEST_REDIS_URL`: point them only at throwaway containers (README, "Gating this repo"), never at a server something else uses.

## Outside this repo

- A change to a composite action ships as two tagged commits, because a commit cannot name its own SHA: (1) the commit that changes the actions, `version` bumped and tagged; (2) the commit that repoints `check.yml` at (1), `version` bumped again and tagged. Consumers pin the actions at (1) and the workflow calls at (2), and each tag sits on exactly the commit its pins name.
- After tagging, bump `gokayo43/project-template`'s pins: `setup/ci.single.yml` and `setup/ci.monorepo.yml` to (2), `.github/workflows/template.yml` and `DEV_CONFIG` in `setup/dependencies.ts` to (1).

## Rules no check enforces

- Gate code under `.github/actions/` imports no package but `node:*` and `bun`, since an action runs from a checkout with no install. A binary it needs is pinned by checksum through `_lib/pinned-tool.sh`.
- A new gate is `<name>.ts`, which answers `Problem[]` or a `Verdict`, plus a `<name>.main.ts` that hands its body to `entry()`, because no test can drive an entry point. Its fixture suite, its `docs/gates/` page and its wiring in `check.yml` land in the same change, and its diagnostic names what to do, not what went wrong.
- A new shell action keeps its body in a script beside `action.yml`, not inline, so the suite can run it and the shell-scripts gate can read it.
- A module one action reads stays in that action's directory, and moves to `_lib/` only once a second action reads it.

## Traps

- Run a suite as `bun run test [path]`. A bare `bun test`, and a `bun test` a case spawns without its own limit, runs every case on Bun's 5-second default, because Bun ignores a `timeout` in `bunfig.toml`.
- In every suite, `Bun.spawn` and `Bun.spawnSync` default to `process.env` as it stands, `NODE_ENV` included, not Bun's launch-time block: the preload `tests/git-free-environment.ts` replaces them to keep a leaked `GIT_DIR` out of fixtures.
- `@sinclair/typebox` is a devDependency nothing imports. It is elysia's peer, and the `t` the response-schema suite builds schemas with is typebox.
