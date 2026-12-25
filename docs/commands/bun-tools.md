# The bun-tools command

`bun-tools` lints, formats and type-checks with one pinned Bun, whatever the
repository itself runs on. Every repository that installs
`@gokayo43/dev-config` has it, on Bun or on Node, installed by bun or by npm:

```json
{
  "scripts": {
    "format": "bun-tools fmt",
    "format:check": "bun-tools fmt --check",
    "lint": "bun-tools lint --report-unused-disable-directives-severity=error",
    "typecheck": "bun-tools check"
  }
}
```

| Command           | What it runs                                                                         | Its configuration |
| ----------------- | ------------------------------------------------------------------------------------ | ----------------- |
| `bun-tools lint`  | oxlint's rules, the ones that read types and a repository's own `jsPlugins` included | `.oxlintrc.json`  |
| `bun-tools fmt`   | a formatter that writes files as oxfmt does; `--check` only reports                  | `.oxfmtrc.json`   |
| `bun-tools check` | TypeScript 7's type checker                                                          | `tsconfig.json`   |

Everything after the command's name goes to it as written, and
`bunx --no-install bun-tools lint --help` lists what it takes. `bun-tools`
puts two flags of Bun's ahead of it:

- `--no-script`, for all three. Without it, Bun runs the repository's own script
  named `lint`, `fmt` or `check` where there is one.
- `--flavor=oxfmt`, for `fmt`. Without it, Bun formats a repository that has no
  formatter configuration at Prettier's 80 columns, not at oxfmt's 100. A value
  in a configuration file wins over it, and so does a `--flavor` of your own.

It runs no other command of Bun's.

A package script needs nothing beside the runtime the repository is on, and
neither does `bunx --no-install bun-tools`, which is how a git hook calls it. A
direct call of `node_modules/.bin/bun-tools` needs `node` on the machine, since
that is what the file's first line starts.

## What it prints and how it ends

The first line on stderr names the tool and its version, such as
`bun lint 1.5.0`. stdout is the tool's own, so `--format=json` can be piped
into another program.

stdin, the working directory and the exit status are the tool's own. `bun-tools`
hands SIGTERM, SIGINT, SIGHUP, SIGQUIT, SIGALRM, SIGUSR1 and SIGUSR2 to the tool
and waits for it to end. SIGKILL reaches no program, so after one the tool runs
on by itself. A tool that a signal ends gives 128 and that signal's number.
Four statuses are `bun-tools`' own:

| Status | When                                                         |
| ------ | ------------------------------------------------------------ |
| 2      | the first argument is not `lint`, `fmt` or `check`           |
| 125    | a write would reach a file with a second hard link           |
| 126    | Bun's program is installed and does not start                |
| 127    | the package that holds Bun for this machine is not installed |

## What it does not write into

bun hard-links the packages it installs to its own store, so one file on the
disk is that package in every checkout on the machine. A write into one of them
changes them all, and an install that was set aside as `node_modules.old` is a
folder like any other to a formatter.

Before a run that writes, which is `fmt` on files and `lint` with `--fix`,
`--fix-suggestions` or `--fix-dangerously`, `bun-tools` therefore asks the tool
for the files it would write (`--list-files`). Where one of them has a second
hard link, it writes nothing, names the file and ends with 125:

- Move an installed package out of the repository, or name its folder in
  `.gitignore`.
- Put a copy in the place of a file of your own that is linked to another
  checkout.

It also ends with 125 where the list cannot be had, and where the files are not
to be found from the working directory, as with `fmt --cwd`.

## Where it differs from oxlint

Measured with Bun 1.5.0 against oxlint 1.94 and oxlint-tsgolint 7.0.2007.

