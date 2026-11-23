import type { Finding, InventoryRecord } from '../types.js';
import { normalizeSku } from '../normalize.js';

// R7 — time-series detection across saved snapshots: the "silently zeroed
// overnight" pattern that a single snapshot-vs-snapshot diff cannot see. A
// SKU that held stock across at least two earlier snapshots and is suddenly
// at an explicit 0 in the latest one did not necessarily sell through —
// something may have wiped it.
//
// Only records tagged by snapshot loading (meta.snapshotAt) participate; on a
// plain two-source diff this rule returns nothing. At least three snapshots
// are required so one prior data point is never mistaken for "history".
export function nightlyZero(records: InventoryRecord[]): Finding[] {
  const findings: Finding[] = [];

  const snapshotMetadata = new Map<string, { at: string; sequence: number }>();
  for (const record of records) {
    const key = record.meta['snapshotId'] ?? record.meta['snapshotAt'];
    if (key === undefined || snapshotMetadata.has(key)) continue;
    snapshotMetadata.set(key, {
      at: record.meta['snapshotAt'] ?? key,
      sequence: Number(record.meta['snapshotSequence'] ?? 1),
    });
  }
  const snapshotKeys = [...snapshotMetadata.keys()].sort((a, b) => {
    const am = snapshotMetadata.get(a)!;
    const bm = snapshotMetadata.get(b)!;
    return am.at.localeCompare(bm.at) || am.sequence - bm.sequence || a.localeCompare(b);
  });
  if (snapshotKeys.length < 3) return findings;
  const latest = snapshotKeys[snapshotKeys.length - 1] as string;
  const earlier = snapshotKeys.slice(0, -1);

  interface SeriesPoint {
    quantity: number | null; // null = SKU absent or every cell blank in that snapshot
    rawSku: string | null;
  }
  // One series per (canonical SKU, location). Summing across locations would let
  // a healthy warehouse hide a location that was wiped; location-less records
  // (CSV product exports, WooCommerce) share the '' location and behave as before.
  interface Series {
    location: string | null;
    byAt: Map<string, SeriesPoint>;
  }
  const series = new Map<string, Series>(); // canonical + location → series

  for (const r of records) {
    const at = r.meta['snapshotId'] ?? r.meta['snapshotAt'];
    if (at === undefined) continue;
    if (r.sku === null) continue;
    const canonical = normalizeSku(r.sku).canonical;
    if (canonical === '') continue;
    const location = r.location === null || r.location.trim() === '' ? null : r.location.trim();
    const key = canonical + '\u0000' + (location ?? '');
    const entry = series.get(key) ?? { location, byAt: new Map<string, SeriesPoint>() };
    const point = entry.byAt.get(at) ?? { quantity: null, rawSku: r.sku };
    if (r.quantity !== null) point.quantity = (point.quantity ?? 0) + r.quantity;
    entry.byAt.set(at, point);
    series.set(key, entry);
  }

  for (const [canonical, { location, byAt }] of series) {
    const where = location !== null ? ` at location "${location}"` : '';
    const locDetail = location !== null ? { location } : {};
    const scope = location !== null ? `location "${location}"` : 'aggregate';
    const latestPoint = byAt.get(latest);
    const earlierPoints = earlier.map((at) => ({ at, point: byAt.get(at) }));
    const rawSku =
      latestPoint?.rawSku ?? earlierPoints.find((e) => e.point?.rawSku != null)?.point?.rawSku ?? canonical;

    // The immediately preceding snapshot is the stability anchor: yesterday
    // must have had stock. Older zero days are allowed, because a SKU that was
    // out of stock earlier in the window and has since been restocked can still
    // be wiped overnight. Requiring EVERY earlier snapshot positive made the
    // rule blind for any SKU that had sold out once inside the 30-day window.
    const lastPrior = earlierPoints[earlierPoints.length - 1];
    const lastStocked = lastPrior?.point?.quantity ?? null;
    if (lastStocked === null || lastStocked <= 0) continue;

    const stockedEarlier = earlierPoints.filter((e) => e.point !== undefined && e.point.quantity !== null && e.point.quantity > 0);
    // The anchor itself is one; require at least one other positive snapshot so
    // a SKU that appeared only yesterday is not mistaken for stable history.
    if (stockedEarlier.length < 2) continue;
    const history = earlierPoints.map((e) => `${e.at}: ${e.point?.quantity ?? '—'}`).join(', ');

    if (latestPoint === undefined || latestPoint.quantity === null) {
      findings.push({
        rule: 'nightly-zero',
        severity: 'warning',
        sku: rawSku,
        message: `"${rawSku}"${where} had stock in ${stockedEarlier.length} earlier snapshots but has no numeric quantity in the latest (${latest})`,
        detail: { sku: rawSku, latest, history, ...locDetail },
        suggestion: 'Check whether the product/variant still exists, has a numeric quantity and is included in the export or sync scope.',
        evidence: [`Earlier quantities (${scope}): ${history}.`, `No numeric quantity for this SKU${where} at ${latest}.`],
        risk: 'If the SKU should remain within the same export scope, inventory visibility may be incomplete; absence or null quantity does not prove deletion or zero stock.',
        assumptions: ['Snapshots cover the same inventory and locations with comparable export scope.'],
        verification: ['Check product existence, tracking settings, export filters and snapshot completeness.'],
      });
      continue;
    }

    if (latestPoint.quantity === 0) {
      // Explicit zero in the latest snapshot after a stable positive history.
      // This heuristic selects a large change, not its business cause.
      const maxEarlier = Math.max(...stockedEarlier.map((e) => e.point?.quantity ?? 0));
      const stableBeforeCliff = lastStocked >= maxEarlier / 2;
      if (stableBeforeCliff) {
        findings.push({
          rule: 'nightly-zero',
          severity: 'critical',
          sku: rawSku,
          message: `"${rawSku}"${where} was stocked across ${stockedEarlier.length} snapshots (last: ${lastStocked}) but reads 0 in the latest (${latest})`,
          detail: { sku: rawSku, latest, history, lastStocked, ...locDetail },
          suggestion: 'Verify physical stock and reconcile sales, transfers, adjustments and sync/import logs between the snapshots before changing the zero.',
          evidence: [`Earlier quantities (${scope}): ${history}.`, `Latest reported ${scope} at ${latest}: 0.`],
          risk: 'If the zero is unintended, it may suppress availability or propagate through sync. Sales, transfers, adjustments or an import could also explain it; the cause is not established.',
          assumptions: location !== null
            ? ['Snapshots cover the same inventory and locations. Stock moved to another location by a transfer would also appear as a zero here.']
            : ['Snapshots cover the same inventory and locations; aggregate zero does not establish every location is zero.'],
          verification: ['Check orders, transfers, reservations, adjustments, physical counts and sync/import logs over the actual snapshot interval.'],
        });
        continue;
      }
    }

    if (latestPoint.quantity > 0 && latestPoint.quantity * 2 <= lastStocked) {
      findings.push({
        rule: 'nightly-zero',
        severity: 'warning',
        sku: rawSku,
        message: `"${rawSku}"${where} dropped from ${lastStocked} to ${latestPoint.quantity} between the last two snapshots`,
        detail: { sku: rawSku, latest, history, lastStocked, latestQuantity: latestPoint.quantity, ...locDetail },
        suggestion: 'Reconcile the change with sales, transfers, reservations, adjustments and imports between these snapshots.',
        evidence: [`Earlier quantities (${scope}): ${history}.`, `Latest reported ${scope} at ${latest}: ${latestPoint.quantity}.`],
        risk: 'If unexplained by inventory activity, this reduction may indicate an incorrect adjustment; the size of the drop alone does not distinguish sales from a sync error.',
        assumptions: ['Snapshots cover the same inventory and locations with comparable quantity semantics.'],
        verification: ['Compare the interval with order, transfer, reservation, adjustment and import records.'],
      });
    }
  }

  return findings;
}
