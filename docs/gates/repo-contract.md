# The repo contract

Every gate in this repo rests on a string somewhere: a `packageManager` field,
an `extends` path, a `[test]` block, a hook definition. Each of those can be
deleted, renamed or never written, and when one is, the gate it feeds does not
fail — it stops existing. `repo-contract` reads them and says so.

| Fact                                                                                                                                                                     | Why it is load-bearing                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packageManager` reads `bun@<version>`, one exact version, and 1.4.4 or later where `typecheck` runs `bun check --no-script`                                             | `setup-bun` takes the runner's Bun from it, so CI and the dev machine cannot drift, and no Bun before 1.4.4 has the flag                                        |
| each `oven/bun` image in a Dockerfile, a compose file or a workflow carries the version `packageManager` names                                                           | nothing in Docker reads `packageManager`, so a tag left behind deploys a Bun the checks never ran on                                                            |
| No `package-lock.json` / `pnpm-lock.yaml` / `yarn.lock`                                                                                                                  | a second lockfile installs a second dependency tree                                                                                                             |
| Every spec outside `peerDependencies` resolves to one thing                                                                                                              | a lockfile refresh must not be able to change what is installed                                                                                                 |
| Every `peerDependencies` range refuses some version                                                                                                                      | a range that accepts everything says what declaring no peer says, and `bun add` writes one                                                                      |
| `bun run typecheck` reaches `bun-tools check` or `bun check --no-script`, directly or through package scripts                                                            | it is check.yml's typecheck lane; a bare `bun check` runs the repo's own `check` script, which runs `typecheck`                                                 |
| `bun run lint` reaches `bun-tools lint`, directly or through package scripts                                                                                             | it is check.yml's lint lane, and the one linter version the shared bases are kept against                                                                       |
| no manifest lists `oxlint`, `oxlint-tsgolint` or `oxfmt`, and no pre-commit command in `lefthook.yml` calls one                                                          | `bun-tools` replaces them, and a second copy at another version answers differently from the gate; `bunx` fetches the newest one for a hook that still names it |
| no `bunfig.toml` has a `[lint]` table, in the root or in a workspace                                                                                                     | Bun reads it beside `.oxlintrc.json` and it wins, so a rule switched off there is one no check here reads                                                       |
| `tsconfig.json` extends this repo, `.oxlintrc.json` extends this repo, the knip config imports `knip.base.ts`                                                            | a repo that stopped inheriting stops inheriting silently                                                                                                        |
| `bunfig.toml` declares a window of 3 days or more, exact exclusions, `exact`, and a coverage floor a run can fail                                                        | the supply-chain window and the coverage floor are per-repo copies with no `extends` to hold them                                                               |
| `bunfig.toml` preloads [`to-match-object`](../exports/to-match-object.md), in the root and in each package whose tests run on Bun                                        | without it `toMatchObject` passes two different dates, and no lint rule sees which fields hold one                                                              |
| every rule, category and option `.oxlintrc.json` switches off carries a reason above it                                                                                  | a switch-off nobody wrote a reason for reads the same as one added to get a run green                                                                           |
| every check of `tsconfig.base.json` a tracked `tsconfig*.json` sets back carries a reason above it                                                                       | a check set back with no reason reads the same as one set back to get a build green                                                                             |
| `.oxlintrc.json` `extends` the shared bases and nothing else, each once, and no oxlint config sits below the root                                                        | a second config is read after the root's and wins over it, in a file this gate never opens                                                                      |
| `.oxlintrc.json` extends `design-system.base.json`, when any manifest depends on `tailwindcss`                                                                           | without it a page using a raw colour, an arbitrary value or a restyled shared component passes lint                                                             |
| `lefthook.yml` runs `staged-secrets` pre-commit, that line alone and under no condition, runs nothing pre-push, and nothing merges into it                               | a committed key is burned, the chain runs once on the state that lands, at landing or in CI, and the gate reads only that file                                  |
| `.env` untracked and ignored, `.env.example` tracked, neither `.env.example` nor `.env.enc` caught by a pattern                                                          | a blanket `.env.*` rule silently deletes the two files that have to ship                                                                                        |
| `CONTEXT.md` (or `CONTEXT-MAP.md`), `CLAUDE.md`                                                                                                                          | the docs spine                                                                                                                                                  |
| `db:migrate` exists, when `database` is anything but `none`                                                                                                              | whichever gate replays this repo's migrations replays them through it                                                                                           |
| a job `uses:` this repo's `check.yml` at a 40-hex SHA                                                                                                                    | a tag is a name someone else can repoint                                                                                                                        |
| `ci.yml` has a top-level `concurrency` block with `cancel-in-progress: true` and a `group` naming `github.ref` and `github.event_name` inside `${{ }}`, `ci-call` or not | a run a newer push replaced holds a runner until it finishes, and the event keeps a push and a nightly from cancelling each other                               |
| `lifecycle` reads `"dev"` or `"live"`, and never moves back down                                                                                                         | it is what every rule under "Going live" below reconfigures off                                                                                                 |

## What decides which rules run

The gate reads one lint config, and one bunfig for everything but the test
preload and the ban on lint settings, so the contract's job is to make those two files the whole answer. Each
rule below closes a way the answer could live somewhere the gate never opens.

**The coverage floor is graded by what bun does with it, not by whether it is
there.** It has to be a number above 0, or a table whose every key is one of the
three floors bun reads — `lines`, `functions`, `statements` — each above 0. Bun
enforces none of the other ways of writing one: a floor at or below zero, an
empty table, and a key it does not recognise are all ignored in silence (probed,
bun 1.4.0). An unrecognised key is refused rather than skipped for the same
reason `0` is: it is a floor its author believes is being applied.

Two keys are graded and the rest of `[test]` is the repo's own: the threshold
above, and `coverage`, which must be **absent**. Either spelling of it is
refused, because each moves the decision of where the floor is applied out of
CI and into the repo — `true` collects on every run its author makes, so a
scoped `bun test <file>` exits 1 with nothing failing; `false` wins over the
`--coverage` CI passes (probed, bun 1.4.0 and 1.3.11), leaving a declared
threshold applied to nothing at all. The second is the one worth refusing
loudly: that repo passes this gate, reports a floor, and is graded by nothing.
[test-suite](test-suite.md) has the argument and the flag that applies the floor
instead.

**A Bun image names the version `packageManager` names, whole.** Under
`bun@1.5.0`, the images `oven/bun:1.5.0`, `oven/bun:1.5.0-alpine` and
`oven/bun:1.5.0@sha256:…` pass. `latest`, `1.5`, no tag and a digest with no
version before it are refused, because none of them says which Bun it is. So an
image [the workflow lint](../../README.md#gating-this-repo) wants pinned by
digest carries both. Three kinds of file are read, and a repo with none of them
passes:

- **Dockerfiles**: each `FROM`, `COPY --from` and `RUN --mount=…,from=`.
  `Dockerfile`, `Containerfile`, `Dockerfile.web`, `Dockerfile-web` and
  `web.Dockerfile` are read at any depth and in any case, and so is a file of any
  name that a compose file's `dockerfile:` names.
- **Compose files**: each service's `image:`, and the arguments its `build:`
  passes. They are `compose` and `docker-compose`, `.yml` or `.yaml`, with
  overrides such as `compose.prod.yml`, at any depth.
- **Workflows and composite actions** under `.github`: a job's container and
  services, a `docker://` image, and an `oven/bun:1.4.4` written out in a
  `docker` command of a `run:`.

