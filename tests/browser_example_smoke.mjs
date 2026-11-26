import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [distRootInput, evidenceRootInput] = process.argv.slice(2);
assert.ok(distRootInput && evidenceRootInput, 'usage: browser_example_smoke DIST_ROOT EVIDENCE_ROOT');
const distRoot = resolve(distRootInput);
const evidenceRoot = resolve(evidenceRootInput);
const playwrightRoot = resolve(evidenceRoot, 'playwright');
const chromePath = process.env.CHROME_PATH;
assert.equal(
  chromePath,
  '/opt/google/chrome/chrome',
  'CHROME_PATH must be the attested Google Chrome binary',
);
const port = await reserveLoopbackPort();

await rm(evidenceRoot, { recursive: true, force: true });
await mkdir(playwrightRoot, { recursive: true, mode: 0o700 });

const server = spawn(
  process.execPath,
  [resolve(root, 'scripts/serve-browser-example.mjs'), distRoot, String(port)],
  { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
);
let serverOutput = '';
server.stdout.setEncoding('utf8').on('data', (chunk) => (serverOutput += chunk));
server.stderr.setEncoding('utf8').on('data', (chunk) => (serverOutput += chunk));

try {
  await waitForPort(port);
  await execFileAsync(
    'python',
    [
      resolve(root, 'tests/browser_example_playwright.py'),
      `http://127.0.0.1:${port}/`,
      playwrightRoot,
    ],
    {
      cwd: root,
      env: { ...process.env, CHROME_PATH: chromePath },
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 180_000,
    },
  );
  console.log('localhost browser example smoke passed');
} catch (error) {
  throw new Error(`${error?.stderr ?? error}\nserver output:\n${serverOutput}`);
} finally {
  server.kill('SIGTERM');
  await Promise.race([
    new Promise((resolveExit) => server.once('exit', resolveExit)),
    new Promise((resolveDelay) => setTimeout(resolveDelay, 2_000)),
  ]);
  if (server.exitCode === null) server.kill('SIGKILL');
}

async function waitForPort(port) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const ready = await new Promise((resolveReady) => {
      const socket = createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolveReady(true);
      });
      socket.once('error', () => resolveReady(false));
    });
    if (ready) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  throw new Error(`browser server did not listen on 127.0.0.1:${port}`);
}

async function reserveLoopbackPort() {
  const { createServer } = await import('node:net');
  const server = createServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  assert.equal(typeof address, 'object');
  const port = address.port;
  await new Promise((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
  return port;
}
