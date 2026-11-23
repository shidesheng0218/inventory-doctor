import type { Finding, InventoryRecord, Severity } from '../core/types.js';
import { normalizeSku } from '../core/normalize.js';
import type { SnapshotCheckResult } from '../run.js';

// Self-contained HTML for `snapshot check --format html`: the findings plus an
// inline SVG line chart of each flagged SKU's quantity across the snapshot
// window. No scripts, no external resources; every interpolated string escaped.

export interface SeriesPoint {
  id: string;
  savedAt: string;
  quantity: number | null; // null = SKU absent or no numeric quantity at that snapshot
}

export interface FindingSeries {
  finding: Finding;
  location: string | null;
  points: SeriesPoint[];
}

export interface SnapshotInput {
  id: string;
  savedAt: string;
  records: InventoryRecord[];
}

const MAX_CHARTS = 50;
const WIDTH = 520;
const HEIGHT = 140;
const PAD = { left: 44, right: 16, top: 14, bottom: 26 };

const COLORS: Record<Severity, string> = { critical: '#c0392b', warning: '#b58900', info: '#555' };

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Rebuild one SKU's quantity series per finding. Quantities are summed within a
// snapshot at the finding's location (location-less findings use records with no
// location), mirroring how the nightly-zero rule groups its series.
export function buildFindingSeries(findings: Finding[], snapshots: SnapshotInput[]): FindingSeries[] {
  const out: FindingSeries[] = [];
  for (const finding of findings) {
    if (finding.sku === null) continue;
    const canonical = normalizeSku(finding.sku).canonical;
    const rawLocation = finding.detail['location'];
    const location = typeof rawLocation === 'string' && rawLocation !== '' ? rawLocation : null;
    const points: SeriesPoint[] = snapshots.map((snapshot) => {
      let quantity: number | null = null;
      for (const r of snapshot.records) {
        if (r.sku === null || normalizeSku(r.sku).canonical !== canonical) continue;
        const recLocation = r.location === null || r.location.trim() === '' ? null : r.location.trim();
        if (recLocation !== location) continue;
        if (r.quantity !== null) quantity = (quantity ?? 0) + r.quantity;
      }
      return { id: snapshot.id, savedAt: snapshot.savedAt, quantity };
    });
    out.push({ finding, location, points });
  }
  return out;
}

const shortDate = (savedAt: string): string => savedAt.slice(0, 10);

// Line chart. Numeric points are connected; a null point breaks the line, so a
// missing value is never drawn as a drop to zero.
export function renderSeriesSvg(points: SeriesPoint[], color: string, label: string): string {
  const plotW = WIDTH - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const numeric = points.map((p) => p.quantity).filter((q): q is number => q !== null);
  const max = Math.max(1, ...numeric);
  const x = (i: number): number => PAD.left + (points.length <= 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (q: number): number => PAD.top + plotH - (Math.max(0, q) / max) * plotH;

  const segments: string[] = [];
  let current: string[] = [];
  for (const [i, p] of points.entries()) {
    if (p.quantity === null) {
      if (current.length > 1) segments.push(current.join(' '));
      current = [];
    } else {
      current.push(`${x(i).toFixed(1)},${y(p.quantity).toFixed(1)}`);
    }
  }
  if (current.length > 1) segments.push(current.join(' '));

  const dots = points
    .map((p, i) => {
      if (p.quantity === null) {
        return `<text x="${x(i).toFixed(1)}" y="${(PAD.top + plotH).toFixed(1)}" text-anchor="middle" font-size="10" fill="#999">?<title>${escapeHtml(`${shortDate(p.savedAt)}: no numeric quantity`)}</title></text>`;
      }
      const last = i === points.length - 1;
      return `<circle cx="${x(i).toFixed(1)}" cy="${y(p.quantity).toFixed(1)}" r="${last ? 4 : 3}" fill="${last ? color : '#fff'}" stroke="${color}" stroke-width="1.5"><title>${escapeHtml(`${shortDate(p.savedAt)}: ${p.quantity}`)}</title></circle>`;
    })
    .join('');

  const first = points[0];
  const last = points[points.length - 1];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}" role="img" aria-label="${escapeHtml(label)}">` +
    `<line x1="${PAD.left}" y1="${PAD.top + plotH}" x2="${WIDTH - PAD.right}" y2="${PAD.top + plotH}" stroke="#ccc"/>` +
    `<line x1="${PAD.left}" y1="${PAD.top}" x2="${PAD.left}" y2="${PAD.top + plotH}" stroke="#ccc"/>` +
    `<text x="${PAD.left - 6}" y="${PAD.top + 4}" text-anchor="end" font-size="10" fill="#666">${max}</text>` +
    `<text x="${PAD.left - 6}" y="${PAD.top + plotH}" text-anchor="end" font-size="10" fill="#666">0</text>` +
    segments.map((s) => `<polyline points="${s}" fill="none" stroke="${color}" stroke-width="2"/>`).join('') +
    dots +
    (first ? `<text x="${PAD.left}" y="${HEIGHT - 8}" font-size="10" fill="#666">${escapeHtml(shortDate(first.savedAt))}</text>` : '') +
    (last && points.length > 1 ? `<text x="${WIDTH - PAD.right}" y="${HEIGHT - 8}" text-anchor="end" font-size="10" fill="#666">${escapeHtml(shortDate(last.savedAt))}</text>` : '') +
    `</svg>`;
}

