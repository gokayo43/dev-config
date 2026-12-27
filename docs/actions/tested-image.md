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
seven>`. On anything else, a failed step included, the caller builds the commit.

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
