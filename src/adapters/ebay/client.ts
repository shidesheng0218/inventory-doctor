// eBay Sell Inventory API client (read-only). Auth is the OAuth2 refresh-token
// grant: the user authorizes the app once elsewhere and supplies the long-lived
// refresh token; this client exchanges it for short-lived access tokens, caches
// them, and refreshes 60s early. Only the sell.inventory.readonly scope is
// requested. Hosts are fixed (production or sandbox), so no caller-supplied URL
// is ever fetched.

export const BACKOFF_MS = 1_000;
const MAX_RETRIES = 5;
const PAGE_LIMIT = 100;
const REQUEST_TIMEOUT_MS = 30_000;
const TOKEN_REFRESH_MARGIN_MS = 60_000;
export const EBAY_READ_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.inventory.readonly';

export interface EbayClientOptions {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  sandbox?: boolean;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxRetries?: number;
  timeoutMs?: number;
}

interface InventoryPage<T> {
  total?: number;
  inventoryItems?: T[];
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class EbayClient {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly apiBase: string;
  private cached: { token: string; expiresAt: number } | null = null;

  constructor(private readonly options: EbayClientOptions) {
    this.apiBase = options.sandbox === true ? 'https://api.sandbox.ebay.com' : 'https://api.ebay.com';
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async getToken(): Promise<string> {
    if (this.cached !== null && this.now() < this.cached.expiresAt - TOKEN_REFRESH_MARGIN_MS) {
      return this.cached.token;
    }
    const basic = Buffer.from(`${this.options.clientId}:${this.options.clientSecret}`).toString('base64');
    const res = await this.fetchFn(`${this.apiBase}/identity/v1/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: this.options.refreshToken,
        scope: EBAY_READ_SCOPE,
      }).toString(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      // Never echo the response body verbatim into logs that may carry the refresh token.
      throw new Error(`eBay token exchange failed with HTTP ${res.status}`);
    }
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (typeof body.access_token !== 'string' || body.access_token === '' || typeof body.expires_in !== 'number') {
      throw new Error('eBay token exchange returned no access_token/expires_in');
    }
    this.cached = { token: body.access_token, expiresAt: this.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  private async getJson<T>(path: string): Promise<T> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const token = await this.getToken();
      let res: Response;
      try {
        res = await this.fetchFn(`${this.apiBase}${path}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        lastError =
          err instanceof Error && err.name === 'TimeoutError'
            ? new Error(`eBay API request timed out after ${this.timeoutMs}ms`)
            : new Error(`eBay API request failed: ${err instanceof Error ? err.message : String(err)}`);
        await this.sleep(BACKOFF_MS);
        continue;
      }
      if (res.status === 429 || res.status === 503) {
        lastError = new Error(`eBay API busy (HTTP ${res.status})`);
        await this.sleep(BACKOFF_MS * (attempt + 1));
        continue;
      }
      if (res.status === 404) return {} as T; // eBay answers 404 when a seller has no inventory items
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`eBay API HTTP ${res.status}: ${text}`);
      }
      return (await res.json()) as T;
    }
    throw lastError ?? new Error(`eBay API request failed after ${this.maxRetries} retries.`);
  }

  // Every inventory item, following limit/offset pagination to `total`.
  async getAllInventoryItems<T>(): Promise<T[]> {
    const out: T[] = [];
    let total = Infinity;
    for (let offset = 0; offset < total; offset += PAGE_LIMIT) {
      const page = await this.getJson<InventoryPage<T>>(`/sell/inventory/v1/inventory_item?limit=${PAGE_LIMIT}&offset=${offset}`);
      const items = page.inventoryItems ?? [];
      if (offset === 0) {
        total = typeof page.total === 'number' && Number.isSafeInteger(page.total) && page.total >= 0 ? page.total : items.length;
      }
      if (items.length === 0 && offset < total) {
        throw new Error(`eBay pagination: empty page at offset ${offset} but total is ${total}; retry with a stable inventory`);
      }
      out.push(...items);
    }
    return out;
  }
}
