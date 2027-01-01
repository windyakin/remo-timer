import cron from 'node-cron';
import { z } from 'zod';
import { AppDataSource } from '../config/database';
import { Schedule } from '../entities/Schedule';
import { applianceCacheService } from './ApplianceCacheService';
import { natureApiService } from './NatureApiService';
import { schedulerService } from './SchedulerService';

const value = z.string().trim().min(1);
const action = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('AC'),
    operation_mode: value.optional().describe('aircon.range.modes のキー。省略時は現在のモードで設定値を検証'),
    temperature: value.optional().describe('指定モードの temp から選ぶ温度の文字列（例 "25"）'),
    air_volume: value.optional().describe('指定モードの vol から選ぶ風量'),
    air_direction: value.optional().describe('指定モードの dir から選ぶ上下風向'),
    air_direction_h: value.optional().describe('指定モードの dirh から選ぶ左右風向'),
    button: value.optional().describe('停止は power-off、運転時は省略'),
  }),
  z.strictObject({ type: z.literal('TV'), button: value.describe('対象家電の buttons[].name をそのまま指定') }),
  z.strictObject({ type: z.literal('LIGHT'), button: value.describe('対象家電の buttons[].name をそのまま指定') }),
  z.strictObject({ type: z.literal('IR'), signal_id: value.describe('対象家電に登録された signals[].id') }),
]).describe('操作の種類を type で指定。AC は設定を1つ以上、TV と LIGHT は button、IR は signal_id が必要');

export const commandSchema = z.strictObject({
  applianceId: value.describe('list_appliances で取得した対象家電の id'),
  action,
});
export const scheduleId = z.strictObject({
  id: z.int().positive().describe('list_schedules または create_schedule が返す予約の id'),
});
export const scheduleSchema = commandSchema.extend({
  name: value.max(255).optional().describe('予約を識別するための表示名'),
  scheduleType: z.enum(['once', 'recurring']).describe('once は単発、recurring は繰り返し'),
  executeAt: z.iso.datetime({ offset: true }).optional().describe('once 用の未来日時。UTC または時差付きの ISO 8601 形式（例 2030-01-01T08:00:00+09:00）'),
  cronExpression: value.max(100).optional().describe(
    `recurring 用の cron 式。サーバー時刻（${Intl.DateTimeFormat().resolvedOptions().timeZone}）で分 時 日 月 曜日の順。毎朝8時は 0 8 * * *`
  ),
});

export class OperationError extends Error {}

async function resolveAppliance({ applianceId, action }: z.infer<typeof commandSchema>) {
  const appliances = await applianceCacheService.getAppliances();
  const appliance = appliances.find(item => item.id === applianceId);
  if (!appliance) throw new OperationError('家電が見つかりません');

  if (action.type === 'IR') {
    if (!appliance.signals?.some(signal => signal.id === action.signal_id)) {
      throw new OperationError('この家電に登録されていない信号です');
    }
    return appliance;
  }
  if (appliance.type !== action.type) throw new OperationError('家電の種類が一致しません');
  if (action.type === 'AC') {
    const range = appliance.aircon?.range;
    if (Object.keys(action).length === 1) throw new OperationError('エアコンの操作内容が必要です');
    if (action.button && action.button !== 'power-off' && !range?.fixedButtons?.includes(action.button)) {
      throw new OperationError('未対応のエアコンボタンです');
    }
    const mode = action.operation_mode ?? appliance.settings?.mode;
    const modes = range?.modes;
    const options = modes && mode && Object.hasOwn(modes, mode) ? modes[mode] : undefined;
    if (action.operation_mode && !options) throw new OperationError('未対応の運転モードです');
    for (const [key, setting] of [
      ['temp', action.temperature], ['vol', action.air_volume],
      ['dir', action.air_direction], ['dirh', action.air_direction_h],
    ] as const) {
      if (setting && !options?.[key]?.includes(setting)) {
        throw new OperationError(`運転モードと設定値を確認してください (${key})`);
      }
    }
  } else {
    const buttons = action.type === 'TV' ? appliance.tv?.buttons : appliance.light?.buttons;
    if (!buttons?.some(button => button.name === action.button)) {
      throw new OperationError('この家電に登録されていないボタンです');
    }
  }
  return appliance;
}

export async function controlAppliance(command: z.infer<typeof commandSchema>) {
  await resolveAppliance(command);
  await natureApiService.executeAction(command.applianceId, command.action);
  await applianceCacheService.invalidateCache();
  return { success: true };
}

