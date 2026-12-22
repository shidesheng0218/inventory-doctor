import { findBigCommerceStore, loadConfig, resolveSecret } from '../config.js';
import { BigCommerceClient } from '../adapters/bigcommerce/client.js';
import { fetchBigCommerceInventory } from '../adapters/bigcommerce/fetch-inventory.js';
import type { LoadOptions, LoadedSource, SourceInput } from './types.js';

export async function loadBigCommerceSource(
  input: Extract<SourceInput, { kind: 'bigcommerce' }>,
  options: LoadOptions,
): Promise<LoadedSource> {
  const config = await loadConfig(options.configPath);
  const store = findBigCommerceStore(config, input.name);
  const client = new BigCommerceClient({
    storeHash: store.storeHash,
    accessToken: resolveSecret(store.accessToken),
  });
  const records = await fetchBigCommerceInventory(client, store.name);
  return { name: store.name, records, detail: `BigCommerce V3 API (store ${store.storeHash})` };
}
