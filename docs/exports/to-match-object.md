# `toMatchObject` that compares dates

`@gokayo43/dev-config/to-match-object` repairs `toMatchObject` for every test
file of a `bun test` run that loads it first. A repo adds one line to its
`bunfig.toml`, after any preload it already lists:

```toml
[test]
preload = ["./node_modules/@gokayo43/dev-config/to-match-object.ts"]
```

Bun reads `bunfig.toml` only from the directory `bun test` runs in, so a
monorepo writes the line in each package that has tests, and in the root where
its suite runs there. The path starts from the package:
`../../node_modules/…` in `apps/web`.

Write the path, not the package name. Bun takes either, but the
[mutation lane](../gates/mutation-lane.md)'s runner reads every preload as a
path, and a name there ends the run on `preload not found`
(`@hughescr/stryker-bun-runner` 1.6.0).

## What it repairs

Bun's own `toMatchObject` calls any two dates, maps or sets a match, and any two
errors whose own fields match, whatever their message, cause or class
(oven-sh/bun#44405, #15673; Bun 1.5.0 still does). This passes:

```ts
expect({ at: new Date(1) }).toMatchObject({ at: new Date(2) });
```

With the line, a date, error, map or set that the expected value holds has to
equal the one received, as `toEqual` compares them, at any depth: in a list, an
object, a class instance, or a map or set. The rest of the match is Bun's own,
and so is the difference a failure shows. The failure also names the field, as
in `At lines[1].at:`.

- A map, set or error is compared whole, so an extra entry, or an extra field on
  an error, is a difference. To match part of an error, expect a plain object:
  `{ cause: { message: "late" } }`.
- Two invalid dates differ, as they do under `toEqual`.
- Its checks count towards `expect.assertions(n)`.
- Bun 1.4.4 hands a replaced matcher no label, so there
  `expect(value, "label").toMatchObject(…)` fails without its label. Bun 1.5.0
  prints it.
- Bun's own also calls any two regular expressions, functions or `ArrayBuffer`s
  a match, and that stays.

The [repo contract](../gates/repo-contract.md) refuses a repo whose suite is
`bun test` and does not load it.

## When it goes

When Bun repairs `toMatchObject`. `tests/to-match-object.test.ts` runs Bun's own
on two different dates and expects it to pass them, so it goes red on the first
Bun that no longer does, and its comment lists what to delete with it.
