import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { createServer } from 'node:http';
import { open, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// The smoke harness stages this server as a standalone file. These routes match
// the copies and integrity fixture created by copyInstalledPackageForBrowser.
const MAX_SERVED_FILE_BYTES = 64 * 1024 * 1024;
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
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      response.writeHead(405, {
        allow: 'GET, HEAD',
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        'cross-origin-resource-policy': 'same-origin',
        'x-content-type-options': 'nosniff',
      });
      response.end('method not allowed');
      return;
    }
    try {
      const rawUrl = request.url ?? '/';
      assert.ok(rawUrl.startsWith('/') && !rawUrl.startsWith('//'), 'invalid request target');
      const url = new URL(rawUrl, 'http://127.0.0.1');
      assert.equal(url.origin, 'http://127.0.0.1', 'invalid request target');
      const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const path = resolve(root, `.${requested}`);
      const relation = relative(root, path);
      assert.ok(relation !== '' && !isOutsidePath(relation), 'invalid path');
      const canonical = await realpath(path);
      const canonicalRelation = relative(root, canonical);
      assert.ok(canonicalRelation !== '' && !isOutsidePath(canonicalRelation), 'invalid path');
      let handle;
      let metadata;
      let body;
      try {
        handle = await open(
          canonical,
          fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
        );
        metadata = await handle.stat();
        assert.ok(metadata.isFile(), 'not a file');
        assert.ok(metadata.size <= MAX_SERVED_FILE_BYTES, 'file too large');
        if (method === 'GET' || extname(canonical) === '.html') {
          body = await readBoundedHandle(handle, MAX_SERVED_FILE_BYTES);
        }
      } finally {
        await handle?.close();
      }
      // Match both the exact request target and its file; aliases stay no-store.
      const revalidatePack = revalidatedPackRoutes.has(request.url) && path === canonical;
      const contentLength = body === undefined ? metadata.size : body.length;
      const headers = {
        'content-type': contentTypeForPath(canonical),
        'content-length': String(contentLength),
        // Chrome 156 reports aborted fetches after EOF on streamed no-store packs.
        'cache-control': revalidatePack ? 'private, no-cache' : 'no-store',
        'cross-origin-resource-policy': 'same-origin',
        'x-content-type-options': 'nosniff',
      };
      if (extname(canonical) === '.html') {
        headers['content-security-policy'] = contentSecurityPolicyForHtml(body.toString('utf8'));
      }
      response.writeHead(200, headers);
      response.end(method === 'HEAD' ? undefined : body);
    } catch (error) {
      if (!response.headersSent && !response.writableEnded) {
        const notFound = error?.code === 'ENOENT';
        response.writeHead(notFound ? 404 : 400, {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'no-store',
          'cross-origin-resource-policy': 'same-origin',
          'x-content-type-options': 'nosniff',
        });
        response.end(method === 'HEAD' ? undefined : notFound ? 'not found' : 'bad request');
      } else {
        response.destroy();
      }
    }
  });
}

async function readBoundedHandle(handle, maxBytes) {
  const chunks = [];
  let total = 0;
  const buffer = Buffer.allocUnsafe(64 * 1024);
  while (true) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    assert.ok(total <= maxBytes, 'file too large');
    chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks, total);
}

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
}

async function main() {
  const [rootInput, portInput = '4173'] = process.argv.slice(2);
  assert.ok(rootInput, 'usage: serve-browser-example ROOT [PORT]');
  assert.match(portInput, /^\d+$/u, 'PORT must be valid');
  const port = Number(portInput);
  assert.ok(Number.isSafeInteger(port) && port >= 0 && port <= 65_535, 'PORT must be valid');
  const server = await createBrowserExampleServer(rootInput);
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    assert.ok(address && typeof address === 'object', 'browser server address unavailable');
    console.log(`cdr3po browser example: http://127.0.0.1:${address.port}/`);
  });
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) await main();
