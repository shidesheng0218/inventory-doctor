import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Finding } from '../src/core/types.js';
import type { SnapshotCheckResult } from '../src/run.js';
import { saveSnapshot } from '../src/snapshots.js';
import { buildFindingSeries, renderSeriesSvg, renderSnapshotHtml, type SnapshotInput } from '../src/report/snapshot-html.js';
import { rec } from './helpers.js';

function snapshotOf(day: number, rows: Array<[string, string | null, number | null]>): SnapshotInput {
  const id = `2026-09-0${day}T08-00-00`;
  return {
    id,
    savedAt: `2026-09-0${day}T08:00:00.000Z`,
    records: rows.map(([sku, location, quantity]) => rec({ source: 's', sku, location, quantity })),
  };
}

function finding(sku: string, extra: Partial<Finding> = {}): Finding {
  return { rule: 'nightly-zero', severity: 'critical', sku, message: `"${sku}" reads 0`, detail: {}, suggestion: 'check', ...extra };
}

function resultOf(findings: Finding[], count = 3): SnapshotCheckResult {
  return {
    name: 'shop',
    snapshots: Array.from({ length: count }, (_, i) => ({ id: `id${i}`, savedAt: `2026-09-0${i + 1}T08:00:00.000Z`, recordCount: 1 })),
    totalSnapshots: count,
    windowed: false,
    findings,
    warnings: [],
  };
}

describe('buildFindingSeries', () => {
  it('rebuilds a per-snapshot quantity series, matching SKUs canonically', () => {
    const snaps = [snapshotOf(1, [['sku-1 ', null, 12]]), snapshotOf(2, [['SKU-1', null, 12]]), snapshotOf(3, [['SKU-1', null, 0]])];
    const [series] = buildFindingSeries([finding('SKU-1')], snaps);
    expect(series?.points.map((p) => p.quantity)).toEqual([12, 12, 0]);
  });

  it('uses only the finding location, and null where the SKU is absent', () => {
    const snaps = [
      snapshotOf(1, [['W', 'A', 5], ['W', 'B', 9]]),
      snapshotOf(2, [['W', 'A', 5], ['W', 'B', 9]]),
      snapshotOf(3, [['W', 'B', 9]]),
    ];
    const [series] = buildFindingSeries([finding('W', { detail: { location: 'A' } })], snaps);
    expect(series?.location).toBe('A');
    expect(series?.points.map((p) => p.quantity)).toEqual([5, 5, null]);
  });

  it('skips findings without a SKU', () => {
    expect(buildFindingSeries([finding('X', { sku: null })], [snapshotOf(1, [])])).toEqual([]);
  });
});

describe('renderSeriesSvg', () => {
  const pt = (day: number, quantity: number | null) => ({ id: `d${day}`, savedAt: `2026-09-0${day}T08:00:00.000Z`, quantity });

  it('draws one polyline for a continuous series and a dot per point', () => {
    const svg = renderSeriesSvg([pt(1, 10), pt(2, 10), pt(3, 0)], '#c0392b', 'chart');
    expect(svg.match(/<polyline/g)).toHaveLength(1);
    expect(svg.match(/<circle/g)).toHaveLength(3);
    expect(svg).toContain('<title>2026-09-03: 0</title>');
  });

  it('breaks the line at a missing value instead of drawing a drop to zero', () => {
    const svg = renderSeriesSvg([pt(1, 5), pt(2, null), pt(3, 5), pt(4, 5)], '#b58900', 'gap');
    // Only the 2-point run after the gap is long enough to be a line; the lone first point is a dot.
    expect(svg.match(/<polyline/g)).toHaveLength(1);
    expect(svg).toContain('no numeric quantity');
    expect(svg.match(/<circle/g)).toHaveLength(3);
  });

  it('handles an all-zero series without dividing by zero', () => {
    const svg = renderSeriesSvg([pt(1, 0), pt(2, 0), pt(3, 0)], '#555', 'zeros');
    expect(svg).not.toContain('NaN');
    expect(svg).not.toContain('Infinity');
  });
});

describe('renderSnapshotHtml', () => {
  const snaps = [snapshotOf(1, [['A-1', null, 12]]), snapshotOf(2, [['A-1', null, 12]]), snapshotOf(3, [['A-1', null, 0]])];

  it('renders a card with an inline SVG for each finding and no scripts', () => {
    const html = renderSnapshotHtml(resultOf([finding('A-1')]), snaps);
    expect(html).toContain('Snapshot check:');
    expect(html).toContain('<svg');
    expect(html).toContain('"A-1" reads 0'.replace(/"/g, '&quot;'));
    expect(html).not.toContain('<script');
  });

  it('escapes SKUs and messages coming from untrusted files', () => {
    const evil = '<script>alert(1)</script>';
    const html = renderSnapshotHtml(resultOf([finding(evil, { message: `"${evil}" & more` })]), snaps);
    expect(html).not.toContain(evil);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('explains when there are too few snapshots, and when nothing was found', () => {
    expect(renderSnapshotHtml(resultOf([], 2), snaps)).toContain('Need at least 3 snapshots');
    expect(renderSnapshotHtml(resultOf([]), snaps)).toContain('No time-series findings');
  });

  it('caps the number of charts', () => {
    const many = Array.from({ length: 60 }, (_, i) => finding(`S-${i}`));
    const html = renderSnapshotHtml(resultOf(many), snaps);
    expect(html.match(/<svg/g)).toHaveLength(50);
    expect(html).toContain('Showing the first 50 of 60 findings');
  });
});

describe('snapshot check --format html (CLI)', () => {
  let root = '';

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'invdoc-snaphtml-'));
    process.env['INVENTORY_DOCTOR_SNAPSHOT_DIR'] = root;
    const quantities = [12, 12, 0];
    for (const [i, quantity] of quantities.entries()) {
      await saveSnapshot('html-cli', [rec({ source: 'html-cli', sku: 'WIDGET', quantity })], new Date(Date.UTC(2026, 8, i + 1, 9, 0, 0)));
    }
  });

  afterAll(async () => {
    delete process.env['INVENTORY_DOCTOR_SNAPSHOT_DIR'];
    await rm(root, { recursive: true, force: true });
  });

  function run(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn('npx', ['tsx', 'src/cli.ts', ...args], { env: { ...process.env, INVENTORY_DOCTOR_SNAPSHOT_DIR: root } });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
      child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
      child.on('error', reject);
      child.on('close', (code) => resolve({ status: code, stdout, stderr }));
    });
  }

  it('prints an HTML page with a chart and still exits 1 on a critical finding', async () => {
    const out = await run(['snapshot', 'check', 'html-cli', '--format', 'html']);
    expect(out.status, out.stderr).toBe(1);
    expect(out.stdout.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(out.stdout).toContain('<svg');
    expect(out.stdout).toContain('WIDGET');
  }, 30_000);

  it('keeps the terminal format as the default', async () => {
    const out = await run(['snapshot', 'check', 'html-cli']);
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('[CRITICAL]');
    expect(out.stdout).not.toContain('<svg');
  }, 30_000);

  it('rejects an unknown format with exit 2', async () => {
    const out = await run(['snapshot', 'check', 'html-cli', '--format', 'pdf']);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain('--format must be terminal or html');
  }, 30_000);

  it('rejects an unknown --webhook-format with exit 2', async () => {
    const out = await run(['snapshot', 'check', 'html-cli', '--webhook-format', 'teams']);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain('--webhook-format must be one of');
  }, 30_000);
});