- A `disable-next-line` for `typescript/no-unsafe-type-assertion` does nothing
  above an expression that starts on that line and carries its `as` on a later
  one. The finding is reported and the directive is reported as unused
  ([oven-sh/bun#50853](https://github.com/oven-sh/bun/issues/50853)). A
  `/* oxlint-disable … -- reason */` before the statement and a
  `/* oxlint-enable … */` after it work.
- Two React judgements stay silent on a prop with a field named `current`, as
  [the README](../../README.md#what-the-react-compiler-declines-to-optimize) says.

## Where the program comes from

This package names Bun's program for Linux, macOS and Windows in its
`optionalDependencies`, one `@oven/bun-*` package per system and processor, and
bun and npm install the one that fits the machine. It is about 80 MB to
download and 159 MB on disk. The packages hold the program alone, so nothing
named `bun` lands in `node_modules/.bin`, and a script that says `bun` still
gets the Bun the repository runs on.

Two installs end with 0 and without the program, and `bun-tools` then stops with
status 127:

- One that leaves optional dependencies out, such as `npm ci --omit=optional`.
  Install again with them.
- One that ran while the program was younger than `minimumReleaseAge` in
  `bunfig.toml`. bun then writes a lock file without the program, and no later
  `bun install` brings it, `--force` included. Once the release is older than the
  window, run `bun update @gokayo43/dev-config`, which leaves the pin itself where
  it is (probed, bun 1.4.4).

Two systems have a package that is not among the five and that a repository adds
to its own `devDependencies`, at the version this package's `package.json` pins
the others to:

- a Linux without glibc, such as Alpine: `@oven/bun-linux-x64-musl` or
  `@oven/bun-linux-aarch64-musl`. It is not among the five because of npm's lock
  file. npm 12 writes there which C library a package is for, and `npm ci`
  installs the one that fits. npm 11 does not write it, and `npm ci` from its
  lock file would install both programs on every Linux machine (probed, npm
  11.7.0 and 12.2.3).
- Windows on ARM: `@oven/bun-windows-aarch64`.

The Renovate preset leaves such a package alone, since a newer one would lint
with another Bun than every other machine. Move it by hand in the change that
moves `@gokayo43/dev-config`.

## Moving a repository

A repository that lints with `oxlint` and formats with `oxfmt` moves in one
change, and the contract refuses it until every step it can read is done.

1. Look at the window first. If `minimumReleaseAge` in `bunfig.toml` is longer
   than this package's Bun has been out, wait until it is not. `npm view
   @oven/bun-linux-x64 time` gives the day each version came out.
2. Move the `@gokayo43/dev-config` pin and the `check.yml` pin to one commit. An
   older `check.yml` still demands `oxlint-tsgolint`.
3. Remove `oxlint`, `oxlint-tsgolint` and `oxfmt` from every manifest, then
   install. `@oxlint/plugins` stays where a lint plugin of the repository's own
   takes its types from it.
4. Write the four scripts above, with the flags the old ones had. Every other
   script that names one of the three programs changes too, such as a `lint:fix`,
   and so does a workspace's `bun check --no-script`, which would check with the
   Bun the repository runs on.
5. Replace the program in each hook of `lefthook.yml` and keep its arguments.
   `--no-error-on-unmatched-pattern` lets a commit through that stages only files
   the configuration ignores:

   ```yaml
   format:
     glob: "*.{js,jsx,ts,tsx,json,css,md}"
     run: bunx --no-install bun-tools fmt --check --no-error-on-unmatched-pattern {staged_files}
   lint:
     glob: "*.{js,jsx,ts,tsx}"
     run: bunx --no-install bun-tools lint --report-unused-disable-directives-severity=error --no-error-on-unmatched-pattern {staged_files}
   ```

   `--no-install` makes a checkout with no install fail, where `bunx` alone would
   look for a package of that name on npm. A repository on Node writes `npx
   --no-install bun-tools`.

6. In `.oxlintrc.json`, point a `$schema` that names a file under
   `node_modules/oxlint` at the address [the README](../../README.md#oxlint)
   gives, and remove a `react/react-compiler` entry, which Bun refuses. Move a
   `[lint]` table of any `bunfig.toml` into this file.
7. Run the `format` script once and commit what it writes. Then run the lint, the
   type check and knip, and fix what the newer rules find.

A move across several releases also meets what the contract asked for in between.
Each message says what to write.
