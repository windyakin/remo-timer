import type { IncomingMessage } from 'node:http';
import { Router, json } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { AppDataSource } from '../config/database';
import { Schedule } from '../entities/Schedule';
import { applianceCacheService } from '../services/ApplianceCacheService';

const router = Router();

function createServer() {
  const server = new McpServer({ name: 'remo-timer', version: '1.0.0' });

  function registerList(name: string, description: string, load: () => Promise<unknown[]>) {
    server.registerTool(name, { description, annotations: { readOnlyHint: true } }, async () => {
      try {
        return { content: [{ type: 'text', text: JSON.stringify(await load()) }] };
      } catch (error) {
        console.error(`MCP ${name} failed`, error);
        return { isError: true, content: [{ type: 'text', text: '一覧の取得に失敗しました' }] };
      }
    });
  }

  registerList('list_schedules', '登録済みのスケジュールを新しい順に取得', () =>
    AppDataSource.getRepository(Schedule).find({ order: { createdAt: 'DESC' } })
  );
  registerList('list_appliances', 'Nature Remo の家電一覧と設定を取得', async () => {
    const appliances = await applianceCacheService.getAppliances(false);
    return appliances.map(({ id, nickname, type, settings }) => ({ id, nickname, type, settings }));
  });
  return server;
}

router.post('/', json(), async (req, res) => {
  const server = createServer();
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
