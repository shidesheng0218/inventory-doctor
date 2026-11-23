import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInit, type Ask } from '../src/init.js';
import { loadConfig } from '../src/config.js';

// A scripted user: each call to ask() consumes the next answer; null = EOF.
function script(answers: string[]): { ask: Ask; asked: string[] } {
  const queue = [...answers];
  const asked: string[] = [];
  return {
    asked,
    ask: async (question) => {
      asked.push(question);
      return queue.length === 0 ? null : (queue.shift() as string);
    },
  };
}

async function tmpPath(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), 'invdoc-init-')), 'inventory-doctor.json');
}

const quiet = () => undefined;

describe('init', () => {
  it('builds a valid config that references env vars instead of embedding secrets', async () => {
    const path = await tmpPath();
    const { ask } = script([
      'shopify', 'main-store', 'main.myshopify.com', 'token', '', // env var: default MAIN_STORE_TOKEN
      'woocommerce', 'woo-shop', 'https://shop.example.com', '', '',
      'bigcommerce', 'bc-shop', 'abc123', '',
      'ebay', 'my-ebay', '', '', 'MY_REFRESH', 'y',
      'done',
      'shared', 'n',
    ]);
    const result = await runInit({ path, ask, log: quiet });

    const written = JSON.parse(await readFile(path, 'utf8'));
    expect(written.stores).toEqual([{ name: 'main-store', domain: 'main.myshopify.com', accessToken: 'env:MAIN_STORE_TOKEN' }]);
    expect(written.woocommerce[0]).toMatchObject({ consumerKey: 'env:WOO_SHOP_CK', consumerSecret: 'env:WOO_SHOP_CS' });
    expect(written.bigcommerce[0]).toEqual({ name: 'bc-shop', storeHash: 'abc123', accessToken: 'env:BC_SHOP_TOKEN' });
    expect(written.ebay[0]).toMatchObject({ refreshToken: 'env:MY_REFRESH', clientId: 'env:MY_EBAY_CLIENT_ID', sandbox: true });
    expect(written.rules).toEqual({ inventoryRelationship: 'shared', allowBackorders: false });
    expect(result.envVars).toContain('MAIN_STORE_TOKEN');

    // The real loader accepts what init wrote.
    await expect(loadConfig(path)).resolves.toBeDefined();
  });

  it('supports client-credential and oauth Shopify modes', async () => {
    const path = await tmpPath();
    const { ask } = script([
      'shopify', 'a', 'a.myshopify.com', 'client', 'A_ID', 'A_SECRET',
      'shopify', 'b', 'b.myshopify.com', 'oauth',
      'done', '', '',
    ]);
    await runInit({ path, ask, log: quiet });
    const written = JSON.parse(await readFile(path, 'utf8'));
    expect(written.stores[0]).toEqual({ name: 'a', domain: 'a.myshopify.com', clientId: 'env:A_ID', clientSecret: 'env:A_SECRET' });
    expect(written.stores[1]).toEqual({ name: 'b', domain: 'b.myshopify.com', oauth: true });
  });

  it('re-asks on invalid input and rejects duplicate source names', async () => {
    const path = await tmpPath();
    const logs: string[] = [];
    const { ask } = script([
      'shopify', 'one', 'not-a-shop.com', 'one.myshopify.com', 'token', 'bad name', 'ONE_TOKEN',
      'shopify', 'one', 'two', 'two.myshopify.com', 'token', '',
      'done', '', '',
    ]);
    await runInit({ path, ask, log: (l) => logs.push(l) });
    const written = JSON.parse(await readFile(path, 'utf8'));
    expect(written.stores.map((s: { name: string }) => s.name)).toEqual(['one', 'two']);
    expect(written.stores[0].accessToken).toBe('env:ONE_TOKEN');
    expect(logs.some((l) => l.includes('already used'))).toBe(true);
  });

  it('writes an empty-stores config when the user adds nothing (CSV-only use)', async () => {
    const path = await tmpPath();
    await runInit({ path, ask: script(['', '', '']).ask, log: quiet });
    const written = JSON.parse(await readFile(path, 'utf8'));
    expect(written.stores).toEqual([]);
    expect(written.rules).toEqual({ inventoryRelationship: 'unknown', allowBackorders: false });
  });

  it('refuses to overwrite an existing file unless forced', async () => {
    const path = await tmpPath();
    await writeFile(path, '{"keep":"me"}');
    await expect(runInit({ path, ask: script([]).ask, log: quiet })).rejects.toThrow(/already exists/);
    expect(await readFile(path, 'utf8')).toBe('{"keep":"me"}');

    await runInit({ path, force: true, ask: script(['', '', '']).ask, log: quiet });
    expect(JSON.parse(await readFile(path, 'utf8')).stores).toEqual([]);
  });

  it('writes nothing when input ends mid-way or answers stay invalid', async () => {
    const eof = await tmpPath();
    await expect(runInit({ path: eof, ask: script(['shopify', 'x']).ask, log: quiet })).rejects.toThrow(/Input ended/);
    expect(existsSync(eof)).toBe(false);

    const bad = await tmpPath();
    const answers = ['shopify', 'x', ...Array.from({ length: 5 }, () => 'nope')];
    await expect(runInit({ path: bad, ask: script(answers).ask, log: quiet })).rejects.toThrow(/Too many invalid answers/);
    expect(existsSync(bad)).toBe(false);
  });
});

describe('init CLI', () => {
  it('works end to end with piped stdin', async () => {
    const path = await tmpPath();
    const input = ['shopify', 'piped', 'piped.myshopify.com', 'token', '', 'done', 'independent', 'y', ''].join('\n');
    const child = spawn('npx', ['tsx', 'src/cli.ts', 'init', '--path', path]);
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    child.stdin.end(input);
    const status = await new Promise<number | null>((resolve) => child.on('close', resolve));
    expect(status, stderr).toBe(0);
    const written = JSON.parse(await readFile(path, 'utf8'));
    expect(written.stores[0]).toMatchObject({ name: 'piped', accessToken: 'env:PIPED_TOKEN' });
    expect(written.rules).toEqual({ inventoryRelationship: 'independent', allowBackorders: true });
    expect(stderr).toContain('export PIPED_TOKEN=');
  }, 30_000);

  it('exits 2 and leaves an existing file alone without --force', async () => {
    const path = await tmpPath();
    await writeFile(path, '{"keep":"me"}');
    const child = spawn('npx', ['tsx', 'src/cli.ts', 'init', '--path', path]);
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    child.stdin.end('');
    const status = await new Promise<number | null>((resolve) => child.on('close', resolve));
    expect(status).toBe(2);
    expect(stderr).toContain('refusing to overwrite');
    expect(await readFile(path, 'utf8')).toBe('{"keep":"me"}');
  }, 30_000);
});
