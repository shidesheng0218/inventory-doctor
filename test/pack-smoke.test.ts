import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);
const root = process.cwd();

async function run(command: string, args: string[], cwd = root) {
  return execFileAsync(command, args, { cwd, maxBuffer: 10 * 1024 * 1024 });
}

function exportTargets(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(exportTargets);
  return [];
}

describe('npm pack smoke test', () => {
  let dir = '';
  let pkgDir = '';
  let version = '';

  beforeAll(async () => {
    // CI runs tests before build, so build here to make the test valid on a
    // clean checkout. dist/ is a gitignored build artifact.
    await run(process.execPath, ['scripts/clean.mjs']);
    await run(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.build.json']);
    await run(process.execPath, ['scripts/add-shebang.mjs']);

    dir = await mkdtemp(join(tmpdir(), 'inventory-doctor-pack-'));
    await run('npm', ['pack', '--pack-destination', dir]);
    const tarball = (await readdir(dir)).find((entry) => entry.endsWith('.tgz'));
    if (tarball === undefined) throw new Error('npm pack produced no tarball');
    await run('tar', ['-xzf', join(dir, tarball), '-C', dir]);
    pkgDir = join(dir, 'package');
    // The packed tarball has no node_modules; link the already-installed
    // dependencies so the packaged CLI can run without a registry fetch.
    await symlink(join(root, 'node_modules'), join(pkgDir, 'node_modules'), 'dir');
    const rootPkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version: string };
    version = rootPkg.version;
  }, 120_000);

  afterAll(async () => {
    if (dir !== '') await rm(dir, { recursive: true, force: true });
  });

  it('ships every export target, bin shebang and fixture needed by demo', async () => {
    const packedPkg = JSON.parse(await readFile(join(pkgDir, 'package.json'), 'utf8')) as {
      version: string;
      exports: Record<string, unknown>;
      bin: Record<string, string>;
    };
    expect(packedPkg.version).toBe(version);
    for (const target of exportTargets(packedPkg.exports)) {
      if (!target.startsWith('./')) continue;
      expect(existsSync(join(pkgDir, target)), `missing export target ${target}`).toBe(true);
    }
    for (const [name, target] of Object.entries(packedPkg.bin)) {
      expect(existsSync(join(pkgDir, target)), `missing bin ${name} -> ${target}`).toBe(true);
    }
    const shebang = (await readFile(join(pkgDir, packedPkg.bin['inventory-doctor'] ?? 'dist/cli.js'), 'utf8')).split('\n')[0];
    expect(shebang).toBe('#!/usr/bin/env node');
    for (const rel of [
      'dist/cli.js',
      'dist/run.js',
      'dist/core/diagnose.js',
      'dist/core/context.js',
      'dist/core/explain.js',
      'dist/snapshots.js',
      'dist/adapters/shopify-api/index.js',
      'source-registry.json',
      'fixtures/demo-config.json',
      'fixtures/shopify-store-a.csv',
      'CHANGELOG.md',
    ]) {
      expect(existsSync(join(pkgDir, rel)), `missing packaged file ${rel}`).toBe(true);
    }
  });

  it('runs the packed CLI demo and reports the manifest version', async () => {
    const cli = join(pkgDir, 'dist', 'cli.js');
    const demo = await run(process.execPath, [cli, 'demo', '--format', 'json'], dir);
    const report = JSON.parse(demo.stdout) as {
      sources: string[];
      findings: unknown[];
      recordCounts: Record<string, number>;
    };
    expect(report.sources).toEqual(['shopify-store-a', 'shopify-store-b']);
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.recordCounts).toEqual({ 'shopify-store-a': 13, 'shopify-store-b': 12 });

    const versionCheck = await run(process.execPath, [cli, '--version'], dir);
    expect(versionCheck.stdout.trim()).toBe(version);
  });

  it('starts the packed MCP server on stdio without writing to stdout', async () => {
    const child = spawn(process.execPath, [join(pkgDir, 'dist', 'cli.js'), 'mcp'], {
      cwd: dir,
      stdio: 'pipe',
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('packed MCP server did not start')), 10_000);
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
          if (stderr.includes('MCP server running on stdio')) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`packed MCP server exited early with code ${code}`));
        });
      });
      expect(stdout).toBe('');
    } finally {
      child.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve();
        else child.once('exit', () => resolve());
      });
    }
  }, 30_000);
});