A version held in a variable is resolved from the default the repo writes: an
`ARG` above the first `FROM`, the only place Docker lets a `FROM` read one from,
or `${BUN_VERSION:-1.5.0}` where the image is named. A compose `build:` that
passes the argument has its own Dockerfile read again with the passed value, and
an `ARG` with no default is graded there alone.

**What this cannot catch.** A version that is not written where this gate looks
is skipped, since refusing it would stop a repo that is right: a workflow's
`${{ }}`, a variable with no default, a default inside a default, `${V:+…}`, and
a `run:` that takes the version from a variable or a command. These go unread: a
Dockerfile of another name that no compose file names, a compose file of another
name, a `dockerfile_inline`, every build argument passed outside a compose file,
a build in a script, and a compose override that passes an argument without
repeating the `context` or `dockerfile` of the file it overrides. Of an
instruction with two heredocs, the second body is read as instructions. A value
from the environment or an `.env` of the machine that builds wins over the
default. A digest wins over the tag before it, and only the registry knows which
Bun it holds. A job that gives `setup-bun` a `bun-version` of its own runs its
checks on that one. The Bun a developer runs is not compared either.

Renovate moves the field and the tags together in its weekly non-major PR. A
major of Bun arrives as two PRs, one for `packageManager` and one for the image,
and each is refused here until one branch carries both.

**The pin is `exact`, and `saveExact` is not a spelling of it.** Bun reads the
first and ignores the second — probed as a matched pair on both ends of the
range this fleet runs, with `HOME` neutralised so no user bunfig decides it:
`bun add lodash` writes `4.18.1` under `exact = true` on 1.3.11 and 1.4.0, and
`^4.18.1` under `saveExact = true` on both, which is exactly what declaring
neither does. A gate asking for the second was asking for a line that pins
nothing, and that is worse than asking for nothing — the repo carries the field,
passes this contract, and its next `bun add` writes a range straight past the
release-age window beside it.

**The window is a floor, and every exclusion names a package.**
`minimumReleaseAge` has to hold a release for at least 3 days (259200 seconds),
the fleet's window, and a repo that holds releases longer passes. Each
`minimumReleaseAgeExcludes` entry has to be a whole package name, because that
is the only form bun matches: under `"@types/*"`, `"@types/"` and `"@types"`
alike, `@types/bun` stays held (probed, bun 1.4.0). A pattern there is an
exemption its author believes in and bun never applies, so the urgent patch it
was written for still fails to install. A value that is not a list is left to
bun, which refuses it at every install.

**The test preload is read where bun reads it.** Bun takes `[test] preload` from
the `bunfig.toml` of the directory it runs in, and from no other (probed, bun
1.4.4). So the line is asked of each package on Bun's runner, and of the root
whenever any package is, since a run from the root may sit behind a wrapper
script no manifest shows. Where the root never runs `bun test`, the line there
costs nothing.

