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

## What the job owes it

- For `keep`: `packages: write`. For `name`: that, and `actions: read` and
  `checks: read`. `clear`, which deletes from `<image>-tested` what is over a day
  old, needs `packages: write`.
- A limit on each step and a higher one on the job. GitHub calls a run whose job
  reached its own limit cancelled, and a deploy that waits for the run's colour
  then waits for nothing.
