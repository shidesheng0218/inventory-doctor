import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

vi.mock('../src/sources/manifest.js', () => ({
  describeSources: () => 'SENTINEL_SOURCE_DESCRIPTION',
  describeSourceArguments: () => 'SENTINEL_ARGUMENT_DESCRIPTION',
  sourceFlags: () => [],
  SOURCE_MANIFEST: { version: 1, sources: [] },
}));

describe('MCP source descriptions', () => {
  it('builds tool argument descriptions from the manifest', async () => {
    const { createMcpServer } = await import('../src/mcp.js');
    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mcp-description-test', version: '0.0.1' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const list = await client.listTools();
      const serialized = JSON.stringify(list.tools);
      expect(serialized).toContain('SENTINEL_SOURCE_DESCRIPTION');
    } finally {
      await Promise.allSettled([client.close(), server.close()]);
    }
  });
});
