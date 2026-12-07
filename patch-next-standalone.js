#!/usr/bin/env node
/**
 * Patch apps/web/next.config.js for Next.js standalone output.
 * Idempotent. Used only at image build time against upstream sources.
 */
const fs = require("fs");
const path = require("path");

const configPath = path.join("apps", "web", "next.config.js");
if (!fs.existsSync(configPath)) {
  console.error(`missing ${configPath}`);
  process.exit(1);
}

let src = fs.readFileSync(configPath, "utf8");

if (!src.includes("outputFileTracingRoot") && !src.includes('require("path")') && !src.includes("require('path')")) {
  src = `const path = require("path");\n${src}`;
}

if (!src.includes("output: \"standalone\"") && !src.includes("output: 'standalone'")) {
  src = src.replace(
    /const nextConfig = \{/,
    `const nextConfig = {\n  output: "standalone",\n  outputFileTracingRoot: path.join(__dirname, "../../"),`,
  );
}

if (!src.includes("outputFileTracingRoot")) {
  console.error("failed to inject outputFileTracingRoot");
  process.exit(1);
}
if (!src.includes('output: "standalone"') && !src.includes("output: 'standalone'")) {
  console.error("failed to inject output: standalone");
  process.exit(1);
}

fs.writeFileSync(configPath, src);
console.log(`patched ${configPath} for standalone`);

// With preservation disabled the upstream archive loop still tries to launch
// Chromium before checking the flag. Keep indexing and the other workers
// running; leave the archive queue and any existing archive fields untouched.
const workerPath = path.join("apps", "worker", "worker.ts");
const worker = fs.readFileSync(workerPath, "utf8");
const archiveCall = "  linkProcessing(workerIntervalInSeconds);";
const preservationDisabledExpr =
  '[process.env.DISABLE_BROWSER, process.env.DISABLE_PRESERVATION]'
  + '.some(value => /^(true|1|yes)$/i.test(value ?? ""))';
const workerGuard = [
  '  const preservationDisabled = ' + preservationDisabledExpr + ';',
  '  if (preservationDisabled) {',
  '    console.log("linkwarden-slim: browser preservation disabled; archive worker not started.");',
  '  } else {',
  '  ' + archiveCall,
  '  }',
].join("\n");
if (!worker.includes(workerGuard)) {
  const matches = worker.split("\n").filter(line => line === archiveCall);
  if (matches.length !== 1) {
    throw new Error(`expected one archive-worker entry point in ${workerPath}, found ${matches.length}`);
  }
  fs.writeFileSync(workerPath, worker.split("\n").map(line => line === archiveCall ? workerGuard : line).join("\n"));
}

// The refresh endpoints delete old files before the archive worker replaces
// them. Reject requests before touching storage while that worker is disabled.
function insertBeforeOnce(file, anchor, block) {
  const contents = fs.readFileSync(file, "utf8");
  if (contents.includes(block + anchor)) return;
  if (contents.split(anchor).length !== 2) {
    throw new Error(`expected one archive protection anchor in ${file}`);
  }
  fs.writeFileSync(file, contents.replace(anchor, () => block + anchor));
}

const refreshError =
  "Archive refresh is unavailable while browser preservation is disabled. Existing archives were not changed.";
const refreshGuard = [
  `    if (${preservationDisabledExpr})`,
  `      return res.status(409).json({ response: ${JSON.stringify(refreshError)} });`,
  "",
  "",
].join("\n");

for (const [file, anchor] of [
  ["links/[id]/archive/index.ts", "    if (!link.url || !isValidUrl(link.url))"],
  ["links/archive/index.ts", "    const { linkIds } = dataValidation.data;"],
  ["worker/preservation.tsx", "    const { action } = dataValidation.data;"],
]) {
  insertBeforeOnce(path.join("apps", "web", "pages", "api", "v1", file), anchor, refreshGuard);
}

// Changing a URL also invalidates its saved formats. Do not retain an old
// snapshot under a different URL or block metadata edits of existing bookmarks.
insertBeforeOnce(
  path.join("apps", "web", "lib", "api", "controllers", "links", "linkId", "updateLinkById.ts"),
  "      await removeFiles(oldLink.id, oldLink.collectionId);",
  [
    `      if (${preservationDisabledExpr} &&`,
    '          [oldLink.image, oldLink.pdf, oldLink.readable, oldLink.monolith, oldLink.preview]',
    '            .some(value => value && value !== "unavailable")) {',
    '        return { status: 409, response: "Cannot change the URL of an archived link while browser preservation is disabled. The original link and its archives were not changed." };',
    '      }',
    '',
  ].join("\n"),
);
