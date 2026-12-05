'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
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
  try {
    const token = await encode({
      token: { id: user.id }, secret: process.env.NEXTAUTH_SECRET, maxAge: 120,
    });
    async function request(path, method, body) {
      const headers = { Authorization: 'Bearer ' + token };
      if (body) headers['Content-Type'] = 'application/json';
      const response = await fetch('http://127.0.0.1:3000/api/v1/links' + path, {
        method, headers, body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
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
    console.log('Authenticated Linkwarden API persisted and loaded a synthetic link.');
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
}

run().finally(() => prisma.$disconnect()).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
