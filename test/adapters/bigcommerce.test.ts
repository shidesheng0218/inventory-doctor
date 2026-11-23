import { describe, expect, it, vi } from 'vitest';
import { BigCommerceClient } from '../../src/adapters/bigcommerce/client.js';
import { fetchBigCommerceInventory } from '../../src/adapters/bigcommerce/fetch-inventory.js';
import { parseSourceArg } from '../../src/run.js';

// Response shapes are hand-written from BigCommerce's V3 Catalog documentation,
// not captured from a live store.

function page(data: unknown[], totalPages = 1, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ data, meta: { pagination: { total_pages: totalPages } } }), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeClient(fetchFn: typeof fetch, sleeps: number[] = []): BigCommerceClient {
  return new BigCommerceClient({
    storeHash: 'abc123',
    accessToken: 'tok',
    fetchFn,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  });
}

describe('BigCommerceClient', () => {
  it('rejects a store hash that could alter the URL', () => {
    expect(() => new BigCommerceClient({ storeHash: 'abc/../x', accessToken: 't' })).toThrow(/alphanumeric/);
  });

  it('sends X-Auth-Token and paginates via meta.pagination.total_pages', async () => {
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(page([{ id: 1 }], 2))
      .mockResolvedValueOnce(page([{ id: 2 }], 2));
    const all = await makeClient(fetchFn).getAll<{ id: number }>('/catalog/products?include=variants');
    expect(all.map((p) => p.id)).toEqual([1, 2]);
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.bigcommerce.com/stores/abc123/v3/catalog/products?include=variants&limit=250&page=1');
    expect((init.headers as Record<string, string>)['X-Auth-Token']).toBe('tok');
    expect(fetchFn.mock.calls[1]?.[0]).toContain('page=2');
  });

  it('waits for X-Rate-Limit-Time-Reset-Ms on 429 and retries', async () => {
    const sleeps: number[] = [];
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'X-Rate-Limit-Time-Reset-Ms': '2500' } }))
      .mockResolvedValueOnce(page([{ id: 1 }]));
    const all = await makeClient(fetchFn, sleeps).getAll('/catalog/products');
    expect(all).toHaveLength(1);
    expect(sleeps).toEqual([2500]);
  });

  it('retries transient network failures', async () => {
    const sleeps: number[] = [];
    const fetchFn = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(page([{ id: 1 }]));
    await makeClient(fetchFn, sleeps).getAll('/catalog/products');
    expect(sleeps).toHaveLength(1);
  });

  it('throws on an HTTP error and on a missing pagination block', async () => {
    await expect(makeClient(vi.fn<typeof fetch>().mockResolvedValue(new Response('nope', { status: 401 }))).getAll('/x'))
      .rejects.toThrow(/HTTP 401/);
    const noMeta = new Response(JSON.stringify({ data: [] }), { status: 200 });
    await expect(makeClient(vi.fn<typeof fetch>().mockResolvedValue(noMeta)).getAll('/x')).rejects.toThrow(/total_pages/);
  });

  it('treats 204 as an empty catalog', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    expect(await makeClient(fetchFn).getAll('/catalog/products')).toEqual([]);
  });
});

describe('fetchBigCommerceInventory', () => {
  it('maps tracking modes: product-level, variant-level and untracked', async () => {
    const products = [
      { id: 1, name: 'Mug', sku: 'MUG', upc: null, gtin: '0123', inventory_level: 9, inventory_tracking: 'product',
        variants: [{ sku: 'MUG-A', inventory_level: null }, { sku: 'MUG-B', inventory_level: null }] },
      { id: 2, name: 'Shirt', sku: 'SHIRT', upc: null, gtin: null, inventory_level: 0, inventory_tracking: 'variant',
        variants: [
          { sku: 'SHIRT-S', upc: '999', inventory_level: 4, option_values: [{ label: 'Small' }] },
          { sku: 'SHIRT-M', inventory_level: 0, option_values: [{ label: 'Medium' }] },
        ] },
      { id: 3, name: 'Poster', sku: 'POSTER', upc: null, gtin: null, inventory_level: 0, inventory_tracking: 'none',
        variants: [{ sku: 'POSTER', inventory_level: 0 }] },
    ];
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(page(products));
    const records = await fetchBigCommerceInventory(makeClient(fetchFn), 'bc-shop');

    // product tracking → one record at product level, variants ignored
    const mug = records.filter((r) => r.title === 'Mug');
    expect(mug).toHaveLength(1);
    expect(mug[0]).toMatchObject({ sku: 'MUG', quantity: 9, barcode: '0123', tracked: true, quantityBasis: 'inventory', cellIsBlank: null });

    // variant tracking → per-variant quantity, an explicit 0 stays 0
    expect(records.find((r) => r.sku === 'SHIRT-S')).toMatchObject({ quantity: 4, barcode: '999', title: 'Shirt — Small' });
    expect(records.find((r) => r.sku === 'SHIRT-M')?.quantity).toBe(0);

    // tracking none → unknown quantity, tracked=false, never a fabricated 0
    expect(records.find((r) => r.sku === 'POSTER')).toMatchObject({ quantity: null, tracked: false, quantityBasis: 'unknown' });
  });
});

describe('bc: source argument', () => {
  it('parses bc:<name> and rejects an empty name', () => {
    expect(parseSourceArg('bc:shop')).toEqual({ kind: 'bigcommerce', name: 'shop' });
    expect(() => parseSourceArg('bc:')).toThrow(/missing the store name/);
  });
});
