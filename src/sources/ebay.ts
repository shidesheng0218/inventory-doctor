import { findEbayStore, loadConfig, resolveSecret } from '../config.js';
import { EbayClient } from '../adapters/ebay/client.js';
import { fetchEbayInventory } from '../adapters/ebay/fetch-inventory.js';
import type { LoadOptions, LoadedSource, SourceInput } from './types.js';

export async function loadEbaySource(
  input: Extract<SourceInput, { kind: 'ebay' }>,
  options: LoadOptions,
): Promise<LoadedSource> {
  const config = await loadConfig(options.configPath);
  const account = findEbayStore(config, input.name);
  const client = new EbayClient({
    clientId: resolveSecret(account.clientId),
    clientSecret: resolveSecret(account.clientSecret),
    refreshToken: resolveSecret(account.refreshToken),
    ...(account.sandbox === undefined ? {} : { sandbox: account.sandbox }),
  });
  const records = await fetchEbayInventory(client, account.name);
  return { name: account.name, records, detail: `eBay Sell Inventory API${account.sandbox === true ? ' (sandbox)' : ''}` };
}
