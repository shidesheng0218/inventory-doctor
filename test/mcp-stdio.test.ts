import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Real child process over stdio — unlike the InMemoryTransport tests, this
// exercises the actual `cli.ts mcp` entry, JSON-RPC framing on stdout and the
// stderr-only logging discipline.
describe('MCP stdio transport (real child process)', () => {
  it('initializes, lists tools, calls tools and keeps stdout protocol-clean', async () => {
    const tsx = join('node_modules', '.bin', 'tsx');
    const transport = new StdioClientTransport({
      command: tsx,
      args: ['src/cli.ts', 'mcp'],
      cwd: process.cwd(),
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const client = new Client({ name: 'stdio-test-client', version: '0.0.1' });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
        'diff_inventory', 'explain_sku', 'fix_export', 'inventory_health', 'sku_history', 'snapshot_check',
      ]);

      const diffResult = await client.callTool({
        name: 'diff_inventory',
        arguments: {
          sourceA: 'fixtures/shopify-store-a.csv',
          sourceB: 'fixtures/shopify-store-b.csv',
          maxFindings: 2,
        },
      });
      const diffContent = (diffResult as { content: Array<{ type: string; text?: string }> }).content;
      expect(diffContent[0]?.type).toBe('text');
      const diff = JSON.parse(diffContent[0]?.text ?? '');
      expect(diff.sources).toEqual(['shopify-store-a', 'shopify-store-b']);
      expect(diff.findings).toHaveLength(2);
      expect(diff.findingsTruncated).toBe(true);

      const explainResult = await client.callTool({
        name: 'explain_sku',
        arguments: {
          sku: 'OVER-1',
          sources: ['fixtures/shopify-store-a.csv', 'fixtures/shopify-store-b.csv'],
        },
      });
      const explainContent = (explainResult as { content: Array<{ type: string; text?: string }> }).content;
      const explained = JSON.parse(explainContent[0]?.text ?? '');
      expect(explained.found).toBe(true);
      expect(explained.findings.some((finding: { rule: string }) => finding.rule === 'oversell-risk')).toBe(true);
    } finally {
      await client.close();
    }
    expect(stderr).toContain('inventory-doctor MCP server running on stdio');
  }, 30_000);
});
