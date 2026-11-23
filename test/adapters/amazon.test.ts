import { describe, expect, it } from 'vitest';
import { loadCsv } from '../../src/adapters/csv/index.js';
import { diagnose } from '../../src/core/diagnose.js';
import { rec } from '../helpers.js';

// Tab-delimited, as Amazon exports them. Header names follow Amazon's report layouts
// (Active Listings, FBA Manage Inventory); these are hand-written samples, not
// captured from a live seller account.
const ACTIVE_LISTINGS = [
  ['item-name', 'listing-id', 'seller-sku', 'price', 'quantity', 'asin1', 'fulfillment-channel'].join('\t'),
  ['Blue Mug', 'L1', 'MUG-BLU', '9.99', '12', 'B000000001', 'DEFAULT'].join('\t'),
  ['Red Mug', 'L2', 'MUG-RED', '9.99', '', 'B000000002', 'AMAZON_NA'].join('\t'),
  ['Green Mug', 'L3', 'MUG-GRN', '9.99', '', 'B000000003', 'DEFAULT'].join('\t'),
].join('\n');

const FBA_INVENTORY = [
  ['sku', 'fnsku', 'asin', 'product-name', 'mfn-fulfillable-quantity', 'afn-fulfillable-quantity', 'afn-total-quantity'].join('\t'),
  ['MUG-BLU', 'X001', 'B000000001', 'Blue Mug', '3', '40', '45'].join('\t'),
  ['MUG-RED', 'X002', 'B000000002', 'Red Mug', '0', '0', '2'].join('\t'),
].join('\n');

describe('Amazon report layouts', () => {
  it('reads an Active Listings report via seller-sku / quantity / asin1 / item-name', () => {
    const { records, detection } = loadCsv(ACTIVE_LISTINGS, 'amazon-listings');
    expect(detection.format).toBe('generic');
    const blue = records.find((r) => r.sku === 'MUG-BLU');
    expect(blue).toMatchObject({ quantity: 12, barcode: 'B000000001', title: 'Blue Mug', location: 'DEFAULT' });
  });

  it('reads an FBA inventory report using afn-fulfillable-quantity, not the mfn column', () => {
    const { records } = loadCsv(FBA_INVENTORY, 'amazon-fba');
    const blue = records.find((r) => r.sku === 'MUG-BLU');
    expect(blue).toMatchObject({ quantity: 40, barcode: 'B000000001', title: 'Blue Mug' });
    // The unmapped sibling columns stay available in meta instead of being dropped.
    expect(blue?.meta['mfn-fulfillable-quantity']).toBe('3');
    expect(records.find((r) => r.sku === 'MUG-RED')?.quantity).toBe(0);
  });

  it('keeps a blank FBA quantity unknown (null) without treating it as a forgotten cell', () => {
    const { records } = loadCsv(ACTIVE_LISTINGS, 'amazon-listings');
    const fba = records.find((r) => r.sku === 'MUG-RED');
    expect(fba).toMatchObject({ quantity: null, location: 'AMAZON_NA', cellIsBlank: false });
  });

  it('still treats a blank quantity on a merchant-fulfilled row as a blank cell', () => {
    const { records } = loadCsv(ACTIVE_LISTINGS, 'amazon-listings');
    const mfn = records.find((r) => r.sku === 'MUG-GRN');
    expect(mfn).toMatchObject({ quantity: null, location: 'DEFAULT', cellIsBlank: true });
  });

  it('does not raise blank-vs-zero for FBA rows, but still does for merchant-fulfilled rows', () => {
    const { records } = loadCsv(ACTIVE_LISTINGS, 'amazon-listings');
    const store = [
      rec({ source: 'store', sku: 'MUG-RED', quantity: 7 }),
      rec({ source: 'store', sku: 'MUG-GRN', quantity: 7 }),
    ];
    const blank = diagnose([...records, ...store]).findings.filter((f) => f.rule === 'blank-vs-zero');
    expect(blank.map((f) => f.sku)).toEqual(['MUG-GRN']);
  });
});