export function renderSnapshotHtml(result: SnapshotCheckResult, snapshots: SnapshotInput[]): string {
  const scope = result.windowed
    ? `${result.snapshots.length} of ${result.totalSnapshots} snapshots (windowed)`
    : `${result.snapshots.length} snapshots`;
  const enough = result.snapshots.length >= 3;
  const series = buildFindingSeries(result.findings, snapshots);
  const shown = series.slice(0, MAX_CHARTS);

  const parts: string[] = [];
  parts.push(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inventory Doctor Snapshot Check</title>
<style>
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; margin: 2rem; color: #222; line-height: 1.5; }
h1 { font-size: 1.4rem; margin-bottom: 0.25rem; }
.meta { color: #666; font-size: 0.85rem; }
.card { border: 1px solid #ddd; border-left-width: 4px; border-radius: 4px; padding: 0.75rem 1rem; margin: 1rem 0; max-width: 620px; }
.sev { font-weight: 700; text-transform: uppercase; font-size: 0.8rem; }
small { color: #555; }
</style>
</head>
<body>
<h1>Snapshot check: <code>${escapeHtml(result.name)}</code></h1>
<p class="meta">${escapeHtml(scope)}; chart shows the quantity at each snapshot (a gap means no numeric quantity, not zero).</p>
`);

  if (!enough) {
    parts.push('<p>Need at least 3 snapshots for time-series detection. Keep saving on a schedule (cron/CI).</p>\n');
  } else if (result.findings.length === 0) {
    parts.push('<p>No time-series findings. Snapshot history looks stable.</p>\n');
  }

  for (const { finding, location, points } of shown) {
    const color = COLORS[finding.severity];
    const where = location !== null ? ` @ ${location}` : '';
    parts.push(`<div class="card" style="border-left-color: ${color};">
<span class="sev" style="color: ${color};">${escapeHtml(finding.severity)}</span> <code>${escapeHtml(finding.sku ?? '')}${escapeHtml(where)}</code>
<p>${escapeHtml(finding.message)}</p>
${renderSeriesSvg(points, color, `${finding.sku ?? 'SKU'}${where} quantity per snapshot`)}
${finding.risk ? `<br><small>Conditional risk: ${escapeHtml(finding.risk)}</small>` : ''}${finding.verification?.length ? `<br><small>Verify: ${escapeHtml(finding.verification.join('; '))}</small>` : ''}
</div>
`);
  }
  if (series.length > shown.length) {
    parts.push(`<p class="meta">Showing the first ${shown.length} of ${series.length} findings.</p>\n`);
  }
  parts.push('</body>\n</html>\n');
  return parts.join('');
}
