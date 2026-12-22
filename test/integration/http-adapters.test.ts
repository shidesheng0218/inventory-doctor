import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSource, runDiff, type SourceInput } from '../../src/run.js';

const ENV = {
  TEST_INV_SHOP_CID: 'shop-cid',
  TEST_INV_SHOP_SECRET: 'shop-secret',
  TEST_INV_WOO_CK: 'ck_x',
  TEST_INV_WOO_CS: 'cs_y',
  TEST_INV_BC_TOKEN: 'bc-token',
  TEST_INV_EBAY_CID: 'ebay-cid',
  TEST_INV_EBAY_SECRET: 'ebay-secret',
  TEST_INV_EBAY_REFRESH: 'ebay-refresh',
} as const;

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function shopifyPayload(): unknown {
  return {
    data: {
      productVariants: {
        nodes: [
          {
            sku: 'SHARED-1',
            barcode: 'BC-1',
            title: 'Shopify Item',
            inventoryQuantity: 5,
            inventoryPolicy: 'DENY',
            inventoryItem: {
              id: 'gid://shopify/InventoryItem/1',
              tracked: true,
              inventoryLevels: {
                nodes: [
                  {
                    location: { id: 'gid://shopify/Location/1', name: 'Main' },
                    quantities: [
                      { name: 'available', quantity: 5 },
                      { name: 'on_hand', quantity: 5 },
                      { name: 'committed', quantity: 0 },
                      { name: 'incoming', quantity: 0 },
                    ],
                  },
                ],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
    extensions: {
      cost: {
        requestedQueryCost: 1,
        actualQueryCost: 1,
        throttleStatus: { maximumAvailable: 1000, currentlyAvailable: 999, restoreRate: 50 },
      },
    },
  };
}

describe('HTTP adapters: config -> loadSource -> runDiff', () => {
  let server: Server;
  let port = 0;
  let dir = '';
  let configPath = '';
  let csvPath = '';
  const savedEnv = new Map<string, string | undefined>();

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const method = req.method ?? '';
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const body = Buffer.concat(chunks).toString('utf8');
        const headers = req.headers;
        const path = url.pathname;

        if (method === 'POST' && path === '/admin/oauth/access_token') {
          const form = new URLSearchParams(body);
          if (form.get('grant_type') !== 'client_credentials' || form.get('client_id') !== ENV.TEST_INV_SHOP_CID || form.get('client_secret') !== ENV.TEST_INV_SHOP_SECRET) {
            return send(res, 401, { error: 'bad credentials' });
          }
          return send(res, 200, { access_token: 'shop-access', scope: 'read_inventory,read_products,read_locations', expires_in: 3600 });
        }
        if (method === 'POST' && path === '/admin/api/2026-07/graphql.json') {
          if (headers['x-shopify-access-token'] !== 'shop-access') return send(res, 401, { error: 'bad token' });
          return send(res, 200, shopifyPayload());
        }
        if (method === 'GET' && path === '/wp-json/wc/v3/products') {
          const expected = `Basic ${Buffer.from(`${ENV.TEST_INV_WOO_CK}:${ENV.TEST_INV_WOO_CS}`).toString('base64')}`;
          if (headers.authorization !== expected) return send(res, 401, { error: 'bad auth' });
          if (url.searchParams.get('status') !== 'publish') return send(res, 400, { error: 'missing status filter' });
          return send(
            res,
            200,
            [{ id: 1, name: 'Woo Item', type: 'simple', sku: 'SHARED-1', manage_stock: true, stock_quantity: 5, backorders: 'no' }],
            { 'X-WP-TotalPages': '1' },
          );
        }
        if (method === 'GET' && path === '/stores/hash123/v3/catalog/products') {
          if (headers['x-auth-token'] !== ENV.TEST_INV_BC_TOKEN) return send(res, 401, { error: 'bad auth' });
          return send(res, 200, {
            data: [{
              id: 1,
              name: 'BC Item',
              sku: 'SHARED-1',
              upc: '22',
              gtin: null,
              inventory_level: 5,
              inventory_tracking: 'product',
              variants: [],
            }],
            meta: { pagination: { total_pages: 1 } },
          });
        }
        if (method === 'POST' && path === '/identity/v1/oauth2/token') {
          const expected = `Basic ${Buffer.from(`${ENV.TEST_INV_EBAY_CID}:${ENV.TEST_INV_EBAY_SECRET}`).toString('base64')}`;
          const form = new URLSearchParams(body);
          if (headers.authorization !== expected || form.get('refresh_token') !== ENV.TEST_INV_EBAY_REFRESH) {
            return send(res, 401, { error: 'bad token request' });
          }
          return send(res, 200, { access_token: 'ebay-access', expires_in: 3600 });
        }
        if (method === 'GET' && path === '/sell/inventory/v1/inventory_item') {
          if (headers.authorization !== 'Bearer ebay-access') return send(res, 401, { error: 'bad bearer' });
          return send(res, 200, {
            total: 1,
            inventoryItems: [{
              sku: 'SHARED-1',
              product: { title: 'eBay Item', upc: ['33'] },
              availability: { shipToLocationAvailability: { quantity: 5 } },
            }],
          });
        }
        send(res, 404, { error: `${method} ${path}` });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  beforeEach(async () => {
    for (const [key, value] of Object.entries(ENV)) {
      savedEnv.set(key, process.env[key]);
      process.env[key] = value;
    }
    dir = await mkdtemp(join(tmpdir(), 'invdoc-http-'));
    configPath = join(dir, 'inventory-doctor.json');
    csvPath = join(dir, 'reference.csv');
    await writeFile(configPath, JSON.stringify({
      stores: [{
        name: 'shop',
        domain: 'shop.myshopify.com',
        clientId: 'env:TEST_INV_SHOP_CID',
        clientSecret: 'env:TEST_INV_SHOP_SECRET',
      }],
      woocommerce: [{
        name: 'woo',
        baseUrl: 'https://woo.example.com',
        consumerKey: 'env:TEST_INV_WOO_CK',
        consumerSecret: 'env:TEST_INV_WOO_CS',
      }],
      bigcommerce: [{ name: 'bc', storeHash: 'hash123', accessToken: 'env:TEST_INV_BC_TOKEN' }],
      ebay: [{
        name: 'ebay',
        clientId: 'env:TEST_INV_EBAY_CID',
        clientSecret: 'env:TEST_INV_EBAY_SECRET',
        refreshToken: 'env:TEST_INV_EBAY_REFRESH',
      }],
    }));
    await writeFile(csvPath, 'Handle,Title,SKU,Variant Inventory Qty\np,CSV Item,SHARED-1,9\n');

    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const requested = new URL(raw);
      const local = new URL(`${requested.pathname}${requested.search}`, `http://127.0.0.1:${port}`);
      return realFetch(local, init);
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    savedEnv.clear();
    if (dir !== '') await rm(dir, { recursive: true, force: true });
    dir = '';
  });

  const providers: Array<{
    name: string;
    input: SourceInput;
    basis: string;
    title: string;
    tracked: boolean | null;
    barcode: string | null;
  }> = [
    { name: 'shop', input: { kind: 'store', name: 'shop' }, basis: 'available', title: 'Shopify Item', tracked: true, barcode: 'BC-1' },
    { name: 'woo', input: { kind: 'woo', name: 'woo' }, basis: 'inventory', title: 'Woo Item', tracked: true, barcode: null },
    { name: 'bc', input: { kind: 'bigcommerce', name: 'bc' }, basis: 'inventory', title: 'BC Item', tracked: true, barcode: '22' },
    { name: 'ebay', input: { kind: 'ebay', name: 'ebay' }, basis: 'inventory', title: 'eBay Item', tracked: null, barcode: '33' },
  ];

  it.each(providers)('$name: config -> loadSource -> runDiff end to end', async ({ name, input, basis, title, tracked, barcode }) => {
    const loaded = await loadSource(input, { configPath });
    expect(loaded.name).toBe(name);
    expect(loaded.records).toHaveLength(1);
    expect(loaded.records[0]).toMatchObject({
      source: name,
      sku: 'SHARED-1',
      quantity: 5,
      quantityBasis: basis,
      title,
      tracked,
      barcode,
      cellIsBlank: null,
    });

    const { report, sources } = await runDiff([input, { kind: 'csv', path: csvPath }], { configPath });
    expect(sources.map((source) => source.name)).toEqual([name, 'reference']);
    expect(report.sources).toEqual([name, 'reference']);
    expect(report.recordCounts).toEqual({ [name]: 1, reference: 1 });
    expect(report.findings.some((finding) => finding.rule === 'oversell-risk')).toBe(true);
  });
});
