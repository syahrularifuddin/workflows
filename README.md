# workflows

Shared GitHub Actions workflows for my repositories. Repositories call these
with `@main`, so a change merged here applies to every repository on its next run.

| Workflow | Use |
| --- | --- |
| `ai-review.yml` | LLM pull request review and the `AI Review` commit status. The script in `scripts/` is always taken from this repo's `main`. |
| `deploy-vps.yml` | Build images, push to GHCR, roll out with Docker Compose on the VPS. |
| `rust.yml` | rustfmt, clippy and `cargo test`. |
| `js.yml` | npm or Bun install, then the caller's commands. |

## Callers

AI review (the `workflow_run` trigger must stay in the calling repository):

```yaml
name: AI PR Review
on:
  workflow_dispatch:
    inputs:
      pr_number: { description: Open PR number, required: true }
      head_sha: { description: Full 40-character PR head SHA, required: true }
  workflow_run:
    workflows: ["CI"]          # the caller's CI workflow name
    types: [completed]
permissions: {}
concurrency:
  group: ai-review-${{ github.repository }}
  cancel-in-progress: false
jobs:
  review:
    permissions: { actions: read, contents: read, pull-requests: write, statuses: write }
    uses: syahrularifuddin/workflows/.github/workflows/ai-review.yml@main
    with:
      ci_workflow: ci.yml
      ci_summary: lint, tests and build
      pr_number: ${{ inputs.pr_number }}
      head_sha: ${{ inputs.head_sha }}
    secrets:
      REVIEW_APP_ID: ${{ secrets.REVIEW_APP_ID }}
      REVIEW_APP_PRIVATE_KEY: ${{ secrets.REVIEW_APP_PRIVATE_KEY }}
      LLM_API_KEY: ${{ secrets.LLM_API_KEY }}
```

VPS deploy:

```yaml
jobs:
  deploy:
    permissions: { contents: read, packages: write }
    uses: syahrularifuddin/workflows/.github/workflows/deploy-vps.yml@main
    with:
      deploy_dir: /opt/app
      images: '[{"name":"api","context":"backend"},{"name":"web","context":"frontend"}]'
    secrets:
      VPS_HOST: ${{ secrets.VPS_HOST }}
      VPS_USER: ${{ secrets.VPS_USER }}
      VPS_SSH_KEY: ${{ secrets.VPS_SSH_KEY }}
      VPS_PORT: ${{ secrets.VPS_PORT }}
      VPS_TARGET_PATH: ${{ secrets.VPS_TARGET_PATH }}
```

Check names in branch protection become `<caller job> / check`, for example `backend / check`.

## Tests

`node --test scripts/`

## License

MIT. See [LICENSE](LICENSE).
