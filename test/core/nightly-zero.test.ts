import { describe, expect, it } from 'vitest';
import { nightlyZero } from '../../src/core/rules/nightly-zero.js';
import { diagnose } from '../../src/core/diagnose.js';
import { rec } from '../helpers.js';

function snap(sku: string, quantity: number | null, at: string) {
  return rec({ source: `s@${at}`, sku, quantity, meta: { snapshotAt: at } });
}

const T1 = '2026-09-01T08:00:00';
const T2 = '2026-09-02T08:00:00';
const T3 = '2026-09-03T08:00:00';
const T4 = '2026-09-04T08:00:00';

describe('nightly-zero (time-series rule)', () => {
  it('orders shuffled same-second snapshots by numeric sequence across many rows', () => {
    const records = [10, 2, 1].flatMap((sequence) =>
      Array.from({ length: 100 }, (_, i) => rec({
        source: `s@${sequence}`,
        sku: `SKU-${i}`,
        quantity: sequence === 10 ? 0 : 10,
        meta: { snapshotId: `snapshot-${sequence}`, snapshotAt: T1, snapshotSequence: String(sequence) },
      })),
    );
    const findings = nightlyZero(records);
    expect(findings).toHaveLength(100);
    expect(findings.every((finding) => finding.detail['latest'] === 'snapshot-10')).toBe(true);
  });

  it('flags a stable-stocked SKU that reads 0 in the latest snapshot', () => {
    const records = [
      snap('WIDGET-1', 12, T1),
      snap('WIDGET-1', 12, T2),
      snap('WIDGET-1', 0, T3),
    ];
    const findings = nightlyZero(records);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: 'nightly-zero', severity: 'critical', sku: 'WIDGET-1' });
    expect(findings[0]?.message).toContain('reads 0 in the latest');
  });

  it('does not go blind when an older snapshot in the window was zero', () => {
    // The SKU sold out early in the window, was restocked, then read 0 again.
    // Only the immediately preceding snapshot is the stability anchor; requiring
    // every earlier snapshot positive would hide this second cliff.
    const records = [
      snap('RESTOCK-1', 20, T1),
      snap('RESTOCK-1', 0, T2),
      snap('RESTOCK-1', 20, T3),
      snap('RESTOCK-1', 0, T4),
    ];
    const findings = nightlyZero(records);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: 'nightly-zero', severity: 'critical', sku: 'RESTOCK-1' });
  });

  it('stays silent when the immediately preceding snapshot was already zero', () => {
    // A SKU that has been out of stock for the last two days is not a sudden
    // overnight cliff, even if it had stock earlier in the window.
    const records = [
      snap('OLD-1', 20, T1),
      snap('OLD-1', 0, T2),
      snap('OLD-1', 0, T3),
      snap('OLD-1', 0, T4),
    ];
    expect(nightlyZero(records)).toHaveLength(0);
  });

  it('flags a SKU that vanishes from the latest snapshot', () => {
    // A snapshot timeline only exists where records carry it — another SKU
    // present in all three snapshots establishes the T1..T3 timeline.
    const records = [
      snap('GONE-1', 4, T1),
      snap('GONE-1', 4, T2),
      snap('OK-1', 1, T1),
      snap('OK-1', 1, T2),
      snap('OK-1', 1, T3),
    ];
    const findings = nightlyZero(records);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'warning', sku: 'GONE-1' });
    expect(findings[0]?.message).toContain('no numeric quantity in the latest');
  });

  it('warns on a sharper-than-sell-through drop that is not zero', () => {
    const records = [snap('DROP-1', 20, T1), snap('DROP-1', 18, T2), snap('DROP-1', 5, T3)];
    const findings = nightlyZero(records);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe('warning');
    expect(findings[0]?.message).toContain('dropped from 18 to 5');
  });

  it('stays silent on gradual sell-through to zero (declining trend first)', () => {
    const records = [snap('SELL-1', 12, T1), snap('SELL-1', 4, T2), snap('SELL-1', 0, T3)];
    expect(nightlyZero(records)).toHaveLength(0);
  });

  it('stays silent when stock is stable or replenished', () => {
    const records = [snap('OK-1', 10, T1), snap('OK-1', 10, T2), snap('OK-1', 10, T3)];
    expect(nightlyZero(records)).toHaveLength(0);
  });

  it('needs at least three snapshots — two are just a diff', () => {
    const records = [snap('WIDGET-1', 12, T1), snap('WIDGET-1', 0, T2)];
    expect(nightlyZero(records)).toHaveLength(0);
  });

  describe('per-location detection', () => {
    function locSnap(sku: string, location: string, quantity: number | null, at: string) {
      return rec({ source: `s@${at}`, sku, location, quantity, meta: { snapshotAt: at } });
    }

    it('flags the wiped location even when another location keeps the aggregate healthy', () => {
      const records = [
        locSnap('W-1', 'WH-A', 10, T1), locSnap('W-1', 'WH-B', 10, T1),
        locSnap('W-1', 'WH-A', 10, T2), locSnap('W-1', 'WH-B', 10, T2),
        locSnap('W-1', 'WH-A', 0, T3), locSnap('W-1', 'WH-B', 10, T3),
      ];
      const findings = nightlyZero(records);
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({ severity: 'critical', sku: 'W-1' });
      expect(findings[0]?.detail['location']).toBe('WH-A');
      expect(findings[0]?.message).toContain('at location "WH-A"');
    });

    it('does not sum locations: a SKU stable at every location stays silent', () => {
      const records = ['T1', 'T2', 'T3'].flatMap((_, i) => {
        const at = [T1, T2, T3][i] as string;
        return [locSnap('W-2', 'WH-A', 5, at), locSnap('W-2', 'WH-B', 5, at)];
      });
      expect(nightlyZero(records)).toHaveLength(0);
    });

    it('reports a location that disappears from the latest snapshot', () => {
      const records = [
        locSnap('W-3', 'WH-A', 4, T1), locSnap('W-3', 'WH-B', 4, T1),
        locSnap('W-3', 'WH-A', 4, T2), locSnap('W-3', 'WH-B', 4, T2),
        locSnap('W-3', 'WH-B', 4, T3),
      ];
      const findings = nightlyZero(records);
      expect(findings).toHaveLength(1);
      expect(findings[0]?.severity).toBe('warning');
      expect(findings[0]?.detail['location']).toBe('WH-A');
    });

    it('keeps location-less records on the original aggregate behavior', () => {
      const findings = nightlyZero([snap('W-4', 12, T1), snap('W-4', 12, T2), snap('W-4', 0, T3)]);
      expect(findings).toHaveLength(1);
      expect(findings[0]?.detail['location']).toBeUndefined();
      expect(findings[0]?.message).not.toContain('at location');
    });
  });

  it('is a no-op on ordinary two-source diffs (no snapshot tags)', () => {
    const report = diagnose([rec({ source: 'a', sku: 'X', quantity: 5 }), rec({ source: 'b', sku: 'X', quantity: 0 })]);
    expect(report.findings.filter((f) => f.rule === 'nightly-zero')).toHaveLength(0);
  });

  it('runs inside diagnose() when snapshot-tagged records are present', () => {
    const records = [
      snap('WIDGET-1', 12, T1),
      snap('WIDGET-1', 12, T2),
      snap('WIDGET-1', 0, T3),
    ];
    const report = diagnose(records);
    expect(report.findings.some((f) => f.rule === 'nightly-zero' && f.severity === 'critical')).toBe(true);
  });
});
