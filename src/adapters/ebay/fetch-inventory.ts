import type { InventoryRecord } from '../../core/types.js';
import type { EbayClient } from './client.js';

// eBay inventory item → InventoryRecord.
//   quantity = availability.shipToLocationAvailability.quantity; when the item is
//   offered only for pickup, the pickup quantities are summed instead.
// Limitation: per-merchant-location pickup quantities are NOT split out, so
// location is always null. The quantity is a platform-managed count whose
// "available" semantics are unconfirmed, so quantityBasis is "inventory".

interface EbayInventoryItem {
  sku?: string;
  product?: { title?: string; upc?: string[]; ean?: string[]; isbn?: string[] };
  availability?: {
    shipToLocationAvailability?: { quantity?: number };
    pickupAtLocationAvailability?: Array<{ quantity?: number }>;
  };
}

function firstNonEmpty(values: string[] | undefined): string | null {
  return values?.find((v) => typeof v === 'string' && v.trim() !== '') ?? null;
}

function quantityOf(item: EbayInventoryItem): number | null {
  const shipTo = item.availability?.shipToLocationAvailability?.quantity;
  if (typeof shipTo === 'number' && Number.isFinite(shipTo)) return Math.trunc(shipTo);
  const pickup = (item.availability?.pickupAtLocationAvailability ?? [])
    .map((p) => p.quantity)
    .filter((q): q is number => typeof q === 'number' && Number.isFinite(q));
  return pickup.length === 0 ? null : Math.trunc(pickup.reduce((a, b) => a + b, 0));
}

export async function fetchEbayInventory(client: EbayClient, source: string): Promise<InventoryRecord[]> {
  const items = await client.getAllInventoryItems<EbayInventoryItem>();
  const records: InventoryRecord[] = [];
  for (const item of items) {
    const sku = typeof item.sku === 'string' && item.sku.trim() !== '' ? item.sku : null;
    const quantity = quantityOf(item);
    records.push({
      source,
      sku,
      barcode: firstNonEmpty(item.product?.upc) ?? firstNonEmpty(item.product?.ean) ?? firstNonEmpty(item.product?.isbn),
      title: item.product?.title?.trim() ? item.product.title : null,
      location: null,
      quantity,
      quantityBasis: quantity === null ? 'unknown' : 'inventory',
      quantityRaw: quantity === null ? '' : String(quantity),
      // Live API read: no "blank cell" concept, so blank-vs-zero must not fire.
      cellIsBlank: null,
      tracked: null,
      meta: {},
    });
  }
  return records;
}
