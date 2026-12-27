import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { createServer } from 'node:http';
import { lstat, open, readFile, readlink, realpath, rm, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, parse, relative, resolve, sep } from 'node:path';

const MAX_SERVED_FILE_BYTES = 64 * 1024 * 1024;

const [packageRootInput, fixtureInput] = process.argv.slice(2);
assert.ok(packageRootInput, 'installed package root is required');
assert.ok(fixtureInput, 'fixture path is required');
const packageRoot = resolve(packageRootInput);
const fixturePath = resolve(fixtureInput);
const exactProfileInput = process.argv[4];
const exactProfile = exactProfileInput === undefined ? null : JSON.parse(exactProfileInput);
if (exactProfile !== null) {
  assert.ok(
    typeof exactProfile.queryFile === 'string' &&
      exactProfile.queryFile.length > 0 &&
      exactProfile.queryFile !== '.' &&
      exactProfile.queryFile !== '..' &&
      !exactProfile.queryFile.includes('/') &&
      !exactProfile.queryFile.includes('\\') &&
      !exactProfile.queryFile.includes('\0'),
    'exactProfile.queryFile must be a single safe filename component',
  );
  assert.ok(
    typeof exactProfile.queryRoot === 'string' && exactProfile.queryRoot.length > 0,
    'exactProfile.queryRoot is required',
  );
}
const chromePath = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const profile = process.env.CDR3PO_CHROME_PROFILE ?? `/data/tmp/opencode/cdr3po-ticket8-chrome-${process.pid}`;
await requireControlledMutationPath(profile, 'Chrome profile');
await assertDisjointPaths(profile, packageRoot, 'Chrome profile must not overlap package root');
await assertDisjointPaths(profile, fixturePath, 'Chrome profile must not overlap fixture');
if (exactProfile !== null) {
  await assertDisjointPaths(profile, exactProfile.queryRoot, 'Chrome profile must not overlap exact query root');
}
await rm(profile, { recursive: true, force: true });
const canonicalPackageRoot = await realpath(packageRoot);
const canonicalFixturePath = await realpath(fixturePath);
const canonicalQueryRoot = exactProfile === null ? null : await realpath(exactProfile.queryRoot);
const packagedDist = await stat(resolve(canonicalPackageRoot, 'npm/dist/worker.js')).then(
  () => 'npm/dist/',
  () => '',
);

const server = createServer(async (request, response) => {
  try {
    const rawUrl = request.url ?? '/';
    if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
      return response.writeHead(400).end('bad request');
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');
    if (url.pathname === '/') return serveHtml(response);
    if (url.pathname === '/fixture.fa') return await serveFile(response, canonicalFixturePath);
    if (url.pathname.startsWith('/query/')) {
      if (exactProfile === null || url.pathname !== `/query/${exactProfile.queryFile}`) {
        return response.writeHead(404).end('not found');
      }
      const queryFilePath = resolve(canonicalQueryRoot, exactProfile.queryFile);
      return await serveContainedFile(response, canonicalQueryRoot, queryFilePath);
    }
    if (url.pathname.startsWith('/package/')) {
      const requested = decodeURIComponent(url.pathname.slice('/package/'.length));
      const file = resolve(canonicalPackageRoot, requested);
      return await serveContainedFile(response, canonicalPackageRoot, file);
    }
    response.writeHead(404).end('not found');
  } catch (error) {
    response.writeHead(500).end(String(error));
  }
});

await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const address = server.address();
assert.equal(typeof address, 'object');
const pageUrl = `http://127.0.0.1:${address.port}/`;
const child = spawn(
  chromePath,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-extensions',
    '--disable-background-networking',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    pageUrl,
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);
let stderr = '';
child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));

