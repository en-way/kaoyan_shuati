/**
 * Cloudflare Pages Functions API middleware.
 * Ensures unsupported HTTP methods (including HEAD on API routes) return proper
 * JSON 405 Method Not Allowed with an Allow header instead of falling through to SPA HTML.
 */
import { errorResponse, ErrorCode } from './utils/http.js';

const API_ALLOW_METHODS = Object.freeze({
  '/api/auth/login': ['POST'],
  '/api/auth/register': ['POST'],
  '/api/auth/reset-password': ['POST'],
  '/api/auth/me': ['GET'],
  '/api/admin/verify-secret': ['POST'],
  '/api/admin/generate-reset-code': ['POST'],
  '/api/progress/sync': ['GET', 'POST', 'OPTIONS']
});

export async function onRequest(context) {
  const { request, next } = context;
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');

  if (path.startsWith('/api/')) {
    const allowed = API_ALLOW_METHODS[path];
    if (!allowed) {
      return errorResponse('API 接口不存在', 404, ErrorCode.NOT_FOUND);
    }
    const method = (request.method || 'GET').toUpperCase();
    if (!allowed.includes(method)) {
      return errorResponse(
        `不支持的请求方法: ${method}`,
        405,
        ErrorCode.METHOD_NOT_ALLOWED,
        { Allow: allowed.join(', ') }
      );
    }
  }

  return next();
}
