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
`node_modules/.bin/bun-tools lint --help` lists what it takes. `bun-tools` adds
one flag, `--no-script`: without it, Bun runs the repository's own script named
`lint`, `fmt` or `check` where there is one. It runs no other command of Bun's.

## What it prints and how it ends

The first line on stderr names the tool and its version, such as
`bun lint 1.5.0`. stdout is the tool's own, so `--format=json` can be piped
into another program.

stdin, the working directory and the exit status are the tool's own. A signal
sent to `bun-tools` goes to the tool, and a tool that a signal ends gives 128
and that signal's number. Three statuses are `bun-tools`' own:

| Status | When                                                         |
| ------ | ------------------------------------------------------------ |
| 2      | the first argument is not `lint`, `fmt` or `check`           |
| 126    | Bun's program is installed and does not start                |
| 127    | the package that holds Bun for this machine is not installed |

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

An install that leaves optional dependencies out, such as `npm ci
--omit=optional`, has no program, and `bun-tools` says so and stops. Two systems
have a package that is not among the five and that a repository adds itself, at
the version this package's `package.json` pins the others to:

- a Linux without glibc, such as Alpine: `@oven/bun-linux-x64-musl` or
  `@oven/bun-linux-aarch64-musl`. `npm ci` cannot tell it from the glibc
  package and would install both on every Linux machine.
- Windows on ARM: `@oven/bun-windows-aarch64`.