A package is on Bun's runner when a test file of its own imports `bun:test`, or
when it has a test file and its `test` script runs `bun test`. A test file has
one of the names bun looks for: `.test`, `_test`, `.spec` or `_spec` before the
extension. Its imports are read as [the timing test's are](#going-live), so a
commented-out one does not count. A file that will not parse counts as importing
nothing, because bun stops on it too. The one suite this does not see is one
whose every test file takes the runner from a helper, or from bun's globals, in
a package whose `test` script is not `bun test`.

The line is met by the export's installed file or by its name, and by nothing
else: a preload file that imports it is not followed. The diagnostic gives the
whole `preload` line to write, with the entries the repo already has.

`coveragePathIgnorePatterns` is deliberately not graded, though it can excuse a
file from the floor as surely as a low threshold can. Each entry is a line in
the repo's own bunfig with its reason beside it, which is where review already
reads it — the same bargain a lint directive gets. A gate deciding which files
may be excused would be deciding it once, centrally, for repos whose reasons it
cannot see.

**The hedge that leaves:** a repo exempt from `ci-call` does not call
`check.yml`, so nothing applies its floor unless its own workflow passes
`--coverage` by hand — and this gate cannot see that it did. This repo is the
case, and its `ci.yml` passes the flag; `dev-config#58` is where the wider
question of what else that hand-rolled step drops is answered.

**A switch-off carries a reason, and the reason is owed per switch-off.** What
is graded is every entry under `rules`, under any `overrides[].rules`, under
`categories`, and under `options` — a category switched off takes every rule in
it, and `options.typeAware: false` takes every type-aware rule the base sets at
`error`, with no flag in `bun run lint` to put them back. Tightening a rule or
reconfiguring it argues its case in what the rule now demands; switching one off
argues nothing.

A comment above a line says nothing about which of that line's entries it
excuses, so a switch-off sharing its line with another entry a reason could be
about is refused outright rather than guessed at: one switch-off per line, its
reason above. A lone switch-off written inline is unambiguous and passes — what
is counted is a second thing a reason could be for, not a second token. And the
reason has to say something: `//` and `/**/` are comments that argue exactly
what no comment would, and are refused at the same bar `allowlistFrom` holds a
waiver to.

**The reason covers the run of switch-offs under it, not just the first.** One
argument routinely retires several rules at once: in `oxlint.base.json` one
paragraph is the reason for switching off both
`react/jsx-no-constructed-context-values` and
`react/no-object-type-as-default-prop`, and demanding a comment per line would
be demanding the same paragraph twice, which is how a rule teaches people to
write a token instead of an argument. So the group is the contiguous run of
**switch-offs** under the comment, written one per line.

What continues that run is a switch-off and never merely an entry, which is the
whole tightness of it: a rule left ON is a different subject, so the comment
above _that_ is about the rule staying on and cannot be spent further down. In
`oxlint.base.json`, `no-console` and `no-empty` stay at `error` between
`no-await-in-loop`'s reason and the switch-off of `eslint/no-underscore-dangle`:
were the second's own reason deleted, a walk counting entries would hand it the
first's in silence. A blank line closes the run as well, and so does any line
carrying nothing at all: the `"rules": {` a block opens with, or a multi-line
entry's continuation. A comment above the block's own opening line is therefore
about the block, and cannot be spent on a switch-off inside it.

**Off is three spellings, not one.** A rule's setting is oxlint's
`AllowWarnDeny`, whose schema documents `"allow"` as the synonym of `"off"` and
`0` as the number that means it — any of the three also legal as the head of an
array carrying the rule's options. The config's strings are decoded before they
are compared, so `"\u006ff\u0066"` is the same switch-off as `"off"`: oxlint
decodes before it reads a setting, and a gate comparing raw bytes disagrees with
the linter about the file in front of both of them.

**One config, not a chain of them.** `extends` names the shared bases and
nothing else — `oxlint.base.json`, and `design-system.base.json` beside it in a
Tailwind repo — each once, and no `.oxlintrc.*` or `oxlint.config.*` may sit
below the repository root. Both are ways a rule ends up switched off in a file
this gate never opens: a second `extends` target of the repo's own is read after
the base and wins over it, and so is a copy of a base at another path, and oxlint
resolves the config nearest the file it is linting, so a config in a
subdirectory REPLACES the root's rules for that whole subtree rather than adding
to them — an empty one turns the base off wherever it sits. Neither is followed,
because a per-directory difference already has a home the gate can read:
`overrides` in the root config. A base is the file at the path the package
installs it to, written as README writes it —
`./node_modules/@gokayo43/dev-config/oxlint.base.json` — and a path that merely
ends the same way is a copy laid out to look like it. The `config-lineage`
exemption waives _where_ a config inherits from and never how many places it
inherits from, so under it a base is recognised by its file name instead. One
reading of the `extends` list answers every question asked of it here: whether
it inherits the shared base, whether it names anything else, and whether a
Tailwind repo reads the design-system base.

**A Tailwind repo reads the design-system base.** A repo whose tree has
`tailwindcss` in any manifest, under any dependency field, has to name
`./node_modules/@gokayo43/dev-config/design-system.base.json` in its root
`.oxlintrc.json`; the diagnostic names the manifests that declare Tailwind and
what to add. That package is the one every such repo declares whichever plugin
wires Tailwind into its build — `@tailwindcss/vite` among them — and a name
rather than a prefix, since `tailwind-merge` is a class-joining helper a repo
can carry with no Tailwind build at all. A shared component library that states
Tailwind as a peer owes the base too: its components are written in the classes
the base's rules read, and README's override switches off only `no-restyle`,
`no-arbitrary-values` and `require-static-classes` inside a repo's own
components directory. No exemption waives the fact: `config-lineage` changes
where the base may be read from, by its file name as for the shared base, and
never whether a Tailwind repo reads it. A repo with no `tailwindcss` anywhere
owes nothing here. What the base enforces, and what a repo declares beside it,
is [README's "Design system"](../../README.md#design-system).

`ignorePatterns` is deliberately not graded, and the honest reason is not that it
is a different kind of setting — it silences every rule for the paths it names,
exactly as a switch-off does. It is left out because it is legible in the diff
the way a lint directive is: a path appearing in that list is a line a reviewer
reads as the waiver it is, whereas the settings above hide the same effect
behind a word (`"allow"`, `0`, `false`) or behind a second file. If that stops
being true — a glob broad enough that nobody reads it as a waiver — it belongs
under the same rule as the rest.

The comment is read out of the file's text, because the parse the rest of this
gate runs on is exactly what drops it. Off-ness is decided once, in a single
walk of that text: the walk carries the path it is inside, which is what tells a
`rules` block from a `globals` block, where `"off"` is a legitimate value of a
different vocabulary. `oxlint.base.json` follows the same convention for its own
switch-offs, and is held to this rule by a test that strips one of its reasons
and requires exactly that finding back.

**A tsconfig that sets a check back owes the same reason.** Every
`tsconfig*.json` the gate lists, at the root or below it, tracked or untracked
where git would keep it, is read on its own text, and a `compilerOptions` member
that sets back a check the shared base states needs a comment directly above it,
read exactly as a lint switch-off's is: one per line, the reason covering the
run of them under it, an empty comment no reason, and a blank line or any other
entry ending the run. One implementation reads the reason for both files. A
check set back is a boolean the base states, written with the other value, such
as `strict: false`, `allowUnreachableCode: true` or `verbatimModuleSyntax:
false`. It is also a check the base states written `null`, which un-states it
and hands it back to TypeScript's default, whatever that default is; and a
member of TypeScript's `strict` family written `false`, since the base turns
those on by stating `strict` alone (a family member written `null` is left to
`strict`, and owes nothing). A tsconfig that will not parse is named, as every
config the contract reads is, and the other checks still report.

The checks are read from `tsconfig.base.json` as shipped at the ref the action
runs from, so a flag added to the base or dropped from it changes the rule with
no list here to edit. Every boolean the base states is a check except five that
choose resolution or emit rather than what the checker refuses:
`allowImportingTsExtensions`, `esModuleInterop`, `resolveJsonModule`, `noEmit`
and `skipLibCheck`. A boolean added to the base later is a check until someone
names it there, which is the safe direction. A flag the base does not state owes
nothing, and nor does a flag written at the base's own value. The base is read
at the action's ref while the repo extends the package's: a repo moves both pins
in one pull request, and between two releases the bases differ only by what a
release changed. `config-lineage` does not waive it, since that exemption waives
where a config inherits from and never what it sets back.

**What this cannot catch.** No `extends` chain is followed, which leaves two
ways to set a check back without writing a weakening the gate can see. An
`extends` array whose entry after the base relaxes it is applied over the base,
since TypeScript reads later entries over earlier ones. And a nested tsconfig
that never extends the base drops every check without writing a `false`. Closing
either is a lineage rule for every tsconfig in a tree, which nobody has ruled
on.

The knip case is the one that reads as arbitrary and is not: knip resolves
`knip.json` before `knip.ts`, and a JSON config cannot import anything. A repo
that answers "why isn't the shared base applying?" by adding a `knip.json`
produces a config that works and inherits nothing, so the JSON forms are refused
outright rather than merely unrecommended.

The pin check is an allowlist rather than a list of the ways a spec can float.
`^1.2.3` is the obvious one; `18`, `next`, `1.x`, `*` and `latest` float exactly
as much, and the set of spellings is open-ended. So a spec passes only by
proving it resolves to one thing: an exact semver, or a protocol that is exact
by construction — `workspace:`, `file:`, `link:`, `catalog:`, an `npm:` alias
whose own spec is exact, or a git dependency **whose ref is a commit**. A tag
can be repointed and `#main` moves by design, so `github:owner/repo#v1.2.3` is
refused exactly as `github:owner/repo` with no ref is — only a 40-character
commit names one tree for good.

`peerDependencies` is graded by the inverse rule, because it is the one field
where a range is the point: it states what a consumer may bring rather than what
this repo installs. The polarity inverts with it — a denylist here, where the pin
check is an allowlist, and the argument above read backwards.

It is not a list of spellings, though, because that set does not close. `*` and
`x` are two of them; so are `>=0`, `>=v0` — a leading `v` is legal range grammar
— `>0.0.0-0`, and every `||` union built out of any of those, since an `||`
takes whatever any one of its operands takes. So the question goes to Bun's own
semver, the engine that reads the range at install time, probed with two
versions no constraining range holds both of: `0.0.0` and `999999.0.0`. `^0` and
`0.x` hold the first and not the second; `>=19` holds the second and not the
first. Each of them constrains, and each passes.

An operand naming no version at all is refused beside those, and says why separately
— it is a dist tag, npm repoints those, and what it points at today is not in
this manifest. A protocol (`workspace:`, `github:owner/repo`) names a source
rather than a range and passes, since floating is the point of declaring one as
a peer — when it is the whole spec. A source is one place and cannot be one
alternative among versions, so `workspace:* || latest` is a union like any
other, graded operand by operand.

The empty range is the one nobody chooses, so it carries a diagnostic of its
own: `bun add <pkg>` for a package the manifest already lists as an **optional**
peer blanks that range and adds no devDependency (bun 1.3.11).

**What this cannot catch.** For a peer _without_ `peerDependenciesMeta.optional`,
the same `bun add` rewrites the range to the exact version it installed — `>=3`
becomes `3.0.1` — and adds no devDependency either. An exact peer range is
legitimate when someone means it, so one manifest cannot tell that rewrite from
a deliberate pin, and there is nothing here to check it against. What catches it
is review, or not running `bun add` for a package the manifest already declares.

Nor most dist tags. What is refused is an operand naming no version at all,
which catches the two people type — `latest` and `next`. A tag carrying a digit
reads as a range and passes: `next-13`, `beta2`. Nothing cheap tells them apart,
and `v2` is genuinely both — a tag someone publishes and the range for 2.x. The
semver above cannot settle it either, in the one direction that would matter: it
reads a string it cannot parse as matching everything, so
`Bun.semver.satisfies("99.0.0", "latest")` is `true` and a tag is
indistinguishable there from a range that takes anything. That is why the tag
check runs first, and why it reads every `||` operand: `latest` on its own would
at least be refused, with the wrong diagnostic, but `latest || 1` answers false
to both probes — so without the operand check it passes in silence, a range npm
cannot resolve with nothing said about it. A tag carrying a digit still draws
nothing.

Nor a range that is absurd rather than open. The probe is two versions, not a
proof, so something admitting everything under a ceiling nobody will reach —
`>=0.0.0 <999998` — passes it. Writing a semver solver of this repo's own is the
only thing that would close that, and no manifest has ever contained one.

# Going live

Nothing can derive whether a repo is carrying real people. A repo with a
hostname, a compose file and a backup script looks exactly like one three days
from its first deploy, and the difference is the whole difference — so the repo
declares it, in one field of its root `package.json`:

```json
{ "lifecycle": "dev" }
```

`project-template` scaffolds `"dev"`. Moving it to `"live"` is the owner's own
commit, made when the repo starts serving users, and it is the only thing that
has to be remembered: everything below is derived from that word rather than
turned on one gate at a time, because a checklist is something you can do half
of.

A field that is absent, or reads anything but those two words, is its own
problem and the only one reported — a repo that has not said which it is gets
graded against neither set of rules, because choosing for it is exactly what the
field exists to prevent.

| What `"live"` requires                                                    | When                                                         | Why it cannot wait                                                                                                                                              |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a Sentry SDK among what the workspace ships                               | always                                                       | a failure only the user sees is one nobody fixes                                                                                                                |
| the `check.yml` call passes `database: postgres` or `database: external`  | the repo owns a database                                     | nothing replays the schema otherwise, and the gate below has no job to run in                                                                                   |
| the `check.yml` call passes `upgrade-gate: true`                          | the repo owns a database; under `external`, its db-gate step | from the first deploy the migration lineage is a one-way record — editing a migration that has already run is a silent no-op on every database that has seen it |
| `scripts/backup.sh` exists and is executable                              | the repo owns a database, and `data-jobs-external` is empty  | an undumped database is one nobody has                                                                                                                          |
| `scripts/restore-drill.sh` exists and is executable                       | the repo owns a database, and `data-jobs-external` is empty  | a backup nobody has restored is a backup nobody has                                                                                                             |
| a timer/service pair that runs each of them                               | the repo owns a database, and `data-jobs-external` is empty  | a script nothing runs on a schedule is one that ran the day it was written (below)                                                                              |
| a test importing `@gokayo43/dev-config/request-timing/conformance`        | the repo owns a database and serves HTTP, unless waived      | an operation nobody times is one whose slow wait nobody can name (below)                                                                                        |
| a test importing `@gokayo43/dev-config/request-timing/conformance/effect` | as the row above, and a manifest ships `effect`              | an Effect that resumes a fiber in its waker's context counts waits in the wrong record, and no other gate sees it (below)                                       |
| `@playwright/test` among what the workspace declares                      | the repo ships a browser surface: `react-dom` or `astro`     | a page nobody opens in CI is one that breaks in front of a user                                                                                                 |
| a spec written with `@gokayo43/dev-config/invariant-sweep`                | the repo ships a browser surface: `react-dom` or `astro`     | a spec on Playwright's own `test` passes without noticing a console error, an uncaught error or a page scrolling sideways                                       |
| a `ci.yml` step that runs `playwright test`                               | the repo ships a browser surface: `react-dom` or `astro`     | a suite CI never runs is one that ran the day it was written                                                                                                    |

Only crash reporting is owed by every live repo. The rest is scoped to what the
repo is: the data rules are about a database, and half this fleet is a static
site with a hostname and no schema — demanding a backup script of one would
teach people to write a script that does nothing in order to get past a gate.
The three browser rules are the same shape from the other side, and an API owes
none of them. The request-timing test is owed where a database and HTTP meet: a
server answering requests out of a database is where an operation's time goes to
waits, and a static site or a worker with no route owes nothing here. The
upgrade gate is scoped the same way for a harder reason than symmetry: `check.yml` **refuses** `upgrade-gate: true` without
`database: postgres`, so asking for it there would be this contract demanding
the one configuration the shared workflow rejects. `external` is that same state
and the only other one: the gate that input names belongs to the Postgres job. A
repo that calls `check.yml` with `external` therefore runs `db-gate` in a job of
its own workflow, and that step carries `upgrade-gate: true`. Where the call goes
through a wrapper in another repository, the wrapper owes its consumers the gate.

**When the data jobs are somebody else's, `data-jobs-external` says whose.** The
rule above can be satisfied dishonestly, and that is what this waives. A repo
whose deployment already dumps its database on a schedule — a whole-box borg job
under root's crontab, with binlog shipping beside it, which is what the API on
this fleet's own box has — can only pass the rule as written by committing a
**second** backup of the same data on a **second** schedule, reviewed and enabled
separately. Two answers to "when is this dumped" is the failure this rule exists
to prevent, arrived at from the other side.

The reason **is** the waiver rather than a switch with a reason beside it: the
input's value is where the jobs run — the job, its schedule and the runbook — so
there is no spelling that claims the exemption without naming them, and an empty
or whitespace value is simply a repo that owns its own. That is why it is not a
`contract-exemptions` word: those are single words by design (`_lib/gate.ts`
says so where it splits them), and a waiver whose whole worth is the sentence
attached cannot be one. `test-network` is the same shape for the same reason.
The refusal for a missing script names the input, because a repo whose backups
genuinely run elsewhere would otherwise read the rule as one it must satisfy by
writing a script.

It has to still be waiving something, the way `lifecycle-retire` does: a repo
that names external jobs and commits one of the scripts anyway has exactly the
duplicate the waiver was granted to avoid, and is refused. It waives the two
data jobs and nothing else — the crash reporting a live repo owes is a product
decision per repo, not an infrastructure duplicate.

**`database` is three values, and only one of them means "no database gate
anywhere".** `postgres` is `check.yml`'s own job. `external` says a workflow
beside or around it runs the database gates in that job's place. A repo's own job is
one, and the other is what
`gokayo43/dev-config-db` — the MariaDB/MySQL extension — passes down when it
replaces the Postgres job with its own dialect's. `none` is a repo with no
schema. Under the boolean this replaces, a wrapper's live consumer was refused
for a job somebody had deliberately taken over: its schema _is_ replayed, by a
gate this workflow cannot see, and `contract-exemptions: ci-call` waives the
call-by-path fact and never this one. A value outside the three is refused
rather than read as `none`, in `check.yml` and in this action both: `none` is
what switches every database rule off, so a typo falling through to it would
shed them in silence.

**"Owns a database" is a fact of the tree, never a script name and never the
`database` input.** Four witnesses, any one of them enough: a script called
`db:migrate`, a script called `migrate`, a `drizzle.config.*` anywhere in the
workspace, or a `.sql` under a `drizzle/` or `migrations/` directory. The
diagnostic names the witness it found, so a repo that genuinely has no database
has something concrete to argue with.

A script name alone was the hole, and it was a wide one: `db:migrate` is what
this house asks for, `migrate` is what drizzle-kit's own template writes — and
what the live repo on this box with the most data actually runs. Under the old
rule that spelling answered "no" and the repo owed **nothing**: no backups, no
rehearsed restore, no upgrade gate, silently, because of a colon. The `database` input says which CI gates run, and it lives in
the very file these rules are about — so keying off it would let a live repo
shed its backup script, its rehearsed restore and its upgrade gate by deleting
one line of its own workflow. A repo that owns a database and passes
`database: none` is told so by name rather than quietly excused.

Any `@sentry/*` package satisfies the first, in any manifest in the workspace,
and only among what that manifest ships — `dependencies` and
`optionalDependencies`. Sentry ships one SDK per runtime (`@sentry/bun`,
`@sentry/astro`, `@sentry/tanstackstart-react`, `@sentry/react-native`) and the
fact asserted is that something in the repo reports its crashes, not which
package a given program reaches for; a list of the ones this house uses today
would fail the first repo on a runtime nobody had thought of. A devDependency
builds and tests the repo and reaches no deployment, and a peer range states
what a consumer may bring, so an SDK in either is a repo whose crashes nobody
hears.

**"Ships a browser surface" is two names, in any dependency field.** The names
are STACK's web picks: TanStack Start and Vite React both ship `react-dom`, and
a static site ships `astro`. An Expo app ships `react-native`, and an API or a
worker ships neither — exactly the set with no page for a browser to open. Names
rather than a prefix, unlike Sentry's, because `@sentry/astro` is a crash SDK
and not a page, and `react-native` is a runtime Playwright cannot drive.

Every field, and not the shipped two the crash SDK is read from. That question
is what a deployment _runs_, so a Sentry SDK in `devDependencies` is a repo
whose crashes nobody hears; this question is what a browser _opens_, and the
field says nothing about it — a static site generator builds every page from
`devDependencies`, and a bundled SPA emits the same artifact whichever field its
framework was declared in. The cost, named: an Expo app that lists `react-dom`
for its web target owes the suite from that line, which is right whenever that
target ships.

A repo that has one owes three separate things, because each is a different file
to fix. The runner has to be **declared** — `devDependencies` or `dependencies`,
in any manifest in the workspace. At least one `*.spec.ts` or `*.spec.tsx` has to
import `@gokayo43/dev-config/invariant-sweep`, read as the timing test below is
and so not in a comment, which is what makes every page its specs visit checked
for console errors, uncaught errors and sideways scroll; a spec on Playwright's
own `test` passes while noticing none of it, and the base config's
`no-restricted-imports` refuses that import for the same reason. And `ci.yml` has
to run the suite.

How many flows the suite has is deliberately not graded. E2E is few and
structural (testing.md), so a floor on flow count would be this gate asking for
the opposite of the rule it derives from.

**Running the suite is read out of the workflow's own steps, and this is the
one rule that reads them.** Everything else about `ci.yml` is read off the call
into `check.yml` or off the top-level `concurrency` block, because a repo can
write the words of a gate in a comment and only the call and the block are the
fact. There is no call to read here and no input that would
help: `check.yml`'s only app-booting job is the database job, which never runs
for the static sites this rule is mostly about, and a browser suite needs _this_
repo's app booted with _its_ browsers against _its_ fixtures. The run is a job
the repo owns, so the job is where the fact is.

Which is why the reading is careful. A `run:` block is read as a shell reads it
— as commands split at newlines, `;`, `|` and `&`, each with a head, `#` ending
its line — and the program counts only at a command's head, after any leading
`KEY=value`, with `bunx` and `bun x` as the one wrapper before it. A step counts
when a command runs `playwright test` (directly, wrapped, or out of
`node_modules/.bin`) or runs a package script that reaches it: `bun run
<script>` in the manifest the command was read from (the root's, for a step),
`--cwd <dir>` in that directory's, relative to the same place, `--filter` /
`-F` and `turbo run <task>` in whichever workspace declares it — each
value-taking flag consumed with its value in both spellings, since a value read
as a bare word IS the script name. Script chains are followed (`e2e` runs
`test:e2e:ci` runs the binary) and a script that calls itself terminates rather
than recursing.

None of that is pedantry: the ordinary Playwright job installs a browser and
prints advice about the binary. `playwright install --with-deps chromium`, `echo
"run playwright test to reproduce"` and a `#` line all carry the words and run
no suite, and a script whose _name_ carries the word runs whatever its command
says.

**The lint and typecheck lanes are read the same way, from check.yml's own
commands.** check.yml lints with `bun run lint`, so the rule asks the reading
above whether that command reaches `bun-tools lint`, and type-checks with `bun
run typecheck`, which has to reach `bun-tools check` or `bun check --no-script`.
The file behind the command passes too, as in `./dist/bun-tools.js lint`, which
is how this repo runs its own. A script runs in its own package's directory, so
under `turbo run typecheck` a `bun run` inside a workspace's script names that
workspace's script, not the root's. Two more facts decide its verdicts. A
required flag may sit anywhere after the argument, so `bun check -p .
--no-script` passes. And a bare `bun check` is read as what Bun does with it, a
run of the repo's own `check` script, which in this fleet runs `typecheck`
again: it reaches the type checker only if that script does. A repo with a type
generator runs it inside `typecheck`, ahead of the checker, as in `next typegen
&& bun-tools check`. That script passes, since the reading splits it into
commands and the second has `bun-tools check` at its head.

**"Serves HTTP" is three names, among what a manifest ships.** They are the
frameworks [request timing](../exports/request-timing.md) has an entry connector
for: `elysia`, `next` and `@tanstack/react-start`, in `dependencies` or
`optionalDependencies` of any manifest in the workspace, the fields the crash
SDK is read from. A library that takes one as a peer, or tests against one as a
devDependency, serves nothing, and this repo is that case: its connector suites
hold `elysia`, `next` and `@tanstack/react-start` as devDependencies.

**The test is an import Bun's parser reads.** A live repo that owns a database
and serves HTTP has at least one `*.test.ts` or `*.test.tsx` importing
`@gokayo43/dev-config/request-timing/conformance`, which is where an app runs
`requestTimingConforms` against its booted server. The file is read with
`Bun.Transpiler`'s `scanImports`, so the specifier in a comment, a string or a
template is no import, and nor is an `import type`, which is erased and runs
nothing. Never its `scan`, which evaluates the Bun macros a file imports and
would run code from the tree under review inside the gate, where it could
forge every verdict this contract reports. A `*.spec.ts` does not count, since
that is the Playwright lane and the kit is a `bun test` import. A test file
that will not parse is named in the problem, because what it imports is then
unknown. What the scan cannot see is which of the kit's exports a test imports
and whether it calls it: a test importing only `requestTimingRoutesConform`, the
route-tree check, an import whose binding is never used, or a `test.skip`
around the call all pass, and review is what catches them. The same holds for
the Effect check below: the scan sees its import, not its call.

**A repo that runs Effect also runs the kit's Effect check.** Where any
manifest of the workspace names `effect` in `dependencies` or
`optionalDependencies`, the fields "serves HTTP" is read from, the same scan
asks for a test importing `@gokayo43/dev-config/request-timing/conformance/effect`,
which is where an app runs `requestTimingEffectConforms` with its own `effect`.
An `effect` that is a devDependency alone, or that reaches the app only through
another package, does not count. The check is owed because request timing
carries the operation in `AsyncLocalStorage` alone, which is right inside an
Effect program only on effect 4.0.1 or later on a host whose
`process.getBuiltinModule` finds `node:async_hooks`; elsewhere Effect resumes a
woken fiber in the context of the fiber that woke it, the record counts the
wait in the wrong operation, and every other gate stays green. A missing check
is its own problem, beside the kit's where both are missing; it offers the
waiver below only where the kit's test is missing too, since beside that test
the waiver is refused.

**When request timing does not time the operations, `operations-timed-otherwise`
says why.** Two reasons are honest, and the value names which: the operations
are timed some other way, and it says how; or the repo serves nothing a
connector covers, such as a Next app whose work is all pages, server components
and server actions ([request timing's Next.js section](../exports/request-timing.md#nextjs-route-handlers)
lists what its connector leaves alone), and it says what it serves. It is
`data-jobs-external`'s shape: the reason is the waiver, an empty or whitespace
value is a repo that owes the test, and it is refused once it waives nothing. That is a repo that does not owe the rule, `dev` or with no
database or no HTTP, and a repo that has a test importing the kit or its Effect
check beside it, whose two answers to how its operations are timed are one too
many; the problem names that test. It waives the conformance test and the
Effect check with it, and nothing else. A repo that has not declared its `lifecycle`
is graded against neither set of rules, so the input is not graded there either.

### A scheduled job is three files

Canon says a backup is taken and a restore is rehearsed _periodically_. A script
is only the program; what makes either of them periodic is a systemd timer on
the box, and a timer that exists only on the box is a schedule no diff has ever
been reviewed against and no rebuild reproduces. So a live repo tracks a
`.timer` and the `.service` it activates under `scripts/`, per job.

**The names are the repo's.** systemd's unit namespace is the whole box, so
every stack deployed beside another prefixes — `/opt/billing/scripts/` holds
`billing-backup.timer`, not `backup.timer` — and a gate demanding a fixed
filename would be one no repo on this box could satisfy while remaining
installable. What the gate looks for is a **pair**: any `scripts/*.service`
whose `ExecStart` runs `scripts/<job>.sh`, with a `scripts/*.timer` of the same
stem beside it. More than one pair may run one script — a nightly and a weekly,
say — and the job is scheduled if any of them schedules it.

Three facts are then read out of that pair, which are exactly the three that
decide whether the job ever runs:

- the `.timer` sets `OnCalendar=` or `OnUnitActiveSec=` under `[Timer]`. Not
  `OnBootSec`: a unit that runs once per boot is a startup task, and a box that
  stays up for a month runs it once — which is the state a backup and a
  rehearsed restore both exist to rule out.
- the `.timer` sets `WantedBy=` under `[Install]`. `systemctl enable` refuses a
  unit with no install section, so a timer without one is a schedule nobody can
  turn on. The section is read rather than the file: the same line under
  `[Timer]` is silently nothing, which is the unit that looks enabled in a diff
  and fails on the box.
- the `.service` **runs** the script it is the pair for. The first
  whitespace-separated word of `ExecStart=` is the program and the rest are
  arguments, so `env WRAPPED=backup.sh /usr/bin/true` names the script and never
  executes it, and `/bin/sh -c '…/backup.sh'` runs a shell — which is what then
  decides the exit status systemd reads, so a failing drill comes back green.
  `pre-backup.sh` is a different program whose name ends the same way. A
  substring test calls every one of those a match. systemd's `-@+!:` prefixes
  are stripped first, since they say how to run the command rather than what it
  is, and an empty `ExecStart=` is the list reset — a unit that sets one after
  its command runs nothing at all.

  The **path** matters as well as the name: `/usr/local/bin/backup.sh` is not
  this repo's script. What is checked is the trailing segments, `scripts/<job>.sh`,
  because that is the most a checkout can honestly assert — the unit on the box
  says `/opt/billing/scripts/backup.sh` and the gate is looking at
  `/home/runner/work/billing/billing`, so "is this path inside the repo" has no
  answer here. What it cannot catch on its own is another stack's copy of the
  same relative path; see below.

A timer may point at a service of a different name with `[Timer] Unit=`, which
systemd honours and so does this — a gate matching only stems would call a
working schedule missing.

**Drop-in directories are refused rather than read.** A `*.timer.d/` beside a
unit is merged over it by systemd and ignored here, so a schedule living in one
is a schedule no diff of the unit file shows.

**The two jobs have to agree about where the repo lives.** A unit copied from
the stack next door keeps its neighbour's path, and that is the one wrong
location a checkout _can_ catch: `backup` pointing at `/opt/billing/scripts/`
and `restore-drill` at `/opt/other/scripts/` means one of them is scheduling
somebody else's data. Nothing else here can see it, since a checkout has no idea
what directory it will be deployed into.

Both jobs, not just the drill. "The drill has a timer and the backup does not"
is the same hole from the other side.

**What the repo cannot say is whether the timer is enabled.** `systemctl enable
--now <repo>-restore-drill.timer` happens on the box, and no checkout can read
it — so that is the owner's step. What the gate closes is the state where nobody
ever wrote the schedule down.

What the gate also cannot say is anything about what the script _does_. It reads
that a `.service` execs `scripts/restore-drill.sh` and that a `.timer` activates
that service; whether the drill restores into a throwaway and never into the
live database is the script's own business, in the repo that owns it. That
belongs to the scaffold rather than to this gate:
[project-template#30](https://github.com/gokayo43/project-template/issues/30)
carries what the template owes here — the `restore-drill` unit pair (it ships
only `backup`'s today), and the drill dropping its throwaway when it passes.

## It only moves up

`dev` is where every repo starts and says nothing about anyone, so anything is
reachable from it. `live` says people are on the other end, and that does not
stop being true because a line was tidied out of a manifest — so the tree in
front of the gate is not the only witness. The field is read at the **base ref**
as well, and the two are compared:

| Base ref | This tree | Verdict                                    |
| -------- | --------- | ------------------------------------------ |
| `dev`    | `live`    | the commit the field exists for            |
| `live`   | `live`    | every other commit a live repo makes       |
| `live`   | `dev`     | refused — name `lifecycle-retire` if meant |
| `live`   | absent    | refused — the same edit, less visible      |

Writing `dev` over `live`, or deleting the field, sheds backups, a rehearsed
restore, crash reporting, the swept browser suite, the request-timing tests and
the upgrade gate in one edit that reviews as a whitespace change. Deleting the manifest outright is
refused a line earlier, by the rule that a repo has a `package.json` at all.

The base ref is the merge base with the branch a pull request targets, or the
tip a push had before — the same resolution [the upgrade
gate](upgrade-path.md) uses, out of one module. It is read **relative to the
working directory**, so a monorepo's workspace is compared with its own earlier
manifest rather than with whatever the repository root happened to say. A
project the base ref did not carry has no earlier declaration to be held to, and
neither does a first commit: both pass.

Two things can stop the base ref being readable, and they are not the same
problem:

- **The base branch is not in the clone.** The run named a ref and the checkout
  does not carry it. That is a broken run, not a repo with nothing to be
  compared against, so it is **refused whoever is asking** — `dev` repos
  included. It is the same answer [the upgrade gate](upgrade-path.md) gives the
  identical condition.
- **The checkout has no history at all** — a shallow clone. Refused **while the
  repo is `live`**, which is the commit before the one that could violate the
  rule. A `dev` repo never needed history here and is not made to start failing
  on a depth it has always been gated on.

What that second rule does **not** do is make the check undefeatable, and it is
worth being plain about the residual. A repo whose CI is a call into `check.yml`
cannot reach it: `check.yml` fetches the history, not the caller. A repo
holding the `ci-call` exemption owns its own workflow, and can put
`fetch-depth: 1` and the flip to `"dev"` in the same pull request — the shallow
checkout silences the comparison in the very commit that needs silencing. The
rule raises the cost of moving the field down from an invisible diff to a
visible change of the workflow's checkout depth. It does not make it impossible,
and nothing in this gate can: a repo that owns its own CI can always decline to
run the gate at all.

A directory that is not a repository never reaches any of this. `manifests`
cannot list a tree git will not read, so the contract has already refused it.

## Retiring one

A repo really is wound down sometimes, and that is a decision rather than a
diff. `lifecycle-retire` at the call site is where it gets written down:

```yaml
with:
  contract-exemptions: lifecycle-retire
```

It waives the comparison with the base ref and nothing else. The repo still has
to say which of the two words it is, because retiring is moving the field down
rather than deleting it — and once it reads `"dev"`, the rules under "Going
live" stop applying because the repo is a `dev` repo, which is correct: a `dev`
repo owes none of them. The exemption did not excuse the backups; the lifecycle
did.

**It is refused the moment it is waiving nothing.** Every other exemption here
states something permanent about what a repo _is_. This one states that a repo
is in the middle of being wound down, which stops being true — and left behind
it becomes a standing licence to move the field back down, granted once and
never looked at again. So it is satisfied by exactly one state, base `live` and
this tree not `live`, and reported otherwise:

| The state                                      | What the gate says                        |
| ---------------------------------------------- | ----------------------------------------- |
| base `live`, tree `dev`                        | nothing — this is what it excuses         |
| base `dev`, tree `dev` (the retirement landed) | `lifecycle-retire is waiving nothing`     |
| base `live`, tree `live` (never came down)     | `lifecycle-retire is waiving nothing`     |
| the checkout cannot say                        | `lifecycle-retire cannot be checked here` |

That last row is the same door the shallow case would otherwise leave open:
naming the exemption is what obliges the run to be able to show it is still
doing something, so a waiver cannot be parked behind a `fetch-depth: 1` forever.

# Exemptions

Some facts a repo cannot satisfy because of what it is, not because nobody got
round to it — this repo cannot extend itself by package name, and its CI cannot
pin a commit it is in the middle of making. Those are named at the call site:

```yaml
with:
  contract-exemptions: config-lineage ci-call secrets
```

| Exemption          | Waives                                                                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config-lineage`   | _where_ the configs inherit from — not whether they exist                                                                                                                                 |
| `ci-call`          | the SHA-pinned call into `check.yml`, and with it the `upgrade-gate: true` a live repo passes to that call, since there is no call to pass it to — not the workflow's `concurrency` block, so a `ci.yml` that is missing or will not parse is still refused |
| `docs-spine`       | the glossary and `CLAUDE.md`                                                                                                                                                              |
| `lifecycle-retire` | the comparison with the base ref's `lifecycle`, for a repo being deliberately wound down — not the field itself, and refused once it is waiving nothing                                   |
| `secrets`          | the `.env` / `.env.example` shape, for a repo with no runtime environment                                                                                                                 |

Every exemption is echoed as a `::notice` in the run, and a name outside the
table fails rather than waiving anything — a typo cannot quietly turn a check
off. The list is the whole mechanism: there are no per-repo special cases inside
the gate.

The gate reads tracked files plus untracked ones git would keep — the set
`.gitignore` already describes. That is what lets it run against a tree a
scaffolder has just written into, where every new file is untracked, without
reading build output.
