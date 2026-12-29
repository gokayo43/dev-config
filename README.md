# @gokayo43/dev-config

One source of truth for the tooling policy shared by my Bun projects: TypeScript
strictness, the oxlint rule set including its type-aware rules, the architecture
boundaries wiring, the design-system rules a Tailwind repo inherits, the
formatter width, the workspace-agnostic knip settings, the Renovate policy, the
coverage floor, the secret-scanning gate, the stack denylist, the contract a
repo declares about itself, and the CI workflow every repo calls.

Repos install it straight from GitHub with no build step, and the files are
consumed exactly as they are committed. Only its dependencies come from npm:

```sh
bun add -d github:gokayo43/dev-config \
  knip eslint-plugin-boundaries eslint-import-resolver-typescript
```

The linter, the formatter and the type checker come with this package, as the
command [`bun-tools`](docs/commands/bun-tools.md): it runs one pinned Bun's
`lint`, `fmt` and `check`, and leaves the Bun or Node the repo itself runs on
alone. The other tools are peer dependencies, all optional: a repo installs the
ones it uses. A repo that builds its pages with Tailwind adds `@shadcn/lint`
([Design system](#design-system)).

Consuming repos keep only their own facts locally (paths, JSX, globals, entry
points, ignore globs, the layer matrix) and inherit everything else. If a repo has
to override a shared setting, the override carries a comment naming the reason.

| File                           | Consumed by       | How                                        |
| ------------------------------ | ----------------- | ------------------------------------------ |
| `tsconfig.base.json`           | `bun-tools check` | `extends` by package name                  |
| `oxlint.base.json`             | `bun-tools lint`  | `extends` by `node_modules` path           |
| `anti-slop/`                   | `bun-tools lint`  | `jsPlugins` in `oxlint.base.json`          |
| `design-system.base.json`      | `bun-tools lint`  | `extends` beside it, in a Tailwind repo    |
| `knip.base.ts`                 | `knip`            | imported by `knip.ts`                      |
| `lighthouserc.json`            | `lhci`            | `configPath` into `node_modules`           |
| `default.json`                 | Renovate          | `extends` by GitHub preset name            |
| `.github/workflows/*.yml`      | GitHub Actions    | `uses` by repository path, pinned to a SHA |
| `.github/actions/*/action.yml` | GitHub Actions    | `uses` by repository path, pinned to a SHA |

Each gate has a reference page of its own. This file holds the map and the
settings every repo shares; what a single gate asserts, and why, lives beside it:

| Gate                  | Page                                                                                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `repo-contract`       | [docs/gates/repo-contract.md](docs/gates/repo-contract.md)                                                                                                                                                                                             |
| `stack-gate`          | [docs/gates/stack-gate.md](docs/gates/stack-gate.md)                                                                                                                                                                                                   |
| `suppression-hygiene` | [docs/gates/suppression-hygiene.md](docs/gates/suppression-hygiene.md)                                                                                                                                                                                 |
| `shell-scripts`       | [docs/gates/shell-scripts.md](docs/gates/shell-scripts.md)                                                                                                                                                                                             |
| `compose-lint`        | [docs/gates/compose-lint.md](docs/gates/compose-lint.md)                                                                                                                                                                                               |
| `db-gate`             | [docs/gates/db-gate.md](docs/gates/db-gate.md), plus [upgrade-path.md](docs/gates/upgrade-path.md), [route-compat.md](docs/gates/route-compat.md) and [fuzz.md](docs/gates/fuzz.md) for the replay, the routes it holds and the junk it throws at them |
| `mutation-lane`       | [docs/gates/mutation-lane.md](docs/gates/mutation-lane.md)                                                                                                                                                                                             |
| `duplicate-code`      | [docs/gates/duplicate-code.md](docs/gates/duplicate-code.md)                                                                                                                                                                                           |
| `test-suite`          | [docs/gates/test-suite.md](docs/gates/test-suite.md)                                                                                                                                                                                                   |
| `architecture`        | [docs/gates/architecture.md](docs/gates/architecture.md), which a repo runs itself, as the command `architecture` or from a test                                                                                                                       |
| `test-kinds`          | [docs/gates/test-kinds.md](docs/gates/test-kinds.md), which a repo runs itself, as the command `test-kinds`                                                                                                                                            |

One action is no gate: [`tested-image`](docs/actions/tested-image.md) puts the image a
landing tested under the tag a deploy asks for, so that nothing is built again
after the merge.

Beside the gates CI runs are the modules a consuming repo **imports**. A gate
refuses a tree from the outside; an export is code the repo calls, and it is the
shape a rule takes when what it grades is only visible from inside the repo — an
app's own route table, its own limiter, its own browser. Each is reachable
through `files` and `exports`, and each has a page of its own:

| Export                                                            | Imported by                             | What it holds                                                                                                                                             |
| ----------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`route-log`](docs/exports/route-log.md)                          | the app, for the database job           | the protocol between an app and the two gates over its route table                                                                                        |
| [`request-timing`](docs/exports/request-timing.md)                | the app, at its entry and its waits     | per operation, one record of where its time went; `/conformance` and `/conformance/effect` are the app's checks, and `request-timing-report` reads a log  |
| [`request-timing/elysia`](docs/exports/request-timing.md)         | the app's entry                         | one operation per request an Elysia app serves, named by the route it matched                                                                             |
| [`request-timing/mysql2`](docs/exports/request-timing.md)         | the app's database client               | each wait of a mysql2 pool, its connections and statements, as a `db` wait                                                                                |
| [`request-timing/bun-redis`](docs/exports/request-timing.md)      | the app's store client                  | each command Bun's Redis client sends, as a `store` wait                                                                                                  |
| [`request-timing/fetch`](docs/exports/request-timing.md)          | the app's outbound calls                | each `fetch` call until its headers arrive, as an `out` wait                                                                                              |
| [`request-timing/tanstack-start`](docs/exports/request-timing.md) | the app's entry                         | one operation per request a TanStack Start app serves, named by the route it matched or the server function it called                                     |
| [`request-timing/bun-sql`](docs/exports/request-timing.md)        | the app's database client               | each query, transaction and checkout of a Bun.sql client, as a `db` wait                                                                                  |
| [`request-timing/next`](docs/exports/request-timing.md)           | a Next.js app's `route.ts` files        | one operation per request a route handler serves, named by the pattern its file's place gives it                                                          |
| [`request-timing/trpc`](docs/exports/request-timing.md)           | the app's base procedure and tRPC route | one operation per procedure call over HTTP, named by its path, alone or in a batch                                                                        |
| [`invariant-sweep`](docs/exports/invariant-sweep.md)              | the Playwright specs                    | no console error, thrown error, overflow or unprompted shift on its pages                                                                                 |
| [`count-budget`](docs/exports/count-budget.md)                    | the Playwright specs of a job           | a job's commits, DOM mutations, requests and bytes per phase, held exactly to ceilings the write command never raises                                     |
| [`limiter-conformance`](docs/exports/limiter-conformance.md)      | the rate limiter's own suite            | STACK's rate-limit rule, executable                                                                                                                       |
| [`property`](docs/exports/property.md)                            | every property test                     | `fc.assert` with the run's budget applied, so a nightly searches further, and a proof that the property reaches the states its law depends on             |
| [`interleaving`](docs/exports/interleaving.md)                    | a property over Effect 4 fibers         | the order overlapping fibers run in, generated and replayable from a seed                                                                                 |
| [`response-schema`](docs/exports/response-schema.md)              | the API's own suite                     | every Elysia route declares a `response` schema, or is a named skip                                                                                       |
| [`run-container`](docs/exports/run-container.md)                  | a test run's wrapper script             | a throwaway database or other server in Docker, reached through a socket file, ends with the process that started it and can start on data built once     |
| [`characterization-net`](docs/exports/characterization-net.md)    | a golden suite and its updater          | the harness rules that keep a large golden net honest                                                                                                     |
| [`narrowing`](docs/exports/narrowing.md)                          | any suite or spec                       | `only`, `nth`, `must` and `rejectionOf`: a value the compiler could not prove present, or a throw naming what was found                                   |
| [`to-match-object`](docs/exports/to-match-object.md)              | `[test] preload` in `bunfig.toml`       | `toMatchObject` tells apart two different dates, errors, maps or sets, and compares a place whose object stood at one before it, which Bun's own does not |
| [`test-kinds/vitest`](docs/gates/test-kinds.md)                   | `reporters` in Vitest's settings        | how long each file took, what it loads included, in the form `test-kinds --times` reads                                                                   |
| [`bun-test`](docs/exports/bun-test.md)                            | `compilerOptions.types`                 | `.resolves` and `.rejects` chains typed as promises, so an await of one passes `await-thenable` and a missing one is reported                             |
| [`css-custom-properties`](docs/exports/css-custom-properties.md)  | `compilerOptions.types`                 | any `--name` as a key of React's `CSSProperties`, so a runtime value reaches `style` without a cast                                                       |

No specifier carries an extension, with one exception, and what one resolves to
is this package's business. The exception is `to-match-object`, which a repo
names by its file, `node_modules/@gokayo43/dev-config/to-match-object.ts`, so
that file's name and place are part of what this package promises. Of the rest,
`route-log`, `request-timing`, `request-timing/conformance/effect`,
`request-timing/elysia`, `request-timing/mysql2`, `request-timing/bun-redis`,
`request-timing/fetch`, `request-timing/tanstack-start`,
`request-timing/bun-sql`, `request-timing/next`, `request-timing/trpc`,
`invariant-sweep`, `count-budget`, `narrowing`, `run-container`,
`architecture` and `test-kinds/vitest`, and the commands `bun-tools` and
`test-kinds`, are **built** — `bun run build` writes them to `dist/`,
which is committed and held equal to a fresh build by `tests/dist.test.ts` — and
the others ship their source. `tsdown.config.ts` has why those and no others.
Either way the `.ts` files stay the sources.

The last two are type declarations, which a repo names in its own
`tsconfig.json` rather than imports. They go in `types`, since an entry there is
loaded whatever the repo's `include` says, while an `include` entry into
`node_modules` is dropped by `exclude: ["node_modules"]`. Setting `types` at all
stops TypeScript loading every `@types` package by default, so the list names
each one the repo uses:

```jsonc
"types": ["bun", "@gokayo43/dev-config/bun-test", "@gokayo43/dev-config/css-custom-properties"]
```

and `narrowing` is one import:

```ts
import { must, nth, only, rejectionOf } from "@gokayo43/dev-config/narrowing";
```

Nine root modules are **commands** a repo runs rather than imports: installing
this package puts each in `node_modules/.bin`, so `bun run <command>` reaches it
with no script of the repo's own. `architecture` needs one, since the map at the
root has its name.

| Command                 | What it answers                                                                                  | Page                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `architecture`          | what the architecture gate refuses, and the list of exceptions it still accepts                  | [docs/gates/architecture.md](docs/gates/architecture.md)           |
| `bun-tools`             | lint, format and type findings, from one pinned Bun on any runtime                               | [docs/commands/bun-tools.md](docs/commands/bun-tools.md)           |
| `capacity-ramp`         | how many simultaneous users an address holds, and which path slowed first when it broke          | [docs/commands/capacity-ramp.md](docs/commands/capacity-ramp.md)   |
| `commit-message`        | what a commit message breaks of Conventional Commits, as the `commit-msg` hook                   | [docs/commands/commit-message.md](docs/commands/commit-message.md) |
| `dev-server`            | one boot of the checkout's app per worktree, with an empty Postgres of its own                   | [One dev server per worktree](#one-dev-server-per-worktree), below |
| `duplicate-code`        | what the duplicate-code gate says of HEAD, before the check workflow runs it                     | [docs/commands/duplicate-code.md](docs/commands/duplicate-code.md) |
| `request-timing-report` | per operation, where a log's requests spent their time                                           | [docs/exports/request-timing.md](docs/exports/request-timing.md)   |
| `staged-secrets`        | whether what is staged holds a secret, whatever git is set to on the machine                     | [Secret scanning](#secret-scanning), below                         |
| `test-kinds`            | which new tests are not made the new way or take too long, and whether the list of old ones grew | [docs/gates/test-kinds.md](docs/gates/test-kinds.md)               |

Gate code is deliberately **not** importable by the repos it gates — a gate in
`node_modules` runs only if the repo's workflow remembers to, and it moves
whenever the lockfile does. Anything a repo calls directly is one of these
instead. The duplicate-code gate's modules ship in `files` only so that the
`duplicate-code` command can run them, and no `exports` entry names them, so
importing one stays unsupported. The gate that decides is still the
workflow's step. [`architecture`](docs/gates/architecture.md) is the one gate a
repo imports and runs itself, since its map is the repo's own code: the repo's
workflow names the command as a step, and a test may call it.
[`test-kinds`](docs/gates/test-kinds.md) is run the same way, as a command alone.

## TypeScript

The type checker is Bun's port of TypeScript 7's checker, which reports what
`tsc` reports. A repo's `typecheck` script is [`bun-tools
check`](docs/commands/bun-tools.md), so a repo installs no `typescript` to
type-check. The repo contract holds the script, and also takes `bun check
--no-script`, which checks with the repo's own Bun and so needs a
`packageManager` of `bun@1.4.4` or later: without the flag, `bun check` runs the
repo's own `check` script, and 1.4.3 hands the flag to that script instead of
reading it. A repo adds `typescript` only for a tool that calls its API; this
one does, because tsdown's declaration pass builds the `.d.ts` files in `dist/`
with it.

A repo whose types are partly generated runs the generator inside `typecheck`,
ahead of the checker, which checks only the files on disk. For Next.js that is
`next typegen && bun-tools check`, since Next writes the route types its pages
are checked against only when it generates them. The contract reads the script
as commands joined by `&&`, so the generator ahead of the checker passes.

`tsconfig.base.json` resolves through Node module resolution, so it is referenced
by package name:

```json
{
  "extends": "@gokayo43/dev-config/tsconfig.base.json",
  "compilerOptions": {
    "jsx": "react-jsx",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "types": ["vite/client", "bun"],
    "paths": { "~/*": ["./src/*"] }
  },
  "include": ["src"]
}
```

`paths` stands on its own — TypeScript 7 removed `baseUrl`, and a config that
still sets it fails the build.

The base targets ES2023 with `module: "preserve"` + `moduleResolution: "bundler"`
— the pairing TypeScript 7 expects when a bundler (Vite, Bun) owns the emit — and
turns on:

- `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`
- `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`
- `noUncheckedSideEffectImports` — a bare `import "./thing"` must resolve
- `allowUnreachableCode: false`, `allowUnusedLabels: false`
- `verbatimModuleSyntax`, `isolatedModules`, `erasableSyntaxOnly` — enums,
  parameter properties and namespaces are errors. Bun runs them, but Node's type
  stripping refuses them, so a `.ts` file that plain `node` loads fails at run
  time on any of the three (probed, Bun 1.4.4 and Node 24.22)

`exactOptionalPropertyTypes` makes `field?: T` mean the key is absent or holds a
`T`, never `undefined`. A repo's own type is widened to `field?: T | undefined`
only where no reader can tell an absent key from one holding `undefined`. The
readers that can are `in`, `Object.keys` and `Object.entries`, a spread (which
overwrites a default with `undefined`), an exact schema that refuses a key
holding `undefined`, and a serialiser that keeps `undefined`. An option bag a repo does not own keeps its
type, and the repo includes the field with a conditional spread.

`noPropertyAccessFromIndexSignature` is deliberately absent. It catches a typo
in a dotted read of a type that has declared keys beside an index signature, and
in the repo measured for it, it caught none among its findings. The environment
is the one such type that matters, and two things cover it:
`anti-slop/no-env-access` keeps every read of it in one decoded module, and
Vite's `strictImportMetaEnv` takes the index signature off `import.meta.env`.

A repo that sets one of the base's checks back in any `tsconfig*.json` it keeps,
such as `strict: false`, `allowUnreachableCode: true` or
`noUncheckedIndexedAccess: null`, writes the reason in a comment directly above
the entry. The repo contract refuses it otherwise, as it refuses an unexplained
lint switch-off.

`noUnusedLocals` and `noUnusedParameters` are deliberately absent: unused code is
the linter's report to make, and having both tools flag it means every dead
binding is two diagnostics with two different suppression syntaxes.

`skipLibCheck` is on: the dependency trees here are large and third-party `.d.ts`
noise is not this project's bug to fix.

## oxlint

A repo lints with [`bun-tools lint`](docs/commands/bun-tools.md), which is
oxlint's rule set, configuration file and directives inside Bun. This page says
oxlint for all of those.

`.oxlintrc.json` cannot resolve package names — its `extends` entries are paths
relative to the config file — so the base is referenced through `node_modules`:

```json
{
  "$schema": "https://raw.githubusercontent.com/oxc-project/oxc/main/npm/oxlint/configuration_schema.json",
  "extends": ["./node_modules/@gokayo43/dev-config/oxlint.base.json"],
  "env": { "browser": true, "node": true, "es2024": true },
  "ignorePatterns": ["node_modules/**", "dist/**"]
}
```

Configs merge first-to-last, so anything the local file declares wins over the
base.

The base sets `correctness: error`, `suspicious: error`, `perf: warn`,
`no-console: error`, and the hooks rules — which oxlint configures under the
`react` plugin as `react/rules-of-hooks` and `react/exhaustive-deps`, both at
`error`. Their diagnostics are labelled `react-hooks`, but there is no
`react-hooks` plugin to name in a config, and a config naming one silently lints
nothing.

`suspicious` denies rather than warns because every repo here is template-born
and greenfield: there is no inherited violation count for a warn tier to report
on, so it would only be a list nobody is required to drive to zero. A rule in
that tier which is genuinely wrong for a repo becomes a disable carrying its
reason, or an `overrides` entry — both visible, and both expiring the moment the
finding does.

**`warn` is advisory and cannot fail a build.** The linter exits 0 with warnings
outstanding, and no `--max-warnings` is passed anywhere in this repo's CI. So the
deny tier is the gate and the warn tier is a report: a rule that has to hold goes
to `error`, and a rule at `warn` is a hint whose count nobody is required to
drive to zero. Moving something from `warn` to `error` is the whole of the
decision — there is no middle setting that stops a merge.

Which is why almost nothing is left at `warn`. `no-console` and
`typescript/prefer-nullish-coalescing` were both advisory and are now denied: a
stray `console.log` and a `||` that should have been `??` are each a decision, not
a taste. The `perf` **category** is the one deliberate exception, and it stays
advisory for a reason that does not generalise — a perf rule's advice is a claim
about shared state and input size the rule cannot see, so at `error` it would be
answered by disables carrying a measurement nobody took. `no-await-in-loop` is
that tier's general case, off outright a few lines below rather than warned. The
exception is graded by severity in `tests/lint-policy.test.ts`, so promoting the
tier is a decision someone has to take deliberately rather than tidily.

A config's own `plugins` array replaces oxlint's built-in defaults rather than
adding to them, which is why the base names every plugin it wants including the
defaults `oxc`, `unicorn` and `typescript`. Across `extends` the arrays are
unioned, so a repo that adds `plugins` of its own keeps the base's.

The rules the base switches off: `no-await-in-loop` (a sequential loop is
usually the correct one here, and the fan-out it asks for is a design call about
shared state the rule cannot see), `react/react-in-jsx-scope` (the automatic JSX
runtime imports nothing), `oxc/no-map-spread` (its advice is to mutate in place,
wrong for the copy-on-write style these codebases are written in),
`typescript/no-unsafe-type-assertion` (a subset of the rule below it, which is
why it is stated only where that one is off), `anti-slop/no-chained-type-assertions`
(every chain it reports in source already draws `consistent-type-assertions`
twice, so it is stated only in a suite), `eslint/no-underscore-dangle` (its
fix contradicts `no-unused-vars` on `using _page = …`),
`typescript/consistent-return` (`noImplicitReturns` already refuses a path that
falls off, and this rule refuses the exhaustive switch and Effect's
`return yield* Effect.fail(…)`), `import/no-named-as-default-member` (the type
checker answers what a default object holds), and
`react/jsx-no-constructed-context-values` and
`react/no-object-type-as-default-prop` (both ask for the `useMemo` the memo ban
refuses, for an identity the React Compiler already gives). Then, in an override:
`unicorn/consistent-function-scoping` in a test file; `anti-slop/no-env-access`
in `env.ts`; `anti-slop/no-env-access`, `typescript/consistent-type-assertions`,
`anti-slop/no-test-support-imports`, `typescript/no-unnecessary-type-arguments`,
every React Compiler judgement and `anti-slop/no-unnamed-effects` in a suite;
`react/rules-of-hooks` in a Playwright file; and `anti-slop/no-unnamed-effects`
and `anti-slop/no-raw-query-hooks` under `hooks/`. The reason in full sits beside
each entry, which is where the repo contract requires it — see
[the repo contract](docs/gates/repo-contract.md). No count is given here on
purpose: a number in prose is one nobody updates, and the list is the answer.

### The escape hatches, and their price

Every way of telling the compiler or the linter to look away is denied, because
each one converts a question into silence:

- `typescript/no-explicit-any` — `unknown` forces the narrowing that `any`
  skips, and the unsafe-`any` family below only fires on values that are already
  `any`.
- `typescript/no-non-null-assertion` — `!` asserts an invariant to the compiler
  and to no one else. `noUncheckedIndexedAccess` is on, so array and record reads
  are the common case: handle the `undefined` or prove it away with a check.
- `typescript/ban-ts-comment` — `@ts-ignore` and `@ts-nocheck` are out;
  `@ts-expect-error` is allowed with a description of at least 12 characters,
  which is long enough that a real reason fits and `// @ts-expect-error fix` does
  not.
- `no-empty` — an empty block is either a swallowed failure or a deliberate
  no-op, and only one of those is defensible. A comment inside the block
  satisfies the rule, so an intentionally empty `catch` says what it is
  intentionally ignoring.
- `unicorn/no-abusive-eslint-disable` — a bare `oxlint-disable` with no rule
  named turns off everything on that line, including the rules nobody has written
  yet.
- `eslint/no-warning-comments` — `TODO`, `FIXME`, `XXX` and `HACK` anywhere in a
  comment. The register is GitHub issues in the repo the work belongs to; a
  marker in a file is invisible to anyone who is not already reading that file.
- `anti-slop/no-unsafe-dictionary-type` — `Record<string, unknown>`,
  `Record<string, any>`, the inline `{ [k: string]: unknown }` and the aliases
  and mapped types that spell the same thing. The bag with no keys is how a
  shape nobody modelled travels: it type-checks everywhere and asserts nothing.
  It is legal exactly once per boundary, as a **named alias at the module that
  owns that boundary**, carrying one disable with the why: `type ConfigObject =
  Record<string, unknown>` in `_lib/gate.ts` here, for config files this repo
  reads and does not own. Everything else is one of: model the shape, parse the
  input, or delete the cast. A fleet-wide escape alias re-exported everywhere is
  the one thing this must not become; the linter cannot see the difference, so
  review does. The rule is [the plugin's](#the-anti-slop-plugin), and it is the
  only one the base states for these types.
- `typescript/consistent-type-assertions`, at `assertionStyle: "never"` — an
  assertion tells the compiler to stop checking at the one place the answer was
  still available. An annotation makes the same claim and is checked, and
  `satisfies` makes it without widening. `as const` is not an assertion in this
  sense and stays legal, whatever the literal-shaped options beside it say: it
  narrows a literal rather than overriding an inference. A suite is where the
  rule is off — see the overrides below, and with it goes the only reason
  `typescript/no-unsafe-type-assertion` is stated at all: that rule refuses the
  subset of assertions that widen or narrow unsafely, so wherever the stronger
  one is on it is a second name on every disable and a reader of one cannot tell
  which fact it is about. It is therefore off at the top level and `error` in the
  suite override, where it is the whole of what still holds.
- `no-restricted-globals` — `__dirname`, `__filename` and `require`. All three
  are CommonJS's names. Bun supplies them to an ES module as well, and Node does
  not, so a file naming one breaks wherever Node loads it: a Playwright spec, a
  config a Node tool reads, a file this package ships. The entries name the
  replacement (`import.meta.dir` and `import.meta.path`, or `import.meta.dirname`
  and `import.meta.filename` in a file Node also runs, and `import`) so the
  diagnostic is the fix.
- `eqeqeq`, at `always` with `{ "null": "ignore" }` — `==` coerces instead of
  deciding, and the coercion table is the thing nobody has in their head. It sits
  in `pedantic`, which this base does not take, so it is stated. `null` is the
  one exception, and it is not a softening: `x == null` asks about both nullish
  values at once, which is a question `===` cannot put in one comparison and
  `x === null || x === undefined` answers at twice the length.
- `preserve-caught-error` — a `catch` that throws something new without passing
  the original as `cause` deletes the only record of what actually failed. It
  arrives through `suspicious`, and the base does not restate it: a rule the tier
  already denies is one the base agrees with, and restating those is a list with
  no end. `tests/lint-policy.test.ts` grades that the ban is live, through the
  tier that carries it.

### What the React Compiler declines to optimize

Every repo here builds with the React Compiler, which is why the memo pair below
is banned outright. The compiler earns that ban by optimizing what it can prove
pure — and it skips what it cannot, silently, per component. So the mandate was
the one stack pick nothing in the gate could see: a component that rolled a die
during render passed clean.

The compiler's judgements are what end that, and the base states every one of
them at `error`. oxlint ports the **compiler** rather than
`eslint-plugin-react-hooks`, so the port's rule set is its own: the names below
are the whole of what it offers, and upstream's `component-hook-factories`,
`config` and `gating` are not among them. A judgement is its own rule name, so a
name the port drops is refused at config-parse time rather than ignored:

| Rule                             | The code it refuses                                              |
| -------------------------------- | ---------------------------------------------------------------- |
| `purity`                         | `Math.random()`, `Date.now()` and friends called during render   |
| `immutability`                   | writing through props, or through a value a hook returned        |
| `set-state-in-render`            | a setter called in the render body                               |
| `set-state-in-effect`            | a setter called synchronously in an effect body                  |
| `no-deriving-state-in-effects`   | an effect whose whole job is to compute state from another value |
| `exhaustive-effect-dependencies` | an effect dependency list that omits what the body reads         |
| `refs`                           | reading or writing `.current` during render                      |
| `globals`                        | reassigning a binding declared outside the component or hook     |
| `static-components`              | a component declared inside another one's render                 |
| `error-boundaries`               | JSX constructed inside a `try`, where its errors never land      |
| `use-memo`                       | a dependency list that is not an array of simple expressions     |
| `memo-dependencies`              | a memo dependency list that omits what the callback reads        |
| `void-use-memo`                  | a `useMemo` callback that returns nothing                        |
| `preserve-manual-memoization`    | a hand-written memo whose deps the compiler infers differently   |
| `hooks`                          | a hook called conditionally, so the call order can change        |
| `capitalized-calls`              | a capitalized function called directly instead of rendered       |
| `incompatible-library`           | an API returning functions that cannot be memoized safely        |
| `unsupported-syntax`             | `eval` and `with`, which nothing can analyse statically          |
| `rule-suppression`               | a comment silencing a `react-hooks/*` rule — see below           |
| `syntax`                         | code the compiler could not read at all                          |
| `invariant`                      | an upstream assertion — see below; not a judgement about you     |
| `todo`                           | a component the compiler skipped — see the bail-outs below       |

Two judgements oxlint 1.94 makes and Bun 1.5.0 does not, both about a prop
`p` whose field happens to be named `current`, never about a ref from `useRef`.
`react/exhaustive-deps` stays silent on an effect that lists `[p.current]` and
reads `p.current?.x`; it still reports the read without the `?.`. And
`react/preserve-manual-memoization` stays silent on a `useCallback` that lists
`[p.current]`, though the memo ban
([The anti-slop plugin](#the-anti-slop-plugin)) refuses that `useCallback` anyway.

Four rules of the table need a word beyond the row.

**`react/rule-suppression`, and the suppression nothing catches.** The compiler
skips any function holding a suppression of one of its rules — the violation it
was told to ignore might be the one that makes compiling unsafe — so a disable
comment costs that component every memo, not just the diagnostic. This rule
reports it. What it reads is the **rule name**, not the directive keyword:
`eslint-disable` and `oxlint-disable` both draw it when they name a
`react-hooks/*` rule, and **neither draws it for the `react/*` names this base
actually states**.

So the house form of an escape hatch — `oxlint-disable react/purity -- reason`,
which is how every other rule here is answered — is the one spelling that
silently un-optimizes a component. Nothing in the gate says so. If you must
suppress a compiler judgement, know that the component stops being compiled, and
prefer fixing the code; dev-config#91 tracks the rule ever catching the form this
base makes natural. Both halves are driven in `tests/lint-policy-react.test.ts`,
the silence included.

`react/hooks` reports the same conditional call, at the same line and column, as
`react/rules-of-hooks`, and `react/exhaustive-effect-dependencies` reports the
same missing dependency as `react/exhaustive-deps`. Both older rules stay anyway,
which is the one place this base accepts two rules over one line, and one fact
settles both: they reach a hook called from a function that is neither a
component nor a hook, and that function is not a component, so the compiler never
analyses it and says nothing. Dropping either would trade a duplicated
diagnostic for a missing one.

`react/invariant` is the sharp edge, and it is not a judgement about your code at
all. A class declared inside a component draws `[InferMutationAliasingEffects]
Expected value kind to be initialized` — an upstream assertion firing, with no
user-facing rule behind it and no advice in the message. The fix is to hoist the
class to module scope, which is where a class wants to be regardless. It is in
the table's suite as a fixture so that the day upstream turns it into a real
diagnostic, the change is visible here rather than surprising in a consuming
repo.

Every judgement in the table is off in a suite (the test suffixes, the two
test-support names, `tests/` and `e2e/`). The judgements are about what the
compiler may cache or reorder, and `bun test` runs no Babel, so a component a
case renders is never compiled. `react/rules-of-hooks` and `react/exhaustive-deps`
stay on there, since a test component still runs under React. In a Playwright
file (`e2e/` and the `*.spec.ts(x)` suffix) `react/rules-of-hooks` is off as
well: Playwright hands every fixture a callback named `use`, which the rule reads
as React's `use`, and no React runs in such a file.

Two of the React plugin's own rules are off everywhere for the compiler's sake:
`react/jsx-no-constructed-context-values` and
`react/no-object-type-as-default-prop`. Both ask for a stable identity through
`useMemo`, which the memo ban refuses, and the compiler gives a context value and
a default prop that identity itself. In a component the compiler skipped, the
answer is to end the skip, which `react/todo` reports.

#### The bail-outs

`react/todo` is the last row and the misleading name — it has nothing to do with
the word `todo` in a comment, which is `no-warning-comments`. A bail-out is not a
violation: it is the compiler saying it declined to optimize the whole component,
so every memo it would have inserted is simply absent. Switched off, that is
silent — exactly the components nothing optimized are the ones that draw nothing
— and every other row above holds without it, which is why the base states this
one rather than leaving it to a category.

The construct the diagnostic names is usually a shape one of the house picks
already owns, so the fix is to restore the house shape rather than to disable the
rule; the diagnostic names the compiler's problem and never that shape, which is
the one thing to know before reading one. Measured against the fleet's real
React, all 22 bail-outs are two shapes: a `try`/`finally` in a component, and an
`await import(...)` inside one. A generator body and a logical assignment bail
out too and occur nowhere in the fleet.

Every row above is driven against a fixture in `tests/lint-policy-react.test.ts`,
`incompatible-library` and `syntax` excepted. None of the shapes tried here
provoked those two, so each carries the row a reader who hits it needs and no
case claiming a check nothing drives. The suite holds the two halves the table
cannot: that the rules it drives plus those two are exactly the judgements the
base enables, and that each driven one still reports — a rule
that stays a name and goes quiet fails there rather than passing as a config
switched on and answering for nothing.

### The imports a fleet decision has already answered

Seven of the fleet's decisions, picks in STACK.md and rules in the canon's
testing guidance, are decisions about which import to reach for, and this is
where they stop being a thing to remember. Each diagnostic names **what
the import lost to**, because it is the only place the loser of that decision is
standing:

| Import                                                 | From                    | Where                 | Instead                                                             | Carrier                           |
| ------------------------------------------------------ | ----------------------- | --------------------- | ------------------------------------------------------------------- | --------------------------------- |
| `useMemo`, `useCallback`                               | `react`                 | everywhere            | the React Compiler inserts the memo; delete the wrapper             | `anti-slop/no-manual-memoization` |
| `beforeEach`, `afterEach`                              | `bun:test`              | everywhere            | a call the case makes itself, and `await using`                     | `no-restricted-imports`           |
| `test`                                                 | `@playwright/test`      | everywhere            | the invariant sweep's `test`, which sweeps each page in its context | `no-restricted-imports`           |
| `assert`, the default export                           | `fast-check`            | everywhere            | the property budget's `check`, which the run can turn up            | `no-restricted-imports`           |
| `pre`                                                  | `fast-check`            | everywhere            | the legal input built in the generator, and a `reach` case          | `no-restricted-imports`           |
| `useEffect`, `useLayoutEffect`, `useSyncExternalStore` | `react`                 | outside `**/hooks/**` | a named hook whose name says what it subscribes to                  | `anti-slop/no-unnamed-effects`    |
| `useQuery`, `useInfiniteQuery`                         | `@tanstack/react-query` | under `**/routes/**`  | the loader's `ensureQueryData` and `useSuspenseQuery`               | `anti-slop/no-raw-query-hooks`    |

The suspense pair, `beforeAll`/`afterAll`, Playwright's `expect` and
`defineConfig`, fast-check's generators, and every other React hook are
untouched: what is banned is the name, not the module.

**Why two carriers.** A ban that holds in every file is an entry in
`no-restricted-imports`, which is what that rule is for. A ban a file's position
decides cannot be: an override REPLACES a list-shaped rule rather than adding to
it, so scoping one that way would take away every entry it did not restate — a
consuming repo's [own lock](#locking-a-settled-decision) among them, wherever the
block reached. A plugin rule's scalar `"off"` replaces only itself, so every
positional ban is a rule of the plugin and no block in the base redefines a
list-shaped rule at all. `tests/oxlint-base.test.ts` holds it to both halves.

The memo pair holds in every file and is a plugin rule anyway. As a
`no-restricted-imports` entry it refused `import * as React from "react"`
before anything was read off it, which is how shadcn's components import React,
and it refused a type-only import of either name. The plugin rule refuses
`React.useMemo` and lets the bare namespace import through.

The two carriers differ in what they can see, and both differences are graded in
`tests/lint-policy.test.ts`:

- The plugin rules follow the name past every spelling that reaches it without
  importing it — renamed, off a namespace, destructured off one, through
  `await import`, and re-exported from a barrel (`export { useEffect } from
  "react"` is refused at the barrel, which is the end that can still tell). They
  also leave a **type-only** import alone: `import type { useEffect }` borrows
  the signature without reaching the value.
- `no-restricted-imports` refuses a namespace import and a renamed one, a
  default import where the list names `default`, and a re-export through a
  barrel. It refuses a type-only import as well, which it gives no way to
  allow: none of `beforeEach`, Playwright's `test`, and fast-check's `assert`
  and `pre` has a use as a type, so that costs nothing there. fast-check's
  default export does, as `import type fc` for `fc.Arbitrary<T>`, and is refused
  as a type too, which costs a rename: import the type by name, as
  `import type { Arbitrary }`. The day another name on that list has a use as a
  type, it is the carrier that has to change. What
  it does not see is a dynamic `await import`, which the plugin rules do.

The grant is the directory, which is the limit the effect and query bans carry: inside
`hooks/` every spelling of the effect trio is allowed, a barrel re-exporting it
included, exactly as `env.ts` may re-export what `no-env-access` refuses
everywhere else. A suite is the effect trio's second grant: a component a case
renders is the fixture's, and a named hook under `hooks/` written for it would be
production code that one test uses.

### Overrides

Some facts are true of a file because of where it sits, not what it contains:

```json
{
  "overrides": [
    {
      "files": [
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/*.spec.ts",
        "**/*.spec.tsx",
        "**/*.test-harness.*",
        "**/*.fixture.*"
      ],
      "rules": {
        "unicorn/consistent-function-scoping": "off",
        "anti-slop/no-call-log-assertions": "error",
        "anti-slop/no-local-module-mocks": "error",
        "anti-slop/no-mock-assertions": "error",
        "anti-slop/no-real-timers": "error",
        "anti-slop/no-unfailable-assertions": "error"
      }
    },
    { "files": ["**/env.ts"], "rules": { "anti-slop/no-env-access": "off" } },
    {
      "files": [
        "**/*.test.ts",
        "**/*.test.tsx",
        "**/*.spec.ts",
        "**/*.spec.tsx",
        "**/*.test-harness.*",
        "**/*.fixture.*",
        "**/tests/**",
        "**/e2e/**"
      ],
      "rules": {
        "anti-slop/no-env-access": "off",
        "typescript/consistent-type-assertions": "off",
        "typescript/no-unsafe-type-assertion": "error",
        "anti-slop/no-chained-type-assertions": "error",
        "anti-slop/no-test-support-imports": "off",
        "typescript/no-unnecessary-type-arguments": "off",
        "react/purity": "off",
        "anti-slop/no-unnamed-effects": "off"
      }
    },
    {
      "files": ["**/e2e/**", "**/*.spec.ts", "**/*.spec.tsx"],
      "rules": { "react/rules-of-hooks": "off" }
    },
    { "files": ["**/routes/**"], "rules": { "anti-slop/no-raw-query-hooks": "error" } },
    {
      "files": ["**/hooks/**"],
      "rules": {
        "anti-slop/no-unnamed-effects": "off",
        "anti-slop/no-raw-query-hooks": "off"
      }
    }
  ]
}
```

A test file is where the plugin's [test-smell rules](#the-anti-slop-plugin)
apply, and where a helper one `describe` uses belongs inside it rather than
hoisted to module scope. A test-support file, `*.test-harness.*` or
`*.fixture.*`, is in both test blocks wherever it lives, so a harness or a
fixture is graded as the test code it is, and
`anti-slop/no-test-support-imports` refuses an import of one from any file
outside the suite block: production, and a story or a seed script too. A repo
that wants one of those to import a fixture switches the rule off for that glob
in its own config, with its reason. And `env.ts` is [the one module that
reads the environment](#the-environment-is-read-in-one-module), while a suite is
where a variable is set for a spawned process rather than read for its value, and
where a case asserts about a value nothing typed — which is why that block names
**directories** as well as suffixes: a suite's helpers are that same code one
file over, under no suffix at all. The same block switches off
`typescript/no-unnecessary-type-arguments`, because bun:test ties `toBe` and
`toEqual` to the type `expect` inferred, so `expect<unknown>(actual)` is how a
case compares against a wider value; every React Compiler judgement, of which the
example shows `react/purity` and the base lists all 22 (see [the
compiler's section](#what-the-react-compiler-declines-to-optimize)); and
`anti-slop/no-unnamed-effects`. It is also the one place
`anti-slop/no-chained-type-assertions` is on, since everywhere else
`consistent-type-assertions` already refuses each link of a chain. The
Playwright block after it switches off `react/rules-of-hooks`, for the fixture
callback named `use`.

`no-console` is `error` in every file, stated once at the top level. Server code
writes through the structured logger, and a one-shot CLI carries a file-level
disable with its reason, which is the shape the directive rule below already
requires.

The last two blocks are the [import bans](#the-imports-a-fleet-decision-has-already-answered)
that depend on where a file sits, each a scalar on a rule of its own. `hooks/`
comes last of the two, so that a hook colocated under `routes/` is graded as a
hook — an effect belongs there, and so does the fetch-on-interaction the raw
query pair is for — and a `routes/` directory nested under `hooks/` reads the
same way, for the same reason.

**An override replaces a rule's whole configuration; it does not add to it**
(oxc#12179). An override that says nothing about a rule inherits it whole, so the
cost lands only where one is redefined: an override restating a list-shaped rule
to change a single thing about it silently exempts every file it matches from
every entry it did not restate, in every repo extending the base. That is why the
two blocks above spell out every entry they owe their files rather than the one
they were written for, and `tests/oxlint-base.test.ts` is what keeps them honest
— it proves the semantics against a config it builds itself, then holds every
override that redefines a list-shaped rule to carrying every entry the top level
states.

The list an override replaces includes **the consuming repo's own entries**,
which is why no block in the base redefines one at all: any that did would take
every repo's [settled-decision lock](#locking-a-settled-decision) away wherever
it reached, from a file nobody in that repo is reading. A ban a file's position
decides is carried as a rule of its own instead, and `oxlint-base.test.ts` grades
both halves — that no override in the base states a list-shaped rule, and that a
repo's own lock survives inside the directories the base scopes a ban to.

`overrides` survive `extends`, so a consuming repo inherits both without naming
them.

### Locking a settled decision

A stack decision that has been made — this driver, not that one; this call, not
the property that silently does the wrong thing — is worth exactly as much as
the next person's memory of it. So it goes in the repo's own `.oxlintrc.json` as
a `no-restricted-properties`, `no-restricted-imports` or `no-restricted-globals`
entry whose message says **why it is settled** and **where the choke point is**:
not "don't use X" but "use `mysqlAffectedRows()` from `~/lib/db-result` — reading
`.affectedRows` off the wrapped object silently yields 0". Violations that
predate the lock go in a per-file `overrides` whitelist, so a new one fails
immediately while the old ones drain, and the whitelist going empty is what
deletes the block — a ratchet, tracked by an issue, not a permanent carve-out.

A lock like that is **per-repo**: a decision settled for one repo's stack is not
settled for another's, and a base that carried it would be answering a question
nobody in the consuming repo asked.

One thing to know before writing one: a rule's configuration is **replaced across
`extends`**, not merged, so a repo stating `no-restricted-imports` or
`no-restricted-globals` of its own drops every entry the base states for it — the
`bun:test`, Playwright and fast-check bans, and the three ESM globals, become
unenforced in that repo, silently. (The memo ban and the positional bans are
unaffected: they are rules of their own, and a repo redefining a list-shaped
rule cannot reach them.) Restate
the entries beside your own until
[dev-config#86](https://github.com/gokayo43/dev-config/issues/86) makes that a
gate rather than a thing to remember. What the base does carry is the other kind —
[a decision the whole fleet makes](#the-imports-a-fleet-decision-has-already-answered),
a pick in STACK.md or a rule in the canon, where the question is the same in
every repo and the answer is the same too. The test is which document the
message would cite, a fleet document or the repo's own, not which rule it is
written as.

### Architecture rules

`max-lines` denies at 1000: a file crossing 1000 lines is a presumptive blocker,
and the linter is where that gets said out loud. `max-depth` (4) and `complexity`
(20) deny at oxlint's own thresholds, pinned so an upstream default change cannot
move the gate. Complexity is counted in the **`modified`** variant, which charges
a whole `switch` one decision rather than one per `case`: an exhaustive switch
over a discriminated union is the house shape for a total mapping — it is what
`typescript/switch-exhaustiveness-check` asks for — and under the classic count a
union of two dozen members is over the limit by being answered at all.
`import/no-cycle` denies.

### Type-aware rules

`options.typeAware` is set in the base and survives `extends`, so a consuming
repo gets type-aware linting with no flag, no local config and no second package.

Denied: `typescript/no-floating-promises`, `typescript/no-misused-promises`,
`typescript/await-thenable`, `typescript/no-unnecessary-condition`,
`typescript/switch-exhaustiveness-check`,
`typescript/no-unnecessary-type-assertion`, and the unsafe-`any` family —
`no-unsafe-argument`, `no-unsafe-assignment`, `no-unsafe-call`,
`no-unsafe-enum-comparison`, `no-unsafe-member-access`, `no-unsafe-return`, and
`typescript/prefer-nullish-coalescing` — `||` treats `0` and `""` as absent,
which is a bug wherever either is a legal value, and `??` is what the code
almost always meant. Nothing here is warned.

Two of the rules that arrive through a tier carry an option:

- `typescript/no-floating-promises` allows bun:test's `mock.module`, by its
  declaration in `bun:test` (`allowForKnownSafeCalls`), under any local name.
  bun:test types the call `void | Promise<void>`, so every module mock otherwise
  reads as a floating promise. A local `mock` with a `module` method, and every
  other call, are still held. The one hazard this lets through: a mock with an
  async factory left unawaited races the import it replaces, so a case mocking
  with one awaits the call.
- `typescript/no-misused-spread` allows spreading a string. `[...code]` splits by
  code point, which is what a barcode or a limit counted in code points wants;
  the rule's case, text a person reads where a code point can be half a
  character, is one no rule can tell from the rest. A spread of a class instance
  or a map, which loses data outright, is still refused.

`import/no-unassigned-import` allows `**/*.css`, since a stylesheet is imported
for what loading it does. And `typescript/consistent-return` is off, because
`noImplicitReturns` in the shared tsconfig refuses every path that falls off a
function owing a value and reads exhaustiveness from the types, where the rule
reads syntax and refuses the exhaustive switch `switch-exhaustiveness-check` asks
for. In a suite `typescript/no-unnecessary-type-arguments` is off as well (see
[the overrides](#overrides)).

`no-unnecessary-condition` fires on any check TypeScript already proved
redundant, which includes real validation at a trust boundary — a parsed JSON
body, a `process.env` read, a value crossing the FFI edge — where the declared
type is a promise the runtime has not made. Those get a targeted disable carrying
the reason:

```ts
// oxlint-disable-next-line typescript/no-unnecessary-condition -- typed from the schema, arrives unvalidated over the wire
if (payload.items) {
```

A disable without a reason is a suppressed bug, and the `suppression-hygiene`
action fails a run over one. The directive has to be one line — a wrapped second
comment line becomes the "next line" and the suppression misses.

The lint script also passes
`--report-unused-disable-directives-severity=error`, which turns a directive that
no longer suppresses anything into a failure. Without it, a disable outlives the
finding it was written for and quietly widens: the rule it names stops applying
to that line for the next person who writes there.

Type-aware rules need resolved types, so a repo whose types come from generated
code runs its codegen before linting, exactly as it does before `typecheck`.

### The anti-slop plugin

Type-aware rules catch what `any` touches; they do not see a plain `as`. So
`admin as User as object`, an `unknown` parameter that never gets parsed, a
function that hands `unknown` back, and a `Record<string, unknown>` value
contract all pass a fully type-aware run — and assertion laundering is precisely
the move an agent makes to silence the rules above. These rules close that,
shipped in this package as an oxlint JS plugin and enabled at `error` by the
base, everywhere but the first, which is on in the suite scope alone:

| Rule                         | What it rejects                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------- |
| `no-chained-type-assertions` | `x as object as User` — nested assertions that fabricate evidence                 |
| `no-known-value-widening`    | a broad annotation over a known initializer; use `satisfies`                      |
| `no-unsafe-dictionary-type`  | dictionary contracts whose value type is `unknown`/`any`/`object`/`{}`            |
| `no-unknown-type-aliases`    | an alias that only renames `unknown`                                              |
| `no-object-parameters`       | the broad `object` type on an input                                               |
| `no-unknown-parameters`      | an `unknown` parameter, except the `cause` convention and a rejection reason      |
| `no-unknown-returns`         | a declared return of `unknown` or `Promise<unknown>`, except a callback's promise |
| `no-reflect-apply`           | `Reflect.apply`, which launders past a typed call                                 |
| `no-reflect-get`             | `Reflect.get`, which answers `any` for a property read                            |

Three exemptions keep these rules off code that is already correct, each in the
narrowest form that covers it:

- `no-unknown-parameters` leaves the first parameter of a rejection handler
  written in place: a function passed directly as `.catch`'s first argument or
  `.then`'s second. TypeScript types a rejection reason `any`, so `unknown` is
  the safe spelling there. A handler held in a variable and passed by name, a
  further parameter of the handler, and a type guard still report: a guard is
  an unchecked claim, and the stack's answer is a schema's own guard.
- `no-unknown-returns` leaves a function type (`() => Promise<unknown>`, or
  `PromiseLike`) whose return is a promise of `unknown`: that is the widest
  honest type of an async callback whose result the receiver ignores, since
  TypeScript will not take `() => Promise<Order>` where `() => Promise<void>` is
  asked for. A function type returning plain `unknown` still reports, because
  `() => void` is its honest spelling, and so does a method signature, which is
  how a port declares what it hands back.
- `no-known-value-widening` leaves a record over a fixed set of keys
  (`Record<"a" | "b", V>`, the same through an alias, or a mapped type over one),
  whose annotation checks exactly what `satisfies` would. It also leaves a
  dictionary binding looked up somewhere in the file by a key only the run time
  knows (`labels[code]`): `satisfies` keeps only the keys written, so that
  lookup stops compiling (TS7053). A key the file imports rather than declares
  is not known to be fixed and still reports, as does a table indexed only in
  another module.

Where a ported rule overlapped oxlint's own `typescript/no-unsafe-type-assertion`
both were run over the same fixtures and only the stronger one kept.

These are this repo's own, and answer a different question again — not what a
type says, but which import is already answered:

| Rule                      | What it rejects                                                              |
| ------------------------- | ---------------------------------------------------------------------------- |
| `no-manual-memoization`   | `useMemo`/`useCallback`, whose memo the React Compiler inserts               |
| `no-unnamed-effects`      | React's effect trio outside `hooks/`, where the hook's name states the job   |
| `no-raw-query-hooks`      | `useQuery`/`useInfiniteQuery` in a route, whose data the loader owns         |
| `no-test-support-imports` | an import of a `*.test-harness.*` or `*.fixture.*` file from outside a suite |

The first three are rules rather than `no-restricted-imports` entries for the
reasons [the two carriers](#the-imports-a-fleet-decision-has-already-answered) gives, and
each follows its names through every spelling that reaches the value without
importing it, a re-exporting barrel included, while leaving a type-only import
alone. `no-test-support-imports` reads the specifier instead: its last path
segment carrying `.test-harness` or `.fixture` as a dot-separated part
(`./order.fixture`, `./order.fixture.ts`, `@/tests/page.test-harness`), in an
import, a re-export, a dynamic import or an import type, type-only ones
included. A line that re-exports a module whole (`export * from "react"`,
`export { default as React } from "react"`) draws a message of its own from the
first three, since it holds no use of a refused name to change: re-export by
name only what the barrel needs.

`no-test-support-imports` reads one file and no config, so it cannot tell a
path alias from a package: a package's own file named like a fixture
(`some-pkg/lib/x.fixture.js`) is refused too. Missing an alias would be the
worse error, so the rule keeps that limit, and a line that does import such a
package file carries a disable naming the rule and its reason.

`no-chained-type-assertions` is the one that overlaps and stays, in the suite
scope alone: in source `consistent-type-assertions` refuses every link of every
chain, so this rule would only repeat it. In a suite the native rule that is
left, `no-unsafe-type-assertion`, covers every chain that fabricates a type,
because such a chain has a narrowing link in it for the checker to refuse, and
such a chain draws both rules, since telling it apart from the next shape needs
type information the plugin does not have. A chain whose every link widens
has none: `admin as User as object` draws nothing from the native rule, nothing
from `no-unnecessary-type-assertion`, and nothing else in the base says the type
it started from was discarded. Widening a binding and asserting it back needs no
rule of its own — that is an assertion to a narrower type by construction, which
is the whole of what the native rule reads, and `oxlint-base.test.ts` grades the
base on those shapes directly.

The test-smell rules below are enabled only over test files (`*.test.ts`,
`*.test.tsx`, `*.spec.ts`, `*.spec.tsx`, and the support files
`*.test-harness.*` and `*.fixture.*`), because every one of them is ordinary
code anywhere else: a source
file counts calls, sleeps, reaches into a module of its own and hands a function
to `expect` in a helper, and none of that is a smell until it is a test's whole
evidence.

| Rule                       | What it rejects                                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `no-call-log-assertions`   | `toHaveBeenCalled*` on an `expect()` chain — that it was called, how often, in what order, with what                  |
| `no-mock-assertions`       | `expect()` on a stand-in, or on anything read through one                                                             |
| `no-local-module-mocks`    | `mock.module()` or `spyOn()` over a relative or aliased import                                                        |
| `no-real-timers`           | the timer globals, `Bun.sleep`, and the `node:timers` modules                                                         |
| `no-unfailable-assertions` | an `expect()` a branch, a returning guard, a `catch` or an event callback can skip, and `.toThrow()` with no argument |

What they have in common is that each of them passes against an implementation
nobody would ship. A call log grades the collaborator calls an implementation
happens to make and stays green when it never uses what it got back; a stand-in
is the test's own object, so an assertion about it is about what the test
already did; a fake over a module in this repo grades the fake rather than the
module, and the real one is right there to call; and a suite that waits for real
time is slow in proportion to how much of it it waits for and flaky in
proportion to how loaded the runner is. An assertion a run can skip, or one any
error satisfies, passes against every implementation, the broken one included.

`no-unfailable-assertions` reports an assertion a passing run can go without,
in five shapes, each with what to write instead:

- an `expect(…)` that runs only when a condition holds: in an arm of an `if` or
  a `?:`, on the right of `&&`, `||` or `??`, or in a `switch` case;
- an `expect(…)` below a guard that returns: an `if` earlier in the same block
  with an arm that can take a bare `return;` and asserts nothing on the way,
  such as `if (!found) return;` above `expect(found)`. A `return <value>` is no
  guard, since it answers a caller the rule cannot see (a polling helper
  retries on `false`), and neither is a guard pinned by an earlier assertion:
  one in the same block whose subject is read out of a name the condition
  reads (`found` in `expect(found.size)` and `if (!found)`), a property name
  never counting as one;
- an `expect(…)` in a `catch` clause or in a promise's rejection handler (a
  function passed to `.catch`, or as `.then`'s second argument), which runs
  only when something throws;
- an `expect(…)` in a callback handed to an event registration (`on`, `once`,
  `addEventListener`, `subscribe`), which nothing in the test waits for;
- `.toThrow()` or `.toThrowError()` with no argument, on `expect(…)` or after
  `.rejects`. `.not.toThrow()` with no argument is what it should be and is
  left alone.

An assertion in a branch is not reported when every passing run down the other
path asserts too. That path is the other arm of the `if` or `?:`, an `else if`
chain included when it ends in an `else` that asserts. An other arm counts as
asserting when every path through it throws, since no run through it passes, an
`else if` chain whose every arm throws included, and so a guard that throws
(`if (!found) throw …;`) is no guard. When no path through the arm holding the
assertion runs on (each leaves by `return`, `continue`, `break` or `throw`), the
statements after the branch are on the other path too, as long as no path
through the other arm leaves first: `if (late) { expect(late)…; return; }
expect(onTime)…` asserts on every path. An arm that runs on has no other path of
its own, so an assertion after the branch does not excuse one inside it. The
paths are read through blocks, `if`s and loops, where a loop may run no turn,
so a `return` inside it is a path that leaves and the loop may still run on.

A loop, and a function handed to an array method, `.then`, `.finally`, a retry
or polling helper or a property, run what they are given, so an assertion there
is as skippable as the call it is handed to and no more. A function handed to
the runner (`test`, `describe`, `test.each(…)(…)`, `mock`) is not judged by
what surrounds that call: a test registered on some runs only is a skipped
test, which the run's own report counts. An un-awaited `.resolves` or `.rejects` is
`typescript/no-floating-promises`'s, and a case with no assertion at all is the
test-suite gate's JUnit check's. A report the rule gets wrong takes
`// oxlint-disable-next-line anti-slop/no-unfailable-assertions -- <reason>` on
its line.

What it does not see:

- a guard that ends one element's turn: `continue` or `break` in a loop, or a
  `return` in an array method's callback (`forEach`, `map` and the rest), above
  an assertion, and a loop over a collection that turns out empty;
- an arm it cannot read: one holding a `switch` or a `try` with a `return` or a
  `throw` inside, whose fall-through cases and `finally` decide which of them
  happens. Nothing that rests on such an arm is reported, whether it is the
  other arm, the arm holding the assertion or a guard's arm;
- a guard written inside a nested block rather than as an `if` of the block the
  assertion sits in;
- whether a pin holds: the pin is a match on a name, and does not prove the
  earlier assertion fails on every run the guard would return on, so
  `expect(r).toBeDefined(); if (!r.ok) return;` is silent;
- an array method's name called on something that is not an array
  (`opt.map(…)`), whose callback is read as one element's turn all the same;
- a callback handed to a function of the repo's own that never calls it;
- a handler passed by reference (`emitter.on("done", seen)`), whose body is
  written elsewhere in the file;
- an assertion inside a timer or microtask callback (`setTimeout`,
  `queueMicrotask`), which a test that advances its clock or drains the queue
  does run.

Each of those is a fact about values or about code written somewhere else, and
the rule answers only for where an assertion is written.

What `no-call-log-assertions` accepts in place of a call log is a typed fake at
the boundary that records the requests it received, asserted on as the whole
list: `expect(mailer.sent).toEqual([{ to: "a@b.nl", subject: "Invoice" }])`. That
grades what the code under test asked the outside world for, all of it, in order,
and it fails when a request is added, dropped or changed, which a count or a
`toHaveBeenCalledWith` on one call does not.

All of them recognise their subject **through the import**, never through the name
written at the call site. `import { mock as m }`, `import * as bt from
"bun:test"`, `import bt from "bun:test"` — a default import is the same object
under Bun's CJS interop — and vitest's or jest's spelling of the same call are
one rule and one diagnostic. A gate keyed to the written name is a gate an `as`
turns off, which is a one-token edit that reads as style. `bun:test`, `vitest`
and `@jest/globals` are the modules; `jest` and `vi` are also read as globals,
because two of the three runners inject them.

Two boundaries are worth stating, because both rules are wrong without them.
`no-mock-assertions` asks what the subject of the assertion is _reached
through_: every way of reading a call log by hand — `.mock.calls.length`,
`.mock.calls[0]`, `.mock.calls.at(0)`, `.mock.lastCall` — is one spelling of
reaching through a stand-in, and a rule that matched chains would be one
spelling behind forever. Calling the stand-in is the other side of that line:
`expect(send())` is what the code under test would have got, which is the one
thing about a stand-in worth asserting on, and an object of the test's own with
a `mock` property on it is not a stand-in at all. For `no-local-module-mocks`
the line is the specifier: a package is a true external boundary, so
`mock.module("stripe", …)` is not what that rule is about. A specifier starting
`./`, `../`, `@/`, `~/` or `#` is this repo's own; a scoped package
(`@scope/pkg`) and a `node:` or `bun:` builtin are not. The rule reads one file
and no config, so an alias a repo spells another way is not seen, and a `#`
subpath import that `package.json` maps to an external package is read as ours.

#### The environment is read in one module

`no-env-access` answers a different question from the rules above: where
configuration comes from.

| Rule            | What it rejects                                                                |
| --------------- | ------------------------------------------------------------------------------ |
| `no-env-access` | `process.env`, `Bun.env` and `import.meta.env` outside `**/env.ts` and a suite |

| Where           | What it is                                                              |
| --------------- | ----------------------------------------------------------------------- |
| `env.ts`        | the one module that reads the environment, and validates it             |
| a suite         | where a variable is _set_ for a spawned process, not read for its value |
| everywhere else | import the parsed value from `env.ts`                                   |

`env.ts` parses the whole environment through the repo's schema library — Effect
Schema or zod, per STACK — and throws on anything missing or malformed, at import
time. The two halves are one convention: the schema is what makes a missing
variable stop the process at startup, and the lint rule is what stops a second
place from reading around it. `process.env.PORT ?? "3000"` scattered through a
codebase is a deploy pointed at nothing that comes up green, and every default is
a fact about production written by whoever was editing that line.

The glob is `env.ts` exactly, in any directory, and deliberately nothing wider:
`env.client.ts` and `src/env/index.ts` are ordinary source files the rule still
grades. A repo that genuinely needs a second env module writes the switch-off and
its reason in its own `.oxlintrc.json`, which the repo contract's off-reason
walker holds to the same bar as any other — a decision a reader can find, rather
than a glob that forgave it silently.

The rule asks one question — **does this expression denote the environment
holder?** — and hangs every answer site off that one derivation, because a rule
deriving it twice catches a holder written one way and is silent on the next. The
holder is `process`, `Bun` or `import.meta`: read off the global object under any
of its four names, held by a `const` given one once, imported from `bun` or
`node:process` statically or dynamically. Off that, `env` is read as a member
(`process.env`), in brackets, in a substitution-free template, or by
**destructuring the holder** — `const { env: settings } = Bun` reads the
environment with no `.env` anywhere in the file — and is then handed on whole, or
written back into, each with its own diagnostic.

Two shapes are refused at the module edge rather than at a read, because by the
read there is nothing left to see: a named import of `env` binds it under a name
of the file's choosing, and `export { env } from "node:process"` — or `export *`
— creates no local binding at all while the far side imports a relative specifier
one file cannot read across. A re-export of anything else from the same module,
`export { cwd }`, is not laundering and is left alone.

So is a property called `env` on an object of the file's own, a parameter that
shadows `process`, another property of the holder (`const { argv } = process`),
and a key computed from a value, which has no name to read and is not guessed at.

#### What they do not see

A plugin reads one file at a time and has no type checker under it. Two
boundaries follow from that, and everything below is an instance of one of them
— written out because an undocumented limit is one people find by shipping past
it.

**Nothing crosses a module boundary.** A stand-in these rules recognise is one
whose import they can read in the file asserting on it. `export const send =
mock(…)` in a shared test-utils module, a local barrel that re-exports
`{ mock } from "bun:test"`, and `await import("bun:test")` all put the runner or
the stand-in on the far side of a boundary one file cannot see across. This is
the realistic gap: a suite that keeps its stand-ins in a helper gets none of
`no-mock-assertions`, and its call-log matchers are what is left holding the
line — which is why `toHaveBeenCalled` and `toHaveBeenCalledWith` are in the set
rather than only the counts.

**Every reach is one binding deep.** A name is followed to the `const` that gave
it its value, once, and a container is read at the slot written in the literal.
One step further in any direction and the answer is nothing: a nested literal
(`spies.deps.send`), a container behind a call (`Object.freeze({…})`) or a
factory's return value, a slot filled after the declaration, a `Map`, a second
name for the same container, or the call log itself lifted out
(`const log = send.mock`). The same limit is why `const { sleep } = Bun`,
`const later = setTimeout` and a namespace import of `node:timers` are past
`no-real-timers`, while the globals themselves — under all four of their names,
`globalThis`, `self`, `window`, `global` — and a named import of one are
refused.

Where a slot's final value is not the one written at the declaration, the reach
stops rather than guesses. A spread, a computed or repeated key, a getter, or
anything writing through the container (`spies.send = real`) all make the
literal a poor witness, and a rule that read it anyway would report a stand-in
that is not there by the time the assertion runs.

A **`let` given the holder** is the same limit and the same answer: `let p =
process; p.env.PORT` is past `no-env-access`, exactly as `let R = Reflect` is
past the reflect rules. The alternative is a rule that reports a name whose value
something later reassigned, which is a diagnostic about code that is not there —
and a repo can only be asked to keep a rule that is right about what it names.

**A key computed from a value** has no name to read: `expect(x)[matcher](1)` is
left alone, while `expect(x)["toHaveBeenCalledTimes"](1)` and
``expect(x)[`toHaveBeenCalledTimes`](1)`` both have one and are refused — a
template with no substitutions in it is a spelling, not a computation.

The one place a rule refuses rather than shrugs is a module specifier it cannot
read: `mock.module(import.meta.resolve("./x.ts"))` fails asking to be written as
a string, because "cannot tell one of ours from a package" is not a reason to
allow it.

One line can be two smells: `expect(send).toHaveBeenCalledTimes(1)` is both a
stand-in handed to `expect` and a call log asserted on, and it reports twice. A
directive names rules one at a time, so the escape from both is both names in
one — `oxlint-disable-next-line anti-slop/no-mock-assertions,
anti-slop/no-call-log-assertions -- <reason>`. As everywhere else here, the
reason is not optional; the suppression-hygiene gate holds every directive to
carrying one.

Ported from [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) (MIT);
`anti-slop/index.js` names the upstream commit this port is level with, because
that file is the one a consuming repo can read. Upstream vendors the rules into each repo; they live here
because oxlint's `jsPlugins` API is alpha and explicitly outside semver, so the
rule code and the linter's version have to move as one pin, which this package's
own pin is. `no-conditional-empty-object-spread` is deliberately not ported: with
`exactOptionalPropertyTypes` the conditional spread is the only type-legal way
to conditionally include a field in an option bag you do not own. Two more are
not ported either: `require-safety-comment-for-type-assertion`, whose goal the
native rule and the reason-carrying disable already deliver in a form that is
counted and checked rather than syntactic, and `no-module-mocking`, which knows
`vi` and `jest` but not `bun:test` — `no-local-module-mocks` below covers all
three runners, and refuses a stand-in over a module of ours rather than over a
package, which is where a fake belongs.

Upstream's opt-in Effect rule, `no-service-constructor-imports`, was evaluated
and declined: it keys on a `make<Capability>` naming convention, and a
convention settled for one repo's stack is not a base rule — the same reason
the choke rules above stay per-repo. There is nowhere else for it to go
either. The base enables every rule this plugin defines, and the suite requires
those two sets to be equal, so the plugin has no opt-in half to put it in.

These rules answer differently from upstream, because a rule at `error` across
the fleet must refuse something the author can change:

- **`no-known-value-widening`** does not call an anonymous object type a
  widening when it names exactly the keys of the literal below it. Upstream
  does, and its only escapes are deleting the return type or inventing a name
  for it — the opposite of what this repo asks for everywhere else. Nor does it
  call a record over a fixed set of keys one, or a dictionary looked up by a
  run-time key, for the reasons in the exemptions above.
- **`no-unknown-parameters`** leaves a rejection handler's reason, and
  **`no-unknown-returns`** a function type's promise of `unknown`, both above.

Upstream ships no fixture for a fixed-key record, a run-time-indexed
dictionary, a rejection reason or a function type's promise of `unknown`, so
`tests/anti-slop-upstream.test.ts` runs every upstream case unchanged and
records only the anonymous-object difference.

Two facts about how it is wired, both load-bearing:

- **The `jsPlugins` specifier is relative to `oxlint.base.json`**, so a repo that
  extends the base through `node_modules` resolves the plugin with no line of its
  own. There is nothing to scaffold per repo.
- **The plugin is JavaScript, not TypeScript.** Node refuses to strip types from
  any file under `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`),
  and this directory is inside `node_modules` for every repo that consumes it.
  `bun run typecheck` still checks it in this repo, through `checkJs` and JSDoc types.

`tests/anti-slop.test.ts` drives the unscoped rules with the real binary: a block of cases
per rule — alias chains, shadowed built-ins, type parameters bound by default,
permuted between two aliases and named for the aliases they shadow, the scope a
binding resolves in, and the clean tree each of those has to leave alone.
Upstream's own fixtures, for the six rules it ships tests for, run as a
differential oracle against this port in `tests/anti-slop-upstream.test.ts`.
`tests/anti-slop.test.ts` also asks the plugin and the base for
their rule names and requires them to match: a rule the base does not enable is
a rule no repo runs, and a name in the base the plugin does not define is a rule
nobody notices is missing. And it requires the tables in this section to name
the plugin's rules, each once, so no count or list in prose can drift from them.

`tests/anti-slop-test-support.test.ts` is the two rules of this plugin that the
suite scope turns on or off and no other suite grades there,
`no-chained-type-assertions` and `no-test-support-imports`; the scope's
switch-offs of `no-env-access` and `no-unnamed-effects` are graded with those
rules, in `tests/anti-slop-env.test.ts` and `tests/oxlint-base.test.ts`. It reads
that scope's globs off the base and grades a file under each of them as test
code, a source file, a story and a seed script as code that ships, and an
import of each support-file name the base carries as refused.

`tests/anti-slop-test-smells.test.ts` is the test-smell rules, which have a second
question to answer about every case — the base has to catch them in a
`.test.ts`, a `.spec.ts`, both `.tsx` spellings and both support-file names, and to say nothing about the
same source in a `.ts` or a `.tsx`, since a rule that fired everywhere is one
every repo would turn off. Most of its cases are the spellings that would
otherwise turn a rule off: an `as` on an import, a namespace, an optional link,
a global reached through `globalThis`, a matcher in brackets.

`tests/anti-slop-env.test.ts` is `no-env-access`, which has a third question
again: the base has to grade it in a source file, say nothing in an `env.ts` at
any depth or under a suite's suffixes and directories, and still grade
`env.client.ts`, `src/env/index.ts`, `test-utils.ts` and `src/testing/`. It also
takes the reason out from above each of the base's two switch-offs for it — found
by the `files` glob of the block that owns it, not by position — and requires the
contract's off-reason walker to find both: a plugin rule inside an `overrides`
block, which is what the fleet's own escape from this rule will be.

`tests/lint-policy.test.ts` is the same shape over the picks a file's position
decides, whichever of the two carriers states one: one tree under the shipped
base, a file per case, and an assertion about which of them drew what. It grades
the scoped bans on both sides of every glob — a hook at any depth, a name that
merely reads like one, a route under a hook and a hook under a route — every
spelling that reaches a banned name without importing it, and the **message**,
since a ban whose diagnostic does not name the pick the import lost to is a rule
the next person argues with rather than follows.

The harness in `tests/lint-fixture.ts` carries cases of its own, because a
plugin that throws and a config oxlint refuses both produce a run with no
diagnostics — which is exactly what a clean-tree case asserts.

### What the linter cannot see

oxlint ships `jest` and `vitest` rule sets, and none of them fire on a `bun test`
suite: they key off imports from `jest`/`vitest`, and these repos import from
`bun:test`. Turning them on produces a config that reports nothing and looks like
coverage.

So the properties those rules would have checked — that a case asserted
something at all, that nothing was skipped — are enforced by the JUnit greps in
the `test-suite` action instead, on the report of a run that actually happened.
That is the correct layer and the only one available for them. What the JUnit
counts cannot see is an assertion that is written and still cannot fail: one a
branch, a returning guard, a `catch` or an event can keep from running, which counts as an
assertion on every run that reaches it, and a `.toThrow()` any error passes.
Where an assertion sits is a fact of the syntax, so that half is the linter's,
in `no-unfailable-assertions` above.

## Architecture boundaries

A repository whose map names its subjects and the tables each of them owns runs
the [`architecture`](docs/gates/architecture.md) gate instead of what follows.

`eslint-plugin-boundaries` runs under oxlint's JS-plugin support. The element and
layer matrix is a per-repo fact and lives in `.oxlintrc.json`:

```json
{
  "jsPlugins": ["eslint-plugin-boundaries"],
  "settings": {
    "import/resolver": { "typescript": { "project": "./tsconfig.json" } },
    "boundaries/elements": [
      { "type": "domain", "pattern": "src/domain" },
      { "type": "http", "pattern": "src/http" }
    ]
  },
  "rules": {
    "boundaries/no-unknown-dependencies": "error",
    "boundaries/dependencies": [
      "error",
      {
        "default": "allow",
        "policies": [
          {
            "from": { "element": { "type": "domain" } },
            "disallow": [{ "to": { "element": { "type": "http" } } }],
            "message": "domain must not import http"
          }
        ]
      }
    ]
  }
}
```

Both settings keys are load-bearing:

- `import/resolver` is what turns an import specifier into a file path. Without
  it only specifiers carrying an explicit extension resolve; extensionless and
  `~/`-aliased imports resolve to nothing and every violation through them passes
  silently.
- `boundaries/no-unknown-dependencies` turns an unresolved import into an error,
  so a resolver that stops working announces itself instead of quietly disabling
  the layer matrix.

An element `pattern` names a folder, not a file glob: `src/domain` classifies
everything under it, while `src/domain/*.ts` matches nothing and leaves the files
unclassified.

## Design system

A product's design system is its stylesheet theme and its shared components
directory. `design-system.base.json` is what fails a page that steps outside
them. It runs `@shadcn/lint` under oxlint's JS-plugin support with six rules at
`error`, and each diagnostic names what to use instead, read out of the repo's
own theme and components:

| Rule                            | Refuses                                                                      | The diagnostic names                                                        |
| ------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `shadcn/no-raw-colors`          | a palette colour (`bg-pink-500`), or a colour the theme does not declare     | the nearest theme colours, or the declared list                             |
| `shadcn/no-arbitrary-values`    | an arbitrary value outside layout (`p-[13px]`, `text-[11px]`)                | the scale class with the same value (`p-3.25`)                              |
| `shadcn/no-restyle`             | a class on a shared component beyond placing it (`<Button className="p-4">`) | the component's sizes or variants, and margin or a parent's gap for spacing |
| `shadcn/no-inline-styles`       | `style={{ … }}` and `<style>`                                                | classes, and a CSS custom property for a value known only at runtime        |
| `shadcn/no-unknown-classes`     | a class the repo's own Tailwind cannot generate (`rounded-xll`)              | the class it most likely meant                                              |
| `shadcn/require-static-classes` | a component class built at runtime (`` `mt-${gap}` ``)                       | static class strings                                                        |

Which rules are on, and that a page may only place a shared component, is the
fleet's and lives in the base: `no-restyle` allows the `layout` category —
margin, width, position, visibility — and refuses colour, typography, spacing,
shape, effects and motion, which are the component's through its variants.
`no-arbitrary-values` allows the same category, as upstream's setup does:
Tailwind's spacing scale is continuous, so `w-[170px]` and `w-42.5` are one
value spelled two ways, and only the other six categories are theme tokens a
bracket can step around. `no-inline-styles` is off in the suite scope, the same
globs the [overrides](#overrides) give a suite's helpers: a fixture's style is
not a screen, and a DOM test environment loads no stylesheet. Everything keyed
to the repo's own paths is the repo's, in `.oxlintrc.json`:

```jsonc
{
  "extends": [
    "./node_modules/@gokayo43/dev-config/oxlint.base.json",
    "./node_modules/@gokayo43/dev-config/design-system.base.json",
  ],
  "settings": {
    "shadcn": { "ui": "~/components/ui" },
  },
  "overrides": [
    {
      "files": ["src/components/ui/**"],
      "rules": {
        // A shared component styles itself, and may need a structural value
        // such as ring-[3px]; these rules are about the pages that use it.
        "shadcn/no-restyle": "off",
        "shadcn/no-arbitrary-values": "off",
        "shadcn/require-static-classes": "off",
      },
    },
  ],
}
```

- `settings.shadcn.ui` is the import prefix the shared components are imported
  through, and `componentImports` takes regexes for any more. A repo with a
  `components.json` has its alias read from there instead. With neither, only a
  `components/ui` or `src/components/ui` directory under the package root is
  recognised, and `no-restyle` and `require-static-classes` see no component
  anywhere else.
- The override is upstream's own adoption setup: `no-restyle`,
  `no-arbitrary-values` and `require-static-classes` are off where the
  components are written, and `no-raw-colors` and `no-inline-styles` stay on
  there. It is a switch-off, so
  it carries its reason like any other
  ([the repo contract](docs/gates/repo-contract.md)).
- A value known only at runtime goes through a custom property and a class
  that reads it, `style={{ "--panel-width": … }}` with `w-(--panel-width)`.
  React's types refuse that key, and the cast upstream documents is one the
  oxlint base refuses, so a repo names
  [`css-custom-properties`](docs/exports/css-custom-properties.md) in its
  `compilerOptions.types`.
- The theme is found rather than named: without `components.json`, it is the
  stylesheet under the package root that imports `tailwindcss` and declares the
  most colour tokens. `no-unknown-classes` asks the repo's own installed
  `tailwindcss` which classes exist.
- A repo that writes its own `shadcn/no-restyle` entry, for per-component
  `contracts` or its own `message`, **restates `allow: ["layout"]`** in it: a
  rule's options in the repo's config replace the base's rather than merging
  with them (probed, oxlint 1.80.0). Leaving it out makes the rule stricter, not
  looser — every margin on a shared component starts failing.

The base names the plugin by a bare specifier, so it resolves from the repo's
own install: `@shadcn/lint` goes in the devDependencies of the manifest that
declares this package. A repo extending the
base without the plugin installed fails to load its config rather than linting
without the rules.

Whether a repo owes the base is not its call: the repo contract refuses a tree
with `tailwindcss` in any manifest whose `.oxlintrc.json` does not extend it.

## Formatting

[`bun-tools fmt`](docs/commands/bun-tools.md) formats as oxfmt does and reads
its configuration file. That file has no `extends`, so it is copied into each
repo as `.oxfmtrc.json`:

```json
{ "printWidth": 100 }
```

100 is also the default; writing it down pins the width against a default
that could move.

## knip

Only a TypeScript or JavaScript knip config can import from a package, so repos
use `knip.ts` rather than `knip.json`:

```ts
import type { KnipConfig } from "knip";
import { base } from "@gokayo43/dev-config/knip.base.ts";

const config: KnipConfig = {
  ...base,
  entry: ["src/router.tsx", "src/routes/**/*.tsx"],
  project: ["src/**/*.{ts,tsx}"],
};

export default config;
```

Everything knip keys off file paths stays local — a base glob that matches
nothing in the consuming repo is itself reported as a configuration hint.

The base also exports `mutationLaneDependencies`, the two packages a repo
running [the mutation lane](docs/gates/mutation-lane.md) declares and knip would
otherwise report as unused. A repo that runs the lane spreads it into its own
`ignoreDependencies`; the names live in one place and the spread stays per-repo,
because `treatConfigHintsAsErrors` makes an ignore matching no declared
dependency an error — carrying it in the base would fail knip in every repo that
does not run the lane.

The knip peer range starts at 6.38, the first release that follows
`.oxlintrc.json`'s `extends` into this package. From there knip counts the
package as used, and with it the `@shadcn/lint` the package declares as a peer,
so a repo extending [the design-system base](#design-system) ignores nothing for
it, and an ignore of it is a configuration hint (probed, knip 6.37.0 and
6.38.0). knip opens `.oxlintrc.json` by itself only in a repo that lists
`oxlint`, which the contract refuses, so the base switches that reading on with
`oxlint: true`. Without it, a lint plugin of the repo's own and the packages it
imports are reported as unused.

## Tests and coverage

`bunfig.toml` cannot be extended across packages, so this block is copied into
each repo:

```toml
[test]
preload = ["./node_modules/@gokayo43/dev-config/to-match-object.ts"]
coverageThreshold = { lines = 0.75, functions = 0.75 }
coverageSkipTestFiles = true
```

The preload makes [`toMatchObject` compare every place, dates included](docs/exports/to-match-object.md),
which Bun's own does not, and the [repo contract](docs/gates/repo-contract.md)
refuses a suite that does not load it.

The threshold is declared here and applied by the `--coverage` the
[test-suite](docs/gates/test-suite.md) action passes — which is also why
`[test] coverage` in a repo's own bunfig is refused rather than merely
unnecessary — either spelling, since `false` vetoes CI's flag outright; that
page has the argument.

The CI run exits non-zero below the threshold, which is what makes it a gate
rather than a report. Two properties of it cost a probe to discover: the breach
is not printed — a run that reports every test passing and still exits 1 is
this — and the threshold is applied to **every file**, not to the total. So the
floor goes below the least-covered file, and a repo whose summary line reads 86%
can still be failing on one file at 64%.

0.75 is a floor, not a target: it is set at or below what the repo already
covers, and it is raised only after the coverage is there. A floor above current
reality is a red CI run that teaches everyone to ignore red CI runs.

What coverage cannot say is whether the suite would have noticed had the line
been wrong. [The mutation lane](docs/gates/mutation-lane.md) asks that, over the
domain files a branch changed, and `mutation-floor` is the same paragraph again
for the number it publishes.

**Page tests in a real browser** run under Vitest's browser mode, beside
`bun test` for everything else. The stack denylist denies `vitest` because
`bun test` is the runner, so a repo with such tests names it in its
`stack-allowlist` with that as the reason: `vitest -- page tests run in a real
browser`. Those tests never reach the test-suite gate's JUnit and coverage
checks, so the repo's own browser job holds them, failing on a case that fails,
is skipped or asserts nothing. The repo also sets `mutation-tests`, because the
mutation lane's walk of the project would otherwise load its browser test files
into a plain `bun test`.

## Renovate

`default.json` at this repo's root is a shareable preset. Consuming repos are one
line:

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["github>gokayo43/dev-config"]
}
```

The preset runs weekly, holds every release but this organisation's own for the
release-age window, opens a vulnerability fix at once
([Version policy](#version-policy) has both), groups patch, minor, pin and
digest updates into one PR per week that merges itself once its checks are
green, opens majors as plain PRs to read, keeps lockfile maintenance on, and
pins GitHub Action digests. Renovate pushes to an open PR only inside that
weekly window (`updateNotScheduled: false`). Left at its default, it rebases an
open PR whenever the base branch moves, and every push runs the PR's CI again.

Three families move as a unit rather than as packages. Every `expo*`,
`@expo/*` and `react-native*` pin belongs to one Expo SDK release, and a partial
bump builds and then fails on a device, so they group into one "Expo SDK" PR that
never merges itself. `better-auth` and its `@better-auth/*` plugins are versioned
in lockstep, and a plugin ahead of its core fails at import. `oxlint`,
`@oxlint/plugins` and `oxlint-tsgolint` move in one "oxlint" PR, and `oxfmt` in
an "oxfmt" PR that waits for someone to run the formatter on its branch. Those
two serve the repos that do not lint and format with `bun-tools` yet: this
preset reaches every repo the day it lands, and the rest of the package only
when a repo moves its pin (dev-config#269).

The preset leaves an `@oven/bun-*` package that a repo pins itself
([The bun-tools command](docs/commands/bun-tools.md#where-the-program-comes-from))
where it is. Its version is this package's, so it moves by hand with the pin.

The `gokayo43/dev-config` and `gokayo43/dev-config-db` pins move in a
"dev-config" PR of their own, never in the week's group: the branch
`renovate/by-hand/dev-config` for every move but a major, which gets a branch
of its own. Neither merges itself: a pin carries gate code, and moving it is that
repo's own change under its own gates. Each waits for whoever moves the pin,
who either takes its branch as the start of the change or moves the pin on a
branch of their own, after which Renovate closes it.

The limit of three open PRs (`prConcurrentLimit`), and of two opened per hour
(`prHourlyLimit`), never holds a patch, minor, pin or digest update, whichever
group it lands in and whether its PR merges itself or waits for a reader: three
PRs left unread would otherwise stop the week's group, or the non-major moves
of the Expo SDK and dev-config groups, from being opened at all. It holds every
other update, majors and lockfile maintenance most often, so an Expo SDK
release, which is a major of `expo`, and a major of a dev-config pin open only
while fewer than three PRs are open. The exempt PRs still count toward those
three.

The file is named `default.json` because that is the name Renovate resolves for a
bare `github>owner/repo`; `renovate.json` as a preset name is deprecated.

This repo consumes its own preset: the `renovate.json` beside `default.json`
extends it as above, so the policy the fleet inherits is the policy this repo is
held to. The two files are not the same subject — `default.json` is what other
repos extend, `renovate.json` is this repo extending it. It adds two rules on
packages only this repo chooses the version of. The `@oven/bun-*` packages move
in one "bun-tools" PR that never merges itself: a new Bun can find or format
what the last one did not, and someone then has to run the formatter on the PR's
branch and commit what it wrote, which Renovate never does. `@oxlint/plugins`
moves by hand in the same PR.

### Which PRs wait for a person

A PR the preset does not let merge itself has a branch named
`renovate/by-hand/<topic>`, and every other PR has `renovate/<topic>`. These
wait for a person: majors, lockfile maintenance, replacements, rollbacks, the
first pin of a digest, both dev-config pins, the Expo SDK and `oxfmt`. A
vulnerability fix waits when its package or its kind is on that list, and
otherwise merges itself on a branch without the prefix. The text of a `by-hand`
PR says that Renovate never merges it, and that it may not have been tested.

A repo that tests only what lands reads the name in its workflow
([Testing only what lands](#testing-only-what-lands)), so a branch that merges
itself must never carry the prefix. Renovate cannot derive the one from the
other, so a repo's own `renovate.json` sets the two together, in `packageRules`,
where its rules come after the preset's, or in `vulnerabilityAlerts`, which
overrides every rule:

| Self-merge | Set                                                        |
| ---------- | ---------------------------------------------------------- |
| off        | `"automerge": false, "additionalBranchPrefix": "by-hand/"` |
| on         | `"automerge": true, "additionalBranchPrefix": ""`          |

Self-merge switched on without clearing the prefix lands updates that no check
ran on. Switched off without the prefix, the PR is tested although its landing
tests it again, and it stops a group it shares from merging itself, because
Renovate merges a PR only when every update in it may merge itself. With the
prefix it leaves that group for a branch of its own.

Renovate also opens PRs that are no update, and no rule reaches those: the one
that first adds `renovate.json` (`renovate/configure`), and one that rewrites it
(`renovate/migrate-config`) where a repo turns `configMigration` on. They wait
for a person without the prefix, so they are tested.

### The pinned-binary custom manager

Every other pin in these repos sits somewhere a manager already looks. A released
binary pinned by tag and archive checksum sits in a `run:` block, which no
built-in manager reads, so the preset adds a `customManagers` entry — one entry
for every tool pinned this way, because the dependency names itself in a comment
directly above the pair:

```json
{
  "customType": "regex",
  "managerFilePatterns": [
    "/^\\.github/workflows/[^/]+\\.ya?ml$/",
    "/^\\.github/actions/[^/]+/action\\.ya?ml$/",
    "/^\\.github/actions/_lib/[^/]+\\.sh$/"
  ],
  "matchStrings": [
    "# renovate: datasource=(?<datasource>\\S+) depName=(?<depName>\\S+)\\s+\\w+_VERSION[:=] ?(?<currentValue>v\\S+)\\s+\\w+_SHA256[:=] ?(?<currentDigest>[0-9a-f]{64})"
  ]
}
```

```yaml
env:
  # renovate: datasource=github-release-attachments depName=owner/tool
  TOOL_VERSION: v1.2.3
  TOOL_SHA256: <sha256 of the release archive>
```

A tool more than one caller needs, or one a command runs outside any workflow,
is fetched by a shell library under `.github/actions/_lib/` instead, and the pin
goes there — beside the fetch, so it is written once however many callers there
are, and where the manager's pattern already moves it. The one manager reads a shell
assignment as readily as a YAML key:

```sh
# renovate: datasource=github-release-attachments depName=owner/tool
TOOL_VERSION=v1.2.3
TOOL_SHA256=<sha256 of the release archive>
```

Two live ones sit there. `_lib/k6.sh` is the one k6 the
[`capacity-ramp`](docs/commands/capacity-ramp.md) command runs, and each result
records its version, since a ramp is only comparable with another ramp of the
same k6. `_lib/shellcheck.sh`: the `shell-scripts` gate over a repo's tracked
scripts, and this repo's own pass over the scripts inlined in its composite
actions — and what the pin buys is
[docs/gates/shell-scripts.md](docs/gates/shell-scripts.md)'s "Which shellcheck".

The shape above is illustrative on purpose: this file is not in the manager's
patterns, so a real version and checksum written here would be the one pin
nobody moves. The live ones sit in `.github/actions/secret-scan/action.yml`,
`.github/actions/lint-workflows/action.yml`, `.github/actions/_lib/k6.sh` and
`.github/actions/_lib/shellcheck.sh` — all of which the patterns cover, and they
cover the next tool without touching the preset.

One pin does live in this README and is managed: the `GITLEAKS_VERSION=` line in
the local install snippet below, which carries no checksum and has a second,
tiny manager of its own. That manager is in the preset, so it reads a
`GITLEAKS_VERSION=` line in every `README.md`, at any depth, of every repo that
extends it.

The datasource is what makes this safe. `github-releases` would move the version
and leave the checksum, and a version bumped past a stale `sha256sum -c` fails
every CI run until someone hashes the archive by hand.
`github-release-attachments` instead searches the current release for the file
the current checksum belongs to — matching the line in `*_checksums.txt` — then
reads the same file's line out of the new release's checksums file. The version
and the checksum are one dependency with one `replaceString` spanning all three
lines, so they cannot land apart.

Finding the release means `currentValue` has to be a tag: a bare `8.30.1` is a
404 on `releases/tags/`, which drops the update. So the pin is written `v8.30.1`
and the URL strips the prefix for the asset name.

### Gating this repo

This repo runs its own gates on itself, from the working tree — a gate its
author's repo cannot pass is a gate nobody should be asked to — and then
typechecks, lints, formats and tests the code that implements them, parses every
JSON file, validates the preset, checks the Lighthouse budget, and lints the half
of it that executes.

Five facts are structural, and `ci.yml` names them. Three are exemptions of the
repo contract: the configs inherit from this repo's own bases by relative path
because a package cannot extend itself by name, CI is that file rather than a
call into `check.yml` because a commit cannot pin its own SHA, and there is no
runtime environment to shape. Two are gates this repo does not run on itself.
There is no mutation lane, because this repo is gate scripts with no pure
domain layer to mutate, and its suite drives that gate against fixture
repositories instead. And the test-suite action is substituted, because its
seal's network namespace does not reach the Postgres, MySQL and Redis this
suite needs on the host's loopback, which drops the seal, the junit report and
the two checks over it that refuse a skipped test and an assertion-free one:
this repo is the one repo not held to them (dev-config#58).

The gates are TypeScript under `.github/actions/*/`, and `bun run test` is what
proves each one refuses a violating tree and passes a clean one — the suites
build a real git repository per case, because the gates ask git what is tracked
and what is ignored. Every other repo's gate is only as honest as that suite.
The repositories lie in the checkout's own `.test-scratch/`, which a run empties
when it starts, so a checkout takes one run at a time and refuses a second.

The replay suite needs a real Postgres, since what it asserts is what two
databases end up holding, and so do the request-timing Bun.sql and TanStack
Start suites, since what they grade is what Bun.sql and drizzle do against
one. They create and **drop** databases on whatever they are pointed at, so
`TEST_DATABASE_URL` is required and the suites refuse to guess —
`tests/postgres.ts` is its one reader. There used to be a `localhost:5432`
default, on the argument that a suite naming its own databases costs a stranger
nothing; that stopped being true when `localhost` became a box running the
fleet's stacks and its CI runners. Locally:

```sh
docker run --rm -d -p 127.0.0.1:5497:5432 -e POSTGRES_PASSWORD=postgres postgres:16-alpine
export TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5497/postgres
```

CI runs the database gates' suites (replay, backfill, semantic fixtures and
database) on Postgres 18 as well, and `postgres:18-alpine` in the line above does
that here. On a machine whose `pg_dump` is older than the server, the gates use the
one inside its container ([db-gate.md](docs/gates/db-gate.md)), so the server has
to be a container on this machine.

Two runs may share one server: every name either the suite or a gate puts on it
carries what tells the runs apart — the process for the suite's own databases,
and the checkout being worked on for the three a gate builds for itself
(`upgrade_path_<digest>`, `semantic_fixtures_<digest>` and `backfill_<digest>`).

The limiter conformance suite needs a Redis, since what it grades is a bucket
shared by two processes and a limiter whose Redis is gone. It **flushes** what it
is given, and is required for the same reason and refuses to guess for the same
reason. A default address is how a suite wipes the Redis four stacks on one box
were sharing.

```sh
docker run --rm -d -p 127.0.0.1:6390:6379 redis:7-alpine
export TEST_REDIS_URL=redis://127.0.0.1:6390
```

The request-timing mysql2, Elysia, Next.js and tRPC suites need a MySQL, since
what they grade is what mysql2 and drizzle do against a real server, and the
Elysia and Bun Redis suites the Redis above. They
create and **drop** a database of their own on the MySQL and write their keys
under a prefix of their own on the Redis. The prefix keeps their keys apart
from each other's, not from the limiter conformance suite, which flushes the
same Redis between its cases, so two runs that share one Redis can wipe each
other's keys: give each run a Redis of its own. `TEST_MYSQL_URL` is required
and refuses to guess for the reason the Postgres does:

```sh
docker run --rm -d -p 127.0.0.1:3417:3306 -e MYSQL_ROOT_PASSWORD=mysql --tmpfs /var/lib/mysql:size=1g mysql:8.0.42
export TEST_MYSQL_URL=mysql://root:mysql@127.0.0.1:3417/mysql
```

All three publish on `127.0.0.1` explicitly: a bare `-p 5432:5432` binds `0.0.0.0`,
and Docker's forwarding rule answers it on the box's public address whatever
`ufw` is set to.

The run container's suite starts its containers itself, so it needs no address,
only `flock` of util-linux and a Docker this user may use, on this machine's own
kernel, and so does the suite of its prepared data. Both also run cases under
`node`, 24 or later, and pull the Redis, MySQL, MariaDB and Postgres images they
name where they are missing. The first one's user must not be root, and must not
be whom Docker's root is mapped to.

The invariant sweep's suite and the count budget's browser suite drive a real
browser against a real server, because what those fixtures claim is a browser
fact. The count budget's ceiling rule is not, and its properties run without a
browser. Nor is what the sweep decides once it holds the facts, whose cases run
without one too. Both need Playwright's chromium, which CI installs and a machine gets
with:

```sh
bunx playwright install chromium-headless-shell
```

Where the browser then misses a shared library, `--with-deps` installs it, with
`sudo apt-get`.

The test-suite gate's own suite needs bubblewrap, allowed to create a user
namespace, because what it grades is the network namespace the gate seals a run
in, and a machine without it fails that suite with the gate's own message. The
kept copies' suite needs it too, for a folder that is read-only. The file lock's and the dev server's suites need passwordless `sudo`, to mount a
`/proc` that hides other users' processes. The dev server's suites also start
real Postgres containers, so they need Docker, reached as `docker` or `sudo -n
docker`, and the Postgres image they pin, `postgres:16-alpine` at the digest in
`tests/dev-server-fixture.ts`. The test-suite gate is the one gate
here whose subject is not a module, so its cases extract the step out of the
shipped `action.yml` and drive it over test suites of their own.

The linting is the `lint-workflows` action — actionlint, pinned by version and
archive checksum exactly like gitleaks, with shellcheck over every `run:` block.
It runs here from the working tree, and `check.yml` runs it for every consuming
repo, so a scaffolded repo's own workflows are held to the same schema and the
same pins as this one's. One key it is told to pass over, `background: true` on a
step, which GitHub has had since 2026-06-25 and v1.7.12 refuses.

actionlint only understands workflows: handed an `action.yml` it reports a
workflow with no `jobs`. So the composites get a pass of their own, asserting
what silently breaks them — a `run` step with no `shell` never runs the script
it carries — and the scripts inlined in them go through the pinned shellcheck,
with `--shell=bash` because an extracted `run:` block has no shebang. The shell
libraries those blocks source are not extracted from anything, and are read by
the `shell-scripts` gate along with every other `*.sh` in the tree.

actionlint is also silent on a floating tag, so the action carries a second step
that reads every `uses:` in the workflows, in the composite actions, and in
`extra-paths`, and fails anything whose ref is not a 40-character commit SHA. A
tag is a name its owner can repoint at any commit, including after the version
was read here. Only a local `./…` reference is skipped, because it is this
repo's own tree at this commit and has no ref to pin.

The same step holds every service to a capped tmpfs over each path its image
declares a volume at, for the reason "Where it runs" gives. It asks the runner's
Docker for those paths, pulling the image first if the runner does not hold it.

The images a job runs are read the same way: a `docker://` action, a job's
`container:` in either spelling, every `services.*.image`, and the `runs.image`
of a Docker container action. Each is held to the digest rule — `@sha256:` and
not a tag — since an image is as much of a dependency as an action is, and its
tag moves whenever it is repushed. An action's `runs.image` that names a
`Dockerfile` is skipped: that is a build from this tree at this commit, with no
registry reference to pin.

There is no standalone `renovate-config-validator` package on npm; the binary
ships inside `renovate`:

```sh
npx --package renovate renovate-config-validator --strict --no-global default.json
```

`--no-global` is load-bearing. Handed a filename the validator assumes
self-hosted global configuration, and in that mode a global-only option like
`binarySource` validates clean — in a shared preset every repo extending it
would drop the option on the floor. `--strict` makes warnings and a pending
config migration exit non-zero rather than print.

## One dev server per worktree

`dev-server.ts` is a root module a repo **runs** rather than imports:
installing this package puts a `dev-server` binary in `node_modules/.bin`, so
every worktree of the repo has the same seven commands without a script of its
own. It boots the checkout's app from the repo's recipe, with an empty Postgres
of its own where the recipe names one, so an agent can drive a change in a
browser and stop it again with one command each. Five modules sit beside it.
`dev-server-recipe.ts` holds the `Recipe` and `RecipeContext` types and nothing
else, and is the one a consuming repo imports. `dev-server-derive.ts` is the
half that can be answered without a machine: what a worktree's boot is called,
which port it gets, what a recipe, a record and the machine file have to be,
and what the boot's environment is. `dev-server-registry.ts` is the registry's
file store: where each file of a boot lives, how a record is read and written,
and how a run's log is read. `dev-server-holdings.ts` reaches what a boot holds:
Docker, the Postgres handshake, the signals to a process group and the count
against the cap. `docker.ts` runs the `docker` command line, for the run
container and the workflow gate too.

| Command                     | What it does                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `bun run dev-server up`     | stops what this worktree runs, boots it afresh from the recipe, waits until it answers HTTP, prints its URL      |
| `bun run dev-server down`   | stops it (SIGTERM to its process group, SIGKILL ten seconds later), then removes its database; exit 0 either way |
| `bun run dev-server status` | every boot this user has, in any repository: branch, port, pid, process, HTTP, container and idle time           |
| `bun run dev-server url`    | this worktree's URL, or exit 1 when nothing is up                                                                |
| `bun run dev-server env`    | the path of the file holding this boot's variables, or exit 1 when there is no boot                              |
| `bun run dev-server logs`   | the tail of this worktree's log; `-f` follows it                                                                 |
| `bun run dev-server sweep`  | stops and forgets the boots of worktrees that are gone, and removes containers no record claims                  |

Stdout is the answer (a URL, a path, the table, log lines), and everything a
person reads rather than pipes goes to stderr. So `open "$(bun run dev-server
url)"` works, and `up` in a script hands back a URL rather than a paragraph. A
command refuses an argument it does not take rather than ignoring it, and it
does so before it reads anything off the machine: a typo outside a repository
prints the usage rather than git's complaint. `status` and `sweep` are about
every boot of the user, so they run from any directory, checkout or not; the
other five are about the worktree they run in.

On a machine where nothing has booted, every command answers as it would with
no boot (`down`, `status` and `sweep` exit 0, `url`, `env` and `logs` exit 1)
and creates nothing.

**Linux only.** The child is put in a session of its own with util-linux
`setsid`, the build lock is util-linux `flock`, and the proof that a recorded
pid is still the process this tool started is read out of `/proc`. None of the
three exists on macOS. Nobody on this fleet runs one, so there is no second path
here rather than an untested one.

### The recipe

A repo says how its app starts in `dev-server.recipe.ts` at its root, whose
default export is a `Recipe`:

```ts
import type { Recipe } from "@gokayo43/dev-config/dev-server";

export default {
  prepare: ["bun run db:migrate", "bun run db:seed", "bun run build"],
  serve: "bun .output/server/index.mjs",
  database: {
    image:
      "postgres:16-alpine@sha256:20edbde7749f822887a1a022ad526fde0a47d6b2be9a8364433605cf65099416",
  },
  env: ({ stateDir, secret }) => ({
    AUTH_SECRET: secret("auth"),
    UPLOAD_DIR: `${stateDir}/uploads`,
  }),
} satisfies Recipe;
```

- `serve` (required) is a command line that starts the app. It must bind
  `$PORT` on `$HOST`.
- `prepare` is a list of command lines run in order before `serve`, each to
  completion, such as a migration, a seed and a build. A failing one fails the
  boot.
- `database` is `{ image }`, a Postgres image pinned by digest. Postgres is the
  only kind because it is the only one a consumer needs.
- `env` is a function from `{ stateDir, secret }` to the extra variables the app
  needs, as a plain object of strings. `secret(name)` is 32 random bytes as hex,
  made for this boot and the same for the same name within it. `stateDir` is a
  directory of this boot's own, mode 0700, emptied at every `up`.

Where the file is absent the recipe is `{ serve: "bun run dev" }`, so a
template repo whose `dev` script binds `$PORT` on `$HOST` needs no recipe.
Command lines run through `sh -c`. The default export is checked when `up`
reads it, before anything starts: an unknown key, an empty command, an image
without a digest, or an `env` that is not a function is refused with the field
named. So is what `env` returns, when it is not a plain object (a promise, a
Map or a class instance), or when one of its variables is not a string, is not
a variable name, collides with a name the tool sets or passes through, or has a
value the values file could not hand back unchanged (see The environment). The
export `@gokayo43/dev-config/dev-server` holds types and nothing else, so a
recipe that imports a value from it fails to type-check rather than at run
time. The type only helps while the recipe is written, and the check is what
holds when it is run.

**`bunfig.toml` must set `env = false`, and `up` refuses a repo where it does
not.** Without it Bun fills every variable the caller did not pass from the
dotenv files of the directory it starts in, in the tool's own process and in
every `bun` below it, and no flag given from outside reaches the inner process
(measured, Bun 1.4). Bun reads `bunfig.toml` from that same directory, so the
root's setting does not reach a `bun` a serve command starts in a workspace
below it, by `cd apps/web` or by `bun run --filter web`. So `up` also refuses
when any directory of the worktree, `node_modules` and `.git` excepted, holds a
file Bun loads as dotenv and has no `bunfig.toml` of its own that sets
`env = false`, and names the file. The files Bun loads are `.env`, `.env.local`,
and `.env.development`, `.env.production` and `.env.test` with their `.local`
forms, depending on `NODE_ENV`, which a recipe may set; `.env.example` is not
one. The root's `bunfig.toml` sets `env = false` whether or not it has a dotenv
file. A boot whose environment a `.env` beside the checkout can change is not
the boot the recipe describes, and a `.env` that points at a live database makes
it that database's client.

### What `up` does

**Every `up` is a fresh boot from the files as they are now, on an empty
database.** Under the worktree's lock it:

1. stops what this worktree runs: its process group where the record proves it,
   and its container where the container's labels prove it;
2. counts the user's other boots, and at the cap takes the place of one whose
   lease has run out, or refuses (see The cap, the build lock and the lease);
3. starts the container where the recipe names a database, and waits until
   Postgres answers its handshake on the published port;
4. starts one child in a session of its own and records it, and the child runs
   each `prepare` under the user's build lock, then `serve`, with the output of
   both in the worktree's log;
5. waits for the first HTTP answer, the wait covering `prepare`, and prints the
   URL.

Rebuilding on every `up` costs the repo's build time, which is chosen over
recording what a boot was built from and comparing: that would be faster and can
miss a changed input. `url` starts nothing, so a script that only needs the
address calls `url` rather than `up`.

`up` waits two minutes for the first HTTP response before it gives up, and it
stops waiting the moment the child exits rather than sitting out the clock.
Either way it stops the child, removes the container, forgets the record, says
that nothing of the boot is left running and prints the last 40 lines its own
run wrote to the log. `DEV_SERVER_READY_TIMEOUT_MS` shortens the wait and is
read before anything is started, which is what this repo's own suite sets. The
log is appended to rather than truncated, with a dated header per run, so a boot
that fails on its first line does not destroy the log somebody came to read. A
run's lines are read from the byte its header ends at, so whatever an earlier
run printed, multi-byte characters included, never moves them.

### The environment

`prepare` and `serve` receive exactly these names, and nothing else of the
caller's environment:

- `PATH` and `HOME`, from the caller;
- `PORT`, `DEV_PORT` (the same number), `HOST=127.0.0.1` and `SITE_URL`, which
  are `project-template`'s names;
- `DATABASE_URL`, only with a database, naming the container this `up` started
  with a password made for this boot;
- what the recipe's `env` returns;
- `TMPDIR` and `RUNNER_TRACKING_ID`, where the caller has them. The CI runners
  set `TMPDIR` so that fixed, shared temp directories are not owned by another
  user, and GitHub's runner finds a job's leftover processes by
  `RUNNER_TRACKING_ID`.

An agent's shell carries tokens and the addresses of live systems, and a boot
that inherited them could reach a party outside the machine. Since no recipe
field can set a name the tool sets, `DATABASE_URL` always names this boot's own
database.

Every value but `PATH`, `HOME`, `TMPDIR` and `RUNNER_TRACKING_ID` is also
written to a file in the registry, mode 0600, as `NAME=value` lines. `env`
prints its path, which is where an agent reads a sign-in value the recipe made
with `secret`, and a CI job appends it to `$GITHUB_ENV`. **A value the file
could not hand back unchanged is refused**, naming the variable: one holding a
line break, a NUL, `#` or `$`, one that starts with a quote, and one that starts
or ends with a space. Measured against Bun's dotenv reader, it trims the spaces,
ends a value at `#`, strips the quotes and expands `$NAME`; `$GITHUB_ENV` reads
the line as it is, so a value safe for one is safe for both.

`HOST` is a request rather than a guarantee, so `up` asks the machine once the
boot answers: if the port also answers on `127.0.0.2` or on any of this
machine's real addresses, the app is binding every interface instead of
`$HOST`, and the boot is stopped. A dev server reachable from the LAN is
somebody else's code running on this machine's ports.

### The database

The container is `docker run` of the recipe's image, named
`dev-server-<tag>` with the worktree path's tag, carrying the label
`dev-server.registry` with the registry's path and the label
`dev-server.worktree` with the worktree's. It publishes Postgres on
`127.0.0.1` only, on a port Docker picks: Docker's NAT bypasses ufw, so a
publish on every interface is a database reachable from the internet. It has a
1 GB memory cap with no swap beyond it, so a boot cannot take the memory the
live sites run in. Its data is on a 512 MB tmpfs at `/dev-server/pgdata`, a path
of the tool's own handed to the image as `PGDATA`: the images disagree on their
own default (Postgres 18 moved it, and its entrypoint refuses a mount at 16's),
and naming the path is what lets one run start every major. Its password is
random per boot and goes in through an `--env-file` that is deleted once the
container has started, so it never appears in a process list.

`up` calls `docker` where the user may, and `sudo -n docker` otherwise, and
asks only when a boot has a container to ask about: a recipe that names no
database never needs Docker. Where neither answers, a command that needs a
container fails and says why each did not; `sweep` still collects records, says
that containers were not checked, and exits 0.

**A container is touched only when both labels prove it is this worktree's.**
A container carrying this worktree's name with another worktree's label, or
another registry's, is a tag collision or somebody else's database, and every
command that would act on it refuses and names whose it is; `status` shows it
as `not ours`.

### The registry

**One directory per user holds every record, log, lock, values file and state
directory, whatever repository the boot belongs to**:
`$XDG_STATE_HOME/dev-server`, or `~/.local/state/dev-server` where
`XDG_STATE_HOME` is unset, mode 0700, with the records, the logs and the values
files 0600 as well, because a log holds whatever the app printed and a values
file holds its secrets. The cap is a count of a user's boots, so the records
have to sit where every repository's `up` sees them. CI's user has a registry of
its own, so an agent's forgotten boot never fails a CI run.

A record holds `format: 1`, the worktree, the branch, the port, when the boot
started, whether the recipe names a database, and the child by pid, boot id and
start tick once it has been spawned. From being let in under the cap until
then it names the `up` itself in the same way, and `status` shows the boot as
`starting`. The container is not in it: it is found by its name and proven by
its labels. The record is written whole and moved into
place, and `up` writes it before each thing it starts: whether there is a
database before the container, the child before the child does anything. The
child waits on its stdin for `up` to say go, and `up` says it only once the
child is recorded, so an `up` killed between the spawn and that write leaves a
child that exits without running anything. An `up` killed after `docker run`
leaves a container that the next `up` or `down` finds by its name and labels,
or `sweep` by its labels.

**The registry is shared by repos pinned to different releases, so a record
carries its format.** A JSON object whose `format` is not this release's is
another release's record: it counts toward the cap, `status` lists it as
written by another release, `sweep` never removes it or its container, and a
command in its worktree refuses and names the format. A file that is not a JSON
object with a `format` is junk.

**Identity is the worktree, never a name derived from it.** The record and the
log are `<directory-slug>-<tag>.json` and `.log`, where the slug of the
worktree's directory name is for a reader and the tag is a hash of the
worktree's own path. Every command also checks the `worktree` field of what it
reads and refuses a record naming a different checkout, because a 32-bit tag is
short enough to owe that check.

One unreadable record does not take the tool down with it. `status` lists it as
junk with its path, `sweep` collects it, and the other commands say so on stderr
and carry on as if it were absent. `down` without a readable record still looks
for the worktree's container and removes it where its labels prove it ours.

`XDG_STATE_HOME` and `DEV_SERVER_MACHINE_FILE` move the registry and the machine
file. This repo's suite sets both, so its boots and counts never meet a real
user's.

### The cap, the build lock and the lease

**The machine's file `/etc/dev-server.json` holds `maxBoots`**, the number of
boots one user may run at once, with or without a database, **and
`leaseMinutes`**:

```json
{ "maxBoots": 2, "leaseMinutes": 60 }
```

Both keys are required and both are whole numbers of at least 1. Where the file
is absent they are 1 and 60. A machine sets `maxBoots` from what one boot costs
it beside what else it runs: a boot of a built app with its database is a few
hundred megabytes, and a browser driving it adds about a gigabyte. The count is
taken under a lock across the whole registry, so `up`s racing in several
repositories cannot all count the same boots and all start.

**A record counts toward the cap only while it holds something**: its `up` is
still starting it, its child is alive, or its worktree's container exists. A
record that keeps only a port, because its boot died or a refused `up` kept the
claim, does not count. Another release's record always counts, since this
release cannot read what it holds.

At the cap `up` refuses, naming each holder's worktree, its age, how long it has
been idle and whether it answers, and tells the agent what to do: run `sweep`,
and if `up` is still refused, report that and stop. It never stops another
worktree's boot itself.

**One `prepare` runs at a time per user**, under `build.lock` in the registry,
which the child holds while its `prepare` commands run and lets go of before
`serve`. A build of a full app can take well over a gigabyte at its peak, and
two at once beside open browsers is the case that does not fit. `up` says when
its child is waiting for the lock, so a slow `up` is not a silent one.

**A boot's lease is renewed by every command about its worktree** (`up`,
`down`, `url`, `env` and `logs`). A boot whose lease has run out keeps running
until an `up` in another worktree finds the cap full, and that `up` stops it,
says so and takes its place. Nothing else stops a boot by time. Without a lease,
two forgotten boots refuse every later `up` of that user, and the only way out
is one agent stopping another's work. An idle boot whose worktree is
mid-command, so that its lock is held, is passed over and named in the refusal
as busy.

### Ports and process groups

**The port is derived, never allocated.** A worktree's block is ten ports, hashed
(FNV-1a) from `<package name>/<branch>` and landing between 20000 and 32767, and
the first port in that block nothing is holding is the one claimed. The branch is
hashed **as git spells it**, since `feat/x` and `feat-x` are two worktrees and
must be two blocks, and a detached worktree hashes its path instead, since its
name is not its own. The package name is in the hash and not merely beside it:
every repo on a machine has a `main`. The range ends below 32768, the lowest port
Linux hands an outgoing connection by default, because a port in that range can
be taken by any outgoing connection between the probe at the start of `up` and
`serve` binding it.

**A claimed port is refused, never stepped over.** If something else is listening
on the port a worktree already claimed, `up` says so, names the port and exits 1.
Falling forward to the next free one would keep `up` working and quietly break
the only property the derivation is for: that this worktree's URL is still this
worktree's URL tomorrow. `dev-server down` gives the claim up, and the next `up`
derives again. A refused `up` keeps the claim.

**One `up` per worktree at a time**, held over the whole stop-count-start-write
with a lock file beside the record. Two of them racing that sequence both bind:
measured, five concurrent pairs left four servers running that no record named.
A lock whose holder is gone is taken rather than waited on. The holder is named
by pid, boot id and start tick, exactly as a child is, and a holder that has
exited is gone whether or not it has been reaped, so a run killed mid-`up` costs
the next one nothing.

**A recorded pid is not trusted on its number.** A pid is reused, and a reboot
recycles every one of them at once, so the record carries the boot id it was
taken on and the tick the process started at (`/proc/<pid>/stat` field 22); all
three are re-read before any signal, and a mismatch means the record names
nobody. Since what gets signalled is a process _group_, the pid must also still
lead its own, which `setsid` guarantees for anything this tool started, and
nothing else. A record whose pid or port is a number no derivation here could
have produced is not a record at all.

The child is a shell that runs each command in a shell of its own and stays the
group's leader until `serve` exits. A leader that `exec`ed `serve` would be
`bun run`, which exits on SIGTERM while the app it started may not, and a group
whose leader is gone can no longer be proven this tool's, so SIGKILL would have
nothing it may reach.

**A boot that has died is stopped, whether or not it has been reaped.** A
process that has exited keeps its `/proc` entry, as a zombie, until whatever
adopted it reaps it, which a busy machine does late. Every command reads such a
boot as not running: `status` shows it dead, `up` starts a fresh one, and
`down` forgets its record, says it was already gone and exits 0. Dead means
state `Z` or `X` (`/proc/<pid>/stat` field 3) with no thread still running
(field 20, the thread count, at most 1): a process whose main thread alone has
exited shows `Z` as well, and still runs. Until the dead leader is reaped it
pins its process group, so whatever still runs in that group is provably the
boot's: `down`, and `up` before it starts the fresh one, send the group
SIGKILL, with no grace period since the boot is already dead, and forget or
replace the record only once nothing in the group runs. Once the leader is
reaped nothing proves the group is the boot's, and anything that outlived it
is left alone.

### `sweep`

A record whose worktree path is gone, removed with `git worktree remove` or
deleted outright, in any repository, is a boot nobody can stand in front of any
more, so `sweep` stops it, removes its container and drops its record, values
file, state directory and log. Then it removes every container labelled with
this registry that no record claims: one whose worktree has no record, or a
record of this release that names no database. The rule is "the path is not
there", which a worktree on an unmounted volume also satisfies: `sweep` would
stop its boot too. Every other record is left alone, and so is another
release's record and its container. Each removal happens under that worktree's
lock with the record read again there, so a boot mid-`up` is never swept from
under it. A worktree whose lock is held is mid-command, an `up` for as long as
two minutes, so `sweep` skips it and names it rather than waiting.

### Upgrading from a release before 0.83.0

0.83.0 replaced the tool's contract, and these changes break a caller of the
old one:

- `up` restarts a running boot rather than doing nothing while it answers.
- The child no longer inherits the caller's environment; it gets the names
  listed above.
- `up` refuses a repo whose `bunfig.toml` does not set `env = false`, and a
  dotenv file below the root in a directory whose own `bunfig.toml` does not.
- Ports are derived between 20000 and 32767 rather than 20000 and 60000, so a
  worktree's URL changes once.
- Records moved from `$(git rev-parse --git-common-dir)/dev-server/` to the
  registry, so the new tool does not see a server the old one started. Run
  `bun run dev-server down` in each worktree before upgrading, or stop it by its
  pid afterwards.
- `status` lists every boot the user has, in every repository, rather than the
  repository's own, and a record is named after the worktree's directory rather
  than its branch.

## Secret scanning

`gitleaks` guards both ends: a pre-commit hook so a key never reaches a commit,
and a CI step so nothing slips through a push that skipped the hooks.

It is a Go binary, not an npm package, so it installs outside the lockfile:

```sh
GITLEAKS_VERSION=v8.30.1
curl -sSfL "https://github.com/gitleaks/gitleaks/releases/download/${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION#v}_linux_x64.tar.gz" \
  | tar -xz -C ~/.local/bin gitleaks
```

The hook goes in `lefthook.yml`:

```yaml
pre-commit:
  commands:
    secrets:
      run: bunx --no-install staged-secrets
```

A repository on Node writes `npx --no-install staged-secrets`. The repo contract
takes those two lines as they stand, with no `skip`, `glob` or other condition.

[`staged-secrets`](secret-scan.sh) is `gitleaks git --staged --redact
--no-banner .` with an answer that can be relied on. gitleaks reads what `git
diff` prints, and by itself it passes a key where git colours its output, where
an attribute hides a file's lines, and where git writes anything at all to
stderr, such as the warning that `core.fsyncObjectFiles` is deprecated, or dies
halfway. The
command holds the settings that change what git prints, and ends with 2 and the
reason where the scan did not finish or read nothing of the lines that were
added. The cure is then to remove the setting it names. It needs git 2.41 or
newer.

It reads a file with a NUL byte in it, and one the repository's own
`.gitattributes` marks `-diff`. A `.git/info/attributes` that sets how files are
diffed stops it, since git has no way to leave that file unread. It finds
nothing in UTF-16 text, in a compressed or encrypted file, or in a file gitleaks'
own rules skip by its path, such as an image, a PDF or npm's and pnpm's lock
files. Whatever
`.gitleaksignore`, a `.gitleaks.toml` or a `gitleaks:allow` comment lets through
stays let through.

`--staged` scans the index rather than the working tree, which is the whole
point: every one of these repos keeps a real `.env` gitignored in its working
tree, so a working-tree scan would fail every commit over secrets that were never
going anywhere. The command deliberately carries no `glob` — a leaked key is as
likely in a `.yml`, a fixture or a `.env` as in a `.ts`. `--redact` keeps the
secret out of the hook output and the CI log; a leak printed by CI is already
readable by anyone who can see the run. Of each find the command prints
the rule, the file, the line and the fingerprint, and nothing of the code around
it.

The default rule set is what runs, since there is no `gitleaks.toml` here. It takes
some made-up values for keys, most of them in tests, where a new one turns up
about once in fifteen landings of the portal. One that is not a key is let through by
`gitleaks:allow` at the end of its line, or by its fingerprint in a repo-local
`.gitleaksignore`, which keeps the exception next to the file that earned it
instead of loosening a rule for every repo at once. The command prints the
fingerprint without the commit, as `file:rule:line`, because a machine that is
handed a branch as one new commit knows none of the branch's own. A file that is
made by a program and is full of hashes goes into a repo-local `.gitleaks.toml`.

Two properties of the default rules cost a probe to discover. Keys from providers
with no dedicated rule are caught by the entropy-based `generic-api-key` rule
rather than a named one — that is what matches `RESEND_API_KEY=re_…`. And the AWS
documentation key `AKIAIOSFODNN7EXAMPLE` is allowlisted upstream, so testing the
hook with it reports nothing and looks exactly like a broken hook.

## CI

The gate is a workflow in this repo — `.github/workflows/check.yml` — and repos
call it instead of retyping it. A consuming repo's `.github/workflows/ci.yml` is
the whole of its CI, as the example after "Where it runs" shows.

### Where it runs

Every job in `check.yml` and in `nightly-issue.yml` runs on the runner its
caller names in the `runner` input, one label for every job of the file, and on
the fleet's own runners, the two labels `self-hosted` and `linux`, when the
caller names none. This repo's own `ci.yml` names GitHub's. **A
caller needs a runner carrying the label it names, or both labels when it names
none, or its jobs queue until GitHub cancels them after 24 hours**, so the
symptom is a run that does not start for a day rather than one that fails.
dev-config#88 is where the move is argued.

A caller that names its own runner names a Linux one, x64 or ARM. The gates
download their tools (the secret scanner, the workflow linter, the shell linter)
as built for the machine they find, each with a checksum of its own, and the
service images are pinned by a digest that holds both. An ARM label runs the
suite on another processor than an x64 deployment has, so a fault of one
processor alone is not found there.

Naming a runner moves the job's credentials onto that machine: the
`git-ssh-key` deploy key, the job's token, which sits in the install step's
environment while `bun install` runs, and in `nightly-issue.yml` a token that
may write issues. On a runner with sudo, any step can read them.

A caller whose runner starts without what its own suite needs from the machine,
such as a managed service's fresh VM per job, hands the static job
`setup-command`: shell code run under `bash -e -o pipefail` just before the
install, once every gate that reads the tree without running it has run or, for
the workflow lint and shellcheck, has begun. It is bounded at
five minutes, and failing the job where it fails. The gates before it cannot be
repaired by it: they need Docker (the workflow lint asks the runner's Docker for
each service image's volume paths) and the usual network tools already on the
machine. It is refused when `runner` is empty or is `self-hosted`, `linux` or
`x64`, in any case, since those name the fleet's own runners, which are shared
and persistent, their operator provisions them, and a job has no sudo there. A
rerun runs it again, and a runner the caller names may be persistent, so the
command has to be safe to run twice. What it writes to `GITHUB_PATH` and
`GITHUB_ENV` reaches the install and every gate after it, so what it puts first
on `PATH` is what the format, lint, typecheck, knip, suite and mutation lanes
run; the repo's root `postinstall` and its `build` already hold that power at
the same point. The database job does not run it: no caller's migrator or boot
has needed a machine package yet. The first one that does is the trigger to run
it there too.

The seal an empty `test-network` runs the suite in needs bubblewrap, allowed to
create a user namespace ([test-suite](docs/gates/test-suite.md#what-a-runner-needs)),
and a caller's machine gets both from `seal-setup: true` rather than from its
`setup-command`. The static job then begins a setup of its own beside its first
gates, and waits for it directly before the caller's setup: under `sudo -n`, it installs the `bubblewrap` package,
and where `kernel.apparmor_restrict_unprivileged_userns` reads `1` it
writes the AppArmor profile `/etc/apparmor.d/bwrap`, which lets
`/usr/bin/bwrap` create a user namespace, and loads it. A machine whose kernel
has no AppArmor, such as Avrea's, restricts nobody and gets the package alone. The package
is one version of Ubuntu 24.04's, fetched from Launchpad and held to its
checksum, x64 or ARM. Where that fails, apt installs it by the
package list the machine already holds. Where that fails too, because the list is
too old or absent, the setup reads it anew and installs again. Each of those two
calls is tried five times, ten seconds apart, so an apt job of the machine's
own that holds one of apt's locks is waited out for up to forty seconds per
call; whether Ubicloud's image runs such a job at first boot is unmeasured. The
wait is bounded at five minutes, fails the job with apt's own output where the setup
fails, and is safe to run twice. On a machine that outlives the job it replaces
any `/etc/apparmor.d/bwrap` already there, and the profile stays after the job
ends. The profile lets every user of the machine take a user namespace through
`bwrap`. It was measured on Ubicloud's Ubuntu 24.04 image on 2026-12-10, which
has no bubblewrap and reads `1` for
`kernel.apparmor_restrict_unprivileged_userns`: with this step, before its
retry was added, the step took 11 seconds, the probe passed and a connection
from inside the seal to an outside address was refused. A machine without
passwordless sudo and apt needs bubblewrap and that profile in place before the
job instead. `seal-setup: true` is refused on the fleet's own runners, as
`setup-command` is, and beside a `test-network` reason, since that suite runs
unsealed; a value made of spaces is no reason, as the suite step reads it.

On a fresh machine per job the suite's containers have no image yet, and the
suite would wait for the download. `suite-images-from` names the compose file
that states them, `docker-compose.yml` say, and the static job then begins to
fetch every image in it, that of a service it builds too, ahead of its first gate and goes on meanwhile. The names
are read out of the file, so a caller states no version twice. An image whose
name holds a `$` is left out, since only the deployment knows it. A fetch that
fails is not reported: the suite then fetches the image itself.

A runner that is a fresh machine per job gives up two things the fleet's
persistent runners keep, and neither is refused:

- **The build cache is cold on every run**, since the store below lives on the
  runner's own disk.
- **Bun's install cache is empty on every run**, so every install downloads
  every package.

Five things follow from the fleet's runner being a shared, persistent machine
rather than a fresh cloud VM, and they are why the workflows look the way they
do:

- **Service containers publish on `127.0.0.1` and on a port the daemon picks**
  (`ports: ["127.0.0.1::5432"]`), never on a fixed one. A bare `5432:5432` binds
  `0.0.0.0`, and the DNAT rule Docker installs carries no destination match — so
  the container answers on the box's public address whatever the host firewall
  says, since `ufw` does not filter the FORWARD path. A fixed port is also
  single-occupancy, and two runners' jobs overlapping is the ordinary case. Read
  the assignment back with `${{ job.services.postgres.ports['5432'] }}`.
- **The boot gate's app gets an allocated port too.** `health-url` defaults to
  `http://localhost:${PORT}/api/health`, where `PORT` is a free port the job
  bound and exported before the gate runs. 3000 is the framework default and
  therefore the port something else on a shared box already holds. `PORT` is the
  platform convention; an app that ignores it needs `start-command` and
  `health-url` set explicitly.
- **The workspace is not discarded when the run ends.** What cleans it is
  `actions/checkout` at the start of the next run.
- **A service's data directory is a capped tmpfs**
  (`options: --tmpfs /var/lib/postgresql/data:size=1g` for Postgres 16, and
  `/var/lib/postgresql` for 18), over each path its image declares a `VOLUME`.
  Otherwise Docker gives each such path an
  anonymous volume, and the runner removes the service container after the
  last step without `-v`, while Docker refuses to remove a volume whose
  container still exists, so no step can either: every run leaves its volumes
  on the box's disk. The tmpfs holds the run's data in memory, or swap, up to
  its cap until the container goes, charged to the container rather than to the
  runner's slice, so the cap is what stops a runaway run taking the live sites'
  memory; a run that outgrows it fails on a full disk. `lint-workflows` refuses
  a service without one, reading the declared paths from the image the
  workflow pins, so a new major that moves its data directory is caught there.
- **A build cache lives on the runner's own disk.** The `build` action keeps
  the paths `build-cache` names in the runner's tool cache (`RUNNER_TOOL_CACHE`),
  one store per runner, so a runner's first run builds cold and the runs after
  it build warm, and two runners each warm their own. A store that is missing
  is a cold build with one plain log line saying no cache was found, and one
  that cannot be read is a cold build with a warning; neither fails the build.

The Lighthouse example under "Static sites" deliberately stays on
`ubuntu-latest`: its numbers are the assertion, and a box that is also serving
production moves them for reasons no commit caused.

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}-${{ github.event_name }}
  cancel-in-progress: true

jobs:
  check:
    uses: gokayo43/dev-config/.github/workflows/check.yml@<commit sha> # <release tag>
    with:
      build: true
      database: postgres
```

This one tests every pull request. A repo that pays for its minutes can test
only what lands: [Testing only what lands](#testing-only-what-lands).

**Declared** is what `check.yml` writes as the input's `default:`, which is not
always the value that ends up being used: the inputs aimed at the database job
have to default to empty so the guard step can tell a caller who passed one from
a caller who did not, and where a real default exists it is applied further down
— by the job, or by the action the job calls. One of them could not be declared
here at all: the boot gate's health URL carries a port the job allocates while
it runs. Effect says which, per input.

| Input                        | Declared | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build`                      | `false`  | Runs `bun run build` before the static gate and before the boot gate.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `build-boot`                 | `false`  | Runs `bun run build` before the boot gate alone, for an app that gate starts from its build in a repo whose checks and suite read nothing a build writes: the static job then waits for no build. Needs `database: postgres`. Refused beside `build: true`, which builds there too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `build-cache`                | `""`     | Paths the build tool caches in, one per line, relative to the repository root, such as `.next/cache` for Next. Restored from the runner's tool cache before the build and saved after one that passed, keyed on `bun.lock`, one key per repository per runner. A store failure warns and builds cold. Refused: an absolute path, a `..` segment, the root itself, a path named twice or inside another, no `bun.lock`. Needs `build: true` or `build-boot: true`.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `nightly`                    | `false`  | The run nobody is waiting on: property tests get fifty times the runs they ask for, with no new run of any one property started after two minutes, the fuzzer gets ten minutes instead of fifteen seconds, and both jobs get a timeout that fits. The caller supplies the schedule, and a second job of its own files what a red one leaves behind — [The nightly run](#the-nightly-run).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `static-timeout-minutes`     | `15`     | How many minutes the static job gets on a run somebody waits for, for a suite whose ordinary run does not fit in fifteen on a loaded runner. A whole number from 15 to 60, the nightly's hour; anything else is refused on every run, the nightly's included. Under `nightly: true` the job gets the hour whatever this says.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `runner`                     | `""`     | The one runner label every job runs on, for a Linux runner, x64 or ARM. Empty runs every job on `[self-hosted, linux]`, the fleet's own runners. Pass the same value to `nightly-issue.yml`'s `runner`. What a caller naming its own gives up: [Where it runs](#where-it-runs).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `setup-command`              | `""`     | Shell code the static job runs under `bash -e -o pipefail` just before the install, for a runner that starts without what the suite needs from the machine (the gates before it still need Docker), bounded at five minutes and safe to run twice. Refused when `runner` is empty or is `self-hosted`, `linux` or `x64`, in any case: those name the fleet's own runners.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `seal-setup`                 | `false`  | Sets the machine up for the sealed suite just before `setup-command`: installs `bubblewrap` and, where AppArmor restricts user namespaces, writes over and loads the profile `/etc/apparmor.d/bwrap`, which lets every user of the machine create a user namespace through `/usr/bin/bwrap`, all under `sudo -n`. For a fresh Ubuntu 24.04 machine with passwordless sudo; [Where it runs](#where-it-runs). Refused on the fleet's own runners, as `setup-command` is, and beside a `test-network` reason.                                                                                                                                                                                                                                                                                                                                                                                      |
| `suite-images-from`          | `""`     | A compose file, relative to the repository root, whose published images the suite starts containers of. The static job begins to fetch them ahead of its first gate, so that the suite does not wait for a download on a machine that starts without them. Refused where the file is absent or names no image.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `affected`                   | `false`  | Runs the `typecheck` lane over the packages a pull request changed, via turbo's `--affected` with `TURBO_SCM_BASE` set to `HEAD^1`, the base branch in GitHub's merge. Needs `turbo.json` at the root and is refused without one; ignored on a push, where `main` stays the full run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `database`                   | `none`   | `postgres` adds the database job: an empty Postgres, the migrations replayed onto it twice, the app booted against the result, its route table held to the base ref's, and generated requests sent to every route it serves. `external` says a workflow wrapping this one runs the database gates in that job's place. `none` is a repo with no schema. Anything but `none` makes `db:migrate` part of the repo contract; anything outside the three is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `postgres-major`             | `""`     | The major of the Postgres the database job starts, `"16"` or `"18"`, a string: the one the repo deploys. Empty is 16, and any other value is refused. Each major is a job of its own, so the one not named shows as skipped. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `compose`                    | `false`  | Holds `docker-compose.yml` to the deployment shape.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `mutation-lane`              | `false`  | Mutates the domain files this branch changed and fails on a mutant its own lines left undetected, on a run whose suite was already failing unmutated, or on one that graded only part of what it mutated. Refuses a `bunfig.toml` that sets `[test] retry`, which bun's command line cannot switch off and which would grade a mutant on whichever try passed. Reads the pure domain from an architecture map or from a `domain` element; needs `@stryker-mutator/core` and `@hughescr/stryker-bun-runner` among the repo's devDependencies, a `node` on the runner's PATH that every package they load accepts in `engines.node`, and a `TMPDIR` that, with every directory above it, is owned by the runner's user or root and not writable by group or others without the sticky bit; a run that exits without a report on a runner lacking either names the one it lacks as a likely cause. |
| `mutation-floor`             | `""`     | The mutation score the changed domain files must hold, as a fraction between 0 and 1. Empty publishes the score and enforces nothing. Needs `mutation-lane: true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `mutation-tests`             | `""`     | The test files that grade the pure domain, as glob patterns relative to the working directory, one per line; the lane runs exactly the files they name instead of every test file in the project. A pattern that names nothing, reaches outside the working directory or names a file `bunfig.toml` ignores is refused. Needs `mutation-lane: true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `mutation-case-timeout`      | `""`     | How long one test case may run in the mutation lane before bun fails it, in milliseconds from 1 to 540000, the lane's whole run. Stryker's deadline for a mutant is 1.5 × what its tests took unmutated, plus this, so a timeout there means a mutant that hangs. Empty is 60000. Needs `mutation-lane: true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `duplicate-code`             | `false`  | Fails on a run of twelve or more lines, comments and whitespace aside, that this branch wrote and that also appears elsewhere in the repo's source. Kept by `// duplicate-code-allow -- <reason>` on the clone's first line or the line above; a file `.gitattributes` marks `linguist-generated` is not read. Needs the base ref, which `fetch-depth: 0` gives it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `upgrade-gate`               | `false`  | Also proves that a database upgraded from the base ref's migrations reaches the schema a fresh one gets. Needs `database: postgres`; for repos whose database is deployed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `semantic-fixtures`          | `""`     | A directory of the repo's own holding the rows a deployed database already has, as base-compatible SQL, each with the assertion the current contract makes about them: written into the base ref's replay and graded after this branch's migrations run over them. Needs `upgrade-gate: true`. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `contract-exemptions`        | `""`     | Repo-contract facts this repo is structurally unable to satisfy, space-separated. A marketing site names `docs-spine`; a repo being wound down names `lifecycle-retire`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `data-jobs-external`         | `""`     | Where the deployment already runs a live repo's backup and restore drill, when they are not this repo's own scripts — the job, its schedule and the runbook. Empty asks for `scripts/backup.sh` and `scripts/restore-drill.sh` with their units. The reason is the waiver, so there is no way to claim it without naming the jobs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `operations-timed-otherwise` | `""`     | Why a live repo that serves HTTP and owns a database is not timed by [request timing](docs/exports/request-timing.md): how its operations are timed instead, or that it serves nothing a connector covers, and what it serves. Empty asks for a `bun test` file importing `@gokayo43/dev-config/request-timing/conformance`, and where a manifest ships `effect`, one importing `@gokayo43/dev-config/request-timing/conformance/effect`. The reason is the waiver of both; it is refused on a repo that does not owe the test or that has a test importing either.                                                                                                                                                                                                                                                                                                                             |
| `stack-allowlist`            | `""`     | Packages this repo keeps against the stack denylist, as `<package> -- why` entries, one per line; an entry is refused when it carries no reason, when nothing here declares the package any more, or when the denylist has stopped denying it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `backfill-seed`              | `""`     | Shell code putting a database into the state this repo's backfill was written for. Set it with `backfill-command` or not at all. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `backfill-command`           | `""`     | The backfill, as shell code: run twice against the state `backfill-seed` wrote, in a database of the check's own, with the data compared either side of the second run. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `start-command`              | `""`     | How the boot gate starts the app. Empty takes `bun run start`, applied by the database job rather than declared here, so that the guard can tell a caller who passed this from one who did not. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `health-url`                 | `""`     | What the boot gate polls until it answers 200. Empty takes `http://localhost:${PORT}/api/health`, applied by the database job — `PORT` is the port that job allocates, for the reason "Where it runs" above gives. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `probe-command`              | `""`     | A command of the repo's own, run as shell against the booted app after it answers its health route, with the app's URL in `HEALTH_URL`. Its stdout is the verdict: every line it writes there is one problem, whatever it exits with. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `probe-timeout`              | `""`     | How many seconds `probe-command` gets before it is killed. Empty takes the bound `db-gate/probe.ts` declares — 120 seconds today — which is where that number and the argument for it live. Needs `probe-command`. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `timestamp-allowlist`        | `""`     | `schema.table.column -- why` entries whose value really is a wall-clock reading rather than an instant, one per line; an entry is refused when it carries no reason, when the schema has no column of that name, or when that column is no longer a wall-clock one. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `fuzz-seed`                  | `""`     | The seed the route fuzzer generates from: paste the number a failing run printed to send that run again. Empty derives one from the run's id, so a re-run searches somewhere new. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `db-gate-evidence`           | `""`     | The artifact name for the route-log snapshot, the route table the committed snapshot must hold, the backfill check's three data dumps, the fuzzer's report and the app's output, uploaded when the database gate fails, for a matrix that runs more than one leg. Empty takes `db-gate`'s own name, which is where that default lives. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `route-allowlist`            | `""`     | Routes the fuzzer sends no generated request to, as `METHOD /path -- why` entries, one per line; one without a reason, one that is not a route and one naming a route the app does not serve are each refused. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `route-retire`               | `""`     | Routes this repo has deliberately stopped serving, as `METHOD /path -- why` entries matching the base ref's `routes.snapshot.json`, one per line. Graded where the `lifecycle` field says `live`, which is where the base ref's routes are held at all; an entry without a reason, one the base ref never served, one the app still serves, and the whole input on a repo that holds nothing are all refused. Needs `database: postgres`.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `test-network`               | `""`     | Why this repo's suite has to reach a real network. Empty runs the suite sealed in a network namespace with nothing but loopback in it, so a live call fails where it is written. The reason is the input, and it is read in review like the reason on a lint directive.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `test-suite-evidence`        | `""`     | The artifact name for the junit report, uploaded when the suite fails, for a matrix that runs more than one leg. Empty takes `test-suite`'s own name, which is where that default lives.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Both evidence names default to a constant, and an artifact name may be claimed
once per run — so a caller that runs `check.yml` as a **matrix** has to give each
leg its own `db-gate-evidence` and `test-suite-evidence`, or the second leg to
upload fails on the duplicate. The two have to differ from each other as well as
between legs: one value used for both hands a single leg's static and database
jobs the same artifact name, which is the same collision one job later. Prefix
with the input's own name — `db-gate-evidence-<leg>` — and both are covered.

The defaults are constants deliberately: the alternative is deriving them from
the matrix index, which GitHub does not
document as reachable from inside a composite action, and a context that is not
reachable evaluates to an empty string rather than to an error — so the derived
name would collide exactly as quietly as the constant, with a trailing dash.

`affected` is the seam turbo needs from a workflow that runs a repo's root
scripts by name. `--affected` is a CLI flag with no environment form, so a
monorepo whose `typecheck` is `turbo run typecheck` has nowhere else to say it.
The flag goes on **pull requests only**: on a push to `main` it diffs `main`
against itself and selects zero packages, and a change to a root file no
package's `inputs` name selects zero as well — so every lane would go green over
nothing. The full run on `main` is what makes handing it to a pull request safe
at all.

Two variables carry it, and the second is not optional. `TURBO_AFFECTED` is the
flag; `TURBO_SCM_BASE` is the commit it narrows against, set to `HEAD^1`, the
base branch as GitHub's merge has it. Without it the flag narrows nothing:
`actions/checkout` leaves a detached HEAD carrying `refs/remotes/origin/*` and
no local branch, so turbo resolving its base by ref name finds none, prints
"unable to detect git range, assuming all files have changed", and runs the
whole graph — green, and silent about having ignored the flag.

Only `typecheck` narrows. `build` does not, even with `affected: true`: a build
is what writes the generated sources the whole-repo lanes then read — a route
tree, a codegen client — and a build over the changed packages alone leaves
`lint`, `knip` and the root typecheck reading files nothing wrote this run.

A repo with no `turbo.json` is refused rather than handed the flag, since
without turbo it arrives at the type checker. That check is the file, not the
script: a repo that has a `turbo.json` and a `typecheck` that is still
`bun-tools check` gets `--affected` passed to the checker, which fails with
`Unknown flag "--affected"` — loudly, which is the better half of a wrong
answer, but a wrong answer.

`TURBO_TELEMETRY_DISABLED` needs no input. It is set in this workflow's own
`env:`, which is the only place a called workflow can be given one: `env:` is
not a permitted key on a job that `uses:` a reusable workflow, and a caller's
workflow-level `env` does not reach the workflow it calls. A scaffolded
monorepo's `.env` covers a checkout and nothing else, so without this every CI
run of every one of them was reporting usage counts.

Every input the table above marks **Needs `database: postgres`** is aimed at a
step of that job — the list is that column's rather than a second copy here,
which is one fewer place for an input added later to go missing, as `fuzz-seed`
already had. Each of them
fails the run when passed with
anything but `database: postgres`, saying which: being quietly ignored is how a
gate somebody asked for turns out never to have run. `external` refuses them
exactly as `none` does, because the job they configure does not run here either
way — the wrapper that took that job over declares its own. All but
`upgrade-gate` and `build-boot` are empty until a caller says otherwise, which is what makes the
check possible: "the caller passed this" is spelled "the value is non-empty",
and an input carrying a YAML default is one the workflow cannot tell an unset
caller from — which is why the two with a default to their name have it applied
by the database job instead. `upgrade-gate` and `build-boot` are the exception
because they are the booleans of the set: they are graded on reading `true` rather than on being
non-empty, since `false` is what a caller who asked for nothing sends. Two of
them ride on another input rather
than on the job, and are asked a second question for the same reason:
`semantic-fixtures` is refused without `upgrade-gate: true`, since the rows go
into the replay that input adds, and `probe-timeout` is refused without
`probe-command`, since on its own it bounds nothing. `mutation-floor`,
`mutation-tests` and `mutation-case-timeout` are refused without
`mutation-lane: true` on the same argument,
`build-cache` without
`build: true` or `build-boot: true`, since the paths it names are kept around
that build, and
`setup-command` and `seal-setup: true` without a `runner` other than the fleet's
own, since both are for a machine the caller provisions, and `seal-setup: true`
beside a `test-network` reason, since that suite runs unsealed.

The call is pinned by commit SHA with the release as the trailing comment — the
same contract the actions inside it carry, and the reason a change here reaches
a repo when its pin moves and not before. The example above is deliberately not
a real SHA: nothing keeps a README snippet current, so the pin worth copying is
the live one in `project-template`'s `setup/ci.single.yml` or
`setup/ci.monorepo.yml`. Renovate's github-actions manager
reads a job-level `uses:` exactly as it reads a step's, so the pin moves in a PR
like any other dependency.

`semantic-fixtures` is the one input here that grades **data** rather than
shape. Everything else the database job does is a comparison of schemas, of
column types, of route tables or of rows either side of one command — and a
migration that converges on the right schema while rewriting what a value means
passes every one of them. The fixtures are the rows a deployed database already
holds, replayed through the base ref's migrations and then this branch's, with
the repo's own assertions asking what they now say; `probe-command` is the same
question asked of the booted app's answers rather than of its tables.
[docs/gates/upgrade-path.md](docs/gates/upgrade-path.md) and
[docs/gates/db-gate.md](docs/gates/db-gate.md) carry both, including what neither
can see.

In order, the pinned workflow starts the gitleaks scan, the declarative gates
(repo contract, stack denylist, the workflow lint, suppression hygiene, the
duplicate-code gate when asked, shellcheck over the repo's own scripts, and the
compose lint when asked), the seal's setup under `seal-setup: true`, the
caller's `setup-command` when it names one,
`bun install` — carrying the key
for a private git dependency where the caller passed one — the optional build,
`format:check`, `lint`, `typecheck`, `knip`, the test suite, the assertion that
the suite ran, and — where the repo asks for it — the mutation lane over the
domain files this branch changed.
From `format:check` to `knip` the chain is the local `bun run check`, and the
suite after it is the local `bun run test`, or `bun test` where the repo
declares no `test` script. The git hooks run none of it on push,
because the chain runs once, on the state that lands, at landing or in CI. The
duplicate-code gate also runs in a checkout, as the
[`duplicate-code` command](docs/commands/duplicate-code.md). The rest is what
only CI has.

The declarative gates come before `bun install` deliberately. They read the tree
as committed, so a repo that has drifted out of the contract says so in seconds
rather than after a full dependency resolution. The workflow lint and shellcheck
start there too and go on in the background, so theirs show at the job's end.

The steps that are shell or a script rather than a `bun run` live in
`.github/actions/` as composite actions — `change-history`, `secret-scan`,
`repo-contract`, `stack-gate`, `suppression-hygiene`, `duplicate-code`,
`shell-scripts`, `compose-lint`, `install`, `build`, `test-suite`,
`mutation-lane`, `db-gate`, `lint-workflows` — so the workflow above and any repo that has to run the same thing outside it
share one copy. `change-history`, `install` and `build` are the three that are not
gates, and are actions for a reason of their own: both jobs run them, so one copy
serves both where a copy per job could rot untested. What `change-history` fetches
is below, with the secret scan. `install` is
`bun install --frozen-lockfile` plus the credential a private git dependency
needs; `build` is `bun run build` with the paths `build-cache` names restored
before it and saved after it.
`check.yml` references them by full path and SHA rather than `./`: inside a
called workflow a relative `uses:` resolves against the _caller's_ checkout, and
the alternative — checking this repo out into the caller's workspace — puts its
files under the caller's linter, which is a real failure and not a theoretical
one. Renovate reads the self-reference like any other action pin and keeps it
current.

The matching scripts:

```json
{
  "scripts": {
    "format": "bun-tools fmt",
    "format:check": "bun-tools fmt --check",
    "lint": "bun-tools lint --report-unused-disable-directives-severity=error",
    "typecheck": "bun-tools check",
    "knip": "knip",
    "check": "bun run format:check && bun run lint && bun run typecheck && bun run knip"
  }
}
```

Everything the workflow reaches for is pinned by content, not by a name someone
else can repoint: actions and the workflow call by commit SHA, the gitleaks
archive by SHA-256, the Postgres and Redis service images by digest. The tag in
the trailing comment — or beside the digest, for the images — is the label and
the hash is the contract; Renovate moves both together. Service images are
written `postgres:16-alpine@sha256:…` rather than digest-only because that is
the form its docker datasource maintains, and the manager reads a job's
`services:` block for exactly this.

The secret scan downloads the released binary instead of using
`gitleaks/gitleaks-action`, which since v2 is not open source: it ships under a
Gitleaks LLC EULA that requires a license key for repositories owned by an
organization and enforces that requirement in the action itself. The pipeline
would keep working right up to the day one of these repos moved under an org.
The CLI it wraps is MIT, so running it directly sheds the licence question
entirely and puts the scanning version in the diff rather than inside a
third-party action's bundled `dist/`. `GITLEAKS_SHA256` is the same contract the
digest pins are — the version string beside it is the label, and the preset's
pinned-binary manager moves the two in one PR.

The fetch behind it retries, and fetches each pin once per job. A release CDN
resets a connection now and then — this pipeline has taken one — and that is a
retry rather than a supply-chain event; the checksum is still what decides
whether what arrived is the pinned artefact, however many attempts it took. A
job with two callers for one tool downloads it once: the second finds a receipt
naming the checksum already verified, and a caller asking for a different pin
fetches again. A fetch that dies part-way takes the receipt with it, so the next
caller re-fetches rather than trusting a claim about a tool that is not there.

On a pull request the scan reads every commit it brings, one whose lines a later
commit removed included, since pushing a key has burned it already. Elsewhere it
reads the whole history. So a key that sits in the default branch, or a false
finding on somebody else's branch, holds up no pull request. A repo whose own
check skips a push that its pull request already passed has no run that reads
the whole history, and scans it on a schedule of its own.

`gitleaks git` reads history, and the default shallow checkout hands it exactly
one commit. `check.yml` checks a pull request out with `fetch-depth: 2`, which is
GitHub's merge of it with both its parents, and
[`change-history`](.github/actions/change-history/action.yml) fetches the rest:
every commit, and the files of those the pull request brings. A repo with 732 MB
of history fetches 40 MB that way (a consumer, December 2026). Elsewhere, and on
the fleet's own runners, whose checkouts are reused, it sets `fetch-depth: 0`.
A runner the caller names therefore starts each job without an earlier checkout.
Since the checkout belongs to the caller and the scan does not, the action asks
git whether the clone is shallow and fails with that instruction rather than
scanning one commit and reporting nothing.

The action scans through the script behind [`staged-secrets`](#secret-scanning),
so a warning from git or a `.gitattributes` that marks files `-diff` fails the
step or changes nothing, where gitleaks alone would report no leaks. Of a merge
commit it reads what somebody changed beyond git's own merge, such as a resolved
conflict. git shows no such change for a merge of several branches at once, so a
pull request that brings one is refused, and in the whole history only the
commit hook has read it.

`working-directory` defaults to the checkout, which is the whole story for a
repo gating itself. A caller that generates a tree and then gates it — the
template's scaffolder is the one here — points this at that tree as well: a
secret written by a generator is in no commit the checkout's scan will ever
read.

Both jobs take Bun through [`bun`](.github/actions/bun/action.yml), which is
given no version input on purpose: with none it reads the repo's
`packageManager` field from `package.json`, so CI and the dev machine never
drift, and it refuses a version that is not three plain numbers. It takes Bun
from npm's registry, and from GitHub's release download, through `setup-bun`,
only where the registry fails, refuses or stalls for 20 seconds, so on Linux on
x64 a refusal of either alone fails no job, and it reads and writes no cache. On
any other machine it takes Bun from GitHub alone. A Bun already in
`~/.bun/bin` that answers the version, as the fleet's own runners keep one, is
used as it stands, and a new one reaches that name by rename, so a job on the
same machine never meets half a file. Jobs that run at the same time in one home
folder share that Bun, as they do with `setup-bun`: where they ask for different
versions, the later one changes it for both. Its log says which road it took. A job
that holds a token which can publish uses `setup-bun` alone instead, since the
action widens where its Bun may come from.
[The repo contract](docs/gates/repo-contract.md) holds the Bun images named in a
repo's Dockerfiles, compose files and workflows to the same field, and its page
lists what it does not read.

A repo whose types depend on generated code that is not committed — a TanStack
route tree, a codegen client — passes `build: true`, since a clean checkout has
none of it and both the type checker and the type-aware lint rules would report
the generated symbols as missing. So does an app the boot gate starts, which
serves from its build; a Next app is that case, and the reason `build-cache`'s
example is `.next/cache`. Where that app is the only thing that needs the build,
because the generated code is committed and no test starts the app, the repo
passes `build-boot: true` instead, and its static job starts checking that much
sooner.

### Testing only what lands

A repo that lands through `bin/land` tests a change on the `land/batch-*` pull
request that lands it, and gives every job in the workflow this condition, so
that no other pull request spends minutes:

```yaml
jobs:
  check:
    if: &tested >-
      github.event_name == 'workflow_dispatch'
      || startsWith(github.head_ref, 'land/batch-')
      || (startsWith(github.head_ref, 'renovate/') && !startsWith(github.head_ref, 'renovate/by-hand/'))
    uses: gokayo43/dev-config/.github/workflows/check.yml@<commit sha> # <release tag>
  e2e:
    if: *tested
```

A job whose `if:` is false ends as `skipped`. Renovate reads `skipped` as
green, and GitHub shows it as passed, so a Renovate PR that merges itself on a
branch the condition leaves out lands without a test and without a red mark.
The condition therefore names the branches it leaves out. The preset puts every
PR that waits for a person under `renovate/by-hand/`
([Which PRs wait for a person](#which-prs-wait-for-a-person)), and a kind
nobody marked is tested once too often instead of never. A `by-hand` PR lands
with `bin/land` and never with GitHub's merge button, which its skipped checks
do not hold back.

### A private git dependency

A repo whose `package.json` names a private git dependency has no credential in
either job: both checkouts drop the runner's token deliberately, since the
install runs the repo's own dependencies in the workspace that token would sit
in. Without one, `bun install --frozen-lockfile` fails before the first lane and
the gate stops there — dev-config#101 is where that was measured. One optional
secret, `git-ssh-key`, closes it, and a repo with no private dependency passes
none: the `install` action's body finds it empty and installs exactly as it did
before the secret existed.

The caller passes it beside its inputs:

```yaml
jobs:
  check:
    uses: gokayo43/dev-config/.github/workflows/check.yml@<commit sha> # <release tag>
    secrets:
      git-ssh-key: ${{ secrets.THE_DEPLOY_KEY }}
```

**The key lives for the install and for nothing else.** Both jobs install
through one composite action, `.github/actions/install`, whose single shell
writes the key to `$RUNNER_TEMP` at mode `600`, exports a `GIT_SSH_COMMAND` and
the URL rewrite below, runs `bun install --frozen-lockfile`, and removes the key
on the way out through a `trap … EXIT` that fires whether the install passed or
failed. Nothing goes into `$GITHUB_ENV`, which is the runner's mechanism for
handing an environment to every LATER step — that is how the first shape of this
leaked, with `format:check`, `lint`, `knip`, the test suite and the artifact
upload all running with the path of a private key in their environment. The key
reaches neither the workspace the lanes read, nor a lockfile, nor an image
layer.

It is a **deploy key**, never a personal access token: minted for this, added
read-only to the dependency's own repository (`Settings → Deploy keys`), with
the private half kept as an Actions secret in the repo whose CI installs it. A
token carries its owner's whole account; a deploy key carries one repository,
read-only, and revoking it is deleting one entry on that repository.

**The secret is checked where it arrives**, with `ssh-keygen -y` — the same
reader ssh is about to use. A secret pasted wrong otherwise reaches the install
intact and fails three commands later as `Permission denied (publickey)`, which
reads as a deploy key nobody added rather than as a secret that is not a key.

**What one key does and does not reach**, measured 2026-09-11 against real
repositories rather than reasoned from the rewrite:

- the private repository it is registered on — yes, which is the point;
- a **different private** repository — no: `ERROR: Repository not found`. A
  second private dependency is a second key on a second repository, which this
  one secret has no room for;
- a **different public** repository over ssh — yes. A deploy key authenticates
  as itself and public repositories are readable by anyone, so the rewrite below
  does not break a public `git+ssh://` dependency;
- a key registered **nowhere** — no, on public and private alike:
  `Permission denied (publickey)`.

A `github:owner/repo#sha` dependency is outside all of this: Bun resolves that
shorthand through a tarball fetch and never runs `git` for it at all — proven by
installing one with the rewrite pointed at `nonexistent.invalid` and
`GIT_SSH_COMMAND=/bin/false`, which still reports `1 package installed`. The
rewrite cannot touch what never reaches git.

**The rewrite is what keeps a successful install's log readable.** Bun hands
`git` the HTTPS form of a `git+ssh://` dependency first, with an empty password,
and falls back to the ssh form when GitHub refuses it — so the key is reached
either way, and this is not what #101 was blocked on (that run's own log carries
the `Permission denied (publickey)` of a fallback that ran and had no key to
offer; the issue quotes the HTTPS lines alone). What the fallback costs is a
wasted round trip and two lines reading `fatal: Authentication failed` and
`error: git failed with exit code 128` in every install that then **succeeds** —
a green run that prints `error:` twice teaches the next reader to skim past one —
plus a dependence on an ordering that is Bun's internal rather than anything it
documents. So the action exports `url.ssh://git@github.com/.insteadOf` and there
is no HTTPS attempt left to answer. Scoped to that one shell, so a later lane
that clones something over HTTPS is untouched.

For **both** spellings of the base, because the URL Bun builds keeps the
dependency's userinfo:

```
execve("/usr/bin/git", ["git", "clone", …, "--bare",
  "https://git@github.com/gokayo43/private-types.git", …])
```

which the bare base does not match. `git ls-remote --get-url` answers that URL
back unchanged under the bare rewrite alone, and `ssh://git@github.com/…` under
the two together (bun 1.4.0, git 2.43.0).

**The host keys are read, not pinned, and the read is authenticated.**
`StrictHostKeyChecking=yes` decides against a `known_hosts` the action writes
from `https://api.github.com/meta`, fetched over TLS from the host the clone is
about to reach; a copy pinned in this repo would outlive GitHub's next rotation
and take every consumer's install down with it until the pin moved. The call
carries the job's own `github.token`, because unauthenticated that endpoint
allows **60 calls an hour per IP** — which every runner on one host shares —
against 5,000 with a credential (measured 2026-09-11, `x-ratelimit-limit`), and
a 403 there fails an install that has nothing wrong with it. `contents: read`,
which `check.yml` already declares, is enough. Each key is written under both
names GitHub answers on — `github.com` and `[ssh.github.com]:443`, which serve
identical keys — since a machine whose outbound `:22` is closed reaches the
second through its own ssh config.

**The condition is the action's body, not an `if:` on a step.** GitHub's rule is
that secrets cannot be referenced directly in an `if:` conditional, so a step
gated that way is gated on nothing; `[ -n "$GIT_SSH_KEY" ]` inside the shell
that owns the decision needs no word carried in a job-level env to work around
it.

### The suite has to have run

A lane that can silently not run is not a gate, so the test step writes a JUnit
report and reads the run out of it. Both ways a suite
disappears are visible there: `test.skipIf(!process.env.TEST_DATABASE_URL)` and
friends report `<skipped/>`, while a test body that returns early on the same
condition reports `assertions="0"`. Without the check, CI stays green while
nothing below the pure-unit layer has executed since whenever the connection
string stopped being set.

The rule the gate enforces is that a test needing infrastructure fails without
it: read the connection string through something that throws, or use an
in-process engine — PGlite — that is always present. `test.todo` counts as
skipped, deliberately. An assertion-free test fails the same step, which the
house testing rules already reject in review and which costs nothing to reject
here.

That last one binds property tests too, and it is the rule worth writing down
because fast-check does not require it: a predicate that returns a boolean
records no assertion, so a property that never actually ran looks identical to
one that passed. Properties assert with `expect` inside the predicate — and
then a suite that silently stopped running is a red build rather than a number
nobody reads.

### The nightly run

`nightly: true` is the run nobody is waiting on, and what it buys are searches
nobody would sit through: every property test runs fifty times the inputs it
asks for, with no new run of any one property started after two minutes, and the route
fuzzer gets ten minutes instead of fifteen seconds. Both jobs get a timeout that
fits, and every suite, a wrapper and a script that states its own limit
included, gets `--timeout 600000` last on its command line. On every other run,
`nightly: false` being every caller that says nothing, a suite whose command is
`bun test` and names no limit gets `--timeout 60000`, and any other suite gets
no limit from the gate ([test-suite](docs/gates/test-suite.md)). Nothing else
about the run changes.

It comes in two halves, and the second is a workflow of its own:

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:
  schedule:
    # 02:00 UTC is the fleet's slot: after the day's work, and finished well
    # before the fleet runners' box's 04:00 reboot window. The runner slice these jobs share
    # is CPU-capped, so the repos in it queue rather than compete.
    - cron: "0 2 * * *"

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}-${{ github.event_name }}
  cancel-in-progress: true

jobs:
  check:
    uses: gokayo43/dev-config/.github/workflows/check.yml@<commit sha> # <release tag>
    with:
      database: postgres
      nightly: ${{ github.event_name == 'schedule' }}

  # What a red nightly leaves behind. Skipped on every other event, and skipped
  # on a cancelled run, which has nothing to say.
  nightly:
    if: ${{ !cancelled() && github.event_name == 'schedule' }}
    needs: check
    permissions:
      issues: write
      actions: read
    uses: gokayo43/dev-config/.github/workflows/nightly-issue.yml@<commit sha> # <release tag>
    with:
      result: ${{ needs.check.result }}
```

A caller that hands `check.yml` a `runner` hands `nightly-issue.yml` the same
one, so the filing runs on the kind of machine the check did.

**Why the filing is not a job inside `check.yml`.** A job inside a called
workflow that asks for a permission its caller has not granted does not merely
lose it — it makes the whole run invalid before any job starts, and neither
`if:` nor `needs` prevents that ([actions/runner#4151][nested-permissions]). A
nightly job in `check.yml` would therefore have broken every repo that bumped
its pin without also widening its token, `nightly: false` and all. The
permissions belong on the caller's own job, which is the one place they can be
widened, and a repo that has not wired up a nightly never names the second file.

`needs.check.result` is one value over every job `check.yml` ran, which is
exactly the question being asked: `failure` files or comments, `success` and
`skipped` close, and anything else — a run that never finished — does nothing.

[nested-permissions]: https://github.com/actions/runner/issues/4151

**Scheduled workflows are disabled after 60 days of inactivity in a public
repository, and only there.** GitHub's own words: "In a public repository,
scheduled workflows are automatically disabled when no repository activity has
occurred in 60 days"
([events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows));
the same page adds that a fork of a public repository has its scheduled
workflows disabled by default. Nothing there applies to a private repository,
and of the repos that call this workflow only `dev-config-db` is public — so for
every other one the schedule keeps running through however quiet a month gets.
Re-enabling a disabled one is a button on the workflow's page in the Actions
tab.

The `concurrency` group above carries the event, as the repo contract requires,
so a push landing while the nightly runs does not cancel it — a cancelled run
files nothing, deliberately.

#### What a red nightly does

One issue per repo, titled exactly `Nightly is red`, carrying the run's link,
the job and step that failed, and, where the fuzzer is what failed, its seed and
the first failure's `curl`.

Every path is search-then-act on that exact title, so a re-run of a red or a
green nightly repeats a comment at worst and never files a second issue:

- red, nothing open under that title → file it;
- red, one open → comment on it;
- red, more than one open → comment on the oldest and close the rest as
  duplicates, saying why;
- green, any open → close them, with a comment naming the green run;
- a run that neither passed nor failed → nothing at all.

The one window it cannot close is between the search and the create: two runs
inside it file two issues. That is what the oldest-wins rule cleans up on the
next run, and it is the accepted cost of not holding a lock somewhere for a job
that runs once a night.

Only the search, the create, the comment and the close can fail the filing step.
Everything that merely describes the run — which step failed, the fuzzer's seed
— degrades to `unavailable: <what>` in the body, because the issue is the point
and a rate-limited read must not be able to swallow it. The search is the
exception and deliberately so: a search that did not answer is not an answer,
and filing on one is how a repo collects a duplicate issue a night.

### Where each gate is written down

`repo-contract`, `stack-gate`, `lint-workflows`, `suppression-hygiene`,
`duplicate-code`, `shell-scripts`, `compose-lint`, `test-suite` and
`mutation-lane` run in the static job; `db-gate` is the
database job, and the route compatibility floor and the route fuzzer are steps
of it. Each
but `lint-workflows` has its page under [`docs/gates/`](docs/gates/), listed in
the table at the top of this file; `lint-workflows` is written down under
"Gating this repo" above.

The gates and scripts of the static job that only read the tree run in the
background, beside the suite, with GitHub's `background: true`: `lint-workflows`,
`shell-scripts`, and the repo's `format:check`, `lint`, `typecheck` and `knip`. A red one fails the job at its end rather than before the
suite, so one run names everything that is red.

### Static sites

Static sites add `.github/workflows/lighthouse.yml`, which builds the site and
holds every Lighthouse category at 100:

```yaml
name: Lighthouse

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

concurrency:
  group: lighthouse-${{ github.ref }}
  cancel-in-progress: true

jobs:
  lighthouse:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1

      - uses: oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0

      - run: bun install --frozen-lockfile
      - run: bun run build

      - uses: treosh/lighthouse-ci-action@3e7e23fb74242897f95c0ba9cabad3d0227b9b18 # 12.6.2
        with:
          configPath: ./node_modules/@gokayo43/dev-config/lighthouserc.json
          uploadArtifacts: true
```

`lighthouserc.json` asserts performance, accessibility, best-practices and SEO at
`minScore: 1` over three runs of `./dist`. A repo that builds somewhere else
copies the file and changes `staticDistDir`.

## Version policy

Dependencies are pinned exactly, with no ranges and no carets, and a version
published to npm is adopted only once it is at least 3 days old. `bunfig.toml`
in each consuming repo enforces both halves:

```toml
[install]
minimumReleaseAge = 259200 # 3 days, in seconds
exact = true
```

`exact`, and not `saveExact`: bun reads the first and ignores the second, so a
repo declaring the second pins nothing while carrying the field that says it
does. Probed as a matched pair on both ends of the range this fleet runs, with
`HOME` neutralised so no user bunfig decides it — `bun add lodash` writes
`4.18.1` under `exact = true` on bun 1.3.11 and 1.4.0, and `^4.18.1` under
`saveExact = true` on both, exactly as declaring neither does. The repo contract
grades the key bun actually reads.

A package published minutes ago cannot be installed, so a compromised release
that is detected and yanked within hours never reaches a lockfile. Three days
outlasts those hours, and a longer window would hold every security fix longer
too. Upgrades take the newest version that clears the window.

The window is moving from 7 days to 3, and its two holders move in order. Each
repo's `bunfig.toml` moves first, in the change that next moves its dev-config
pin: the [repo contract](docs/gates/repo-contract.md) holds a bunfig to at
least 3 days and passes a longer one, so a repo still on 7 days fails nothing.
The Renovate preset follows the slowest of them, because a Renovate PR holding
a version its repo's own window refuses fails `bun install` and never
automerges, so it stays at 7 days for now. The preset moves to 3 days, last,
once every consumer's `bunfig.toml` holds releases for 3 days or less.

The window reads npm publish times, so it never holds a git dependency (probed,
bun 1.4.0: a commit hours old installs under a ten-year window). Every package
this organisation publishes is installed from git, as
`github:gokayo43/dev-config#<sha>` is, so `minimumReleaseAgeExcludes` names
none of them. The preset's window does reach them, through the dates of their
GitHub tags, and the preset exempts everything under `gokayo43/` from it: the
window guards against a stranger's compromised release, and these are ours.

### Vulnerability fixes

A vulnerability fix arrives as a Renovate PR as soon as there is an advisory
for it, outside the weekly schedule and without the preset's wait. The preset
reads two sources, and in a bun repo both reach direct dependencies only: OSV's
by Renovate's design, and GitHub's because Renovate's bun manager reads only
`package.json`, so an advisory against a transitive dependency has nothing to
update. GitHub's advisories also reach Renovate only in a repo with Dependabot
alerts turned on. A fix to a transitive dependency arrives through the weekly
lockfile maintenance instead, once the fixed version clears the repo's window.

The repo's `bunfig.toml` can still refuse the fixed version, and the PR's body
links here for that case. When `bun install` on the PR's branch refuses a
version as too new, add each package it refuses to `minimumReleaseAgeExcludes`,
rerun until the install passes, then take the names off again and commit
`bun.lock`. The lockfile keeps those versions and `bun install
--frozen-lockfile` does not re-check them, so the exclusion lasts one bump and
leaves no standing exemption behind. Until the fixed version clears the window,
anything that resolves it afresh, lockfile maintenance included, refuses it
again. Name each package exactly: bun ignores a scope pattern such as
`"@types/*"`, and an exclusion does not reach the package's own dependencies,
so a dependency the fix moves to a new version needs its own entry (both
probed, bun 1.4.0).
