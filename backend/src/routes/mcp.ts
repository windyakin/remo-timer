import type { IncomingMessage } from 'node:http';
import { Router, json } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AppDataSource } from '../config/database';
import { Schedule } from '../entities/Schedule';
import { applianceCacheService } from '../services/ApplianceCacheService';

import { z } from 'zod';
import { natureApiService } from '../services/NatureApiService';
import { listExecutionLogs } from '../services/ExecutionLogService';
import {
  commandSchema, controlAppliance, deleteSchedule, OperationError, scheduleId,
  findSchedule, scheduleSchema, setScheduleEnabled, updateSchema, writeSchedule,
} from '../services/McpOperations';

const router = Router();

async function runOperation(operation: () => Promise<unknown>) {
  try {
    const result = await operation();
    return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
  } catch (error) {
    const text = error instanceof OperationError ? error.message : '操作の結果を確認できませんでした。再実行前に状態を確認してください';
    if (!(error instanceof OperationError)) console.error('MCP operation failed', error);
    return { isError: true, content: [{ type: 'text' as const, text }] };
  }
}

function createServer(canWrite: boolean) {
  const server = new McpServer({ name: 'remo-timer', version: '1.0.0' });

  const readOnly = { readOnlyHint: true };

  server.registerTool('list_schedules', {
    description: '登録済みのスケジュールを新しい順に取得', annotations: readOnly,
  }, () => runOperation(() => AppDataSource.getRepository(Schedule).find({ order: { createdAt: 'DESC' } })));

  server.registerTool('get_schedule', {
    description: 'ID で指定した予約を取得', inputSchema: scheduleId, annotations: readOnly,
  }, ({ id }) => runOperation(() => findSchedule(id)));

  server.registerTool('list_execution_logs', {
    description: '予約の実行履歴を新しい順に取得。scheduleId で絞り込み可能',
    annotations: readOnly,
    inputSchema: z.strictObject({
      scheduleId: scheduleId.shape.id.optional(),
      limit: z.int().positive().optional(),
      offset: z.int().nonnegative().optional(),
    }),
  }, input => runOperation(() => listExecutionLogs(input)));

  server.registerTool('list_devices', {
    description: 'Remo 本体と最新センサー値・取得日時を取得。newest_events の te は温度、hu は湿度、il は照度、mo は人感',
    annotations: readOnly,
  }, () => runOperation(() => natureApiService.getDevices()));

  server.registerTool('list_appliances', {
    description: '家電一覧と設定、テレビ・照明の状態を取得。refresh=true でキャッシュを更新',
    annotations: readOnly,
    inputSchema: z.strictObject({ refresh: z.boolean().optional() }),
  }, ({ refresh }) => runOperation(async () => {
    const appliances = await applianceCacheService.getAppliances(refresh);
    return appliances.map(({ id, nickname, type, settings, aircon, tv, light, signals }) => ({
      id, nickname, type, settings, aircon, buttons: tv?.buttons ?? light?.buttons,
      state: tv?.state ?? light?.state, signals,
    }));
  }));

  if (!canWrite) return server;

  server.registerTool('control_appliance', {
    description: '家電を即時操作。list_appliances の id と対応するボタン名、信号 ID、運転設定を使用',
    inputSchema: commandSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  }, input => runOperation(() => controlAppliance(input)));

  server.registerTool('create_schedule', {
    description: '家電の単発または繰り返し予約を有効な状態で作成',
    inputSchema: scheduleSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, input => runOperation(() => writeSchedule(input)));

  server.registerTool('update_schedule', {
    description: '指定した予約項目のみ変更。action は指定時に全置換。予約種別を変更する場合は新しい実行時刻も指定',
    inputSchema: updateSchema,
  }, input => runOperation(() => writeSchedule(input)));

  server.registerTool('set_schedule_enabled', {
    description: '予約を有効化または無効化',
    inputSchema: scheduleId.extend({ enabled: z.boolean() }),
  }, ({ id, enabled }) => runOperation(() => setScheduleEnabled(id, enabled)));

  server.registerTool('toggle_schedule', {
    description: '予約の有効・無効を反転。状態を指定する場合は set_schedule_enabled を使用',
    inputSchema: scheduleId,
    annotations: { readOnlyHint: false, idempotentHint: false },
  }, ({ id }) => runOperation(() => setScheduleEnabled(id)));

  server.registerTool('delete_schedule', {
    description: '指定した予約を削除',
    inputSchema: scheduleId,
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, ({ id }) => runOperation(() => deleteSchedule(id)));
  return server;
}

router.post('/', json(), async (req, res) => {
  const server = createServer(res.locals.canWrite === true);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.once('close', () => void server.close());
  await server.connect(transport);
  // Express JWT と MCP SDK では req.auth の形式が異なるため、検証済み JWT は渡さない。
  delete req.auth;
  const incoming: IncomingMessage = req;
  await transport.handleRequest(incoming, res, req.body);
});

router.all('/', (_req, res) => {
  res.set('Allow', 'POST').sendStatus(405);
});

export default router;
