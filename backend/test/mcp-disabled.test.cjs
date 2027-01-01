const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

for (const flag of [undefined, 'false']) {
  test(`MCP endpoints return 404 with MCP_ENABLED=${flag}`, async (t) => {
    // dotenv によるローカルの設定の読み込みを避ける。
    t.mock.method(require('dotenv'), 'config', () => ({}));
    if (flag === undefined) delete process.env.MCP_ENABLED;
    else process.env.MCP_ENABLED = flag;
    process.env.SQLITE_PATH = ':memory:';
    process.env.AUTH_ENABLED = 'true';
    process.env.AUTH0_ISSUER_URL = 'https://issuer.example';
    process.env.AUTH0_CLIENT_ID = 'test-client';
    process.env.AUTH0_CLIENT_SECRET = 'test-secret';
    process.env.SESSION_SECRET = 'test-session-secret-for-local-tests-only';
    process.env.BASE_URL = 'https://timer.example';
    process.env.MCP_RESOURCE_URL = 'ignored-when-disabled';

    for (const path of ['../dist/app', '../dist/middleware/mcpAuth']) {
      delete require.cache[require.resolve(path)];
    }
    const app = require('../dist/app').default;
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const method of ['GET', 'POST']) {
      const response = await fetch(base + '/api/mcp', { method, redirect: 'manual' });
      assert.equal(response.status, 404);
      assert.equal(response.headers.has('www-authenticate'), false);
    }
    assert.equal((await fetch(base + '/.well-known/oauth-protected-resource/api/mcp')).status, 404);
    assert.equal((await fetch(base + '/api/health')).status, 200);
  });
}
