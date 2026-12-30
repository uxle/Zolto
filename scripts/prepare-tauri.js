#!/usr/bin/env node
/**
 * scripts/prepare-tauri.js — Copy only Zolto Studio web assets into dist-studio/
 * Works with both Deno (`deno run --allow-read --allow-write scripts/prepare-tauri.js`)
 * and Node.js (`node scripts/prepare-tauri.js`).
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const outDir = 'dist-studio';
const entries = [
  'index.html',
  'converter.html',
  'manifest.json',
  'sw.js',
  'assets',
  'css',
  'src',
  'examples',
];

if (existsSync(outDir)) {
  rmSync(outDir, { recursive: true, force: true });
}
mkdirSync(outDir, { recursive: true });

for (const entry of entries) {
  if (existsSync(entry)) {
    cpSync(entry, join(outDir, entry), { recursive: true });
  }
}

console.log(`Prepared Studio assets in ${outDir}/`);
