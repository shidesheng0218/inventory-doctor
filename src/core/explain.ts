import type { BundleDef, DiagnoseOptions, InventoryRecord } from './types.js';
import { normalizeSku } from './normalize.js';
import { isPrefixSuffixPair } from './rules/sku-mismatch.js';

// Targeted candidate selection for explain_sku. Running every rule over the
// whole catalog only to discard all findings for other SKUs is wasted work;
// this selector keeps the records that can participate in the target SKU's
// findings and leaves the diagnostic semantics unchanged.
//
// Required candidates:
//   - records whose canonical SKU matches the target;
//   - records that share a barcode with a target record (barcode-crosscheck);
//   - strict prefix/suffix variants of the target (sku-mismatch);
//   - when the target is a configured bundle, its recursive component SKUs
//     (bundle-availability).
// Snapshot metadata is preserved with SKU-less placeholder records so
// nightly-zero still sees snapshots where the target is absent.
export function selectExplainRecords(
  records: InventoryRecord[],
  sku: string,
  options: DiagnoseOptions,
): InventoryRecord[] {
  const targetCanonical = normalizeSku(sku).canonical;
  const canonicalOf = (record: InventoryRecord): string | null =>
    record.sku === null ? null : normalizeSku(record.sku).canonical;

  const selectedCanonicals = new Set<string>([targetCanonical]);
  const targetBarcodes = new Set<string>();

  for (const record of records) {
    if (canonicalOf(record) !== targetCanonical) continue;
    if (record.barcode === null) continue;
    const barcode = record.barcode.trim();
    if (barcode !== '') targetBarcodes.add(barcode);
  }

  if (targetCanonical !== '') {
    for (const record of records) {
      const canonical = canonicalOf(record);
      if (canonical === null || canonical === '' || canonical === targetCanonical) continue;
      const [shorter, longer] = targetCanonical.length <= canonical.length
        ? [targetCanonical, canonical]
        : [canonical, targetCanonical];
      if (isPrefixSuffixPair(shorter, longer)) selectedCanonicals.add(canonical);
    }
  }

  const bundles = options.bundles ?? [];
  const bundleByCanonical = new Map<string, BundleDef>();
  for (const def of bundles) bundleByCanonical.set(normalizeSku(def.sku).canonical, def);
  const rootBundle = bundleByCanonical.get(targetCanonical);
  if (rootBundle !== undefined) {
    const visit = (def: BundleDef, seen: Set<string>): void => {
      for (const component of def.components) {
        const canonical = normalizeSku(component.sku).canonical;
        if (canonical === '') continue;
        selectedCanonicals.add(canonical);
        if (seen.has(canonical)) continue;
        const nested = bundleByCanonical.get(canonical);
        if (nested !== undefined) visit(nested, new Set([...seen, canonical]));
      }
    };
    visit(rootBundle, new Set([targetCanonical]));
  }

  const candidates: InventoryRecord[] = [];
  for (const record of records) {
    const canonical = canonicalOf(record);
    if (canonical !== null && selectedCanonicals.has(canonical)) {
      candidates.push(record);
      continue;
    }
    if (record.barcode !== null) {
      const barcode = record.barcode.trim();
      if (barcode !== '' && targetBarcodes.has(barcode)) candidates.push(record);
    }
  }

  // A snapshot where the target is absent contributes no candidate record, but
  // nightly-zero needs that snapshot key to recognize disappearance and to know
  // which snapshot is latest. A SKU-less placeholder carries only the snapshot
  // metadata, so every other rule skips it.
  const snapshotKeys = new Set<string>();
  for (const record of candidates) {
    const key = record.meta['snapshotId'] ?? record.meta['snapshotAt'];
    if (key !== undefined) snapshotKeys.add(key);
  }
  for (const record of records) {
    const key = record.meta['snapshotId'] ?? record.meta['snapshotAt'];
    if (key === undefined || snapshotKeys.has(key)) continue;
    snapshotKeys.add(key);
    const meta: Record<string, string> = {};
    for (const field of ['snapshotAt', 'snapshotId', 'snapshotSequence'] as const) {
      const value = record.meta[field];
      if (value !== undefined) meta[field] = value;
    }
    candidates.push({
      source: record.source,
      sku: null,
      barcode: null,
      title: null,
      location: null,
      quantity: null,
      quantityBasis: 'unknown',
      quantityRaw: '',
      cellIsBlank: null,
      tracked: null,
      meta,
    });
  }

  return candidates;
}
