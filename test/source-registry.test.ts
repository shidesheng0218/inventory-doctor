import { describe, expect, it } from 'vitest';
import { SOURCE_INPUT_FIELDS, SOURCE_KINDS } from '../src/sources/types.js';
import { parseSourceArg } from '../src/sources/registry.js';
import { describeSources, describeSourceArguments, loadSourceManifest, sourceFlags, SOURCE_MANIFEST, type SourceManifestEntry } from '../src/sources/manifest.js';
import type { SourceKind } from '../src/sources/types.js';

const entry = (kind: SourceKind, prefix: string | null): SourceManifestEntry => ({
  kind, prefix, flag: null, optionKey: null, argument: 'name', inputField: SOURCE_INPUT_FIELDS[kind],
  summary: kind, mcpDescription: kind, multiple: true, emptyError: prefix === null ? null : 'missing value',
});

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

describe('source registry parsing', () => {
  it.each([
    ['store:shop-a', { kind: 'store', name: 'shop-a' }],
    ['woo:shop-b', { kind: 'woo', name: 'shop-b' }],
    ['bc:shop-c', { kind: 'bigcommerce', name: 'shop-c' }],
    ['ebay:main', { kind: 'ebay', name: 'main' }],
    ['snapshot:shop@2026-09-01T08-00-00', { kind: 'snapshot', ref: 'shop@2026-09-01T08-00-00' }],
  ])('parses %s', (value, expected) => {
    expect(parseSourceArg(value)).toEqual(expected);
  });

  it('keeps unknown prefixed values as CSV paths and preserves empty-prefix errors', () => {
    expect(parseSourceArg('data/a.csv')).toEqual({ kind: 'csv', path: 'data/a.csv' });
    expect(parseSourceArg('C:\\exports\\a.csv')).toEqual({ kind: 'csv', path: 'C:\\exports\\a.csv' });
    expect(() => parseSourceArg('store:')).toThrow(/store:<name>/);
    expect(() => parseSourceArg('ebay:')).toThrow(/missing the account name/);
  });

  it('rejects duplicate prefixes at manifest load', () => {
    expect(() => loadSourceManifest({
      version: 1,
      sources: [entry('store', 'store:'), entry('woo', 'store:')],
    })).toThrow(/Duplicate source registry prefix/);
  });

  it('requires every declared kind to be present in the manifest', () => {
    expect(() => loadSourceManifest({ version: 1, sources: [entry('csv', null)] })).toThrow(/Missing source registry kind/);
  });

  it('rejects an unknown kind and an invalid prefix', () => {
    expect(() => loadSourceManifest({ version: 1, sources: [{ ...entry('csv', null), kind: 'demo' }] })).toThrow(/Invalid source registry kind/);
    expect(() => loadSourceManifest({ version: 1, sources: [entry('store', 'store')] })).toThrow(/Invalid source registry prefix/);
  });

  it('requires an empty-prefix error for prefixed sources', () => {
    expect(() => loadSourceManifest({ version: 1, sources: [{ ...entry('store', 'store:'), emptyError: null }] })).toThrow(/empty-prefix error/);
  });

  it('rejects mismatched flag/optionKey pairs and input fields', () => {
    expect(() => loadSourceManifest({ version: 1, sources: [{ ...entry('csv', null), flag: '--x', optionKey: null }] })).toThrow(/both be null or both be set/);
    expect(() => loadSourceManifest({ version: 1, sources: [{ ...entry('store', 'store:'), inputField: 'path' }] })).toThrow(/Invalid source registry inputField/);
  });
});
