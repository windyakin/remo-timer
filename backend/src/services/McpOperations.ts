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
    operation_mode: value.optional(),
    temperature: value.optional(),
    air_volume: value.optional(),
    air_direction: value.optional(),
    air_direction_h: value.optional(),
    button: value.optional().describe('停止は power-off、運転時は省略'),
  }),
  z.strictObject({ type: z.literal('TV'), button: value }),
  z.strictObject({ type: z.literal('LIGHT'), button: value }),
  z.strictObject({ type: z.literal('IR'), signal_id: value }),
]);

export const commandSchema = z.strictObject({ applianceId: value, action });
export const scheduleId = z.strictObject({ id: z.int().positive() });
export const scheduleSchema = commandSchema.extend({
  name: value.max(255).optional(),
  scheduleType: z.enum(['once', 'recurring']),
  executeAt: z.iso.datetime({ offset: true }).optional().describe('once の場合のみ。時差付きの未来日時'),
  cronExpression: value.max(100).optional().describe('recurring の場合のみ。サーバーのローカル時刻で5フィールド'),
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

async function saveSchedule(schedule: Schedule) {
  if (schedule.isEnabled && schedule.scheduleType === 'once' &&
      (!schedule.executeAt || schedule.executeAt.getTime() <= Date.now())) {
    throw new OperationError('未来の実行日時を指定してください');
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
  const scheduleType = input.scheduleType ?? schedule.scheduleType;
  const once = scheduleType === 'once';
  const executeAt = input.executeAt ? new Date(input.executeAt) : once ? schedule.executeAt : null;
  const cronExpression = input.cronExpression ?? (once ? null : schedule.cronExpression);
  if (once) {
    if (!executeAt || cronExpression) throw new OperationError('単発実行には executeAt のみ指定してください');
  } else if (executeAt || !cronExpression ||
      cronExpression.split(/\s+/).length !== 5 || !cron.validate(cronExpression)) {
    throw new OperationError('繰り返し実行には有効な5フィールドの cronExpression のみ指定してください');
  }

  if (!updating || input.applianceId !== undefined || input.action !== undefined) {
    const action = input.action ?? schedule.action;
    const appliance = await resolveAppliance({ applianceId: input.applianceId ?? schedule.applianceId, action });
    schedule.applianceId = appliance.id;
    schedule.applianceName = appliance.nickname;
    schedule.applianceType = appliance.type;
    schedule.action = action;
  }
  if (!updating || input.name !== undefined) schedule.name = input.name ?? null;
  schedule.scheduleType = scheduleType;
  schedule.executeAt = executeAt;
  schedule.cronExpression = cronExpression;
  if (!updating) schedule.isEnabled = true;
  return saveSchedule(schedule);
}

export async function setScheduleEnabled(id: number, enabled?: boolean) {
  const schedule = await findSchedule(id);
  schedule.isEnabled = enabled ?? !schedule.isEnabled;
  return saveSchedule(schedule);
}

export async function deleteSchedule(id: number) {
  const schedule = await findSchedule(id);
  await schedules.remove(schedule);
  schedulerService.removeSchedule(id);
  return { deleted: id };
}
