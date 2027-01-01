const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

test('MCP requires Auth0 OAuth when AUTH_ENABLED=true', async (t) => {
  process.env.MCP_ENABLED = 'true';
  process.env.AUTH_ENABLED = 'true';
  process.env.AUTH0_CLIENT_ID = 'test-client';
  process.env.AUTH0_CLIENT_SECRET = 'test-secret';
  process.env.SESSION_SECRET = 'test-session-secret-for-local-tests-only';
  process.env.BASE_URL = 'https://timer.example';
  process.env.SQLITE_PATH = ':memory:';
  const { generateKeyPairSync, sign } = require('node:crypto');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keys = require('node:http').createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256' }] }));
  }).listen(0, '127.0.0.1');
  await once(keys, 'listening');
  t.after(() => keys.close());
  const iss = process.env.AUTH0_ISSUER_URL = `http://127.0.0.1:${keys.address().port}/`;
  const aud = process.env.MCP_RESOURCE_URL = 'https://timer.example/api/mcp';
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  function authorization(overrides = {}) {
    const claims = { iss, aud, exp: Math.floor(Date.now() / 1000) + 60, scope: 'read:remo', ...overrides };
    const data = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode(claims);
    return { Authorization: `Bearer ${data}.${sign('sha256', Buffer.from(data), privateKey).toString('base64url')}` };
  }
  const app = require('../dist/app').default;
  const { AppDataSource } = require('../dist/config/database');
  await AppDataSource.initialize();
  t.after(() => AppDataSource.destroy());
  await AppDataSource.runMigrations();

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = new URL(`http://127.0.0.1:${server.address().port}/api/mcp`);
  const headers = authorization();
  const metadataPath = '/.well-known/oauth-protected-resource/api/mcp';
  const metadata = await (await fetch(new URL(metadataPath, url))).json();
  assert.equal(metadata.resource, aud);
  assert.deepEqual(metadata.authorization_servers, [iss]);
  assert.deepEqual(metadata.scopes_supported, ['read:remo', 'write:remo']);
  const unauthorized = await fetch(url, { method: 'POST' });
  assert.equal(unauthorized.status, 401);
  assert.ok(unauthorized.headers.get('www-authenticate').includes(`resource_metadata="https://timer.example${metadataPath}"`));
  assert.ok(unauthorized.headers.get('www-authenticate').includes('scope="read:remo write:remo"'));
  for (const claims of [{ iss: 'https://other.example/' }, { aud: 'other' }, { exp: 1 }]) {
    assert.equal((await fetch(url, { headers: authorization(claims) })).status, 401);
  }
  assert.equal((await fetch(url, { headers: authorization({ scope: 'other' }) })).status, 403);
  assert.equal((await fetch(url, { headers: { Authorization: 'Bearer fake-token' } })).status, 401);
  assert.equal((await fetch(url, { headers: { ...headers, Origin: 'https://other.example' } })).status, 403);
  assert.equal((await fetch(url, { headers })).status, 405);

  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['get_schedule', 'list_appliances', 'list_devices', 'list_execution_logs', 'list_schedules']);
  const result = await client.callTool({ name: 'list_schedules', arguments: {} });
  assert.equal(result.content[0].text, '[]');

  const denied = await client.callTool({ name: 'delete_schedule', arguments: { id: 1 } });
  assert.equal(denied.isError, true);

  const writer = new Client({ name: 'writer', version: '1' });
  t.after(() => writer.close());
  await writer.connect(new StreamableHTTPClientTransport(url, {
    requestInit: { headers: authorization({ scope: 'read:remo write:remo' }) },
  }));
  assert.ok((await writer.listTools()).tools.some(tool => tool.name === 'control_appliance'));
  const invalid = await writer.callTool({ name: 'delete_schedule', arguments: { id: 1 } });
  assert.match(invalid.content[0].text, /スケジュールが見つかりません/);
});
