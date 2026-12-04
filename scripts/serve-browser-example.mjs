import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The smoke harness stages this server as a standalone file. These routes match
// the copies and integrity fixture created by copyInstalledPackageForBrowser.
const revalidatedPackRoutes = new Set([
  '/vendor/cdr3po/references/human-bcr@1.fa.gz',
  '/vendor/cdr3po/references/mouse-bcr@1.fa.gz',
  '/assets/cdr3po/references/human-bcr@1.fa.gz',
  '/assets/cdr3po/references/mouse-bcr@1.fa.gz',
  '/failures/human-bcr@1-integrity-mutant.fa.gz',
]);

export function contentTypeForPath(path) {
  switch (extname(path)) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.gz':
      return 'application/gzip';
    case '.fa':
      return 'text/plain; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

export function contentSecurityPolicyForHtml(html) {
  const hashes = [];
  for (const match of html.matchAll(
    /<script\b[^>]*\btype=["']importmap["'][^>]*>([\s\S]*?)<\/script>/giu,
  )) {
    hashes.push(`'sha256-${createHash('sha256').update(match[1]).digest('base64')}'`);
  }
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${hashes.length === 0 ? '' : ` ${hashes.join(' ')}`}`,
    "worker-src 'self'",
    "connect-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export async function createBrowserExampleServer(rootInput) {
  const root = await realpath(resolve(rootInput));
  return createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const path = resolve(root, `.${requested}`);
    const relation = relative(root, path);
    assert.ok(
      relation !== '' && !relation.startsWith('..') && !isAbsolute(relation),
      'invalid path',
    );
    const canonical = await realpath(path);
    const canonicalRelation = relative(root, canonical);
    assert.ok(
      canonicalRelation !== '' && !canonicalRelation.startsWith('..') && !isAbsolute(canonicalRelation),
      'invalid path',
    );
    assert.ok((await stat(canonical)).isFile(), 'not a file');
    const body = await readFile(canonical);
    // Match both the exact request target and its file; aliases stay no-store.
    const revalidatePack = revalidatedPackRoutes.has(request.url) && path === canonical;
    const headers = {
      'content-type': contentTypeForPath(canonical),
      'content-length': String(body.length),
      // Chrome 156 reports aborted fetches after EOF on streamed no-store packs.
      'cache-control': revalidatePack ? 'private, no-cache' : 'no-store',
      'cross-origin-resource-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
    };
    if (extname(canonical) === '.html') {
      headers['content-security-policy'] = contentSecurityPolicyForHtml(body.toString('utf8'));
    }
    response.writeHead(200, headers);
    response.end(body);
  } catch (error) {
    response.writeHead(error?.code === 'ENOENT' ? 404 : 400, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    response.end(error?.code === 'ENOENT' ? 'not found' : 'bad request');
  }
  });
}

async function main() {
  const [rootInput, portInput = '4173'] = process.argv.slice(2);
  assert.ok(rootInput, 'usage: serve-browser-example ROOT [PORT]');
  const port = Number(portInput);
  assert.ok(Number.isSafeInteger(port) && port > 0 && port <= 65_535, 'PORT must be valid');
  const server = await createBrowserExampleServer(rootInput);
  server.listen(port, '127.0.0.1', () => {
    console.log(`cdr3po browser example: http://127.0.0.1:${port}/`);
  });
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) await main();
