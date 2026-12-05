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
const workerGuard = [
  '  const preservationDisabled = [process.env.DISABLE_BROWSER, process.env.DISABLE_PRESERVATION]',
  '    .some(value => /^(true|1|yes)$/i.test(value ?? ""));',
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
