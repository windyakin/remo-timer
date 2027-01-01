const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

test('MCP works without OAuth configuration when AUTH_ENABLED=false', async (t) => {
  process.env.MCP_ENABLED = 'true';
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
  assert.equal(tools.length, 11);
  for (const tool of tools) {
    assert.ok(tool.description, tool.name);
    for (const [key, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
      assert.ok(schema.description, `${tool.name}.${key}`);
    }
  }
  const create = tools.find(tool => tool.name === 'create_schedule');
  assert.ok(create.inputSchema.properties.cronExpression.description.includes(
    Intl.DateTimeFormat().resolvedOptions().timeZone
  ));
  const { AppDataSource } = require('../dist/config/database');
  await AppDataSource.initialize();
  t.after(() => AppDataSource.destroy());
  await AppDataSource.runMigrations();
  const { natureApiService } = require('../dist/services/NatureApiService');
  const { schedulerService } = require('../dist/services/SchedulerService');
  const execute = t.mock.method(natureApiService, 'executeAction', async () => {});
  const load = t.mock.method(natureApiService, 'getAppliances', async () => [
    { id: 'lamp', nickname: '照明', type: 'LIGHT', light: { state: { power: 'on' }, buttons: [{ name: 'on' }] } },
    { id: 'tv', nickname: 'TV', type: 'TV', tv: { state: { input: 'HDMI' }, buttons: [{ name: 'power' }] } },
    { id: 'ir', nickname: 'IR', type: 'IR', signals: [{ id: 'signal' }] },
    { id: 'ac', nickname: 'AC', type: 'AC', aircon: { range: { modes: { cool: { temp: ['25'] } } } } },
  ]);
  async function call(name, args = {}) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }

  async function reject(name, args) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true, JSON.stringify({ name, args }));
  }

  assert.equal((await call('list_appliances'))[0].buttons[0].name, 'on');
  const devices = [{ id: 'remo', newest_events: { te: { val: 23, created_at: '2026-01-01T00:00:00Z' } } }];
  t.mock.method(natureApiService, 'getDevices', async () => devices);
  assert.deepEqual(await call('list_devices'), devices);
  const cached = await call('list_appliances');
  assert.equal(cached[0].state.power, 'on');
  assert.equal(cached[1].state.input, 'HDMI');
  assert.equal(load.mock.callCount(), 1);
  await call('list_appliances', { refresh: true });
  assert.equal(load.mock.callCount(), 2);
  const lamp = { applianceId: 'lamp', action: { type: 'LIGHT', button: 'on' } };
  for (const args of [
    { ...lamp, applianceId: 'unknown' },
    { ...lamp, action: { type: 'LIGHT', button: 'invalid' } },
    { ...lamp, action: { type: 'IR', signal_id: 'signal' } },
    { ...lamp, action: { type: 'TV', button: 'power' } },
    { applianceId: 'ac', action: { type: 'AC', operation_mode: 'cool', temperature: '99' } },
  ]) {
    assert.equal((await client.callTool({ name: 'control_appliance', arguments: args })).isError, true);
  }
  assert.equal(execute.mock.callCount(), 0);
  for (const args of [
    { ...lamp, unexpected: true },
    { ...lamp, action: { ...lamp.action, signal_id: 'signal' } },
    { applianceId: 'ac', action: { type: 'AC' } },
    { applianceId: 'ac', action: { type: 'AC', operation_mode: 'unknown' } },
    { applianceId: 'ac', action: { type: 'AC', operation_mode: 'cool', temperature: 25 } },
    { applianceId: 'ac', action: { type: 'AC', operation_mode: 'cool', air_volume: 'unknown' } },
  ]) await reject('control_appliance', args);
  assert.equal(execute.mock.callCount(), 0);
  const commands = [
    lamp,
    { applianceId: 'tv', action: { type: 'TV', button: 'power' } },
    { applianceId: 'ir', action: { type: 'IR', signal_id: 'signal' } },
    { applianceId: 'ac', action: { type: 'AC', operation_mode: 'cool', temperature: '25' } },
  ];
  for (const command of commands) await call('control_appliance', command);
  assert.deepEqual(execute.mock.calls.map(c => c.arguments), commands.map(c => [c.applianceId, c.action]));
  assert.equal(load.mock.callCount(), commands.length + 1);

  const oneTime = { ...lamp, scheduleType: 'once', executeAt: new Date(Date.now() + 30 * 86400000).toISOString() };
  const invalid = await client.callTool({ name: 'create_schedule', arguments: { ...oneTime, executeAt: '2020-01-01T00:00:00Z' } });
  assert.equal(invalid.isError, true);
  const recurring = { ...lamp, scheduleType: 'recurring', cronExpression: '0 8 * * 1-5' };
  for (const args of [
    { ...lamp, scheduleType: 'once' },
    { ...oneTime, executeAt: '2030-02-30T12:00:00Z' },
    { ...oneTime, executeAt: '2030-01-01T12:00:00' },
    { ...oneTime, cronExpression: recurring.cronExpression },
    { ...recurring, executeAt: oneTime.executeAt },
    { ...recurring, cronExpression: '0 8 31 2 *' },
    { ...recurring, cronExpression: '0 8 * * 8' },
    { ...recurring, cronExpression: '0 0 8 * * *' },
  ]) await reject('create_schedule', args);
  assert.deepEqual(await call('list_schedules'), []);
  const { id } = await call('create_schedule', oneTime);
  t.after(() => schedulerService.removeSchedule(id));
  assert.equal((await call('list_schedules'))[0].applianceName, '照明');
  assert.equal((await call('set_schedule_enabled', { id, enabled: false })).isEnabled, false);
  const renamed = await call('update_schedule', { id, name: '朝の照明' });
  assert.deepEqual(renamed.action, lamp.action);
  assert.equal(renamed.executeAt, oneTime.executeAt);
  assert.equal(renamed.isEnabled, false);
  assert.deepEqual(await call('get_schedule', { id }), renamed);
  await reject('update_schedule', { id });
  await reject('update_schedule', { id, executeAt: '2020-01-01T00:00:00Z' });
  await reject('update_schedule', { id, applianceId: 'tv' });
  await reject('update_schedule', { id, cronExpression: '0 8 * * *' });
  await reject('set_schedule_enabled', { id, enabled: 'false' });
  assert.deepEqual(await call('get_schedule', { id }), renamed);
  const missingTime = await client.callTool({ name: 'update_schedule', arguments: { id, scheduleType: 'recurring' } });
  assert.equal(missingTime.isError, true);
  assert.equal((await call('toggle_schedule', { id })).isEnabled, true);
  assert.equal((await call('toggle_schedule', { id })).isEnabled, false);
  const updated = await call('update_schedule', { id, scheduleType: 'recurring', cronExpression: '0 8 * * *' });
  assert.equal(updated.name, '朝の照明');
  assert.equal(updated.executeAt, null);
  assert.equal((await call('update_schedule', { id, name: null })).name, null);

  const { Schedule } = require('../dist/entities/Schedule');
  const repository = AppDataSource.getRepository(Schedule);
  // REST API 経由で不正な値が保存された場合も、再開時に拒否する。
  await repository.update(id, { cronExpression: 'invalid' });
  await reject('set_schedule_enabled', { id, enabled: true });
  assert.equal((await call('get_schedule', { id })).isEnabled, false);
  await repository.update(id, { cronExpression: recurring.cronExpression, action: { type: 'LIGHT', button: 'unknown' } });
  await reject('toggle_schedule', { id });
  assert.equal((await call('get_schedule', { id })).isEnabled, false);
  await repository.update(id, {
    applianceId: 'ac',
    action: { type: 'AC', operation_mode: 'cool', temperature: '25', air_direction: '' },
  });
  const resumed = await call('set_schedule_enabled', { id, enabled: true });
  assert.deepEqual(resumed.action, { type: 'AC', operation_mode: 'cool', temperature: '25' });
  await call('set_schedule_enabled', { id, enabled: false });
  await call('update_schedule', { id, ...lamp });

  const { ExecutionLog } = require('../dist/entities/ExecutionLog');
  const entry = { applianceName: '照明', applianceType: 'LIGHT' };
  await AppDataSource.getRepository(ExecutionLog).insert([
    { ...entry, scheduleId: id, status: 'success' },
    { ...entry, scheduleId: null, status: 'failed' },
  ]);
  const page = await call('list_execution_logs', { limit: 1, offset: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.logs.length, 1);
  assert.equal(page.logs[0].schedule.id, id);
  const filtered = await call('list_execution_logs', { scheduleId: id });
  assert.equal(filtered.total, 1);
  assert.equal(filtered.logs[0].status, 'success');
  const rest = await fetch(new URL('/api/logs/schedule/' + id, url));
  assert.deepEqual(await rest.json(), filtered);
  assert.equal(updated.isEnabled, false);
  assert.equal((await call('set_schedule_enabled', { id, enabled: true })).isEnabled, true);
  await reject('list_devices', { id: 'unknown' });
  await reject('list_schedules', { enabled: true });
  await reject('list_execution_logs', { limit: 0 });
  await reject('list_execution_logs', { offset: -1 });
  await reject('get_schedule', { id: 1.5 });
  await reject('delete_schedule', { id: 0 });
  assert.deepEqual(await call('delete_schedule', { id }), { deleted: id });
  assert.deepEqual(await call('list_schedules'), []);
  assert.equal(execute.mock.callCount(), commands.length);
});
