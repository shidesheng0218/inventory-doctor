import { findStore, loadConfig, resolveSecret } from '../config.js';
import { tokenProviderFor } from '../adapters/shopify-api/token-provider.js';
import { ShopifyClient } from '../adapters/shopify-api/client.js';
import { fetchInventory } from '../adapters/shopify-api/fetch-inventory.js';
import type { LoadOptions, LoadedSource, SourceInput } from './types.js';

export async function loadStoreSource(
  input: Extract<SourceInput, { kind: 'store' }>,
  options: LoadOptions,
): Promise<LoadedSource> {
  const config = await loadConfig(options.configPath);
  const store = findStore(config, input.name);
  const provider = tokenProviderFor({
    domain: store.domain,
    accessToken: store.accessToken ? resolveSecret(store.accessToken) : undefined,
    clientId: store.clientId ? resolveSecret(store.clientId) : undefined,
    clientSecret: store.clientSecret ? resolveSecret(store.clientSecret) : undefined,
    oauth: store.oauth,
  });
  const client = new ShopifyClient({ domain: store.domain, tokenProvider: provider });
  const records = await fetchInventory(client, store.name);
  return { name: store.name, records, detail: `Shopify Admin API (${store.domain})` };
}
