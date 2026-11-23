export interface WebhookPayload {
  name: string;
  critical: number;
  warning: number;
  findings: Array<{ severity: string; message: string }>;
}

// "generic" posts WebhookPayload as-is. "slack" and "discord" reshape it for
// those services' incoming-webhook APIs. "auto" picks by hostname.
export type WebhookFormat = 'generic' | 'slack' | 'discord';
export type WebhookFormatSetting = WebhookFormat | 'auto';
export const WEBHOOK_FORMATS: readonly WebhookFormatSetting[] = ['auto', 'generic', 'slack', 'discord'];

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_LISTED_FINDINGS = 10;
const SLACK_SECTION_LIMIT = 3000;
const DISCORD_CONTENT_LIMIT = 2000;
const DISCORD_DESCRIPTION_LIMIT = 4096;

export function detectWebhookFormat(url: string): WebhookFormat {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'generic';
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'hooks.slack.com') return 'slack';
  const isDiscordHost = host === 'discord.com' || host === 'discordapp.com' || host.endsWith('.discord.com') || host.endsWith('.discordapp.com');
  if (isDiscordHost && parsed.pathname.startsWith('/api/webhooks/')) return 'discord';
  return 'generic';
}

function truncate(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

// Slack treats &, < and > as control characters (<!channel>, <http://x|y>), and
// finding messages embed SKUs from untrusted files, so escape them.
function escapeSlack(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function summaryLine(payload: WebhookPayload): string {
  return `inventory-doctor: ${payload.critical} critical, ${payload.warning} warning finding(s) in "${payload.name}"`;
}

function findingLines(payload: WebhookPayload, escape: (s: string) => string): string {
  const listed = payload.findings.slice(0, MAX_LISTED_FINDINGS);
  const lines = listed.map((f) => `• [${f.severity.toUpperCase()}] ${escape(f.message)}`);
  const hidden = payload.findings.length - listed.length;
  if (hidden > 0) lines.push(`…and ${hidden} more finding(s)`);
  return lines.join('\n');
}

export function buildWebhookBody(format: WebhookFormat, payload: WebhookPayload): unknown {
  if (format === 'slack') {
    const text = escapeSlack(summaryLine(payload));
    return {
      text,
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: `*${text}*` } },
        { type: 'section', text: { type: 'mrkdwn', text: truncate(findingLines(payload, escapeSlack), SLACK_SECTION_LIMIT) } },
      ],
    };
  }
  if (format === 'discord') {
    return {
      content: truncate(summaryLine(payload), DISCORD_CONTENT_LIMIT),
      // SKUs in messages come from untrusted files: never let them ping anyone.
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: `Critical findings: ${payload.name}`,
          description: truncate(findingLines(payload, (s) => s), DISCORD_DESCRIPTION_LIMIT),
          color: 0xc0392b,
        },
      ],
    };
  }
  return payload;
}

// POST a JSON alert. Any failure — network error, abort, non-2xx — throws to
// the caller; the CLI layer decides how loudly to complain (stderr warning,
// never a changed exit code).
export async function sendWebhook(
  url: string,
  payload: WebhookPayload,
  options: { timeoutMs?: number; format?: WebhookFormatSetting } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const setting = options.format ?? 'auto';
  const format = setting === 'auto' ? detectWebhookFormat(url) : setting;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildWebhookBody(format, payload)),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`webhook POST failed with HTTP ${response.status}`);
    }
  } catch (err) {
    // The webhook URL is often itself the bearer secret (Slack incoming
    // webhooks), so it must never surface in an error message that the CLI
    // prints to stderr.
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith('webhook POST failed')) throw err;
    const safe = message.split(url).join('[redacted]');
    const name = err instanceof Error ? err.name : 'Error';
    throw new Error(`webhook POST failed: ${name}: ${safe}`);
  } finally {
    clearTimeout(timer);
  }
}
