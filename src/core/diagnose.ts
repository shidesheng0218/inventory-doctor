import type { DiagnoseOptions, DiagnoseReport, Finding, InventoryRecord, Severity } from './types.js';
import { DEFAULT_DIAGNOSE_OPTIONS, validateDiagnoseOptions } from './types.js';
import { normalizeSku } from './normalize.js';
import { createDiagnoseContext, type DiagnoseContext } from './context.js';
import { skuMismatch } from './rules/sku-mismatch.js';
import { oversellRisk } from './rules/oversell-risk.js';
import { oversold } from './rules/oversold.js';
import { blankVsZero } from './rules/blank-vs-zero.js';
import { barcodeCrosscheck } from './rules/barcode-crosscheck.js';
import { computeHealthSummary, healthScore, quantityDrift } from './rules/quantity-drift.js';
import { untracked } from './rules/untracked.js';
import { nightlyZero } from './rules/nightly-zero.js';
import { bundleAvailability } from './rules/bundle-availability.js';
import { quantityBasisMismatch } from './rules/quantity-basis-mismatch.js';
import { locationOrphan } from './rules/location-orphan.js';

export const RULES = [
  'sku-mismatch',
  'oversell-risk',
  'oversold',
  'blank-vs-zero',
  'barcode-crosscheck',
  'quantity-drift',
  'untracked',
  'nightly-zero',
  'bundle-availability',
  'quantity-basis-mismatch',
  'location-orphan',
] as const;

export type RuleId = (typeof RULES)[number];

type RuleFn = (context: DiagnoseContext) => Finding[];

const RULE_FNS: Record<RuleId, RuleFn> = {
  'sku-mismatch': (c) => skuMismatch(c.records, c),
  'oversell-risk': (c) => oversellRisk(c.records, c.options, c),
  oversold: (c) => oversold(c.records, c.options),
  'blank-vs-zero': (c) => blankVsZero(c.records, c),
  'barcode-crosscheck': (c) => barcodeCrosscheck(c.records),
  'quantity-drift': (c) => quantityDrift(c.records, c.options, c),
  untracked: (c) => untracked(c.records, c),
  'nightly-zero': (c) => nightlyZero(c.records),
  'bundle-availability': (c) => bundleAvailability(c.records, c.options),
  'quantity-basis-mismatch': (c) => quantityBasisMismatch(c.records, c),
  'location-orphan': (c) => locationOrphan(c.records, c),
};

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

// Shell-style glob ("GIFT-*", "TEST-?") → anchored RegExp. Matched against
// the canonical (normalized) SKU so case/whitespace variants cannot sneak past.
export function globToRegExp(glob: string): RegExp {
  const escaped = normalizeSku(glob)
    .canonical.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

export function diagnose(
  records: InventoryRecord[],
  options: DiagnoseOptions = DEFAULT_DIAGNOSE_OPTIONS,
): DiagnoseReport {
  return diagnoseWithContext(createDiagnoseContext(records, options));
}

// Runs the full rule set against a prebuilt context. diagnose() builds the
// context from all records; targeted callers (explain_sku) build one over a
// candidate subset while retaining the complete source list.
export function diagnoseWithContext(context: DiagnoseContext): DiagnoseReport {
  const { records, options } = context;
  validateDiagnoseOptions(options);
  const disabled = new Set(options.disabledRules ?? []);
  const healthSummary = computeHealthSummary(records, options, context);
  context.healthSummary = healthSummary;
  const findings: Finding[] = [];
  for (const rule of RULES) {
    if (disabled.has(rule)) continue;
    findings.push(...RULE_FNS[rule](context));
  }

  const ignore = (options.ignoreSkus ?? []).map(globToRegExp);
  const overrides = options.severityOverrides ?? {};
  const kept: Finding[] = [];
  for (const f of findings) {
    if (f.sku !== null && ignore.some((re) => re.test(normalizeSku(f.sku as string).canonical))) continue;
    // Every report finding separates observations from interpretation. Rules with
    // more specific premises/checks supply their own fields.
    f.evidence ??= [f.message];
    f.risk ??= 'If these records are expected to describe the same inventory, discrepancies may affect inventory updates or availability.';
    f.assumptions ??= ['Product identity, export scope, quantity meaning and capture times must be comparable.'];
    f.verification ??= ['Check source records and business rules before changing inventory; no source is authoritative solely because of its input order.'];
    const forced = overrides[f.rule];
    kept.push(forced !== undefined && forced !== f.severity ? { ...f, severity: forced } : f);
  }

  kept.sort((x, y) => SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity]);

  return {
    generatedAt: new Date().toISOString(),
    sources: context.sources,
    recordCounts: context.recordCounts,
    healthScore: healthScore(healthSummary),
    healthSummary,
    findings: kept,
  };
}