try {
  const debuggerUrl = await waitForDebuggerUrl(profile);
  const target = await waitForPageTarget(debuggerUrl, pageUrl);
  const page = await connectDevTools(target.webSocketDebuggerUrl);
  try {
    await page.call('Runtime.enable');
    await page.call('Page.enable');
    await page.call('Page.navigate', { url: pageUrl });
    const status = await waitForBrowserStatus(page);
    if (status.status !== 'passed') {
      assert.fail(`browser worker smoke failed: ${status.result}\n${stderr}`);
    }
  } finally {
    page.close();
  }
  console.log('local browser worker smoke passed');
} finally {
  await terminateChild(child);
  await new Promise((resolveClose, rejectClose) => {
    server.close((error) => {
      if (error === undefined) resolveClose();
      else rejectClose(error);
    });
  });
  await removeProfile(profile);
}

async function terminateChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const terminated = waitForChildExit(child, 500);
  child.kill('SIGTERM');
  if (await terminated) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const killed = waitForChildExit(child);
  child.kill('SIGKILL');
  await killed;
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolveExit) => {
    let timeout;
    const onExit = () => {
      if (timeout !== undefined) clearTimeout(timeout);
      resolveExit(true);
    };
    child.once('exit', onExit);
    if (timeoutMs !== undefined) {
      timeout = setTimeout(() => {
        child.off('exit', onExit);
        resolveExit(child.exitCode !== null || child.signalCode !== null);
      }, timeoutMs);
    }
  });
}

async function waitForDebuggerUrl(profile) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const [port] = (await readFile(resolve(profile, 'DevToolsActivePort'), 'utf8')).trim().split('\n');
      return new URL(`http://127.0.0.1:${port}`);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  throw new Error('Chrome DevTools endpoint did not start');
}

async function removeProfile(profile) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
    }
  }
}

async function waitForPageTarget(debuggerUrl, pageUrl) {
  const deadline = Date.now() + 20_000;
  let lastTargets = [];
  while (Date.now() < deadline) {
    lastTargets = await fetch(new URL('/json/list', debuggerUrl)).then((response) => response.json());
    const target = lastTargets.find(
      (candidate) => candidate.type === 'page' && candidate.url === pageUrl,
    );
    if (target?.webSocketDebuggerUrl) return target;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  throw new Error(`Chrome page target did not start: ${JSON.stringify(lastTargets)}`);
}

async function waitForBrowserStatus(page) {
  const deadline = Date.now() + 45_000;
  let lastState = { status: null, result: null };
  while (Date.now() < deadline) {
    const evaluated = await page.call('Runtime.evaluate', {
      expression:
        '({status: document.documentElement?.dataset?.status ?? null, result: document.querySelector("#result")?.textContent ?? null})',
      returnByValue: true,
    });
    lastState = evaluated.result?.value ?? lastState;
    if (lastState.status === 'passed' || lastState.status === 'failed') return lastState;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(`browser smoke timed out at state ${JSON.stringify(lastState)}`);
}

async function connectDevTools(url) {
  const socket = new WebSocket(url);
  await new Promise((resolveOpen, rejectOpen) => {
    const onOpen = () => {
      socket.removeEventListener('error', onError);
      socket.removeEventListener('close', onClose);
      resolveOpen();
    };
    const onError = (event) => {
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('close', onClose);
      rejectOpen(new Error(`DevTools socket error: ${event?.message ?? 'connection failed'}`));
    };
    const onClose = (event) => {
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('error', onError);
      rejectOpen(new Error(`DevTools socket closed before open (${event.code})`));
    };
    socket.addEventListener('open', onOpen, { once: true });
    socket.addEventListener('error', onError, { once: true });
    socket.addEventListener('close', onClose, { once: true });
  });
  let nextId = 1;
  let closedError = null;
  const pending = new Map();
  const failPending = (reason) => {
    if (closedError === null) closedError = reason;
    for (const request of pending.values()) request.reject(closedError);
    pending.clear();
  };
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (request === undefined) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  });
  socket.addEventListener('close', (event) => {
    failPending(new Error(`DevTools socket closed (${event.code}${event.reason ? `: ${event.reason}` : ''})`));
  });
  socket.addEventListener('error', (event) => {
    failPending(new Error(`DevTools socket error: ${event?.message ?? 'connection failed'}`));
  });
  return {
    call(method, params = {}) {
      if (closedError !== null) return Promise.reject(closedError);
      if (socket.readyState !== WebSocket.OPEN) {
        return Promise.reject(new Error(`DevTools socket is not open (readyState=${socket.readyState})`));
      }
      return new Promise((resolveCall, rejectCall) => {
        const id = nextId++;
        pending.set(id, { resolve: resolveCall, reject: rejectCall });
        try {
          socket.send(JSON.stringify({ id, method, params }));
        } catch (error) {
          pending.delete(id);
          rejectCall(error);
        }
      });
    },
    close() {
      failPending(new Error('DevTools socket closed by client'));
      socket.close();
    },
  };
}

