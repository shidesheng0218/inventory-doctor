// BigCommerce REST API (V3 Catalog) client. Auth is an API account access token
// in the X-Auth-Token header; collections paginate with ?limit=&page= and report
// meta.pagination.total_pages. The host is fixed (api.bigcommerce.com), so the
// store hash is the only caller-supplied part of the URL and is validated.

export const BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_RETRIES = 5;
const PAGE_LIMIT = 250;
const REQUEST_TIMEOUT_MS = 30_000;

export interface BigCommerceClientOptions {
  storeHash: string;
  accessToken: string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  timeoutMs?: number; // per-request timeout; a hung store must not hang the run
}

interface PageBody<T> {
  data?: T[];
  meta?: { pagination?: { total_pages?: number } };
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class BigCommerceClient {
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly base: string;

  constructor(private readonly options: BigCommerceClientOptions) {
    if (!/^[a-z0-9]+$/i.test(options.storeHash)) {
      throw new Error(`BigCommerce storeHash must be alphanumeric (got ${JSON.stringify(options.storeHash)}).`);
    }
    this.base = `https://api.bigcommerce.com/stores/${options.storeHash}/v3`;
    this.fetchFn = options.fetchFn ?? fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async getPage<T>(path: string, page: number): Promise<{ data: T[]; totalPages: number }> {
    const sep = path.includes('?') ? '&' : '?';
    const url = `${this.base}${path}${sep}limit=${PAGE_LIMIT}&page=${page}`;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          headers: { 'X-Auth-Token': this.options.accessToken, Accept: 'application/json' },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        lastError =
          err instanceof Error && err.name === 'TimeoutError'
            ? new Error(`BigCommerce API request timed out after ${this.timeoutMs}ms`)
            : new Error(`BigCommerce API request failed: ${err instanceof Error ? err.message : String(err)}`);
        await this.sleep(BACKOFF_MS);
        continue;
      }
      if (res.status === 429) {
        // BigCommerce says how long until the rate window resets.
        const reset = Number(res.headers.get('X-Rate-Limit-Time-Reset-Ms'));
        lastError = new Error('Rate limited (HTTP 429) by BigCommerce');
        await this.sleep(Number.isFinite(reset) && reset > 0 ? Math.min(reset, MAX_BACKOFF_MS) : BACKOFF_MS);
        continue;
      }
      if (res.status === 204) return { data: [], totalPages: 0 };
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`BigCommerce API HTTP ${res.status}: ${text}`);
      }
      const body = (await res.json()) as PageBody<T>;
      if (!Array.isArray(body.data)) {
        throw new Error(`BigCommerce pagination for ${path} page ${page}: expected a "data" array`);
      }
      const totalPages = body.meta?.pagination?.total_pages;
      if (typeof totalPages !== 'number' || !Number.isSafeInteger(totalPages) || totalPages < 0) {
        throw new Error(`BigCommerce pagination for ${path} page ${page}: missing or invalid meta.pagination.total_pages`);
      }
      return { data: body.data, totalPages };
    }

    throw lastError ?? new Error(`BigCommerce API request failed after ${this.maxRetries} retries.`);
  }

  async getAll<T>(path: string): Promise<T[]> {
    const first = await this.getPage<T>(path, 1);
    const out = [...first.data];
    for (let page = 2; page <= first.totalPages; page++) {
      const next = await this.getPage<T>(path, page);
      if (next.totalPages !== first.totalPages) {
        throw new Error(`BigCommerce pagination for ${path} page ${page}: total pages changed from ${first.totalPages} to ${next.totalPages}; retry with a stable catalog`);
      }
      out.push(...next.data);
    }
    return out;
  }
}
