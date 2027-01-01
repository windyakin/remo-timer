import { Router, Request, Response } from 'express';
import { listExecutionLogs } from '../services/ExecutionLogService';

const router = Router();

router.get('/logs', async (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 100;
    const offset = parseInt(req.query.offset as string) || 0;

    res.json(await listExecutionLogs({ limit, offset }));
  } catch (error) {
    console.error('Failed to fetch logs:', error);
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});

router.get('/logs/schedule/:scheduleId', async (req: Request<{ scheduleId: string }>, res: Response) => {
  try {
    const scheduleId = parseInt(req.params.scheduleId);
    const limit = parseInt(req.query.limit as string) || 50;
    const offset = parseInt(req.query.offset as string) || 0;

    res.json(await listExecutionLogs({ scheduleId, limit, offset }));
  } catch (error) {
    console.error('Failed to fetch logs for schedule:', error);
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});

export default router;
