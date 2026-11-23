import type { InventoryRecord } from '../../core/types.js';
import type { BigCommerceClient } from './client.js';

// BigCommerce catalog product/variant → InventoryRecord.
//   inventory_tracking = "none"    → quantity null + tracked=false (untracked rule works unchanged)
//   inventory_tracking = "product" → ONE record for the product (its variants share one count)
//   inventory_tracking = "variant" → one record per variant
// Single-location only: this reads the catalog's inventory_level, not the
// multi-location Inventory API. The quantity is a platform-managed count whose
// "available" semantics are unconfirmed, so quantityBasis is "inventory".

interface BcVariant {
  sku: string;
  upc: string | null;
  gtin: string | null;
  inventory_level: number | null;
  option_values?: Array<{ label?: string }>;
}

interface BcProduct {
  id: number;
  name: string;
  sku: string;
  upc: string | null;
  gtin: string | null;
  inventory_level: number | null;
  inventory_tracking: 'none' | 'product' | 'variant';
  variants?: BcVariant[];
}

function clean(value: string | null | undefined): string | null {
  return value === null || value === undefined || value.trim() === '' ? null : value;
}

function toRecord(
  source: string,
  title: string,
  sku: string,
  barcode: string | null,
  level: number | null,
  tracking: BcProduct['inventory_tracking'],
): InventoryRecord {
  const tracked = tracking !== 'none';
  const quantity = tracked && typeof level === 'number' && Number.isFinite(level) ? Math.trunc(level) : null;
  return {
    source,
    sku: clean(sku),
    barcode,
    title: clean(title),
    location: null,
    quantity,
    quantityBasis: quantity === null ? 'unknown' : 'inventory',
    quantityRaw: quantity === null ? '' : String(quantity),
    // Live API read: no "blank cell" concept, so blank-vs-zero must not fire.
    cellIsBlank: null,
    tracked,
    meta: {},
  };
}

export async function fetchBigCommerceInventory(client: BigCommerceClient, source: string): Promise<InventoryRecord[]> {
  const products = await client.getAll<BcProduct>('/catalog/products?include=variants');
  const records: InventoryRecord[] = [];

  for (const product of products) {
    const variants = product.variants ?? [];
    if (product.inventory_tracking === 'product') {
      records.push(toRecord(source, product.name, product.sku, clean(product.gtin) ?? clean(product.upc), product.inventory_level, 'product'));
      continue;
    }
    if (variants.length === 0) {
      records.push(toRecord(source, product.name, product.sku, clean(product.gtin) ?? clean(product.upc), product.inventory_level, product.inventory_tracking));
      continue;
    }
    for (const v of variants) {
      const label = (v.option_values ?? []).map((o) => o.label ?? '').filter((l) => l !== '').join(' / ');
      const title = label === '' ? product.name : `${product.name} — ${label}`;
      records.push(toRecord(source, title, v.sku, clean(v.gtin) ?? clean(v.upc), v.inventory_level, product.inventory_tracking));
    }
  }
  return records;
}
