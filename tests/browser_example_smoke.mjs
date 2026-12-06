import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const toolingRoot = dirname(fileURLToPath(import.meta.url));
const [distRootInput, evidenceRootInput] = process.argv.slice(2);
assert.ok(distRootInput && evidenceRootInput, 'usage: browser_example_smoke DIST_ROOT EVIDENCE_ROOT');
const distRoot = resolve(distRootInput);
const evidenceRoot = resolve(evidenceRootInput);
const playwrightRoot = resolve(evidenceRoot, 'playwright');
const chromePath = process.env.CHROME_PATH;
assert.ok(chromePath && chromePath.startsWith('/'), 'CHROME_PATH must name an absolute attested Chrome binary');
const pythonPath = process.env.BROWSER_PYTHON_PATH;
assert.ok(pythonPath && pythonPath.startsWith('/'), 'BROWSER_PYTHON_PATH must name the pinned Python binary');
const browserNodePath = process.env.BROWSER_NODE_PATH;
assert.ok(browserNodePath && browserNodePath.startsWith('/'), 'BROWSER_NODE_PATH must name the pinned Node binary');
const browserNpmCliPath = process.env.BROWSER_NPM_CLI_PATH;
assert.ok(browserNpmCliPath && browserNpmCliPath.startsWith('/'), 'BROWSER_NPM_CLI_PATH must name the pinned npm CLI');
const playwrightPackageRoot = process.env.PLAYWRIGHT_PACKAGE_ROOT;
assert.ok(
  playwrightPackageRoot && playwrightPackageRoot.startsWith('/'),
  'PLAYWRIGHT_PACKAGE_ROOT must name the pinned Playwright package',
);
const browserToolchainIdentityJson = process.env.BROWSER_TOOLCHAIN_IDENTITY_JSON;
assert.ok(browserToolchainIdentityJson, 'BROWSER_TOOLCHAIN_IDENTITY_JSON must bind original toolchain paths');
const tempRoot = process.env.TMPDIR;
assert.ok(tempRoot && tempRoot.startsWith('/'), 'TMPDIR must name the controlled browser temp directory');
assert.equal(process.env.PYTHONDONTWRITEBYTECODE, '1', 'Python bytecode writes must be disabled');

await mkdir(evidenceRoot, { recursive: true, mode: 0o700 });
for (const entry of await readdir(evidenceRoot)) {
  await rm(resolve(evidenceRoot, entry), { recursive: true, force: true });
}
await mkdir(playwrightRoot, { recursive: true, mode: 0o700 });

const server = spawn(
  browserNodePath,
  [resolve(toolingRoot, 'serve-browser-example.mjs'), distRoot, '0'],
  { cwd: toolingRoot, stdio: ['ignore', 'pipe', 'pipe'] },
);
const MAX_SERVER_OUTPUT_CHARS = 64 * 1024;
let serverOutput = '';
let serverSpawnError = null;
function appendServerOutput(chunk) {
  serverOutput += chunk;
  if (serverOutput.length > MAX_SERVER_OUTPUT_CHARS) {
    serverOutput = serverOutput.slice(-MAX_SERVER_OUTPUT_CHARS);
  }
}
server.once('error', (error) => {
  serverSpawnError = error;
});
server.stdout.setEncoding('utf8').on('data', appendServerOutput);
server.stderr.setEncoding('utf8').on('data', appendServerOutput);

try {
  const serverUrl = await waitForServerUrl(server, () => serverSpawnError);
  await execFileAsync(
    pythonPath,
    [
      resolve(toolingRoot, 'browser_example_playwright.py'),
      serverUrl,
      playwrightRoot,
    ],
    {
      cwd: toolingRoot,
      env: {
        BROWSER_NODE_PATH: browserNodePath,
        BROWSER_NPM_CLI_PATH: browserNpmCliPath,
        BROWSER_PYTHON_PATH: pythonPath,
        BROWSER_TOOLCHAIN_IDENTITY_JSON: browserToolchainIdentityJson,
        CHROME_PATH: chromePath,
        LC_ALL: 'C',
        PLAYWRIGHT_PACKAGE_ROOT: playwrightPackageRoot,
        PYTHONDONTWRITEBYTECODE: '1',
        TMPDIR: tempRoot,
        TZ: 'UTC',
      },
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 180_000,
    },
  );
  console.log('localhost browser example smoke passed');
} catch (error) {
  const stderr = typeof error?.stderr === 'string' && error.stderr.length > 0 ? error.stderr : '';
  const detail = stderr ? `${error.message}\n${stderr}` : String(error?.message ?? error);
  throw new Error(`${detail}\nserver output:\n${serverOutput}`);
} finally {
  await terminateChild(server);
}

function waitForServerUrl(child, getSpawnError) {
  const existingError = getSpawnError();
  if (existingError !== null) return Promise.reject(existingError);
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.reject(
      new Error(`browser server exited early (code=${child.exitCode}, signal=${child.signalCode})`),
    );
  }
  const listeningPattern = /^cdr3po browser example: (http:\/\/127\.0\.0\.1:(\d+)\/)$/u;
  return new Promise((resolveUrl, rejectUrl) => {
    let buffer = '';
    let settled = false;
    const cleanup = () => {
      clearTimeout(timeout);
      child.stdout.off('data', onData);
      child.off('exit', onExit);
      child.off('error', onError);
    };
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback(value);
    };
    const onData = (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/u);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const match = line.match(listeningPattern);
        if (match !== null) {
          finish(resolveUrl, match[1]);
          return;
        }
      }
    };
    const onExit = (code, signal) => {
      finish(rejectUrl, new Error(`browser server exited before listening (code=${code}, signal=${signal})`));
    };
    const onError = (error) => {
      finish(rejectUrl, error);
    };
    const timeout = setTimeout(() => {
      finish(rejectUrl, new Error('browser server did not report a listening URL within 30s'));
    }, 30_000);
    child.stdout.on('data', onData);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

async function terminateChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const terminated = waitForChildExit(child, 2_000);
  child.kill('SIGTERM');
  if (await terminated) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const killed = waitForChildExit(child, 2_000);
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
