import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Keep the local website and employer collector on the same persistent database.
const cwd = fileURLToPath(new URL('..', import.meta.url));
const children = new Set();
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop());

function start(script, args = []) {
  const child = spawn(process.execPath, ['--env-file-if-exists=.env', script, ...args], {
    cwd,
    env: { ...process.env, PORT: process.env.PORT || '8791' },
    stdio: 'inherit',
  });
  children.add(child);
  child.once('error', error => {
    console.error(`${script}: ${error.message}`);
    children.delete(child);
    stop(1);
  });
  child.once('exit', (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`${script} stopped (${signal || code}); stopping the local engine.`);
      stop(code || 1);
    }
  });
}

start('scripts/preview.mjs');
start('scripts/daily-search.mjs', ['--worker']);
