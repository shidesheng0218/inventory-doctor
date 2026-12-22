import type { DiagnoseOptions, DiagnoseReport, Finding, InventoryRecord } from './core/types.js';
import { DEFAULT_DIAGNOSE_OPTIONS, validateDiagnoseOptions } from './core/types.js';
import { diagnose, diagnoseWithContext } from './core/diagnose.js';
import { createDiagnoseContext } from './core/context.js';
import { selectExplainRecords } from './core/explain.js';
import { normalizeSku } from './core/normalize.js';
import { loadConfigIfExists } from './config.js';
import { listSnapshotStubs, loadSnapshotWindow, type LoadedSnapshot } from './snapshots.js';
import { nightlyZero } from './core/rules/nightly-zero.js';
import { loadSourceUnchecked } from './sources/registry.js';
import type { LoadOptions, LoadedSource, SourceInput } from './sources/types.js';

export { parseSourceArg } from './sources/registry.js';
export type { LoadOptions, LoadedSource, SourceInput };

export async function loadSource(input: SourceInput, options: LoadOptions = {}): Promise<LoadedSource> {
  const loaded = await loadSourceUnchecked(input, options);
  // A source with zero records makes every comparison vacuous — the report
  // would show "health 100, no findings" over nothing. Fail loudly instead.
  if (loaded.records.length === 0) {
    const hint =
      input.kind === 'csv'
        ? ' The file may be empty, have a header row but no data rows, or have a blank SKU column; for unrecognized layouts pass --map (see diff --help).'
        : ' Check that the source actually contains inventory data.';
    throw new Error(`Source "${loaded.name}" loaded 0 records — nothing to diagnose.${hint}`);
  }
  return loaded;
}

function assertUniqueSourceNames(sources: LoadedSource[]): void {
  const seen = new Set<string>();
  for (const source of sources) {
    if (seen.has(source.name)) {
      throw new Error(`Duplicate source name ${JSON.stringify(source.name)}. Give each source a unique name (for CSV files, use distinct basenames).`);
    }
    seen.add(source.name);
  }
}

export async function runDiff(
  inputs: [SourceInput, SourceInput],
  options: LoadOptions & { diagnose?: Partial<DiagnoseOptions> } = {},
): Promise<{ report: DiagnoseReport; sources: LoadedSource[] }> {
  const loaded = await Promise.all(inputs.map((input) => loadSource(input, options)));
  assertUniqueSourceNames(loaded);
  const records = loaded.flatMap((s) => s.records);
  const diagnoseOptions = await resolveDiagnoseOptions(options);
  return { report: diagnose(records, diagnoseOptions), sources: loaded };
}

// Merge precedence: built-in defaults < inventory-doctor.json "rules" < CLI flags.
export async function resolveDiagnoseOptions(
  options: LoadOptions & { diagnose?: Partial<DiagnoseOptions> },
): Promise<DiagnoseOptions> {
  const config = await loadConfigIfExists(options.configPath);
  const rules = config?.rules;
  const resolved: DiagnoseOptions = {
    ...DEFAULT_DIAGNOSE_OPTIONS,
    ...(rules?.driftAbsThreshold !== undefined ? { driftAbsThreshold: rules.driftAbsThreshold } : {}),
    ...(rules?.driftPctThreshold !== undefined ? { driftPctThreshold: rules.driftPctThreshold } : {}),
    ...(rules?.inventoryRelationship !== undefined ? { inventoryRelationship: rules.inventoryRelationship } : {}),
    ...(rules?.allowBackorders !== undefined ? { allowBackorders: rules.allowBackorders } : {}),
    ...(rules?.disable !== undefined ? { disabledRules: rules.disable } : {}),
    ...(rules?.ignoreSkus !== undefined ? { ignoreSkus: rules.ignoreSkus } : {}),
    ...(rules?.severityOverrides !== undefined ? { severityOverrides: rules.severityOverrides } : {}),
    ...(config?.bundles !== undefined ? { bundles: config.bundles } : {}),
    ...Object.fromEntries(Object.entries(options.diagnose ?? {}).filter(([, value]) => value !== undefined)), // explicit flags win
  };
  validateDiagnoseOptions(resolved);
  return resolved;
}

export interface SkuExplanation {
  sku: string;
  canonical: string;
  found: boolean;
  warnings: string[];
  perSource: Array<{
    source: string;
    matched: boolean;
    records: Array<{
      sku: string | null;
      barcode: string | null;
      title: string | null;
      location: string | null;
      quantity: number | null;
      quantityRaw: string;
      quantityBasis: NonNullable<InventoryRecord['quantityBasis']>;
      tracked: boolean | null;
    }>;
  }>;
  findings: Array<Pick<Finding, 'rule' | 'severity' | 'message' | 'suggestion' | 'evidence' | 'risk' | 'assumptions' | 'verification'>>;
}

