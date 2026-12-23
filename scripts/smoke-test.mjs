#!/usr/bin/env node
/**
 * Smoke test for the @haszno/cli npm archive.
 * Usage: node scripts/smoke-test.mjs <archive.tgz>
 *
 * Installs the archive into a fresh temporary directory (no API keys, no
 * config file, empty HOME), then checks:
 *   1. haszno --version  → prints the version from the archive's package.json
 *   2. haszno help --json → valid JSON with a non-empty commands list
 *   3. haszno orders --help → exits 0
 *   4. haszno ads mcp   → answers an MCP initialize request over stdio
 *      (the ads-mcp chunk is loaded lazily, so a missing file surfaces here)
 */
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const TIMEOUT_MS = 60_000;

const archivePath = process.argv[2];
if (!archivePath) {
  console.error('Usage: node scripts/smoke-test.mjs <archive.tgz>');
  process.exit(1);
}
const absArchivePath = resolve(archivePath);

const tmpDir = mkdtempSync(join(tmpdir(), 'haszno-cli-smoke-'));
let cleanedUp = false;

function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(130));

function fail(msg) {
  console.error(`\nSMOKE TEST FAILED: ${msg}`);
  process.exit(1);
}

/** Env stripped of API keys and tokens; fresh HOME so no config is read. */
function smokeEnv() {
  const env = { ...process.env, HOME: tmpDir };
  for (const k of [
    'HASZNO_API_KEY', 'HASZNO_API_TOKEN', 'ARFUTAR_API_KEY',
    'HASZNO_API_URL', 'ARFUTAR_API_URL',
    // actions/setup-node writes an .npmrc for publishing; this install must not depend on it.
    'NODE_AUTH_TOKEN', 'NPM_CONFIG_USERCONFIG',
  ]) delete env[k];
  return env;
}

async function main() {
  // ── Install ──────────────────────────────────────────────────────────────
  const install = spawnSync(
    'npm', ['install', '--prefix', tmpDir, '--ignore-scripts', absArchivePath],
    { cwd: tmpDir, env: smokeEnv(), timeout: 3 * TIMEOUT_MS, encoding: 'utf8' },
  );
  if (install.status !== 0) fail(`npm install failed: ${install.error?.message ?? `exit ${install.status}`}\n${install.stderr ?? ''}`);

  const pkgJson = JSON.parse(
    readFileSync(
      join(tmpDir, 'node_modules', '@haszno', 'cli', 'package.json'),
      'utf8',
    ),
  );
  const expectedVersion = pkgJson.version;
  // Start it the way users do, so a wrong "bin" entry or a missing shebang fails here too.
  const bin = join(tmpDir, 'node_modules', '.bin', 'haszno');

  function run(args) {
    return spawnSync(
      bin, args,
      { cwd: tmpDir, env: smokeEnv(), timeout: TIMEOUT_MS, encoding: 'utf8' },
    );
  }

  // ── 1. haszno --version ──────────────────────────────────────────────────
  {
    const r = run(['--version']);
    if (r.status !== 0) fail(`haszno --version exited ${r.status}: ${r.stderr}`);
    const out = r.stdout.trim();
    if (out !== expectedVersion)
      fail(`haszno --version "${out}" is not the expected version "${expectedVersion}"`);
    console.log(`✓ haszno --version: ${out}`);
  }

  // ── 2. haszno help --json ────────────────────────────────────────────────
  {
    const r = run(['help', '--json']);
    if (r.status !== 0) fail(`haszno help --json exited ${r.status}: ${r.stderr}`);
    let json;
    try { json = JSON.parse(r.stdout); } catch (e) {
      fail(`haszno help --json not valid JSON: ${e.message}`);
    }
    if (!Array.isArray(json?.commands) || json.commands.length === 0)
      fail('haszno help --json: commands list is empty or missing');
    console.log(`✓ haszno help --json: ${json.commands.length} commands`);
  }

  // ── 3. haszno orders --help ──────────────────────────────────────────────
  {
    const r = run(['orders', '--help']);
    if (r.status !== 0) fail(`haszno orders --help exited ${r.status}:\n${r.stderr}`);
    console.log('✓ haszno orders --help: exit 0');
  }

  // ── 4. haszno ads mcp — MCP initialize over stdio ───────────────────────
  // The ads-mcp chunk is loaded lazily when this subcommand runs; a missing
  // chunk file would surface here as a module-not-found error before the
  // server can answer.
  await new Promise((resolveP, rejectP) => {
    const child = spawn(bin, ['ads', 'mcp'], {
      cwd: tmpDir,
      env: smokeEnv(),
    });

    let lineBuffer = '';
    let stderr = '';
    let done = false;

    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill('SIGKILL');
      rejectP(new Error(
        `haszno ads mcp timed out after ${TIMEOUT_MS / 1000}s\nstderr: ${stderr}`,
      ));
    }, TIMEOUT_MS);

    child.stdout.on('data', (chunk) => {
      lineBuffer += chunk.toString('utf8');
      let idx;
      while ((idx = lineBuffer.indexOf('\n')) !== -1) {
        const line = lineBuffer.slice(0, idx).trimEnd();
        lineBuffer = lineBuffer.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg?.id !== 1) continue;
        clearTimeout(timer);
        child.kill('SIGKILL');
        if (done) return;
        done = true;
        if (msg.error) rejectP(new Error(`ads mcp initialize error: ${JSON.stringify(msg.error)}`));
        else resolveP(msg);
      }
    });

    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    // A program that exits early breaks this pipe; the close handler reports the cause.
    child.stdin.on('error', () => {});

    child.on('error', (err) => {
      clearTimeout(timer);
      if (!done) { done = true; rejectP(new Error(`haszno ads mcp: ${err.message}`)); }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (!done) {
        done = true;
        rejectP(new Error(
          `haszno ads mcp exited ${code ?? '?'} before answering\nstderr: ${stderr}`,
        ));
      }
    });

    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'smoke-test', version: '0.0.1' },
        },
      }) + '\n',
    );
  });
  console.log('✓ haszno ads mcp: MCP initialize answered');

  console.log('\n✅ ALL SMOKE TESTS PASSED');
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
