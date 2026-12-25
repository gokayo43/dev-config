# `toMatchObject` that compares every place

`@gokayo43/dev-config/to-match-object` repairs `toMatchObject` for every test
file of a `bun test` run that loads it first. A repo adds one line to its
`bunfig.toml`, after any preload it already lists:

```toml
[test]
preload = ["./node_modules/@gokayo43/dev-config/to-match-object.ts"]
```

Bun reads `bunfig.toml` only from the directory `bun test` runs in, so a
monorepo writes the line in each package whose tests run on Bun, and in the
root. The path starts from the package: `../../node_modules/…` in `apps/web`. In
a root that never runs `bun test` itself the line does nothing and costs
nothing, and it is there for the day somebody runs one from it.

Write the path. Bun and the repo contract also take the package's name,
`"@gokayo43/dev-config/to-match-object"`, but the
[mutation lane](../gates/mutation-lane.md)'s runner reads every preload as a
path, so a repo that writes the name has no mutation run: it ends on
`preload not found` (`@hughescr/stryker-bun-runner` 1.6.0).

## What it repairs

Bun's own `toMatchObject` calls any two dates, maps or sets a match, and any two
errors whose own fields match, whatever their message or cause
(oven-sh/bun#44405, #15673; Bun 1.5.0 still does). It does the same with regular
expressions and `ArrayBuffer`s, and a byte array such as a `Buffer` matches any
longer one that starts with it. These pass:

```ts
expect({ at: new Date(1) }).toMatchObject({ at: new Date(2) });
expect({ label: Buffer.from("abc") }).toMatchObject({ label: Buffer.from("ab") });
```

Bun's own also passes over a place whose object, on either side, stood at a
place before it. These pass, though the second place is wrong:

```ts
const open = { kind: "open" };
expect([open, open]).toMatchObject([{ kind: "open" }, { kind: "closed" }]);
expect([{ kind: "open" }, { kind: "closed" }]).toMatchObject([open, open]);
```

With the line, those places are compared too, as Bun's own compares a place it
does not pass over. The failure names the place, as in `At [1].kind:`.

With the line, a date, error, map or set that the expected value holds has to
equal the one received, as `toEqual` compares them, at any depth: in a list, an
object, a class or its instance, a function, or a map or set. The rest of the
match is Bun's own, and so is the difference a failure shows. The failure also
names the field, as in `At lines[1].at:`.

- A map, set or error is compared whole, so an extra entry, or an extra field on
  an error, is a difference. To match part of an error, expect a plain object:
  `{ cause: { message: "late" } }`.
- `toEqual` tells errors apart by their name, not their class, so an error of a
  subclass that sets no `name` still matches one of its parent.
- Two invalid dates differ, as they do under `toEqual`.
- Bytes match bytes of the same kind, length and contents, where a `Buffer` is of
  the kind `Uint8Array`, and a regular expression matches one of the same source
  and flags. Inside a map, set or error `toEqual` compares them, which refuses
  two float arrays that hold `NaN`.
- What Bun's own misses in a field added to a typed array, such as another date,
  still passes. Each byte is a field too, and listing those takes seconds.
- Its checks count towards `expect.assertions(n)`. A call counts as two where
  Bun's own counts as one, plus one for each date, error, map or set it compares,
  so `toMatchObject({ at: day })` counts as three. A `.not` that a difference of
  its own finding settles counts one less, since Bun's own is then not asked. At
  a place that Bun's own passes over, a value without fields, such as a `File`,
  counts one more.
- At a place that Bun's own passes over, four rare differences still pass: a
  field added to a date, the contents of a `File` that carries an added field, a
  matcher that stands in the received value, and a getter that the expected
  value inherits.
- A matcher that remembers, such as `expect.stringMatching(/o/g)`, answers
  differently the second time. In an expected object that stands at two places it
  is now asked at both, so leave out the `g`.
- Bun 1.4.4 hands a replaced matcher no label, so there
  `expect(value, "label").toMatchObject(…)` fails without its label. Bun 1.5.0
  prints it.
- Bun's own also calls any two functions whose own fields match a match, and that
  stays.

The [repo contract](../gates/repo-contract.md) refuses a repo whose suite is
`bun test` and whose bunfigs do not name it. It does not follow a preload file
that imports it.

## When it goes

When Bun repairs `toMatchObject`. `tests/to-match-object.test.ts` runs Bun's own
on two different dates, on one object received twice, on a byte array longer than
the expected one and on an object where a regular expression is expected, and
expects it to pass all four. It goes red on the first Bun that refuses one, and
its comment says what goes when.