// Detail view for one SKU across all sources — what agents ask as a follow-up.
export async function explainSku(
  sku: string,
  inputs: SourceInput[],
  options: LoadOptions & { diagnose?: Partial<DiagnoseOptions> } = {},
): Promise<SkuExplanation> {
  const loaded = await Promise.all(inputs.map((input) => loadSource(input, options)));
  assertUniqueSourceNames(loaded);
  const canonical = normalizeSku(sku).canonical;

  const perSource = loaded.map((s) => {
    const matched = s.records.filter(
      (r) => r.sku !== null && normalizeSku(r.sku).canonical === canonical,
    );
    return {
      source: s.name,
      matched: matched.length > 0,
      records: matched.map((r) => ({
        sku: r.sku,
        barcode: r.barcode,
        title: r.title,
        location: r.location,
        quantity: r.quantity,
        quantityRaw: r.quantityRaw,
        quantityBasis: r.quantityBasis ?? 'unknown',
        tracked: r.tracked,
      })),
    };
  });

  const allRecords = loaded.flatMap((s) => s.records);
  const diagnoseOptions = await resolveDiagnoseOptions(options);
  const candidates = selectExplainRecords(allRecords, sku, diagnoseOptions);
  const context = createDiagnoseContext(candidates, diagnoseOptions, loaded.map((s) => s.name));
  const report = diagnoseWithContext(context);
  const findings = report.findings
    .filter((f) => f.sku !== null && normalizeSku(f.sku).canonical === canonical)
    .map((f) => ({ rule: f.rule, severity: f.severity, message: f.message, suggestion: f.suggestion,
      evidence: f.evidence ?? [], risk: f.risk ?? '', assumptions: f.assumptions ?? [], verification: f.verification ?? [] }));

  return {
    sku,
    canonical,
    found: perSource.some((s) => s.matched),
    warnings: [...new Set(loaded.flatMap((s) => s.warnings ?? []))],
    perSource,
    findings,
  };
}

export interface HealthResult {
  sources: string[];
  recordCounts: Record<string, number>;
  healthScore: number;
  healthSummary: DiagnoseReport['healthSummary'];
  countsBySeverity: Record<'critical' | 'warning' | 'info', number>;
  warnings: string[];
}

// Lightweight summary without the full findings list.
export async function inventoryHealth(
  inputs: SourceInput[],
  options: LoadOptions & { diagnose?: Partial<DiagnoseOptions> } = {},
): Promise<HealthResult> {
  const loaded = await Promise.all(inputs.map((input) => loadSource(input, options)));
  assertUniqueSourceNames(loaded);
  const report = diagnose(loaded.flatMap((s) => s.records), await resolveDiagnoseOptions(options));
  const countsBySeverity = { critical: 0, warning: 0, info: 0 };
  for (const f of report.findings) countsBySeverity[f.severity] += 1;
  return {
    sources: report.sources,
    recordCounts: report.recordCounts,
    healthScore: report.healthScore,
    healthSummary: report.healthSummary,
    countsBySeverity,
    warnings: [...new Set(loaded.flatMap((s) => s.warnings ?? []))],
  };
}

export interface SnapshotCheckOptions {
  // Load only the newest N snapshots.
  //
  // Retention and detection are different questions: history can be kept for a
  // year while the rule only cares about the recent past. Every loaded record
  // costs ~300 bytes in memory, so comparing 365 daily snapshots of a
  // 5,000-SKU shop would need ~510 MB. A window keeps a long-running install
  // flat instead of growing until it runs out of memory.
  maxSnapshots?: number;
}

export interface SnapshotCheckResult {
  name: string;
  /** The snapshots that were actually read (the window, when one applied). */
  snapshots: Array<{ id: string; savedAt: string; recordCount: number }>;
  /** Total snapshots on disk, whether or not they were loaded. */
  totalSnapshots: number;
  /** True when only the newest part of the history was loaded. */
  windowed: boolean;
  findings: Finding[];
  warnings: string[];
}

// Time-series check over the saved snapshots of one source. Runs only the
// nightly-zero rule — the cross-source rules are meaningless when every
// "source" is the same inventory at a different time.
export async function runSnapshotCheck(
  name: string,
  options: SnapshotCheckOptions = {},
): Promise<SnapshotCheckResult> {
  return (await runSnapshotCheckDetailed(name, options)).result;
}

// Same check, but also hands back the loaded snapshots (with records) so a
// renderer can chart the flagged SKUs without reading the files a second time.
// Kept separate from runSnapshotCheck so MCP/JSON output never carries records.
export async function runSnapshotCheckDetailed(
  name: string,
  options: SnapshotCheckOptions = {},
): Promise<{ result: SnapshotCheckResult; loaded: LoadedSnapshot[] }> {
  const stubs = await listSnapshotStubs(name);
  const loaded = await loadSnapshotWindow(name, options.maxSnapshots);
  const result: SnapshotCheckResult = {
    name,
    snapshots: loaded.map((s) => ({ id: s.id, savedAt: s.savedAt, recordCount: s.recordCount })),
    totalSnapshots: stubs.length,
    windowed: loaded.length < stubs.length,
    findings: nightlyZero(loaded.flatMap((s) => s.records)),
    warnings: [...new Set(loaded.flatMap((s) => s.warnings))],
  };
  return { result, loaded };
}
