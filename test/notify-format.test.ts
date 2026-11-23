import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWebhookBody, detectWebhookFormat, sendWebhook, type WebhookPayload } from '../src/notify.js';
import { loadConfig } from '../src/config.js';

const payload: WebhookPayload = {
  name: 'shop',
  critical: 2,
  warning: 1,
  findings: [
    { severity: 'critical', message: '"A-1" was stocked but reads 0' },
    { severity: 'warning', message: '"B-2" dropped from 20 to 5' },
  ],
};

describe('detectWebhookFormat', () => {
  it('recognizes Slack and Discord webhook hosts', () => {
    expect(detectWebhookFormat('https://hooks.slack.com/services/T000/B000/XXXX')).toBe('slack');
    expect(detectWebhookFormat('https://discord.com/api/webhooks/123/abc')).toBe('discord');
    expect(detectWebhookFormat('https://ptb.discord.com/api/webhooks/123/abc')).toBe('discord');
    expect(detectWebhookFormat('https://discordapp.com/api/webhooks/123/abc')).toBe('discord');
  });

  it('falls back to generic for other hosts, non-webhook Discord paths and invalid URLs', () => {
    expect(detectWebhookFormat('https://example.com/hook')).toBe('generic');
    expect(detectWebhookFormat('https://discord.com/channels/1/2')).toBe('generic');
    expect(detectWebhookFormat('https://hooks.slack.com.evil.example/x')).toBe('generic');
    expect(detectWebhookFormat('not a url')).toBe('generic');
  });
});

describe('buildWebhookBody', () => {
  it('leaves the generic payload untouched', () => {
    expect(buildWebhookBody('generic', payload)).toBe(payload);
  });

  it('builds a Slack body with a text fallback and the findings', () => {
    const body = buildWebhookBody('slack', payload) as { text: string; blocks: Array<{ text: { text: string } }> };
    expect(body.text).toContain('2 critical, 1 warning');
    expect(body.blocks[1]?.text.text).toContain('[CRITICAL] "A-1" was stocked but reads 0');
    expect(body.blocks[1]?.text.text).toContain('[WARNING]');
  });

  it('escapes Slack control characters coming from untrusted SKU text', () => {
    const body = buildWebhookBody('slack', {
      ...payload,
      findings: [{ severity: 'critical', message: '"<!channel> <http://x|click>" & more' }],
    }) as { blocks: Array<{ text: { text: string } }> };
    const text = body.blocks[1]?.text.text ?? '';
    expect(text).not.toContain('<!channel>');
    expect(text).toContain('&lt;!channel&gt;');
    expect(text).toContain('&amp; more');
  });

  it('builds a Discord body that cannot ping anyone', () => {
    const body = buildWebhookBody('discord', {
      ...payload,
      findings: [{ severity: 'critical', message: '"@everyone" reads 0' }],
    }) as { content: string; allowed_mentions: { parse: string[] }; embeds: Array<{ description: string }> };
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.embeds[0]?.description).toContain('@everyone');
    expect(body.content).toContain('2 critical');
  });

  it('lists at most 10 findings and says how many were left out', () => {
    const many: WebhookPayload = {
      ...payload,
      findings: Array.from({ length: 25 }, (_, i) => ({ severity: 'critical', message: `SKU-${i} reads 0` })),
    };
    const slack = buildWebhookBody('slack', many) as { blocks: Array<{ text: { text: string } }> };
    expect(slack.blocks[1]?.text.text).toContain('SKU-9 reads 0');
    expect(slack.blocks[1]?.text.text).not.toContain('SKU-10 reads 0');
    expect(slack.blocks[1]?.text.text).toContain('and 15 more');
  });

  it('keeps Discord fields inside the service limits', () => {
    const long: WebhookPayload = {
      ...payload,
      findings: Array.from({ length: 10 }, () => ({ severity: 'critical', message: 'x'.repeat(2000) })),
    };
    const body = buildWebhookBody('discord', long) as { content: string; embeds: Array<{ description: string }> };
    expect(body.content.length).toBeLessThanOrEqual(2000);
    expect(body.embeds[0]?.description.length).toBeLessThanOrEqual(4096);
  });
});

describe('sendWebhook format selection', () => {
  let server: Server;
  let url = '';
  let bodies: unknown[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let data = '';
      req.on('data', (chunk: Buffer) => (data += chunk.toString('utf8')));
      req.on('end', () => {
        bodies.push(JSON.parse(data));
        res.writeHead(200);
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('sends the generic payload for an unrecognized host under "auto"', async () => {
    bodies = [];
    await sendWebhook(url, payload);
    expect(bodies).toEqual([payload]);
  });

  it('honors an explicit format regardless of the host', async () => {
    bodies = [];
    await sendWebhook(url, payload, { format: 'slack' });
    await sendWebhook(url, payload, { format: 'discord' });
    expect(bodies[0]).toHaveProperty('blocks');
    expect(bodies[1]).toHaveProperty('embeds');
  });
});

describe('notify.webhookFormat config', () => {
  async function configWith(notify: unknown): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'invdoc-notify-config-'));
    const path = join(dir, 'inventory-doctor.json');
    await writeFile(path, JSON.stringify({ stores: [], notify }));
    return path;
  }

  it('accepts a known format', async () => {
    const config = await loadConfig(await configWith({ webhookUrl: 'https://hooks.slack.com/x', webhookFormat: 'slack' }));
    expect(config.notify?.webhookFormat).toBe('slack');
  });

  it('rejects an unknown format', async () => {
    await expect(loadConfig(await configWith({ webhookFormat: 'teams' }))).rejects.toThrow(/notify\.webhookFormat must be one of/);
  });
});
