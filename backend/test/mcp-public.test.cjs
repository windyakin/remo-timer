const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

test('MCP works without OAuth configuration when AUTH_ENABLED=false', async (t) => {
  process.env.AUTH_ENABLED = 'false';
  process.env.SQLITE_PATH = ':memory:';
  process.env.AUTH0_ISSUER_URL = '';
  process.env.MCP_RESOURCE_URL = '';
  process.env.BASE_URL = 'http://localhost:5173';
  const app = require('../dist/app').default;
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = new URL(`http://127.0.0.1:${server.address().port}/api/mcp`);
  const metadata = new URL('/.well-known/oauth-protected-resource/api/mcp', url);
  assert.equal((await fetch(metadata)).status, 404);
  assert.equal((await fetch(url, { headers: { Origin: 'https://other.example' } })).status, 403);

  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['list_appliances', 'list_schedules']);
});
