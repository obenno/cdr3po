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
const WORKER_SCRIPT_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; object-src 'none'";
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
    case '.mjs':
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
  const uncommented = html.replace(/<!--[\s\S]*?-->/gu, '');
  const hashes = [];
  for (const match of uncommented.matchAll(
    /<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script>/giu,
  )) {
    if (/(?:^|\s)type\s*=\s*(?:"importmap"|'importmap'|importmap(?=\s|\/|$))/iu.test(match[1])) {
      hashes.push(`'sha256-${createHash('sha256').update(match[2]).digest('base64')}'`);
    }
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
  const rootHandle = await open(
    root,
    fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
  );
  try {
    const rootMetadata = await rootHandle.stat();
    assert.ok(rootMetadata.isDirectory(), 'browser server root must be a directory');
  } catch (error) {
    await rootHandle.close().catch(() => {});
    throw error;
  }

  const server = createServer((request, response) => {
    void handleRequest(request, response).catch(() => {
      try {
        response.destroy();
      } catch {}
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.once('close', () => {
    void rootHandle.close().catch(() => {});
  });

  async function handleRequest(request, response) {
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      try {
        request.resume();
        const rejectedBody = 'method not allowed';
        response.writeHead(405, {
          allow: 'GET, HEAD',
          'content-type': 'text/plain; charset=utf-8',
          'content-length': String(Buffer.byteLength(rejectedBody)),
          'cache-control': 'no-store',
          'cross-origin-resource-policy': 'same-origin',
          'x-content-type-options': 'nosniff',
        });
        response.end(rejectedBody);
      } catch {
        try {
          response.destroy();
        } catch {}
      }
      return;
    }
    let handle;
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
      handle = await openRelativeFromRootFd(rootHandle.fd, canonicalRelation);
      const metadata = await handle.stat();
      assert.ok(metadata.isFile(), 'not a file');
      assert.ok(metadata.size <= MAX_SERVED_FILE_BYTES, 'file too large');
      const extension = extname(canonical);
      const isHtml = extension === '.html';
      let htmlBody;
      if (isHtml) {
        htmlBody = await readBoundedHandle(handle, MAX_SERVED_FILE_BYTES);
        await handle.close();
        handle = undefined;
      }
      // Match both the exact request target and its file; aliases stay no-store.
      const revalidatePack = revalidatedPackRoutes.has(request.url) && path === canonical;
      const contentLength = htmlBody === undefined ? metadata.size : htmlBody.length;
      const headers = {
        'content-type': contentTypeForPath(canonical),
        'content-length': String(contentLength),
        // Chrome 156 reports aborted fetches after EOF on streamed no-store packs.
        'cache-control': revalidatePack ? 'private, no-cache' : 'no-store',
        'cross-origin-resource-policy': 'same-origin',
        'x-content-type-options': 'nosniff',
      };
      if (isHtml) {
        headers['content-security-policy'] = contentSecurityPolicyForHtml(htmlBody.toString('utf8'));
      } else if (extension === '.js' || extension === '.mjs') {
        headers['content-security-policy'] = WORKER_SCRIPT_CSP;
      }
      response.writeHead(200, headers);
      if (method === 'HEAD') {
        response.end();
      } else if (isHtml) {
        response.end(htmlBody);
      } else {
        await streamHandleToResponse(handle, metadata.size, response);
      }
    } catch (error) {
      try {
        if (!response.headersSent && !response.writableEnded) {
          const notFound = error?.code === 'ENOENT';
          const errorBody = notFound ? 'not found' : 'bad request';
          response.writeHead(notFound ? 404 : 400, {
            'content-type': 'text/plain; charset=utf-8',
            'content-length': String(Buffer.byteLength(errorBody)),
            'cache-control': 'no-store',
            'cross-origin-resource-policy': 'same-origin',
            'x-content-type-options': 'nosniff',
          });
          response.end(method === 'HEAD' ? undefined : errorBody);
        } else {
          response.destroy();
        }
      } catch {
        try {
          response.destroy();
        } catch {}
      }
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  return server;
}

async function openRelativeFromRootFd(rootFd, relativePath) {
  const parts = relativePath.split(sep).filter(Boolean);
  assert.ok(parts.length > 0, 'invalid path');
  let dirHandle;
  let currentFd = rootFd;
  try {
    for (let index = 0; index < parts.length - 1; index += 1) {
      const part = parts[index];
      assert.ok(part !== '.' && part !== '..', 'invalid path');
      const nextDir = await open(
        `/proc/self/fd/${currentFd}/${part}`,
        fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
      );
      if (dirHandle !== undefined) await dirHandle.close();
      dirHandle = nextDir;
      currentFd = dirHandle.fd;
    }
    const leaf = parts[parts.length - 1];
    assert.ok(leaf !== '.' && leaf !== '..', 'invalid path');
    return await open(
      `/proc/self/fd/${currentFd}/${leaf}`,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
  } finally {
    await dirHandle?.close().catch(() => {});
  }
}

async function streamHandleToResponse(handle, expectedBytes, response) {
  if (expectedBytes === 0) {
    response.end();
    return;
  }
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let remaining = expectedBytes;
  let offset = 0;
  while (remaining > 0) {
    if (response.destroyed || response.writableEnded) return;
    const toRead = Math.min(buffer.length, remaining);
    const { bytesRead } = await handle.read(buffer, 0, toRead, offset);
    if (bytesRead === 0) {
      response.destroy(new Error('file truncated during read'));
      return;
    }
    offset += bytesRead;
    remaining -= bytesRead;
    const chunk = Buffer.from(buffer.subarray(0, bytesRead));
    if (!response.write(chunk)) {
      const canContinue = await waitForDrainOrClose(response);
      if (!canContinue) return;
    }
  }
  if (!response.destroyed && !response.writableEnded) {
    response.end();
  }
}

function waitForDrainOrClose(response) {
  if (response.destroyed || response.writableEnded) return Promise.resolve(false);
  return new Promise((resolveReady) => {
    const cleanup = () => {
      response.off('drain', onDrain);
      response.off('close', onClose);
      response.off('error', onClose);
    };
    const onDrain = () => {
      cleanup();
      resolveReady(true);
    };
    const onClose = () => {
      cleanup();
      resolveReady(false);
    };
    response.once('drain', onDrain);
    response.once('close', onClose);
    response.once('error', onClose);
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
  server.on('error', (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    try {
      server.close();
    } catch {}
  });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    assert.ok(address && typeof address === 'object', 'browser server address unavailable');
    console.log(`cdr3po browser example: http://127.0.0.1:${address.port}/`);
  });
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) await main();
