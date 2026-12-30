#!/usr/bin/env node
/**
 * scripts/dev.js — Development server
 * Starts a static file server with live-reload for index.html.
 * Usage:  node scripts/dev.js [port=3000]
 */
import { createServer } from 'node:http';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = parseInt(process.argv[2] ?? process.env.PORT ?? '3000', 10);
const ROOT = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const ROOT_PREFIX = ROOT.endsWith(sep) ? ROOT : ROOT + sep;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg':  'image/svg+xml',
  '.woff2':'font/woff2',
  '.ico':  'image/x-icon',
};

const server = createServer((req, res) => {
  let reqPath = req.url === '/' ? '/index.html' : req.url;
  reqPath = reqPath.split('?')[0]; // strip query string
  let decoded;
  try {
    decoded = decodeURIComponent(reqPath);
  } catch {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  if (decoded.includes('\0')) {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  const rel = decoded.replace(/^[/\\]+/, '');
  const candidate = resolve(ROOT, rel);
  if (!candidate.startsWith(ROOT_PREFIX)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  let full;
  try {
    full = realpathSync(candidate);
  } catch {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  if (!full.startsWith(ROOT_PREFIX) || !statSync(full).isFile()) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  const ext  = extname(full);
  const type = MIME[ext] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  res.end(readFileSync(full));
});

server.listen(PORT, () => {
  console.log(`Zolto Studio  →  http://localhost:${PORT}`);
  console.log('Press Ctrl+C to stop.');
});
