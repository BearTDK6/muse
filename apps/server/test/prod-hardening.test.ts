import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEV_JWT_SECRET, resolveJwtSecret } from '../src/config.ts';

// Production hardening (issue #59 — follow-up QA-03):
// - `NODE_ENV=production` without a real `JWT_SECRET` must refuse to
//   start (missing, blank, or the public dev default);
// - dev keeps the insecure default so the local stack stays zero-config;
// - the real entrypoint (`index.ts`) is exercised as a child process:
//   production + no secret exits 1 with the fail-fast message, while
//   production + a secret (and dev + no secret) start and answer /health.

const SERVER_ENTRY = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

test('resolveJwtSecret: dev falls back to the dev default', () => {
  assert.equal(resolveJwtSecret({}), DEV_JWT_SECRET);
  assert.equal(resolveJwtSecret({ NODE_ENV: 'development' }), DEV_JWT_SECRET);
  // A blank secret is the same as unset — never sign with whitespace.
  assert.equal(resolveJwtSecret({ JWT_SECRET: '   ' }), DEV_JWT_SECRET);
  // `NODE_ENV` is matched exactly; anything else is not production.
  assert.equal(resolveJwtSecret({ NODE_ENV: 'Production' }), DEV_JWT_SECRET);
});

test('resolveJwtSecret: a set secret is used (trimmed) in dev', () => {
  assert.equal(
    resolveJwtSecret({ JWT_SECRET: '  my-dev-secret  ' }),
    'my-dev-secret',
  );
});

test('resolveJwtSecret: production requires a real secret', () => {
  assert.equal(
    resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'a-long-random-secret' }),
    'a-long-random-secret',
  );
  assert.equal(
    resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: '  a-long-random-secret  ' }),
    'a-long-random-secret',
  );
  for (const env of [
    { NODE_ENV: 'production' },
    { NODE_ENV: 'production', JWT_SECRET: '' },
    { NODE_ENV: 'production', JWT_SECRET: '   ' },
    { NODE_ENV: 'production', JWT_SECRET: DEV_JWT_SECRET },
  ]) {
    assert.throws(() => resolveJwtSecret(env), /Refusing to start/);
  }
});

interface SpawnResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function randomPort(): number {
  return 42000 + Math.floor(Math.random() * 6000);
}

/** Start the real server entrypoint as a child; resolve once it either listens or exits. */
function spawnServer(env: NodeJS.ProcessEnv): Promise<{
  child: ChildProcess;
  result: SpawnResult | null;
  listenPort: number;
}> {
  const port = randomPort();
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ...env,
      PORT: String(port),
      DATABASE_URL: '',
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`server did not listen or exit within 15s (stdout: ${stdout}, stderr: ${stderr})`));
    }, 15000);
    child.stdout?.on('data', () => {
      if (stdout.includes('listening on')) {
        clearTimeout(timer);
        resolve({ child, result: null, listenPort: port });
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ child, result: { code, stdout, stderr }, listenPort: port });
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function getHealth(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port, path: '/health', method: 'GET' },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('server refuses to start in production without JWT_SECRET', async () => {
  const { child, result } = await spawnServer({
    NODE_ENV: 'production',
    JWT_SECRET: '',
  });
  assert.ok(result, 'server should exit instead of listening');
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Refusing to start/);
  assert.match(result.stderr, /JWT_SECRET/);
  await stop(child);
});

test('server refuses to start in production with the dev default secret', async () => {
  const { child, result } = await spawnServer({
    NODE_ENV: 'production',
    JWT_SECRET: DEV_JWT_SECRET,
  });
  assert.ok(result, 'server should exit instead of listening');
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Refusing to start/);
  await stop(child);
});

test('server starts in production with a real JWT_SECRET', async () => {
  const { child, result, listenPort } = await spawnServer({
    NODE_ENV: 'production',
    JWT_SECRET: 'test-only-production-secret-123',
  });
  assert.equal(result, null, 'server should listen instead of exiting');
  try {
    assert.equal(await getHealth(listenPort), 200);
  } finally {
    await stop(child);
  }
});

test('server still starts in dev without JWT_SECRET (dev default + warning)', async () => {
  const { child, result, listenPort } = await spawnServer({
    NODE_ENV: 'development',
    JWT_SECRET: '',
  });
  assert.equal(result, null, 'server should listen instead of exiting');
  try {
    assert.equal(await getHealth(listenPort), 200);
  } finally {
    await stop(child);
  }
});
