import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { explainSku, loadSource, resolveDiagnoseOptions, type SourceInput } from '../src/run.js';
import { diagnose } from '../src/core/diagnose.js';
import { normalizeSku } from '../src/core/normalize.js';
import { selectExplainRecords } from '../src/core/explain.js';
import { saveSnapshot } from '../src/snapshots.js';
import type { InventoryRecord } from '../src/core/types.js';

const A = 'fixtures/shopify-store-a.csv';
const B = 'fixtures/shopify-store-b.csv';
const inputs: SourceInput[] = [{ kind: 'csv', path: A }, { kind: 'csv', path: B }];

async function baselineFindings(sku: string, sources: SourceInput[], configPath?: string) {
  const loaded = await Promise.all(
    sources.map((source) => loadSource(source, configPath === undefined ? {} : { configPath })),
  );
  const records = loaded.flatMap((source) => source.records);
  const options = await resolveDiagnoseOptions(configPath === undefined ? {} : { configPath });
  const canonical = normalizeSku(sku).canonical;
  return diagnose(records, options).findings
    .filter((finding) => finding.sku !== null && normalizeSku(finding.sku).canonical === canonical)
    .map((finding) => ({
      rule: finding.rule,
      severity: finding.severity,
      message: finding.message,
      suggestion: finding.suggestion,
      evidence: finding.evidence ?? [],
      risk: finding.risk ?? '',
      assumptions: finding.assumptions ?? [],
      verification: finding.verification ?? [],
    }));
}

describe('targeted explain_sku golden comparison', () => {
  it.each([
    ['ABC-123', 'case-only mismatch'],
    ['GHI-789', 'prefix/suffix variant'],
    ['BC-A', 'barcode conflict'],
    ['OVER-1', 'oversell risk'],
    ['BLANK-1', 'blank vs zero'],
    ['ZERO-1', 'explicit zero'],
    ['ORPHAN-B', 'orphan only in the second source'],
    ['DRIFT-1', 'quantity drift'],
    ['NO-SUCH-SKU', 'absent SKU'],
  ])('matches full diagnosis for %s (%s)', async (sku) => {
    const explanation = await explainSku(sku, inputs);
    expect(explanation.findings).toEqual(await baselineFindings(sku, inputs));
  });

  it('keeps null distinct from zero and reports blank-vs-zero for the target', async () => {
    const blank = await explainSku('BLANK-1', inputs);
    expect(blank.findings.some((f) => f.rule === 'blank-vs-zero')).toBe(true);
    expect(blank.perSource.map((s) => s.records[0]?.quantity)).toEqual([null, 5]);

    const zero = await explainSku('ZERO-1', inputs);
    expect(zero.perSource.map((s) => s.records[0]?.quantity)).toEqual([0, 0]);
    expect(zero.findings.some((f) => f.rule === 'blank-vs-zero')).toBe(false);
  });

  it('includes only candidates relevant to the target, not the whole catalog', async () => {
    const loaded = await Promise.all(inputs.map((input) => loadSource(input)));
    const records = loaded.flatMap((source) => source.records);
    const options = await resolveDiagnoseOptions({});
    const candidates = selectExplainRecords(records, 'BC-A', options);
    const skus = new Set(candidates.map((record) => record.sku));
    expect(skus).toEqual(new Set(['BC-A', 'BC-B']));
    expect(candidates.length).toBeLessThan(records.length);
  });
});

