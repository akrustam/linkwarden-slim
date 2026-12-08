# linkwarden-slim

Unofficial **slim** multi-arch Docker image of [Linkwarden](https://github.com/linkwarden/linkwarden), built from upstream source **without** bundling Chromium / Playwright browsers.

- Monolith HTML capture binary is still included (Rust `monolith`).
- Default runtime: `DISABLE_BROWSER=true`.
- Image name: `linkwarden-slim`
- Platforms: `linux/amd64`, `linux/arm64`
- Tags: `vX.Y.Z` (same as [upstream releases](https://github.com/linkwarden/linkwarden/releases)), `vX.Y.Z-slim.N` for Slim-only revisions, and `latest`

Not affiliated with the Linkwarden project. See [Disclaimer](#disclaimer).

## Pull

Replace `<owner>` / `<user>` with your GitHub org/user and Docker Hub username after you publish.

```bash
# GHCR
docker pull ghcr.io/<owner>/linkwarden-slim:vX.Y.Z
docker pull ghcr.io/<owner>/linkwarden-slim:latest

# Docker Hub
docker pull docker.io/<user>/linkwarden-slim:vX.Y.Z
docker pull docker.io/<user>/linkwarden-slim:latest
```

Reviewed source, image digests and Monolith version: [`build-lock.json`](./build-lock.json). Scheduled builds use this single lock. Published registry artifacts remain the authority for what has already been released.

## Capabilities without a browser

| Works | Broken / skipped for *new* links |
|-------|----------------------------------|
| UI / API | Screenshot |
| Collections, tags, users | PDF |
| MeiliSearch | Preview images |
| RSS | Readable extraction (browser path) |
| AI tagging (if configured) | Monolith HTML via browser flow* |
| Viewing **already** saved archives | Wayback capture for new links |

\*The `monolith` binary is in the image, but browser-driven preservation paths still require a browser or remote Playwright.

**Existing archives:** When preservation is disabled, use `v2.17.0-slim.1` for the archive refresh guard. It runs upstream Linkwarden v2.17.0.
The original immutable `v2.17.0` image does not have this guard. On that image, do not refresh saved formats (single, bulk, or admin), or change the URL of an archived bookmark in this mode: those actions can delete the old snapshot without replacing it. The guard does not change intentional bookmark deletion.


## Entrypoint OR invariant

There is **no** local Chromium. On start, `docker-entrypoint.sh` requires:

```text
ok := (DISABLE_BROWSER|DISABLE_PRESERVATION is truthy) OR (PLAYWRIGHT_WS_URL nonempty)
```

Otherwise the container exits with code `1`.

| Config | Result |
|--------|--------|
| Default (`DISABLE_BROWSER=true`) | OK |
| Disable false + `PLAYWRIGHT_WS_URL=ws://…` | OK |
| Disable false, URL empty | **exit 1** |

Truthy values: `true`, `1`, `yes` (case-insensitive). No TCP probe of the remote browser.

Example — remote Playwright:

```bash
docker run --rm \
  -e DISABLE_BROWSER=false \
  -e PLAYWRIGHT_WS_URL=ws://browser:3000/ \
  … ghcr.io/<owner>/linkwarden-slim:vX.Y.Z
```

## CI / sync policy

**One** workflow: [`.github/workflows/build-publish.yml`](./.github/workflows/build-publish.yml).

| Trigger | Behavior |
|---------|----------|
| Scheduled every 6h (`0 */6 * * *`) | Builds the reviewed `build-lock.json` from `main`; never selects a new upstream release automatically. |
| Manual dispatch | Publishes the requested `vX.Y.Z`, or the reviewed pins when empty. An explicitly selected release can receive a missing immutable registry copy, but cannot move `latest` unless it matches the reviewed default-branch pins. |
| Pull request targeting `main`, or push to `main` affecting packaging or the build lock | Runs source tests and builds/smoke-tests amd64 and arm64 locally on the CI runner. It never writes a registry tag or uses publishing secrets. |

The publisher seals the default-branch packaging commit and reads its build lock before resolving the upstream tag to its exact commit SHA. A tag matching the reviewed version must also match its locked SHA, including when explicitly selected in a manual run. Its application build recipe records that source identity plus the resolved Node and Rust base digests. It also resolves the Postgres and Meilisearch validation dependencies to exact amd64 child references, then fingerprints those two digest-qualified refs separately as `sha256:<64 lowercase hex>` for the fresh `latest` gate. Service refs have their own validation fingerprint. Any change to the packaging commit, including a service-pin change in the lock, also changes the application recipe through its packaging source SHA.

### Base images

The build lock pins Node and Rust by multi-platform index digest. The resolver passes them as explicit Docker build arguments; Dockerfile has no fallback image or Monolith version. The prior Node and current Rust pins come from successful run [40687144204](https://github.com/akrustam/linkwarden-slim/actions/runs/40687144204). Refresh Node within the reviewed LTS series and re-run both architecture checks. Postgres 16 Alpine and Meilisearch v1.13.3 validation dependencies are also pinned by index digest in the same lock. The resolver checks required platform descriptors without resolving mutable tags. CI infrastructure is pinned separately in the workflow: Ubuntu 24.04, Buildx v0.38.0, and digest-qualified BuildKit v0.33.1 and QEMU images. Both validation and staging use the selected Buildx builder; QEMU installs only arm64 emulation. The hosted runner image and Docker Engine still receive updates.

Lock validation rejects floating tags, missing fields, unknown fields and invalid source identities. A regression test ensures Dockerfile cannot introduce floating defaults. The build uses Corepack from the pinned Node image when available and otherwise installs an exact Corepack release in the builder, not in the runtime stage. It reports the Node and Corepack versions before enabling Yarn. It cannot silently move to Node 26 when the `lts` alias changes.

Updates are deliberate: resolve and review new image index digests in `build-lock.json`, and run source tests plus both runtime gates. For a Linkwarden update, change its tag and exact commit together in that lock. A manual dispatch with another version can publish that immutable version for evaluation; it cannot advance `latest` until the reviewed pins match. CI never rewrites the pins automatically.

Pins prevent unreviewed upgrades, not every possible failure for a year. APT repositories, Yarn/npm and Cargo downloads, Prisma engines, registries, GitHub APIs and hosted runners remain external dependencies. Keep verified release digests for rollback, and review security updates regularly; freezing inputs is not a substitute for maintenance.

Base inspection is anonymous and credential-free. A registry can still require a bearer-token exchange or apply anonymous rate limits. `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` are used only for publishing; GHCR publishing uses `GITHUB_TOKEN` with `packages: write`.

### Validation and promotion

The CI fail-closed sequence is:

1. Seal the `main` packaging SHA and upstream SHA; resolve digest-pinned bases and services.
2. Build and run the upstream source test suite.
3. Build and smoke-test the amd64 runtime.
4. Push a GHCR-only staging image, then smoke-test its amd64 and arm64 runtime images.
5. Verify the browser invariant on each runtime image: there is no Chromium, and a browser-enabled configuration without a remote Playwright endpoint must fail.
6. Test and promote the candidate, version, and guarded `latest` tags in GHCR under the freshness gate; then mirror the verified GHCR version and, when guarded `latest` moved, the GHCR `latest` tag to Docker Hub.

The clean-stack runtime smoke test also uses an authenticated API request to create and read a synthetic link, and verifies it was stored in PostgreSQL. This is not a production migration rehearsal.

There is no local Chromium in the image. The source and runtime gates use the same digest-pinned Postgres and Meilisearch service images. If input resolution, build, or any required test fails before promotion, no version or `latest` release tag is published.

Both `vX.Y.Z` and `vX.Y.Z-slim.N` tags are immutable. A base- or packaging-only update never overwrites an existing version tag; it may get a new Slim revision tag and advance the guarded mutable `latest` tag after the candidate passes the gates and fresh inputs still match. The fresh gate re-reads the complete lock from current `main` and requires both the sealed application build recipe and the resolved Postgres/Meilisearch validation dependency refs to match. Fresh-check arguments carry only the packaging repository URL and the registry tool path; they cannot preserve stale base or service pins. `latest` is evaluated after immutable promotion, so an older manual version does not replace a newer valid `latest` when current inputs have changed.

The exact tested artifact is the release authority. The recipe seals source and base-image identity, not a snapshot of every package repository: APT content can change between builds and is not snapshot-pinned.

GHCR and Docker Hub do not support a cross-registry transaction. A failure during promotion can temporarily leave their immutable tags or `latest` tags out of sync. If a `latest` update reaches only one registry, that registry retains the new verified artifact while the other retains its existing `latest`; a later publish run reconciles missing immutable copies and retries the guarded `latest` update.

### Dockerfile sync-policy

Our `Dockerfile` is a deliberate fork of the upstream Dockerfile for the selected `vX.Y.Z` tag:

- Keep `monolith-builder` + `app-builder` (with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`) aligned with upstream.
- **Omit** `playwright install` / `/ms-playwright` and Playwright apt deps in the runtime stage.
- **Add** `DISABLE_BROWSER=true` and `ENTRYPOINT` for `docker-entrypoint.sh`.

On every locked upstream version change: manually `diff` against upstream’s Dockerfile for that tag; review the Node/Rust index digests and test compatibility before updating them. No sed/patch in CI.

After `yarn workspaces focus --production`, the Dockerfile:

1. Builds web with Next.js **`output: "standalone"`** (patched via `patch-next-standalone.js`, including `outputFileTracingRoot` for the yarn monorepo).
2. Re-focuses production deps on **root + worker** (not the full web install).
3. Merges standalone traced `node_modules` into that tree.
4. Runs a **safe prune** (keeps `playwright` / `playwright-core` for `PLAYWRIGHT_WS_URL`):
   - remove `@next/swc-*` (build-only)
   - remove unused Prisma WASM for mysql/sqlite/sqlserver (Postgres engines kept)
   - strip `*.md` / `*.map` / lucide UMD / phosphor SVG asset pack

Runtime starts `node apps/web/server.js` (standalone) + `tsx worker.ts`. Desktop “Size” is uncompressed; Hub shows compressed download.

## Compose

See [`docker-compose.example.yml`](./docker-compose.example.yml) for Postgres + MeiliSearch + slim Linkwarden.

### Test upgrades before switching a populated installation

For v2.16.3 → v2.17.0, rehearse on a separate project with a restored PostgreSQL
backup and matching archive files (local storage or object storage). Keep the
current image digest and the pre-upgrade backup together. The migration adds
a required per-collection link-order field; simply starting the old image
against the upgraded database is not a safe rollback.

On the copy, verify existing links in at least two collections, creating and
reordering links, and opening an existing saved archive. If using Meilisearch,
restore its matching data or rebuild the index and verify a search for text
found only in the body of an existing saved page. If using remote Playwright,
also verify a new capture. Rehearse restoring the pre-upgrade database and
archive data before changing a live installation.

## Local build

By default, the harness runs static context checks only. For a real verified local `source-deps` context build, run:

```bash
CI_RUN_NETWORK_TESTS=1 bash ci/dockerfile-context.test.sh
```

The harness materializes current working-tree packaging files (including new files), prepares the pinned upstream build context with all workspace manifests, and builds the Dockerfile `source-deps` target using the locked base images. Opting into this test requires Docker; a missing Docker daemon is an error, never a successful build check. Release builds instead seal the packaging and upstream inputs in the publish workflow before building.

## Publishing setup (maintainers)

1. Create a GitHub repo and push this tree.
2. Add secrets: `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`.
3. Ensure `GITHUB_TOKEN` can write packages (`packages: write` is in the workflow).
4. Run **Actions → build-publish → Run workflow** with `version=vX.Y.Z` (first publish).
5. Confirm tags on GHCR and Docker Hub; compare Hub compressed size vs Docker Desktop uncompressed size.

## Disclaimer

This is an unofficial packaging project. Linkwarden® and the application source are owned by their respective authors under [AGPL-3.0](https://github.com/linkwarden/linkwarden/blob/main/LICENSE). Packaging files in this repository are MIT; the image contents include AGPL software — comply with AGPL when redistributing the image. Use at your own risk; no warranty.
