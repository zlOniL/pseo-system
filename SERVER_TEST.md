# Docker test branch

`server-test` publishes private GHCR images after a successful backend test/build
and frontend build. It does not deploy main to Render or Vercel. The Vercel preview
trigger is disabled only for this branch.

Images use immutable `sha-<commit>` tags and OCI revision/source labels. The small
`ghcr.io/zlonil/pseo-system-release:server-test` marker is published only after both
images succeed, and pins the pair by digest. CI authenticates using its automatic
`GITHUB_TOKEN` (`contents:read`, `packages:write`); runtime credentials and database
files are never included in build arguments or images.

The local server pulls complete releases through the `server-landro` deployment
agent. It does not require inbound access from GitHub. Docker on the PC must be
logged into GHCR with a classic token limited to `read:packages`.

Deployments pause new mutations/queue claims and wait for in-flight generation.
They pull both images, apply them together, wait for health checks, and confirm
the running revision at `/api/version` and backend `/healthz`. If application
startup or revision verification fails, the previous image pair is restored.
Database and file volumes are preserved; no schema migration or data rollback
is executed. Current schema contract is version `1`.

Two heading contract suites already fail on the existing code. CI runs the other
backend suites as blocking tests and reports these two separately without hiding
their output. This branch includes the current main fixes plus the local
PostgreSQL/filesystem migration; no main-branch push is needed for this test.

To test an update, commit and push to `server-test`, wait for its Actions run, then
check `http://pseo.localhost/api/version` against the commit SHA. The local agent
polls every 60 seconds while the PC and Docker are running.

The initial GHCR release was verified locally. This documentation-only follow-up
commit exercises the same automatic path without changing application behavior;
the running revision must still advance to the new commit on both services.
