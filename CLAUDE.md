# dev-config

A change here reaches a repo only when that repo's pin moves.

- A change to a composite action ships as two tagged commits, because a commit cannot name its own SHA: (1) the commit that changes the actions, `version` bumped and tagged; (2) the commit that repoints `check.yml` at (1), `version` bumped again and tagged. Consumers pin the actions at (1) and the workflow calls at (2), and each tag sits on exactly the commit its pins name.
- After tagging, bump `gokayo43/project-template`'s pins: `setup/ci.single.yml` and `setup/ci.monorepo.yml` to (2), `.github/workflows/template.yml` and `DEV_CONFIG` in `setup/dependencies.ts` to (1).
- Vitest is a dependency here against the house pick (`stack-allowlist` in `ci.yml`): `test-kinds-vitest.ts` is a reporter for the repositories that run Vitest, and its suite runs the real one.
