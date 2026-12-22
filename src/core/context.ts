import type { DiagnoseOptions, HealthSummary, InventoryRecord } from './types.js';
import { DEFAULT_DIAGNOSE_OPTIONS } from './types.js';
import { distinctSources, indexBySourceSku, pairsFromSources, type SkuBucket } from './match.js';

// Shared per-invocation diagnostic state. Built once by diagnose() (or by a
// targeted explain_sku query) so rules read the same source/SKU indexes instead
// of rebuilding them for every source pair. Never shared across invocations.

export interface DiagnoseContext {
  records: InventoryRecord[];
  options: DiagnoseOptions;
  sources: string[];
  sourcePairs: Array<[string, string]>;
  bySourceSku: Map<string, Map<string, SkuBucket>>;
  recordCounts: Record<string, number>;
  healthSummary?: HealthSummary;
}

export function createDiagnoseContext(
  records: InventoryRecord[],
  options: DiagnoseOptions = DEFAULT_DIAGNOSE_OPTIONS,
  sourceScope?: string[],
): DiagnoseContext {
  const sources = sourceScope === undefined ? distinctSources(records) : [...sourceScope];
  const bySourceSku = indexBySourceSku(records);
  const recordCounts: Record<string, number> = {};
  for (const source of sources) {
    if (!bySourceSku.has(source)) bySourceSku.set(source, new Map());
    recordCounts[source] = 0;
  }
  for (const r of records) {
    if (Object.prototype.hasOwnProperty.call(recordCounts, r.source)) {
      recordCounts[r.source] = (recordCounts[r.source] ?? 0) + 1;
    }
  }
  return {
    records,
    options,
    sources,
    sourcePairs: pairsFromSources(sources),
    bySourceSku,
    recordCounts,
  };
}
