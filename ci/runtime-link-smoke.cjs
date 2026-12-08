'use strict';

const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { mkdir, writeFile, rm } = require('node:fs/promises');
const { dirname, join } = require('node:path');
const { PrismaClient } = require('@prisma/client');
const { encode } = require('next-auth/jwt');

const prisma = new PrismaClient();

async function run() {
  assert.equal(process.env.NEXTAUTH_SECRET, 'ci-nextauth-secret-not-for-production',
    'This test is only for the disposable CI stack');
  const marker = 'ci-smoke-' + randomUUID();
  const user = await prisma.user.create({
    data: { username: marker, shareUsageAnalytics: false },
  });
  let fixturePath;
  try {
    const token = await encode({
      token: { id: user.id }, secret: process.env.NEXTAUTH_SECRET, maxAge: 300,
    });
    async function fetchApi(path, method, body) {
      const headers = { Authorization: 'Bearer ' + token };
      if (body) headers['Content-Type'] = 'application/json';
      return fetch('http://127.0.0.1:3000' + path, {
        method, headers, body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    }
    async function request(path, method, body) {
      const response = await fetchApi('/api/v1/links' + path, method, body);
      assert.equal(response.status, 200, method + ' links returned HTTP ' + response.status);
      return (await response.json()).response;
    }
    // No URL: avoid network fixtures, metadata fetches and browser preservation.
    const created = await request('', 'POST', { name: marker, collection: { name: marker } });
    assert.ok(Number.isSafeInteger(created?.id), 'POST did not return a link id');
    const loaded = await request('/' + created.id, 'GET');
    assert.equal(loaded?.id, created.id);
    assert.equal(loaded.name, marker);
    const stored = await prisma.link.findUnique({ where: { id: created.id } });
    assert.equal(stored?.name, marker, 'The link did not persist in PostgreSQL');
    // Seed an ordinary URL as pending without ever contacting an external site.
    // The real archive loop would pick it up and crash if it tried Chromium.
    const url = 'https://example.invalid/' + marker;
    const archive = 'archives/' + stored.collectionId + '/' + marker + '.html';
    const pending = await prisma.link.create({
      data: {
        name: marker + '-pending',
        collectionId: stored.collectionId,
        collectionOrder: stored.collectionOrder + 1,
        createdById: user.id,
        url,
        lastPreserved: null,
        indexVersion: null,
        monolith: archive,
      },
    });
    const meiliUrl = process.env.MEILI_HOST + '/indexes/links/documents/' + pending.id;
    const deadline = Date.now() + 90_000;
    let indexed = false;
    while (Date.now() < deadline) {
      const result = await fetch(meiliUrl, {
        headers: { Authorization: 'Bearer ' + process.env.MEILI_MASTER_KEY },
        signal: AbortSignal.timeout(10_000),
      });
      if (result.ok && (await result.json()).url === url) {
        indexed = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    assert.ok(indexed, 'The worker did not index the pending URL in Meilisearch');
    // Give the default 10-second archive loop a cycle to expose a bad launch.
    await new Promise(resolve => setTimeout(resolve, 12_000));
    const afterWorker = await request('/' + pending.id, 'GET');
    assert.equal(afterWorker.url, url);
    const afterIndex = await prisma.link.findUnique({ where: { id: pending.id } });
    assert.equal(afterIndex.monolith, archive, 'Disabled preservation changed an archive reference');
    assert.equal(afterIndex.lastPreserved, null, 'Disabled preservation consumed the archive queue');
    console.log('Authenticated link reads/writes and URL indexing passed without Chromium.');

    // A real archive served by the runtime, not just a non-null DB reference.
    const realArchive = 'archives/' + pending.collectionId + '/' + pending.id + '.html';
    fixturePath = join('/data/data', realArchive);
    const bytes = Buffer.from('<!doctype html><title>' + marker + '</title>');
    const hash = data => createHash('sha256').update(data).digest('hex');
    await mkdir(dirname(fixturePath), { recursive: true });
    await writeFile(fixturePath, bytes, { flag: 'wx' });
    const preservedAt = new Date();
    await prisma.link.update({
      where: { id: pending.id }, data: { monolith: realArchive, lastPreserved: preservedAt },
    });
    async function checkArchive() {
      const current = await prisma.link.findUnique({ where: { id: pending.id } });
      assert.equal(current?.monolith, realArchive);
      assert.equal(current?.lastPreserved?.getTime(), preservedAt.getTime());
      const response = await fetchApi('/api/v1/archives/' + pending.id + '?format=4', 'GET');
      assert.equal(response.status, 200, 'Existing archive no longer opens');
      assert.equal(hash(Buffer.from(await response.arrayBuffer())), hash(bytes));
    }
    await checkArchive();
    for (const [path, method, body] of [
      ['/api/v1/links/' + pending.id + '/archive', 'PUT'],
      ['/api/v1/links/archive', 'DELETE', { linkIds: [pending.id] }],
    ]) {
      const refresh = await fetchApi(path, method, body);
      assert.equal(refresh.status, 409, method + ' refresh should refuse when preservation is disabled');
      assert.match((await refresh.json()).response, /preservation is disabled/i);
      await checkArchive();
    }
    console.log('Single and bulk archive refresh refused; the saved HTML bytes are intact.');
  } finally {
    if (fixturePath) await rm(fixturePath, { force: true });
    await prisma.user.delete({ where: { id: user.id } });
  }
}

run().finally(() => prisma.$disconnect()).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
