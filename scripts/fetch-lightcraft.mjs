#!/usr/bin/env node
/**
 * Download a LightCraft release asset and verify it against the release SHA256SUMS.txt.
 * Usage: node scripts/fetch-lightcraft.mjs [version=v0.23.0] [outDir=.tools]
 * Prints the archive path and the expected/actual SHA256; never extracts or executes anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const version = process.argv[2] || 'v0.23.0';
const outDir = path.resolve(process.argv[3] || '.tools');
const ver = version.replace(/^v/, '');
const asset = process.platform === 'win32'
  ? `lightcraft-${ver}-windows-x64-portable.zip`
  : process.platform === 'darwin'
    ? `lightcraft-${ver}-macos-universal.dmg`
    : `lightcraft-${ver}-linux-x86_64.AppImage`;
const base = `https://github.com/storytold/lightcraft/releases/download/${version}`;

async function fetchTo(url, dest) {
  const res = await fetch(url, { headers: { 'user-agent': 'dsh-lightcraft-ai-setup' } });
  if (!res.ok || !res.body) throw new Error(`GET ${url} -> ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
}

fs.mkdirSync(outDir, { recursive: true });
const sumsPath = path.join(outDir, `SHA256SUMS-${ver}.txt`);
await fetchTo(`${base}/SHA256SUMS.txt`, sumsPath);
const sums = fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s+/));
const expected = sums.find((p) => p[1] === asset || p[1] === '*' + asset);
if (!expected) throw new Error(`Asset ${asset} not listed in SHA256SUMS.txt`);
const dest = path.join(outDir, asset);
if (!fs.existsSync(dest)) {
  console.log(`Downloading ${asset} (${version})...`);
  await fetchTo(`${base}/${asset}`, dest);
}
const actual = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
const match = actual === expected[0];
console.log(JSON.stringify({ version, asset, path: dest, bytes: fs.statSync(dest).size, expected: expected[0], actual, match }, null, 2));
if (!match) process.exit(3);
