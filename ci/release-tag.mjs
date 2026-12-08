import { readFile } from 'node:fs/promises';
import { RELEASE_TAG } from './lib/build-lock.mjs';

// Keep the runtime's upstream identity separate from the registry release tag.
const [inputFile, ...extra] = process.argv.slice(2);
if (!inputFile || extra.length) throw new Error('usage: node ci/release-tag.mjs INPUT_JSON');
const { upstreamTag } = JSON.parse(await readFile(inputFile, 'utf8'));
if (typeof upstreamTag !== 'string' || !RELEASE_TAG.test(upstreamTag)) {
  throw new Error('Invalid upstream release tag');
}
process.stdout.write(upstreamTag === 'v2.17.0' ? 'v2.17.0-slim.1' : upstreamTag);
