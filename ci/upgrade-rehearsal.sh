#!/usr/bin/env bash
# CI-only v2.16.3 -> v2.17.0 -> v2.16.3 rehearsal with synthetic data.
set -euo pipefail

: "${CI_POSTGRES_IMAGE:?CI_POSTGRES_IMAGE is required}"
: "${CI_MEILI_IMAGE:?CI_MEILI_IMAGE is required}"
: "${CI_IMAGE_REF:?CI_IMAGE_REF is required}"
[[ "$CI_IMAGE_REF" == linkwarden-ci-linux-amd64:latest ]] || {
  echo 'Expected the locally built amd64 CI candidate' >&2
  exit 64
}
candidate=$CI_IMAGE_REF
baseline=ghcr.io/akrustam/linkwarden-slim@sha256:25dff7a193393c7e3cf28a9fe59692964043d38c9aeb7b8370fd788be52efe90
export CI_PLATFORM=linux/amd64

docker pull --platform "$CI_PLATFORM" "$baseline"
for image in "$baseline" "$candidate"; do
  docker image inspect --format 'Rehearsal image: version={{ index .Config.Labels "org.opencontainers.image.version" }} id={{.Id}} local_bytes={{.Size}}' "$image"
done
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$baseline")" == v2.16.3 ]]
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$candidate")" == v2.17.0 ]]

dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/lw-rehearsal.XXXXXXXX")
suffix=${tmp##*.}
project=lw-upgrade-${suffix,,}
cat > "$tmp/isolated.yml" <<'YAML'
services:
  linkwarden:
    environment:
      MEILI_MASTER_KEY: ""
      DISABLE_PRESERVATION: "true"
    volumes:
      - archives:/data/data
    ports: !reset []
volumes:
  archives:
networks:
  default:
    internal: true
YAML

compose=(docker compose --project-name "$project" -f "$dir/dependencies-compose.yml" -f "$dir/runtime-compose.yml" -f "$tmp/isolated.yml")
export CI_IMAGE_REF=$baseline
cleanup() {
  local result=$?
  trap - EXIT
  if ((result != 0)); then
    "${compose[@]}" ps >&2 || true
    "${compose[@]}" logs --tail 100 linkwarden postgres >&2 || true
  fi
  "${compose[@]}" down -v --remove-orphans >&2 || true
  rm -rf "$tmp"
  exit "$result"
}
trap cleanup EXIT

start_app() {
  export CI_IMAGE_REF=$1
  "${compose[@]}" up -d --wait --wait-timeout 240 linkwarden
}
probe() {
  "${compose[@]}" exec -T linkwarden node --input-type=commonjs - "$1" <<'NODE'
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PrismaClient } = require('@prisma/client');
const { encode } = require('next-auth/jwt');
const prisma = new PrismaClient();
const mode = process.argv[2];
const marker = 'ci-upgrade-rehearsal';
const bytes = '<!doctype html><title>Old Linkwarden archive</title><p>ci-archive-byte-check</p>\n';
const collections = [marker + '-a', marker + '-b'];

async function main() {
  assert.equal(process.env.NEXTAUTH_SECRET, 'ci-nextauth-secret-not-for-production');
  const user = mode === 'seed'
    ? await prisma.user.create({ data: { username: marker, shareUsageAnalytics: false } })
    : await prisma.user.findUniqueOrThrow({ where: { username: marker } });
  const token = await encode({ token: { id: user.id }, secret: process.env.NEXTAUTH_SECRET, maxAge: 120 });
  async function request(route, method = 'GET', body) {
    const headers = { Authorization: 'Bearer ' + token };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch('http://127.0.0.1:3000/api/v1/' + route, {
      method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, 200, method + ' ' + route + ' returned ' + response.status);
    return response;
  }
  async function create(name, collection) {
    const response = await request('links', 'POST', { name, collection });
    const link = (await response.json()).response;
    assert.ok(Number.isSafeInteger(link?.id));
    return prisma.link.findUniqueOrThrow({ where: { id: link.id } });
  }
  if (mode === 'seed') {
    for (const name of collections) {
      const first = await create(name + '-oldest', { name });
      await create(name + '-newer', { id: first.collectionId, name });
      if (name === collections[0]) {
        const archive = 'archives/' + first.collectionId + '/' + first.id + '.html';
        const full = path.join('/data/data', archive);
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, bytes);
        await prisma.link.update({ where: { id: first.id }, data: { monolith: archive, lastPreserved: new Date() } });
      }
    }
  }
  const all = await prisma.link.findMany({
    where: { collection: { ownerId: user.id } }, orderBy: { id: 'asc' },
  });
  assert.deepEqual(all.map(l => l.name), collections.flatMap(c => [c + '-oldest', c + '-newer']));
  assert.notEqual(all[0].collectionId, all[2].collectionId);
  assert.equal(all[0].collectionId, all[1].collectionId);
  assert.equal(all[2].collectionId, all[3].collectionId);
  const archive = 'archives/' + all[0].collectionId + '/' + all[0].id + '.html';
  assert.equal(all[0].monolith, archive);
  const html = await request('archives/' + all[0].id + '?format=4');
  assert.match(html.headers.get('content-type') || '', /^text\/html\b/);
  assert.deepEqual(Buffer.from(await html.arrayBuffer()), Buffer.from(bytes));
  if (mode === 'upgrade') {
    assert.deepEqual(all.map(l => l.collectionOrder), [65536, 131072, 65536, 131072]);
  }
  if (mode === 'upgrade' || mode === 'rollback') {
    const name = marker + '-' + mode + '-write';
    const link = await create(name, { id: all[0].collectionId, name: collections[0] });
    const fetched = await request('links/' + link.id);
    assert.equal((await fetched.json()).response.name, name);
  }
  console.log('Upgrade rehearsal phase passed:', mode);
}
main().finally(() => prisma.$disconnect()).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
NODE
}

start_app "$baseline"
probe seed
"${compose[@]}" stop linkwarden
"${compose[@]}" exec -T postgres pg_dump -Fc --no-owner -U linkwarden linkwarden > "$tmp/pre-upgrade.dump"
"${compose[@]}" run --rm --no-deps -T --entrypoint tar linkwarden -C /data/data -cf - archives > "$tmp/pre-upgrade-archives.tar"

start_app "$candidate"
probe upgrade

# Restore into new volumes, not into the candidate's migrated database or archives.
"${compose[@]}" down -v --remove-orphans
export CI_IMAGE_REF=$baseline
"${compose[@]}" up -d --wait --wait-timeout 120 postgres
"${compose[@]}" exec -T postgres pg_restore --exit-on-error --no-owner -U linkwarden -d linkwarden < "$tmp/pre-upgrade.dump"
"${compose[@]}" run --rm --no-deps -T --entrypoint tar linkwarden -C /data/data -xf - < "$tmp/pre-upgrade-archives.tar"
start_app "$baseline"
probe rollback