async function serveContainedFile(response, allowedRoot, targetPath) {
  const lexicalRelation = relative(allowedRoot, targetPath);
  assert.ok(lexicalRelation !== '' && !isOutsidePath(lexicalRelation), 'invalid path');
  const canonical = await realpath(targetPath);
  const canonicalRelation = relative(allowedRoot, canonical);
  assert.ok(canonicalRelation !== '' && !isOutsidePath(canonicalRelation), 'invalid path');
  return await serveFile(response, canonical);
}

async function serveFile(response, canonicalPath) {
  let handle;
  let body;
  try {
    handle = await open(
      canonicalPath,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
    const metadata = await handle.stat();
    assert.ok(metadata.isFile(), 'not a regular file');
    assert.ok(metadata.size <= MAX_SERVED_FILE_BYTES, 'file too large');
    body = await readBoundedHandle(handle, MAX_SERVED_FILE_BYTES);
  } finally {
    await handle?.close();
  }
  const contentType =
    extname(canonicalPath) === '.js'
      ? 'text/javascript; charset=utf-8'
      : extname(canonicalPath) === '.wasm'
        ? 'application/wasm'
        : 'application/octet-stream';
  response.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' });
  response.end(body);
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

function jsString(value) {
  return JSON.stringify(value).replace(/</gu, '\\u003c');
}

function serveHtml(response) {
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy':
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'",
  });
  const wasmUrlLiteral = jsString(`/package/${packagedDist}cdr3po.wasm`);
  const workerModuleLiteral = jsString(`/package/${packagedDist}worker.js`);
  const profileSource = exactProfile === null
    ? ''
    : `
  const profileQueryText = await fetch(${jsString(`/query/${exactProfile.queryFile}`)}).then((response) => response.text());
  const profileQueryLines = profileQueryText.split(/\\r?\\n/);
  const profileQueryParts = [];
  let profileQueryStarted = false;
  for (const line of profileQueryLines) {
    if (line.startsWith('>')) {
      if (profileQueryStarted) break;
      profileQueryStarted = true;
    } else if (profileQueryStarted && line.length > 0) {
      profileQueryParts.push(line.trim());
    }
  }
  const profileQuery = profileQueryParts.join('');
  const profileAssets = [];
  const profileAnnotator = await createWorkerAnnotator({
    reference: { kind: 'profile', profile: ${jsString(exactProfile.profile)} },
    locateAsset(asset) {
      profileAssets.push(asset);
      const path = asset === 'wasm'
        ? ${wasmUrlLiteral}
        : '/package/references/' + asset + '.fa.gz';
      return new URL(path, location.href);
    },
  });
  const profileRecord = await profileAnnotator.annotate({ sequence: profileQuery });
  if (profileRecord.provenance.reference.packId !== ${jsString(exactProfile.pack)}) {
    throw new Error('wrong profile pack');
  }
  if (
    profileRecord.schema !== 'cdr3po.annotation/3' ||
    profileRecord.provenance.schema !== 'cdr3po.annotation-provenance/2' ||
    'qualification' in profileRecord.provenance ||
    'organism' in profileRecord.provenance ||
    'locus' in profileRecord.provenance
  ) {
    throw new Error('wrong profile provenance');
  }
  if (JSON.stringify(profileAssets) !== JSON.stringify(['wasm', ${jsString(exactProfile.pack)}])) {
    throw new Error('wrong profile assets');
  }
  profileAnnotator.dispose();`;
  response.end(`<!doctype html>
<html data-status="running">
<body><pre id="result">running</pre>
<script type="module">
import { createWorkerAnnotator } from ${workerModuleLiteral};
try {
  const fixture = await fetch('/fixture.fa').then((response) => response.arrayBuffer());
  const annotator = await createWorkerAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => new URL(${wasmUrlLiteral}, location.href),
  });
  const record = await annotator.annotate('ATGC');
  if (record.schema !== 'cdr3po.annotation/3' || record.provenance.schema !== 'cdr3po.annotation-provenance/2' ||
      'qualification' in record.provenance || 'organism' in record.provenance || 'locus' in record.provenance) {
    throw new Error('wrong custom provenance');
  }
  annotator.dispose();
  ${profileSource}
  document.documentElement.dataset.status = 'passed';
  document.querySelector('#result').textContent = 'passed';
} catch (error) {
  document.documentElement.dataset.status = 'failed';
  document.querySelector('#result').textContent = String(error?.stack ?? error);
}
</script></body></html>`);
}

