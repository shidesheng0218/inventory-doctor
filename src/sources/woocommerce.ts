import { findWooStore, loadConfig, resolveSecret } from '../config.js';
import { WooClient } from '../adapters/woocommerce/client.js';
import { fetchWooInventory } from '../adapters/woocommerce/fetch-inventory.js';
import type { LoadOptions, LoadedSource, SourceInput } from './types.js';

export async function loadWooSource(
  input: Extract<SourceInput, { kind: 'woo' }>,
  options: LoadOptions,
): Promise<LoadedSource> {
  const config = await loadConfig(options.configPath);
  const store = findWooStore(config, input.name);
  const client = new WooClient({
    baseUrl: store.baseUrl,
    consumerKey: resolveSecret(store.consumerKey),
    consumerSecret: resolveSecret(store.consumerSecret),
  });
  const records = await fetchWooInventory(client, store.name);
  return { name: store.name, records, detail: `WooCommerce REST API (${store.baseUrl})` };
}
