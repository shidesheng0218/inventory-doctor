import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tsx = join('node_modules', '.bin', 'tsx');
const run = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
  execFile(tsx, ['src/cli.ts', ...args], (error, stdout, stderr) => {
    if (error && typeof (error as { code?: unknown }).code !== 'number') reject(error);
    resolve({ code: error ? (error as { code?: number }).code ?? 1 : 0, stdout, stderr });
  });
});

describe('CLI source flags from the manifest', () => {
  it('registers every flagged source on diff', async () => {
    const result = await run(['diff', '--help']);
    for (const flag of ['--store', '--woo', '--bc', '--ebay', '--csv']) {
      expect(result.stdout).toContain(flag);
    }
  });

  it('routes --bc and --ebay values through the registry', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'invdoc-cli-flags-'));
    const config = join(dir, 'inventory-doctor.json');
    await writeFile(config, JSON.stringify({ stores: [] }));
    try {
      const bc = await run(['diff', '--bc', 'missing-shop', '--csv', 'fixtures/shopify-store-a.csv', '--config', config]);
      expect(bc.code).toBe(2);
      expect(bc.stderr).toContain('BigCommerce store "missing-shop" not found');
      const ebay = await run(['diff', '--ebay', 'missing-account', '--csv', 'fixtures/shopify-store-a.csv', '--config', config]);
      expect(ebay.code).toBe(2);
      expect(ebay.stderr).toContain('eBay account "missing-account" not found');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('collects repeated --csv flags and preserves the empty-CSV skip', async () => {
    const repeated = await run(['diff', '--csv', 'fixtures/shopify-store-a.csv', '--csv', 'fixtures/shopify-store-b.csv', '--format', 'json']);
    expect(repeated.code).toBe(1);
    expect(JSON.parse(repeated.stdout).sources).toEqual(['shopify-store-a', 'shopify-store-b']);

    const empty = await run(['diff', '--csv', '', '--csv', 'fixtures/shopify-store-a.csv']);
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain('diff needs exactly two sources');
  });

  it('keeps the last --baseline value and rejects empty provider names', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'invdoc-cli-baseline-'));
    const config = join(dir, 'inventory-doctor.json');
    await writeFile(config, JSON.stringify({ stores: [] }));
    try {
      const baseline = await run(['diff', 'fixtures/shopify-store-a.csv', '--baseline', 'missing-one', '--baseline', 'missing-two', '--config', config]);
      expect(baseline.code).toBe(2);
      expect(baseline.stderr).toContain('No snapshots for "missing-two"');

      const empty = await run(['diff', '--store', '', '--csv', 'fixtures/shopify-store-a.csv', '--config', config]);
      expect(empty.code).toBe(2);
      expect(empty.stderr).toContain('store:<name>');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('documents every source prefix on snapshot save', async () => {
    const result = await run(['snapshot', 'save', '--help']);
    for (const token of ['store:<name>', 'woo:<name>', 'bc:<name>', 'ebay:<name>', 'snapshot:<name>']) {
      expect(result.stdout).toContain(token);
    }
  });
});
