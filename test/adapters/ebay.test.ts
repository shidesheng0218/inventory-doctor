import { describe, expect, it, vi } from 'vitest';
import { EbayClient, EBAY_READ_SCOPE } from '../../src/adapters/ebay/client.js';
import { fetchEbayInventory } from '../../src/adapters/ebay/fetch-inventory.js';
import { parseSourceArg } from '../../src/run.js';

// Response shapes are hand-written from eBay's Sell Inventory API documentation,
// not captured from a live seller account.

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const token = (expiresIn = 7200) => json({ access_token: 'access-1', expires_in: expiresIn, token_type: 'User Access Token' });

function makeClient(fetchFn: typeof fetch, extra: { sandbox?: boolean; now?: () => number; sleeps?: number[] } = {}): EbayClient {
  return new EbayClient({
    clientId: 'cid',
    clientSecret: 'csec',
    refreshToken: 'rtok',
    fetchFn,
    now: extra.now ?? (() => 0),
    sleep: (ms) => {
      extra.sleeps?.push(ms);
      return Promise.resolve();
    },
    ...(extra.sandbox === undefined ? {} : { sandbox: extra.sandbox }),
  });
}

describe('EbayClient token handling', () => {
  it('exchanges the refresh token with Basic auth and the read-only scope', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ total: 0, inventoryItems: [] }));
    await makeClient(fetchFn).getAllInventoryItems();
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.ebay.com/identity/v1/oauth2/token');
    expect((init.headers as Record<string, string>)['Authorization']).toBe(`Basic ${Buffer.from('cid:csec').toString('base64')}`);
    const body = new URLSearchParams(init.body as string);
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('rtok');
    expect(body.get('scope')).toBe(EBAY_READ_SCOPE);
    expect(EBAY_READ_SCOPE).toMatch(/readonly$/);
  });

  it('uses the sandbox host when sandbox is set', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ total: 0 }));
    await makeClient(fetchFn, { sandbox: true }).getAllInventoryItems();
    expect(fetchFn.mock.calls[0]?.[0]).toContain('api.sandbox.ebay.com');
    expect(fetchFn.mock.calls[1]?.[0]).toContain('https://api.sandbox.ebay.com/sell/inventory/v1/inventory_item');
  });

  it('caches the token and refreshes it 60s before expiry', async () => {
    let clock = 0;
    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async (input) =>
      String(input).includes('oauth2/token') ? token(3600) : json({ total: 0, inventoryItems: [] }));
    const client = makeClient(fetchFn, { now: () => clock });
    await client.getToken();
    clock = 3_000_000; // 50 min in: still valid
    await client.getToken();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    clock = 3_550_000; // inside the 60s margin: refresh
    await client.getToken();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does not leak the response body when the token exchange fails', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"error":"invalid_grant","refresh_token":"rtok"}', { status: 400 }));
    const err = await makeClient(fetchFn).getToken().then(
      () => new Error('expected token exchange to fail'),
      (e: unknown) => e as Error,
    );
    expect(err.message).toMatch(/HTTP 400/);
    expect(err.message).not.toContain('rtok');
  });
});

describe('EbayClient pagination', () => {
  it('follows limit/offset to total and sends the bearer token', async () => {
    const items = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ sku: `S${from + i}` }));
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ total: 150, inventoryItems: items(100, 0) }))
      .mockResolvedValueOnce(json({ total: 150, inventoryItems: items(50, 100) }));
    const all = await makeClient(fetchFn).getAllInventoryItems<{ sku: string }>();
    expect(all).toHaveLength(150);
    const [url1, init1] = fetchFn.mock.calls[1] as [string, RequestInit];
    expect(url1).toContain('limit=100&offset=0');
    expect((init1.headers as Record<string, string>)['Authorization']).toBe('Bearer access-1');
    expect(fetchFn.mock.calls[2]?.[0]).toContain('offset=100');
  });

  it('treats a 404 as "no inventory items"', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(new Response('{}', { status: 404 }));
    expect(await makeClient(fetchFn).getAllInventoryItems()).toEqual([]);
  });

  it('fails loudly on an unexpected empty continuation page', async () => {
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ total: 150, inventoryItems: Array.from({ length: 100 }, (_, i) => ({ sku: `S${i}` })) }))
      .mockResolvedValueOnce(json({ total: 150, inventoryItems: [] }));
    await expect(makeClient(fetchFn).getAllInventoryItems()).rejects.toThrow(/empty page at offset 100/);
  });

  it('backs off and retries on 429', async () => {
    const sleeps: number[] = [];
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(json({ total: 1, inventoryItems: [{ sku: 'A' }] }));
    expect(await makeClient(fetchFn, { sleeps }).getAllInventoryItems()).toHaveLength(1);
    expect(sleeps).toEqual([1000]);
  });
});

describe('fetchEbayInventory', () => {
  it('maps quantity, barcode and title; keeps unknown quantity null', async () => {
    const items = [
      { sku: 'A', product: { title: 'Alpha', upc: ['012345'] }, availability: { shipToLocationAvailability: { quantity: 7 } } },
      { sku: 'B', product: { title: 'Beta', ean: ['4006381333931'] }, availability: { shipToLocationAvailability: { quantity: 0 } } },
      { sku: 'C', availability: { pickupAtLocationAvailability: [{ quantity: 2 }, { quantity: 3 }] } },
      { sku: 'D', product: { title: 'No availability' } },
    ];
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ total: 4, inventoryItems: items }));
    const records = await fetchEbayInventory(makeClient(fetchFn), 'my-ebay');

    expect(records.find((r) => r.sku === 'A')).toMatchObject({ quantity: 7, barcode: '012345', title: 'Alpha', quantityBasis: 'inventory', cellIsBlank: null, location: null });
    expect(records.find((r) => r.sku === 'B')).toMatchObject({ quantity: 0, barcode: '4006381333931' });
    expect(records.find((r) => r.sku === 'C')?.quantity).toBe(5); // pickup-only: summed
    expect(records.find((r) => r.sku === 'D')).toMatchObject({ quantity: null, quantityBasis: 'unknown' });
  });
});

describe('ebay: source argument', () => {
  it('parses ebay:<name> and rejects an empty name', () => {
    expect(parseSourceArg('ebay:main')).toEqual({ kind: 'ebay', name: 'main' });
    expect(() => parseSourceArg('ebay:')).toThrow(/missing the account name/);
  });
});