const schedules = AppDataSource.getRepository(Schedule);

export async function findSchedule(id: number) {
  const schedule = await schedules.findOneBy({ id });
  if (!schedule) throw new OperationError('スケジュールが見つかりません');
  return schedule;
}

function validateTiming(schedule: Schedule, requireFuture: boolean) {
  const { scheduleType, executeAt, cronExpression } = schedule;
  if (scheduleType === 'once') {
    if (!executeAt || !Number.isFinite(executeAt.getTime()) || cronExpression != null) {
      throw new OperationError('単発実行には executeAt のみ指定してください');
    }
    if (requireFuture && executeAt.getTime() <= Date.now()) {
      throw new OperationError('未来の実行日時を指定してください');
    }
  } else if (scheduleType !== 'recurring' || executeAt != null || !cronExpression ||
      cronExpression.split(/\s+/).length !== 5 || !cron.validate(cronExpression)) {
    throw new OperationError('繰り返し実行には有効な5フィールドの cronExpression のみ指定してください');
  }
}

async function validateScheduleAction(schedule: Schedule) {
  // Web 画面で保存したエアコンの未指定項目は空文字になる場合がある。
  const action = schedule.action?.type === 'AC'
    ? Object.fromEntries(Object.entries(schedule.action).filter(([, setting]) => setting !== ''))
    : schedule.action;
  const command = commandSchema.safeParse({ applianceId: schedule.applianceId, action });
  if (!command.success) throw new OperationError('予約の家電 ID または操作内容が不正です');
  const appliance = await resolveAppliance(command.data);
  schedule.applianceId = appliance.id;
  schedule.applianceName = appliance.nickname;
  schedule.applianceType = appliance.type;
  schedule.action = command.data.action;
}

async function saveSchedule(schedule: Schedule, validateAction: boolean, requireFuture = false) {
  // 不正な予約でも停止できるようにする。
  if (schedule.isEnabled || requireFuture || validateAction) {
    validateTiming(schedule, schedule.isEnabled || requireFuture);
  }
  if (validateAction) {
    await validateScheduleAction(schedule);
    // 家電情報の取得中に実行日時を過ぎた場合も登録しない。
    if (schedule.scheduleType === 'once' && (schedule.isEnabled || requireFuture)) {
      validateTiming(schedule, true);
    }
  }
  const saved = await schedules.save(schedule);
  schedulerService.addSchedule(saved);
  return saved;
}

export const updateSchema = scheduleSchema.partial().extend({
  ...scheduleId.shape,
  name: value.max(255).nullable().optional().describe('null で名前を削除'),
});

export async function writeSchedule(input: z.infer<typeof scheduleSchema> | z.infer<typeof updateSchema>) {
  const updating = 'id' in input;
  if (updating && Object.keys(input).length === 1) throw new OperationError('変更項目を指定してください');
  const schedule = updating ? await findSchedule(input.id) : new Schedule();
  if (input.scheduleType !== undefined && input.scheduleType !== schedule.scheduleType) {
    schedule.scheduleType = input.scheduleType;
    schedule.executeAt = null;
    schedule.cronExpression = null;
  }
  if (input.executeAt !== undefined) schedule.executeAt = new Date(input.executeAt);
  if (input.cronExpression !== undefined) schedule.cronExpression = input.cronExpression;
  if (!updating) schedule.isEnabled = true;


  if (input.applianceId !== undefined) schedule.applianceId = input.applianceId;
  if (input.action !== undefined) schedule.action = input.action;
  if (!updating || input.name !== undefined) schedule.name = input.name ?? null;
  const changedAction = input.applianceId !== undefined || input.action !== undefined;
  const changedTiming = input.scheduleType !== undefined || input.executeAt !== undefined || input.cronExpression !== undefined;
  return saveSchedule(schedule, changedAction || (schedule.isEnabled && changedTiming), changedTiming);
}

export async function setScheduleEnabled(id: number, enabled?: boolean) {
  const schedule = await findSchedule(id);
  schedule.isEnabled = enabled ?? !schedule.isEnabled;
  return saveSchedule(schedule, schedule.isEnabled);
}

export async function deleteSchedule(id: number) {
  const schedule = await findSchedule(id);
  await schedules.remove(schedule);
  schedulerService.removeSchedule(id);
  return { deleted: id };
}
