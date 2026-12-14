# GitHub Actions CI/CD for Syncbay services

Syncbay's reusable deploy workflow is stack-agnostic: it accepts a service ID and commit SHA, asks Syncbay to build that exact revision, and waits for the deployment result. Your caller workflow runs whatever CI checks the project needs (Node, Python, Go, Rust, Java, PHP, Ruby, Deno, static assets, a Dockerfile-based stack, or another framework) and invokes the reusable deploy workflow only after those checks pass.

## 1. Turn off automatic push deployment for the service

Open the service in the Syncbay dashboard and switch **Deploy on push** off under **GitHub Actions deployment gate**. This is important: without the switch, the existing GitHub push webhook can deploy before CI finishes. The webhook remains available for PR preview events.

## 2. Add GitHub configuration

In the customer repository, add:

- Repository **variable** `SYNCBAY_SERVICE_ID`: the service ID shown in Syncbay.
- Repository **secret** `SYNCBAY_API_TOKEN`: a Syncbay API token with the `DEPLOY_ONLY` scope. Create one in the dashboard's API token settings. Do not use a full-access token for CI.
- Optionally, repository **variable** `SYNCBAY_API_URL` for a non-production Syncbay API origin. The default is `https://syncbay.app`.

## 3. Add the workflow

Create `.github/workflows/ci-cd-syncbay.yml` in the customer repository. The example calls a project-owned CI script so the workflow does not assume any language, package manager, or framework. Put the appropriate install, test, and build commands in `.github/scripts/ci.sh`; the Syncbay deploy stage stays identical across stacks. Keep deploy dependent on checks and restricted to the intended production branch.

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
      - name: Run project-specific checks
        run: bash .github/scripts/ci.sh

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

The customer-owned `.github/scripts/ci.sh` can run any stack's toolchain. Add the appropriate version/setup action steps for your language before it (for example, `actions/setup-python`, `actions/setup-go`, `actions/setup-java`, or a Rust toolchain action), then choose commands that match your project:

| Stack | Example CI script commands |
| --- | --- |
| Node.js / Next.js | `npm ci && npm test && npm run build` |
| Python | `python -m pip install -r requirements.txt && pytest` |
| Go | `go test ./... && go build ./...` |
| Rust | `cargo test --locked && cargo build --release` |
| Java / Kotlin | `./mvnw test package` or `./gradlew test build` |
| PHP / Laravel | `composer install --no-interaction && composer test` |
| Ruby / Rails | `bundle install && bundle exec rake test` |
| Deno | `deno task test && deno task build` |
| Docker/custom stack | Run the repo's own test command, then `docker build -t app-ci .` |

These are examples, not platform restrictions. Syncbay uses a repository Dockerfile when supplied; otherwise it uses the platform's supported stack detection/Nixpacks path. Add a Dockerfile and configure the service's build/start commands for frameworks or native dependencies that are not detected automatically. GitHub Actions CI is independent from the Syncbay builder, so the CI script can use any language or container tooling available on the hosted runner.

## 4. Protect production

In GitHub branch protection or a ruleset, require the `test` job to pass before merging to `main`. Protect the `production` environment if deployments require approval. The deploy job is not run for pull requests, so the API token is not exposed to forked PRs.

The reusable workflow calls `POST /api/v1/deployments` with a `DEPLOY_ONLY` token, verifies the service's workspace through the public API, and sends the supplied commit SHA to the build pipeline. It polls deployment history and fails if the Syncbay build or rollout fails, is cancelled or is superseded. Existing services retain automatic push deployments by default until their setting is changed.
