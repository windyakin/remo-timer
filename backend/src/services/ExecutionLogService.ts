import { AppDataSource } from '../config/database';
import { ExecutionLog } from '../entities/ExecutionLog';

export async function listExecutionLogs({
  scheduleId, limit = scheduleId === undefined ? 100 : 50, offset = 0,
}: { scheduleId?: number; limit?: number; offset?: number }) {
  const [logs, total] = await AppDataSource.getRepository(ExecutionLog).findAndCount({
    ...(scheduleId === undefined ? { relations: { schedule: true } } : { where: { scheduleId } }),
    order: { executedAt: 'DESC', id: 'DESC' },
    take: limit,
    skip: offset,
  });
  return { logs, total, limit, offset };
}
