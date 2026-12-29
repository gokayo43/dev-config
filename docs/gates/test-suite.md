# The test suite

The repo's suite, run so that a green suite means something: the run happened,
no test skipped, no test asserted nothing, nothing in it opened a network
connection past its own loopback, and the coverage floor the repo declares was
actually applied to it. A daemon the suite reaches over a unix socket, Docker's
among them, is outside the seal: [What the seal costs](#what-the-seal-costs).

## Which command is the suite

The `test` script the repo's `package.json` declares, run through `bun run`;
bare `bun test` where no script is declared. A repo whose tests need a bootstrap
around them puts it there — containers to start, a stray env file to refuse,
fixtures to build — and one consuming repo's bare `bun test` is _designed_ to
die, on dead-port sentinels its wrapper replaces. A gate running `bun test`
regardless was grading a command that repo has never asked anyone to run, and
there is nothing a repo could have written to say so.

The flags this step adds — `--coverage`, the two `--reporter` flags and, where
[the limit a test is given](#the-limit-a-test-is-given) applies, `--timeout` —
are **appended** to the script rather than substituted for it: `bun run` passes
its trailing arguments to the script, so they reach the `bun test` the script
ends in. That is what a wrapper owes in exchange for being the suite: it has to
end in a `bun test` its own trailing arguments reach, forwarding `"$@"` where it
builds an argv of its own. A script that keeps them to itself writes no report,
and the step says exactly that rather than letting the two checks below report
a missing file as the fault they were looking for.

There is no input for this, deliberately. The command is a fact the repo already
declares in the one place every other tool reads it, and an input would be a
second place for it to be written — drifting from the script the moment somebody
changes one of them. The fallback cannot be `bun run test` unconditionally
either: with no script of that name bun runs the `test` on `PATH`, which is
`/usr/bin/test`, and the run dies on the first flag with a message about a
binary operator.

## The unit lane

"Unit lane" here is not a naming convention a repo opts into — it is the job
this step runs in. `check.yml`'s `static` job declares no service containers, so
the suite it runs has nothing but the runner: no database, no cache, no
third-party host. Everything that needs one of those is the `database` job,
which runs [the database gate](db-gate.md) rather than `bun test`. So the lane
is decided by the workflow and this step only has to hold it to what it already
is.

A test that dials a live host in that lane costs three things. It is slow in
proportion to somebody else's latency; it is graded by somebody else's uptime,
so it fails on the day the gate is loudest and passes on re-run; and it makes
the suite untrue about what it covers, since the assertion that survived was
about a response nobody in this repo wrote.

So the run is **sealed**: the suite is executed inside a network namespace with
no route out of it, and the connection fails at the line that made it. Not a
proxy variable a test can unset, not a firewall rule that outlives the step that
set it — a namespace, which goes away with the process that had it.

Loopback is inside the seal and is brought up. A test that starts a server and
calls it on `127.0.0.1` is talking to itself, and refusing that would be
refusing the in-process integration test rather than the live call. The runner's
own ports are on the other loopback either way: a service container published on
`localhost` is not reachable from inside the namespace, which is the same
statement as "this lane has no database".

The seal is bubblewrap, run as the user the step already runs as:

```sh
bwrap --unshare-net --unshare-pid --dev-bind / / --proc /proc --die-with-parent -- <the suite>
```

It needs no root at any point. bubblewrap makes a user namespace and inside it
the network namespace, so the suite keeps the step's uid, working directory and
whole environment (`PATH`, `TMPDIR`, the runner's variables and the repo's own),
and every file it writes is the step user's. Three things in that line are
load-bearing if the step is ever edited:

- **`--unshare-pid` and `--die-with-parent` together are what end the suite with
  the step.** bwrap passes no signal on to the command it runs, and a suite that
  runs through a `test` script has `bun run` between the step and `bun test`, so
  without its own process namespace the suite outlives a cancelled step. With
  one, the kernel kills every process in it once its first process exits, and
  `--die-with-parent` makes that happen when bwrap or the step's shell dies,
  whichever signal killed it.
- **`--proc /proc` comes after the bind of `/`.** The bind is recursive and
  applied in order, so the other way round the host's `/proc` covers the new
  one, and the pid the suite is handed for its own child names some other
  process of the machine.
- **The `/` bind is a `--dev-bind`.** A plain `--bind` mounts `/dev` with its
  devices unusable, and writing to `/dev/null` fails.

### What a runner needs

bubblewrap installed, and allowed to create a user namespace. Where AppArmor
restricts unprivileged user namespaces
(`kernel.apparmor_restrict_unprivileged_userns` reads `1`), that takes an
AppArmor profile that lets `bwrap` create one. Running the seal needs no
sudoers line. On a machine of the caller's own with passwordless sudo and apt,
such as a managed runner's fresh Ubuntu 24.04 VM, `check.yml`'s
`seal-setup: true` installs both before the install step; README's
[Where it runs](../../README.md#where-it-runs) says what it changes on the
machine.

The step tries the seal before the suite starts, with the exact `bwrap` line
above around a server that binds `127.0.0.1` and calls itself. A runner with no
`bwrap` on `PATH` is told to install it; a runner whose `bwrap` cannot take the
namespace gets bwrap's own output and what to allow. Either way the job fails
there, and a suite that genuinely reaches a network says so in `test-network`
instead.

### What the suite sees inside

- Loopback alone, with `127.0.0.1` and `::1`.
- Its own `/proc`: the suite's processes alone, numbered from 1, where 1 is
  bubblewrap and the suite's command is 2.
- Its own uid, with every other uid shown as `nobody` (65534) and every other
  group as `nogroup`: a file root owns reads as owned by `nobody`. Access is
  still decided by the real ids, so the suite can read and write what the
  step's user can.
- No way to gain privileges: bubblewrap sets `no_new_privs`, so `sudo` and every
  setuid program fail inside.
- No process outlives the suite's command: when it exits, whatever it left
  running is killed with the namespace.
- On a cancel, the suite is killed outright rather than sent SIGTERM, so a
  handler that cleans up on SIGTERM does not run.

## What the seal costs

A suite that starts its own datastore is the case to know about, because it
fails inside the seal and the failure looks like the gate rather than like the
lane. `docker run -p 5432:5432 …` from inside the namespace _starts_: the
daemon is reached over a unix socket, and a filesystem socket is not network.
The container's published port is on the host's loopback, though, and the
namespace has its own — so nothing in the suite can connect to what it just
started, and the run fails on connection refused.

The fix is not the escape. A datastore a unit lane needs is either in-process
(PGlite, an embedded store) or reached over a unix socket, both of which work
inside the seal untouched; a datastore a _suite_ needs is the `database` job's
subject, and that job does not run through this step. The escape is for a suite
that reaches somebody else's host, which is a different thing and a rarer one.

## Naming a suite that has to reach a network

The `test-network` input is the reason, not a switch:

```yaml
with:
  test-network: the payment contract tests run against the provider's sandbox
```

Non-empty unseals the whole suite and prints the reason as a notice on the run.
It is read in review exactly like the reason on a lint directive, and it is
about the suite — "it is slow otherwise" is a statement about the seal and not
an answer. Empty, which is every repo until one has an answer, is sealed.

The value is trimmed before it is read, the way every allowlist entry in this
repo is: a reason made of spaces is not one, and a workflow that wrote `"   "`
gets the seal rather than a waiver nobody can read. It also has to fit on one
line — a workflow command ends at the first newline, so everything after it
would land in the log as whatever those lines happen to spell, which is worse
than no reason because it reads like the whole one. A multi-line value is
refused outright.

There is no per-file form of this. `bun test` grades coverage over one process
against `bunfig.toml`'s `coverageThreshold`, so splitting the suite into a
sealed run and an open one would grade each half against the whole floor and
fail both — a lane split that costs the coverage gate is not a lane split worth
having.

## The limit a test is given

On every run but the nightly, the step appends `--timeout 60000` when the
suite's command is `bun test` itself and names no limit: the repo declares no
`test` script, or its script begins with `bun test` and does not contain
`--timeout`. Each test and each hook then has a minute, where bun's own default
is five seconds.

Five seconds is too short for a correct test on a busy runner. A test's wall
time is its CPU time over the share of a core it gets: a case needing about 0.1
seconds of CPU took 3.9 seconds at a 3% quota, and timed out at five seconds in
a full run at a load of 40 on 16 cores (measured in this repo's own suite,
2026-11-19). A minute is the ceiling two consuming repos each chose for their
own suites under that load. A test needing up to 1.8 seconds of CPU still passes
at a 3% share, and a hung test costs one minute of the job's bound, fifteen
unless the caller passes `static-timeout-minutes`.

There is no input for the number. A repo that wants another limit states it in
one of three places:

- `--timeout` in its `test` script. The step then appends none, because bun
  keeps the last `--timeout` it is given and the step's would win.
- `setDefaultTimeout` in a test file, which bun ranks above the flag for that
  file.
- a limit on a single test, which bun ranks above both.

A `timeout` key in `bunfig.toml` is not a fourth place: bun 1.4.0 and 1.4.4
ignore it.

Any other `test` script is a suite command its repo designed, and the step
appends no limit to it: a wrapper such as `bun scripts/run-tests.ts`, and a
script that reaches `bun test` behind an environment assignment or another
command, such as `BOOTSTRAP=1 bun test`. That suite runs on the limit its own
command states, or on bun's five seconds where it states none.

One state is accepted rather than bounded. bun charges the whole limit to every
test whose `beforeEach` hangs, so a hook hung before every test of a large file
costs a minute per test, and about a dozen such tests run the job out of its
bound, fifteen minutes by default. A hung `beforeAll` costs the minute once.
When the job runs out, it ends cancelled with no junit report, and the step's log names each test
that had timed out by then: a `(fail)` line with the test's name and about
60000ms, followed by `^ a beforeEach/afterEach hook timed out for this test.`
The job's limit is `check.yml`'s, fifteen minutes or the caller's
`static-timeout-minutes`, and this step puts no bound of its own around the
suite.

## The budget a nightly gets

`nightly: true` hands the run two variables and one flag, and every property
test in the repo reads them through
[the property budget](../exports/property.md): `PROPERTY_RUNS_FACTOR=50`,
`PROPERTY_TIME_LIMIT_MS=120000`, and `--timeout 600000` on `bun test`. The flag
goes on every shape of suite, a wrapper and a script that states its own limit
included, and last on the line, so it is the limit bun keeps.

The factor is what makes the nightly a different search from the one a developer
waits for; the time limit is what makes the factor safe, since fifty times one
slow property is a job that never ends. The per-test bound has to clear the
per-property one with room for a test holding several of them — below it, every
long property is a timeout rather than a longer search — and the job's own
`timeout-minutes`, which `check.yml` raises under the same input, is what bounds
the suite.

## The coverage floor

The step passes `--coverage`, and that flag is what makes a repo's
`coverageThreshold` a gate: bun reads the threshold only while it is collecting,
and a repo that declares one and never collects has the field without the floor
— a file at 25% passes a floor of 0.99 (probed, bun 1.4.0 and 1.3.11).

The flag lives here rather than as `[test] coverage` in the repo's own bunfig,
which is the other way to turn collection on, because bun has no per-run way
back off one. As a repo-local default it applies the per-file floor to every
run anybody makes, and a scoped `bun test <file>` then exits 1 with nothing
failing — over the files that run loaded but was never pointed at, which is most
of them. The narrow check somebody runs while working is red whatever the code
says, which is how a floor teaches people to ignore it. A floor is a gate on the
run CI makes; it is not a tax on every run made on the way there.

So the [repo contract](repo-contract.md) refuses `[test] coverage` in a repo's
own bunfig — the key, not one spelling of it. `true` is the harm above. `false`
is the worse one, and it is not symmetrical with leaving the key out: bun takes
the bunfig over the command line, so `coverage = false` **wins over the
`--coverage` this step passes** and no coverage is collected at all (probed, bun
1.4.0 and 1.3.11 — a file at 25% under a floor of 0.9, no table printed, exit
0). That repo declares a floor, satisfies the contract's threshold rule, and is
graded by nothing; nothing in this step can tell it apart from a repo that
passed, because the argv is the same and the run is honestly green. The repo
declares the floor; this step is what applies it; the key is how a repo would
take that decision back, in either direction.

## The run the report proves happened

`bun test` writes a junit report, and three facts are read back off it:

- that it is **there at all**. A green run that wrote none is a suite the
  reporter flags never reached, so the floor above was applied to nothing and
  the two checks below have nothing to read. It is named as its own failure
  because it is the one a wrapper script produces, and every grep after it would
  otherwise report the missing file as the fault it was looking for.
- `skipped="0"` on the root element. A suite that skips when its infrastructure
  is absent leaves CI green over nothing at all, which is the failure mode this
  whole page is about, arriving through a different door.
- no `assertions="0"` on any test case. A test that returned early, or one whose
  property predicate returned a boolean instead of asserting, is
  indistinguishable from a test that never ran.

The report is uploaded when the suite or one of these checks fails, because that
is when the per-test detail is worth having. A suite that passed and a cancelled
run upload nothing, because stored files count against the account's storage, and
that holds for a suite that passed in a job where a later step failed. A stored
report is gone after three days.

## Cancellation

The runner cancels a job, and ends a step that runs out of its time, by
signalling the process it started — SIGINT, then SIGTERM 7.5 seconds later,
then SIGKILL 2.5 seconds after that — and by signalling nothing else in the
tree. So the suite runs as a job this step owns and the first signal is
forwarded to it. Sealed, the forwarded signal ends bwrap, and the suite's
process namespace goes with it, grandchildren included; a step killed outright
takes it down through `--die-with-parent`. Unsealed, the signal goes to the
suite's first process alone, so a process that a suite run through its `test`
script started can outlive the step.