async function requireControlledMutationPath(path, label) {
  const approvedRoot = await realpath('/data/tmp/opencode');
  const lexical = resolve(path);
  const canonical = await canonicalCandidate(path);
  for (const candidate of [lexical, canonical]) {
    const relation = relative(approvedRoot, candidate);
    assert.ok(
      relation !== '' && !isOutsidePath(relation),
      `${label} must be under ${approvedRoot}`,
    );
  }
  await assertNoSymlinkComponents(approvedRoot, lexical, label);
}

async function assertNoSymlinkComponents(base, path, label) {
  const relation = relative(base, path);
  let current = base;
  for (const part of relation.split(sep).filter(Boolean)) {
    current = resolve(current, part);
    try {
      const metadata = await lstat(current);
      assert.ok(!metadata.isSymbolicLink(), `${label} must not contain symbolic links`);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
  }
}

async function assertDisjointPaths(first, second, message) {
  const [resolvedFirst, resolvedSecond] = await Promise.all([
    canonicalCandidate(first),
    canonicalCandidate(second),
  ]);
  for (const firstIdentity of new Set([resolve(first), resolvedFirst])) {
    for (const secondIdentity of new Set([resolve(second), resolvedSecond])) {
      const relation = relative(firstIdentity, secondIdentity);
      const reverse = relative(secondIdentity, firstIdentity);
      assert.ok(isOutsidePath(relation) && isOutsidePath(reverse), message);
    }
  }
}

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
}

async function canonicalCandidate(path) {
  let pending = resolve(path);
  for (let symlinks = 0; symlinks < 40; symlinks += 1) {
    const root = parse(pending).root;
    const parts = pending.slice(root.length).split(sep).filter(Boolean);
    let current = root;
    let redirected = false;
    for (let index = 0; index < parts.length; index += 1) {
      const candidate = resolve(current, parts[index]);
      let metadata;
      try {
        metadata = await lstat(candidate);
      } catch (error) {
        if (error?.code === 'ENOENT') return resolve(current, ...parts.slice(index));
        throw error;
      }
      if (metadata.isSymbolicLink()) {
        pending = resolve(dirname(candidate), await readlink(candidate), ...parts.slice(index + 1));
        redirected = true;
        break;
      }
      current = candidate;
    }
    if (!redirected) return current;
  }
  throw new Error(`too many symbolic links while resolving ${path}`);
}
