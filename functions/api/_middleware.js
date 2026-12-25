/**
 * Cloudflare Pages Functions API middleware (scoped strictly to /api/*).
 * Avoids running Worker invocations on static assets, normalizes trailing/case paths,
 * returns JSON 404 for unknown endpoints and 405+Allow for unsupported methods,
 * and omits the response body for HEAD requests per RFC 9110 §9.3.2.
 */
import { errorResponse, ErrorCode } from '../utils/http.js';

const API_ALLOW_METHODS = Object.freeze({
  '/api/auth/login': ['POST'],
  '/api/auth/register': ['POST'],
  '/api/auth/reset-password': ['POST'],
  '/api/auth/me': ['GET'],
  '/api/admin/verify-secret': ['POST'],
  '/api/admin/generate-reset-code': ['POST'],
  '/api/progress/sync': ['GET', 'POST', 'OPTIONS']
});

function buildApiErrorResponse(request, message, status, code, extraHeaders = null) {
  const res = errorResponse(message, status, code, extraHeaders);
  if ((request.method || '').toUpperCase() === 'HEAD') {
    return new Response(null, { status: res.status, headers: res.headers });
  }
  return res;
}

export async function onRequest(context) {
  const { request, next } = context;
  const url = new URL(request.url);
  const rawPath = url.pathname;
  const collapsed = rawPath.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  const normalized = collapsed.toLowerCase();

  if (normalized === '/api' || normalized.startsWith('/api/')) {
    const allowed = API_ALLOW_METHODS[normalized];
    if (!allowed) {
      return buildApiErrorResponse(request, 'API 接口不存在', 404, ErrorCode.NOT_FOUND);
    }
    // Reject unnormalized duplicate slashes or non-canonical casing so file-routing matches deterministically
    if (collapsed !== normalized || rawPath !== collapsed) {
      return buildApiErrorResponse(request, 'API 接口不存在', 404, ErrorCode.NOT_FOUND);
    }
    const method = (request.method || 'GET').toUpperCase();
    if (!allowed.includes(method)) {
      return buildApiErrorResponse(
        request,
        `不支持的请求方法: ${method}`,
        405,
        ErrorCode.METHOD_NOT_ALLOWED,
        { Allow: allowed.join(', ') }
      );
    }
  }

  return next();
}
