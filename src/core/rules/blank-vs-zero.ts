import type { Finding, InventoryRecord } from '../types.js';
import { normalizeSku } from '../normalize.js';
import { createDiagnoseContext, type DiagnoseContext } from '../context.js';

// R3 — blank cell vs explicit "0". A blank quantity cell is the classic root
// cause of "the import wiped my inventory": many tools read blank as 0.
//
// The trigger is `cellIsBlank === true`, which only CSV adapters set — a live
// API read has no "blank cell" (a null quantity there means untracked), so
// records from Shopify/WooCommerce API carry cellIsBlank=null and never fire.
export function blankVsZero(records: InventoryRecord[], context?: DiagnoseContext): Finding[] {
  const findings: Finding[] = [];
  const ctx = context ?? createDiagnoseContext(records);
  const index = ctx.bySourceSku;
  const sources = ctx.sources;

  for (const r of records) {
    if (r.cellIsBlank !== true || r.sku === null) continue;

    const canonical = normalizeSku(r.sku).canonical;
    if (canonical === '') continue; // only genuine blank cells, from CSV sources

    // Is this SKU managed (with a real quantity) in another source? Then the
    // blank is dangerous: a sync could overwrite that quantity with 0.
    let managedElsewhere: string | null = null;
    if (sources.length > 1) {
      for (const other of sources) {
        if (other === r.source) continue;
        const bucket = index.get(other)?.get(canonical);
        if (bucket && bucket.records.some((x) => (x.tracked === true || x.quantity !== null))) {
          managedElsewhere = other;
          break;
        }
      }
    }

    // Skip untracked items ONLY if they're not managed elsewhere
    if (r.tracked === false && managedElsewhere === null) continue;

    const where = r.location !== null ? ` at location "${r.location}"` : '';
    const severity = managedElsewhere !== null ? 'critical' : 'warning';
    findings.push({
      rule: 'blank-vs-zero',
      severity,
      sku: r.sku,
      message:
        managedElsewhere !== null
          ? `"${r.sku}" has a BLANK quantity cell in ${r.source}${where} (not "0") while ${managedElsewhere} tracks a real quantity`
          : `"${r.sku}" has a BLANK quantity cell in ${r.source}${where} (not "0")`,
      detail: {
        source: r.source,
        location: r.location,
        quantityRaw: r.quantityRaw,
        managedElsewhere,
        isExplicitZero: false,
      },
      suggestion: 'Check how the intended importer handles blanks (ignore, clear or zero); enter a verified quantity only if an update is intended.',
      evidence: [`${r.source}${where}: quantity cell is blank, not an explicit zero.`],
      risk: 'If the importer converts blanks to zero and applies inventory updates, this cell could overwrite stock with zero. Import behavior is not established by the CSV.',
      assumptions: ['The file will be imported using a mode that updates inventory.'],
      verification: ['Check importer blank-cell behavior, update mode, SKU/location mapping and intended stock before importing.'],
    });
  }

  return findings;
}
