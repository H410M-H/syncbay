# GitHub Actions CI/CD for Syncbay services

Syncbay can deploy a service only after your GitHub Actions checks pass. The pipeline runs your repository's tests on pull requests and pushes to `main`; after a successful push check, it calls Syncbay's reusable deployment workflow with the exact commit SHA and waits for the deployment result.

## 1. Turn off automatic push deployment for the service

Open the service in the Syncbay dashboard and switch **Deploy on push** off under **GitHub Actions deployment gate**. This is important: without the switch, the existing GitHub push webhook can deploy before CI finishes. The webhook remains available for PR preview events.

## 2. Add GitHub configuration

In the customer repository, add:

- Repository **variable** `SYNCBAY_SERVICE_ID`: the service ID shown in Syncbay.
- Repository **secret** `SYNCBAY_API_TOKEN`: a Syncbay API token with the `DEPLOY_ONLY` scope. Create one in the dashboard's API token settings. Do not use a full-access token for CI.
- Optionally, repository **variable** `SYNCBAY_API_URL` for a non-production Syncbay API origin. The default is `https://syncbay.app`.

## 3. Add the workflow

Create `.github/workflows/ci-cd-syncbay.yml` in the customer repository. This example assumes a Node.js project; replace the `test` job steps with the checks for your stack. Keep the deploy job dependent on the checks and restricted to the intended production branch.

```yaml
name: CI and deploy to Syncbay

on:
  pull_request:
    branches: [main]
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: syncbay-production-${{ github.ref }}
  cancel-in-progress: false

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: npm ci
      - run: npm test
      - run: npm run build

  deploy:
    needs: test
    if: github.event_name == 'push' && github.ref == 'refs/heads/main' && github.event.deleted != true
    uses: H410M-H/syncbay/.github/workflows/syncbay-deploy.yml@main
    with:
      service_id: ${{ vars.SYNCBAY_SERVICE_ID }}
      commit_sha: ${{ github.sha }}
      commit_message: ${{ github.event.head_commit.message }}
      api_url: ${{ vars.SYNCBAY_API_URL || 'https://syncbay.app' }}
    secrets:
      SYNCBAY_API_TOKEN: ${{ secrets.SYNCBAY_API_TOKEN }}
```

After this workflow is merged into Syncbay's default branch, pin the reusable workflow reference to a reviewed full commit SHA for supply-chain stability instead of floating on `@main`. If the tracked branch is not `main`, update both event branch filters and the deploy condition.

## 4. Protect production

In GitHub branch protection or a ruleset, require the `test` job to pass before merging to `main`. Protect the `production` environment if deployments require approval. The deploy job is not run for pull requests, so the API token is not exposed to forked PRs.

The reusable workflow calls `POST /api/v1/deployments` with a `DEPLOY_ONLY` token, verifies the service's workspace through the public API, and sends the supplied commit SHA to the build pipeline. It polls deployment history and fails if the Syncbay build or rollout fails, is cancelled or is superseded. Existing services retain automatic push deployments by default until their setting is changed.
