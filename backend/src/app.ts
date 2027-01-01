import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import devicesRouter from './routes/devices';
import schedulesRouter from './routes/schedules';
import logsRouter from './routes/logs';
import authRouter from './routes/auth';
import { authMiddleware, checkAuth, handleAuthError, AUTH_ENABLED } from './middleware/auth';
import { MCP_ENABLED, metadataPath, mcpMetadata, requireMcpAuth } from './middleware/mcpAuth';
import mcpRouter from './routes/mcp';

const app = express();

app.use(morgan('combined'));
if (MCP_ENABLED) {
  if (AUTH_ENABLED) {
    app.get(metadataPath, cors(), mcpMetadata);
  }
  app.use('/api/mcp', requireMcpAuth, mcpRouter);
} else {
  // 後続の /api 用認証によるログインへのリダイレクトを防ぐ。
  app.use(['/api/mcp', metadataPath], (_req, res) => {
    res.sendStatus(404);
  });
}
app.use(cors());
app.use(express.json());

app.set('trust proxy', process.env.TRUST_PROXY ? 1 : 0); // Trust first proxy

// Health check endpoint - publicly accessible
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Apply Auth0 OIDC middleware for session management (only if auth is enabled)
// This must be applied before routes to handle /api/auth/login, /api/auth/logout, /api/auth/callback
app.use(authMiddleware);

// Auth routes (status endpoint) - publicly accessible
app.use('/api', authRouter);

// Protected routes - require authentication
app.use('/api', checkAuth, devicesRouter);
app.use('/api', checkAuth, schedulesRouter);
app.use('/api', checkAuth, logsRouter);

// Auth error handler (only if auth is enabled)
if (AUTH_ENABLED) {
  app.use(handleAuthError);
}

export default app;