describe('targeted explain_sku with config-driven cases', () => {
  let dir = '';
  afterEach(async () => {
    if (dir !== '') await rm(dir, { recursive: true, force: true });
    dir = '';
  });

  it('matches full diagnosis for nested bundles while dropping unrelated SKUs', async () => {
    dir = await mkdtemp(join(tmpdir(), 'invdoc-explain-bundle-'));
    const configPath = join(dir, 'inventory-doctor.json');
    const a = join(dir, 'a.csv');
    const b = join(dir, 'b.csv');
    await writeFile(configPath, JSON.stringify({
      stores: [],
      bundles: [
        { sku: 'KIT-1', components: [{ sku: 'PART-A', quantity: 2 }, { sku: 'KIT-INNER', quantity: 1 }] },
        { sku: 'KIT-INNER', components: [{ sku: 'PART-B', quantity: 1 }] },
      ],
    }));
    const header = 'SKU,Quantity,Location,Barcode,Title\n';
    await writeFile(a, header + 'KIT-1,5,Warehouse A,,Kit\nPART-A,4,Warehouse A,,Part A\nPART-B,3,Warehouse A,,Part B\nNOISE-1,100,Warehouse A,,Noise\n');
    await writeFile(b, header + 'KIT-1,5,Warehouse A,,Kit\nPART-A,4,Warehouse A,,Part A\nPART-B,1,Warehouse A,,Part B\nNOISE-1,1,Warehouse A,,Noise\n');
    const sources: SourceInput[] = [{ kind: 'csv', path: a }, { kind: 'csv', path: b }];

    const options = await resolveDiagnoseOptions({ configPath });
    const loaded = await Promise.all(sources.map((source) => loadSource(source, { configPath })));
    const candidates = selectExplainRecords(loaded.flatMap((source) => source.records), 'KIT-1', options);
    expect(new Set(candidates.map((record) => record.sku))).toEqual(new Set(['KIT-1', 'PART-A', 'PART-B']));

    const explanation = await explainSku('KIT-1', sources, { configPath });
    expect(explanation.findings.some((f) => f.rule === 'bundle-availability')).toBe(true);
    expect(explanation.findings).toEqual(await baselineFindings('KIT-1', sources, configPath));
  });

  it('matches full diagnosis for location-level findings', async () => {
    dir = await mkdtemp(join(tmpdir(), 'invdoc-explain-location-'));
    const a = join(dir, 'a.csv');
    const b = join(dir, 'b.csv');
    const header = 'SKU,Quantity,Location\n';
    await writeFile(a, header + 'LOC-1,5,Warehouse A\nLOC-1,2,Warehouse B\nNOISE-1,1,Warehouse A\n');
    await writeFile(b, header + 'LOC-1,5,Warehouse A\nNOISE-1,1,Warehouse A\n');
    const sources: SourceInput[] = [{ kind: 'csv', path: a }, { kind: 'csv', path: b }];

    const explanation = await explainSku('LOC-1', sources);
    expect(explanation.findings.some((f) => f.rule === 'location-orphan')).toBe(true);
    expect(explanation.findings).toEqual(await baselineFindings('LOC-1', sources));
  });

  it('preserves snapshot metadata when the target disappears in the latest snapshot', async () => {
    dir = await mkdtemp(join(tmpdir(), 'invdoc-explain-snapshot-'));
    const previous = process.env['INVENTORY_DOCTOR_SNAPSHOT_DIR'];
    process.env['INVENTORY_DOCTOR_SNAPSHOT_DIR'] = dir;
    try {
      const record = (sku: string, quantity: number): InventoryRecord => ({
        source: 'shop',
        sku,
        barcode: null,
        title: null,
        location: null,
        quantity,
        quantityBasis: 'available',
        quantityRaw: String(quantity),
        cellIsBlank: false,
        tracked: true,
        meta: {},
      });
      const ids: string[] = [];
      for (let day = 1; day <= 4; day += 1) {
        const records = day <= 3 ? [record('X-1', 12), record('NOISE-1', day)] : [record('NOISE-1', day)];
        const info = await saveSnapshot('shop', records, new Date(Date.UTC(2026, 10, day, 8, 0, 0)));
        ids.push(info.id);
      }
      const sources: SourceInput[] = ids.map((id) => ({ kind: 'snapshot', ref: `shop@${id}` }));
      const explanation = await explainSku('X-1', sources);
      expect(explanation.findings.some((f) => f.rule === 'nightly-zero')).toBe(true);
      expect(explanation.findings).toEqual(await baselineFindings('X-1', sources));
    } finally {
      if (previous === undefined) delete process.env['INVENTORY_DOCTOR_SNAPSHOT_DIR'];
      else process.env['INVENTORY_DOCTOR_SNAPSHOT_DIR'] = previous;
    }
  });
});
