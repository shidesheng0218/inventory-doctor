import { SOURCE_MANIFEST } from './manifest.js';
import type { LoadOptions, LoadedSource, SourceInput, SourceKind, SourceLoader } from './types.js';
import { loadCsvSource } from './csv.js';
import { loadSnapshotSource } from './snapshot.js';
import { loadStoreSource } from './shopify.js';
import { loadWooSource } from './woocommerce.js';
import { loadBigCommerceSource } from './bigcommerce.js';
import { loadEbaySource } from './ebay.js';

const LOADERS: { [K in SourceKind]: SourceLoader<K> } = {
  csv: loadCsvSource,
  store: loadStoreSource,
  woo: loadWooSource,
  bigcommerce: loadBigCommerceSource,
  ebay: loadEbaySource,
  snapshot: loadSnapshotSource,
};

// Parse a source argument against the manifest. Unknown values remain CSV
// paths so Windows drive letters and unrecognized filenames keep working.
export function parseSourceArg(value: string): SourceInput {
  for (const source of SOURCE_MANIFEST.sources) {
    if (source.prefix === null || !value.startsWith(source.prefix)) continue;
    const rest = value.slice(source.prefix.length).trim();
    if (rest === '') {
      throw new Error(source.emptyError ?? `source "${source.prefix}" is missing a value`);
    }
    switch (source.kind) {
      case 'csv':
        return { kind: 'csv', path: rest };
      case 'store':
        return { kind: 'store', name: rest };
      case 'woo':
        return { kind: 'woo', name: rest };
      case 'bigcommerce':
        return { kind: 'bigcommerce', name: rest };
      case 'ebay':
        return { kind: 'ebay', name: rest };
      case 'snapshot':
        return { kind: 'snapshot', ref: rest };
    }
  }
  return { kind: 'csv', path: value };
}

export async function loadSourceUnchecked(input: SourceInput, options: LoadOptions): Promise<LoadedSource> {
  const loader = LOADERS[input.kind] as (input: SourceInput, options: LoadOptions) => Promise<LoadedSource>;
  return loader(input, options);
}
