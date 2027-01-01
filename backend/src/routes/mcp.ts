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
    inputSchema: z.strictObject({}),
    description: '有効・無効を含む全予約を作成日時の降順で返します。名前や対象家電から予約を探し、変更や履歴の照会には該当する id を使います。',
    annotations: readOnly,
  }, () => runOperation(() => AppDataSource.getRepository(Schedule).find({ order: { createdAt: 'DESC' } })));

  server.registerTool('get_schedule', {
    description: '予約 ID から対象家電、操作内容、実行条件、有効状態を確認します。ID が不明なときは list_schedules で検索してください。',
    inputSchema: scheduleId,
    annotations: readOnly,
  }, ({ id }) => runOperation(() => findSchedule(id)));

  server.registerTool('list_execution_logs', {
    description: '予約が実行されたかを調べるときに使います。実行日時の降順で logs と総件数 total を返します。成否は status、失敗理由は errorMessage で確認できます。即時操作は記録されません。',
    annotations: readOnly,
    inputSchema: z.strictObject({
      scheduleId: scheduleId.shape.id.optional().describe('list_schedules が返す予約 ID。省略すると削除済み予約の履歴も含む全件が対象'),
      limit: z.int().positive().optional().describe('1回の取得件数。既定は全体で100件、予約指定時は50件'),
      offset: z.int().nonnegative().optional().describe('先頭から読み飛ばす件数。既定は0。次のページでは前回の limit を加算'),
    }),
  }, input => runOperation(() => listExecutionLogs(input)));

  server.registerTool('list_devices', {
    inputSchema: z.strictObject({}),
    description: 'Remo 本体ごとの最新のセンサー情報を返します。newest_events の te は温度、hu は湿度、il は照度、mo は人感です。各項目の val と created_at を確認してください。家電の操作用 ID は list_appliances で取得します。',
    annotations: readOnly,
  }, () => runOperation(() => natureApiService.getDevices()));

  server.registerTool('list_appliances', {
    description: '家電を操作・予約する前に、nickname から対象を探し、id と対応する操作を確認します。エアコンの設定は settings、対応範囲は aircon.range、テレビ・照明の状態は state、ボタンは buttons、学習済み信号は signals に含まれます。',
    annotations: readOnly,
    inputSchema: z.strictObject({ refresh: z.boolean().optional().describe('true でキャッシュを使わずに Nature API から再取得。省略時はキャッシュを利用') }),
  }, ({ refresh }) => runOperation(async () => {
    const appliances = await applianceCacheService.getAppliances(refresh);
    return appliances.map(({ id, nickname, type, settings, aircon, tv, light, signals }) => ({
      id, nickname, type, settings, aircon, buttons: tv?.buttons ?? light?.buttons,
      state: tv?.state ?? light?.state, signals,
    }));
  }));

  if (!canWrite) return server;

  server.registerTool('control_appliance', {
    description: '指定した家電に今すぐ操作を送信します。list_appliances で対象と操作を確認してください。成功は送信処理の完了を示します。電源切替などは再送すると状態が再び変わるため、結果が不明な場合は自動で再試行しないでください。',
    inputSchema: commandSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  }, input => runOperation(() => controlAppliance(input)));

  server.registerTool('create_schedule', {
    description: '家電を後で操作する予約を有効な状態で新規作成し、予約 ID を含む登録内容を返します。単発は executeAt、繰り返しは cronExpression のみを指定してください。呼び出すたびに別の予約が作成されます。',
    inputSchema: scheduleSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, input => runOperation(() => writeSchedule(input)));

  server.registerTool('update_schedule', {
    description: '既存の予約を部分更新します。id と変更項目を指定してください。省略した項目と有効状態は維持されます。action は全体を置き換えるため、必要な設定を get_schedule で確認してください。予約種別を変える場合は新しい実行条件も必要です。',
    inputSchema: updateSchema,
  }, input => runOperation(() => writeSchedule(input)));

  server.registerTool('set_schedule_enabled', {
    description: '予約を一時停止または再開します。現在の状態にかかわらず enabled の値に設定し、変更後の予約を返します。家電への即時送信は行いません。',
    inputSchema: scheduleId.extend({ enabled: z.boolean().describe('true で予約を有効化、false で一時停止') }),
  }, ({ id, enabled }) => runOperation(() => setScheduleEnabled(id, enabled)));

  server.registerTool('toggle_schedule', {
    description: '予約の有効・無効を1回反転し、変更後の予約を返します。再実行すると元に戻ります。停止・再開のどちらかが決まっている場合は set_schedule_enabled を使ってください。',
    inputSchema: scheduleId,
    annotations: { readOnlyHint: false, idempotentHint: false },
  }, ({ id }) => runOperation(() => setScheduleEnabled(id)));

  server.registerTool('delete_schedule', {
    description: '指定した予約を削除し、削除した ID を返します。元に戻せないため、対象を get_schedule で確認してください。一時停止には set_schedule_enabled を使います。',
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
