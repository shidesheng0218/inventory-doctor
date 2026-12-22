import { describe, expect, it } from 'vitest';
import { SOURCE_KINDS } from '../src/sources/types.js';
import { describeSources, describeSourceArguments, sourceFlags, SOURCE_MANIFEST } from '../src/sources/manifest.js';

describe('source manifest', () => {
  it('declares the six supported kinds in CLI order', () => {
    expect(SOURCE_MANIFEST.sources.map((source) => [source.kind, source.prefix])).toEqual([
      ['csv', null],
      ['store', 'store:'],
      ['woo', 'woo:'],
      ['bigcommerce', 'bc:'],
      ['ebay', 'ebay:'],
      ['snapshot', 'snapshot:'],
    ]);
    expect(SOURCE_MANIFEST.sources.map((source) => source.kind)).toEqual(SOURCE_KINDS);
  });

  it('generates the MCP description from the manifest', () => {
    expect(describeSources()).toBe(
      'CSV file path, "store:<name>" for a configured Shopify store, "woo:<name>" for a configured WooCommerce store, "bc:<name>" for a configured BigCommerce store, "ebay:<name>" for a configured eBay account, or "snapshot:<name>[@<id>]" for a saved snapshot',
    );
  });

  it('generates the source argument help from the manifest', () => {
    expect(describeSourceArguments()).toContain('store:<name>');
    expect(describeSourceArguments()).toContain('bc:<name>');
    expect(describeSourceArguments()).toContain('ebay:<name>');
    expect(describeSourceArguments()).toContain('snapshot:<name>[@<id>]');
  });

  it('exposes only flagged sources with non-null option keys', () => {
    const flags = sourceFlags();
    expect(flags.map((source) => source.flag)).toEqual(['--csv', '--store', '--woo', '--bc', '--ebay']);
    expect(flags.every((source) => source.optionKey !== null)).toBe(true);
  });
});
