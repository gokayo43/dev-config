# The tested image goes live

`tested-image` is an action a repo's own workflows call, and no gate. A landing
builds an image and tests it. After the merge this action gives that very image
the merge's commit and puts it under the tag a deploy asks for, in seconds and
with no second build.

```yaml
# In the job that tested the image, as its last step but one.
- uses: gokayo43/dev-config/.github/actions/tested-image@<sha>
  with:
    step: keep
    image: ghcr.io/<owner>/<name>
    tree: <the git tree it was built from>
    folder: <the image, packed by `skopeo copy docker-archive:… dir:<folder>`>

# In the workflow that builds the image on a push to the default branch.
- uses: gokayo43/dev-config/.github/actions/tested-image@<sha>
  id: name
  continue-on-error: true
  timeout-minutes: 2
  with:
    step: name
    image: ghcr.io/<owner>/<name>
    check: ci.yml
```

`outputs.named` is `true` once the image stands under `sha-<the commit's first
seven>`. On anything else, a failed step included, the caller builds the commit,
except after a red walk.

## A red walk

A walk goes through the finished image as a person would. When a second build
follows a red one and that one is green, the image goes live and nobody hears of
the first. So a caller whose job walks through its image says a red walk in one
error on the job that runs `keep`, with this title and whatever a person needs to
find the walk:

```bash
echo "::error title=Red walk::<walk, case, line and reason, a line break as %0A>"
```

`name` then answers `refused: true`, with those words in `why`. The caller builds
nothing, ends red and shows the words. The repair, of the change or of the walk,
is a landing of its own, whose image goes through the walks again. Which failures are a red walk is the caller's to say: every other
failure in that job writes no such error, and the commit is built after the merge.

The caller reads `refused`, never whether `why` is empty: GitHub drops an output
that holds something it takes for a secret.

A red walk is lost in two ways the caller has to close:

- `wait` ends before the job can still say it. Let it cover the limit of the job
  that builds. The wait ends when that job does, so only a job that hangs costs it.
- A step before `name` fails, and `name` is skipped. Run it with
  `if: ${{ !cancelled() }}`. A registry that is away then hides nothing.

## What it holds to

- The image that gets a commit's tag was built from exactly that commit's tree,
  by a landing whose check ended green. A red, a cancelled and a running check,
  two checks of one head, and a default branch that moved in between all mean no
  tag.
- `keep` writes only to `<image>-tested`, which nothing deploys from. So an image
  that never merges is never one a deploy can ask for.
- What says which image was tested is a notice on the job that tested it, never
  the registry, where every job that may push can write.
- The image under the tag differs from the tested one in its commit alone: the
  layers are the same bytes, and in the settings `GIT_SHA` and nothing else has
  changed. The image sets `GIT_SHA` as an environment variable and holds the
  commit nowhere else.
- A tag that stands is left as it is, since that image may already have run.
- A red walk refuses the commit whose tree it went through and no other, however
  the check and the build ended, and also when somebody started that job again and
  it was green. Only the job named by `job` can say it.
- The commit's tag comes before `latest`.

## The image beside the check

Where the image takes longer than the tests, the landing would wait for it. A
workflow of its own then builds it beside them:

```yaml
name: Image beside the checks
run-name: Image of ${{ github.event.workflow_run.head_sha }}
on:
  workflow_run:
    workflows: [<the check's name>]
    types: [requested]
```

GitHub hangs such a run on the default branch's commit of that moment, so it is
none of the landing's checks. `name` gets that workflow's file as `builder`,
finds its run by the name `Image of <the merged head>`, and waits up to `wait`
seconds while it still builds.

Such a job runs with the repository's own token on the code of a pull request, so
it refuses one that comes from a fork.

## What was compared before the merge

An image can be right for the landing and wrong by the time it merges, because it
was compared with something that has changed since. `keep` and `name` both take
`against`, one git object of 40 characters that names what the image was compared
with. Where the two differ, the image gets no tag.

## On the server that deploys

GitHub's run first waits for a machine, so a deploy can name the image itself
right after the merge. It runs the program beside the action, at the commit the
workflow pins, with Bun and nothing installed:

```sh
GH_TOKEN=<GitHub's login> bun --no-install here.ts \
  ghcr.io/<owner>/<name> <owner>/<repository> <full commit> \
  --check ci.yml --builder landing-image.yml --compared prisma/migrations < <key>
```

The registry's key comes on standard input: a classic token that may write
packages, since GitHub's registry takes no other. Such a token is good for every
package its account may write to. `--builder`, `--job` and `--check` are the
action's inputs. `--compared` is a path, for a caller that gives the action
`against`.

It looks once, says one sentence and ends with a status. On 0 the sentence is
`the image stands under its tag, sha256:<64 hex>`, the digest of the manifest
that stands under the tag, and after it a warning where there is one.

| Status | It means                                                                             | The deploy                         |
| ------ | ------------------------------------------------------------------------------------ | ---------------------------------- |
| 0      | The image stands under the commit's tag, whoever put it there.                       | goes on                            |
| 3      | Not by this road.                                                                    | waits for GitHub's run             |
| 4      | Not yet: the check or the build still runs, or the merge before this one has no tag. | asks again                         |
| 5      | The check ended and was not green, or a walk was red.                                | waits for GitHub's run             |
| 6      | There is no key, or the registry refuses it.                                         | says so and waits for GitHub's run |
| 1, 2   | It broke, or got something it cannot use.                                            | may ask again after a 1            |

GitHub's run stays as it is. It finds the tag and does nothing, or does the work
where this did not. Both give the tag the same bytes, so two at once do no harm.
What holds besides the list above:

- It names only a merge that is on the default branch.
- It begins to write the tag at most a minute after the merge, and that write
  takes at most 20 seconds. Where GitHub's run builds the commit after all, that
  build looks for the tag once and then pushes over it. A caller whose build can
  look within 80 seconds of the merge cannot use this. A build started by hand
  replaces a tag at any time.
- With `--compared`, the merge before this one has to have its tag. That makes it
  the last image, and the path as it was there is what the image has to have been
  compared with. On GitHub the caller's runs go one after another and it looks the
  last image up itself.

## What the job owes it

- For `keep`: `packages: write`. For `name`: that, and `actions: read` and
  `checks: read`. `clear`, which deletes from `<image>-tested` what is over a day
  old, needs `packages: write`.
- A limit on each step and a higher one on the job. GitHub calls a run whose job
  reached its own limit cancelled, and a deploy that waits for the run's colour
  then waits for nothing.
