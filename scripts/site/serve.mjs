#!/usr/bin/env node
/**
 * Tiny zero-dependency static server for local preview of website/.
 * Mirrors Netlify behaviour closely enough for development:
 *   - "/" and "/dir/" serve index.html, "/page" falls back to "/page.html"
 *   - unknown paths serve website/404.html with status 404
 *
 *   node scripts/site/serve.mjs [port]   (default 5173)
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../website');
const port = Number(process.argv[2] || process.env.PORT || 5173);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
};

async function resolveFile(urlPath) {
  const clean = decodeURIComponent(urlPath.split('?')[0]);
  const target = path.normalize(path.join(root, clean));
  if (!target.startsWith(root)) return null; // path traversal guard
  const candidates = clean.endsWith('/')
    ? [path.join(target, 'index.html')]
    : [target, `${target}.html`, path.join(target, 'index.html')];
  for (const file of candidates) {
    try {
      if ((await stat(file)).isFile()) return file;
    } catch {
      /* try next */
    }
  }
  return null;
}

createServer(async (req, res) => {
  const file = await resolveFile(req.url || '/');
  const status = file ? 200 : 404;
  const body = file ? await readFile(file) : await readFile(path.join(root, '404.html')).catch(() => 'Not found');
  const type = file ? TYPES[path.extname(file)] || 'application/octet-stream' : TYPES['.html'];
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}).listen(port, () => {
  console.log(`Leta site → http://localhost:${port}`);
});
