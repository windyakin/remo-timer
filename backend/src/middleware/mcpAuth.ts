import { RequestHandler } from 'express';
import { auth } from 'express-oauth2-jwt-bearer';
import { AUTH_ENABLED } from './auth';

export const MCP_ENABLED = process.env.MCP_ENABLED === 'true';
export const metadataPath = '/.well-known/oauth-protected-resource/api/mcp';
const scope = 'read:remo';
// 401 応答の scope だけを要求するクライアントでも操作権限を得られるよう、両方を提示する
// 実際に付与される権限は Auth0 の RBAC で制限される
const supportedScopes = [scope, 'write:remo'];
const resource = process.env.MCP_RESOURCE_URL;
const issuerUrl = process.env.AUTH0_ISSUER_URL;

function parseUrl(value: string, path: string) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.href !== url.origin + path) {
    throw new Error(`Invalid MCP OAuth URL. Expected an HTTPS origin followed by ${path}`);
  }
  return url;
}

const issuer = MCP_ENABLED && AUTH_ENABLED && issuerUrl && resource ? parseUrl(issuerUrl, '/') : undefined;
const endpoint = issuer && resource ? parseUrl(resource, '/api/mcp') : undefined;
const verify = issuer && endpoint && auth({
  issuer: issuer.href,
  jwksUri: new URL('/.well-known/jwks.json', issuer).href,
  audience: endpoint.href,
  tokenSigningAlg: 'RS256',
});

export const mcpMetadata: RequestHandler = (_req, res) => {
  if (!issuer || !endpoint) {
    res.sendStatus(503);
    return;
  }
  res.json({
    resource: endpoint.href,
    authorization_servers: [issuer.href],
    scopes_supported: supportedScopes,
    bearer_methods_supported: ['header'],
  });
};

export const requireMcpAuth: RequestHandler = (req, res, next) => {
  const origin = req.get('Origin');
  if (origin !== undefined && origin !== new URL(resource || process.env.BASE_URL || 'http://localhost:5173').origin) {
    res.sendStatus(403);
    return;
  }

  if (!AUTH_ENABLED) {
    res.locals.canWrite = true;
    next();
    return;
  }
  if (!verify || !endpoint) {
    res.sendStatus(503);
    return;
  }

  const challenge = `Bearer resource_metadata="${endpoint.origin}${metadataPath}", scope="${supportedScopes.join(' ')}"`;
  if (!/^Bearer /i.test(req.get('Authorization') ?? '')) {
    res.set('WWW-Authenticate', challenge).sendStatus(401);
    return;
  }
  verify(req, res, (error) => {
    if (error || !req.auth) {
      res.set('WWW-Authenticate', challenge + ', error="invalid_token"').sendStatus(401);
      return;
    }
    const granted = req.auth.payload.scope;
    if (typeof granted !== 'string' || !granted.split(' ').includes(scope)) {
      res.set('WWW-Authenticate', challenge + ', error="insufficient_scope"').sendStatus(403);
      return;
    }
    res.locals.canWrite = granted.split(' ').includes('write:remo');
    next();
  });
};
