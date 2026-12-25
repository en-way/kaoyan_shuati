/**
 * 统一 HTTP 响应、错误码与请求体读取。
 *
 * 说明：应用前端与 Functions 同源部署，因此不输出任何 CORS 头，
 * 浏览器会阻止其他站点跨域调用本 API。
 */

// 统一业务错误码（前端据此判断，不再依赖中文文案）
export const ErrorCode = Object.freeze({
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  TOKEN_REVOKED: 'TOKEN_REVOKED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  USER_DELETED: 'USER_DELETED',
  CONFLICT: 'CONFLICT',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  RATE_LIMITED: 'RATE_LIMITED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  INVALID_USERNAME: 'INVALID_USERNAME',
  INVALID_PASSWORD: 'INVALID_PASSWORD',
  INVALID_BANK_ID: 'INVALID_BANK_ID',
  RESET_CODE_INVALID: 'RESET_CODE_INVALID',
  CONFIG_ERROR: 'CONFIG_ERROR',
  SERVER_ERROR: 'SERVER_ERROR'
});

const STATUS_TO_CODE = {
  400: ErrorCode.BAD_REQUEST,
  401: ErrorCode.UNAUTHORIZED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  405: ErrorCode.METHOD_NOT_ALLOWED,
  409: ErrorCode.CONFLICT,
  413: ErrorCode.PAYLOAD_TOO_LARGE,
  415: ErrorCode.UNSUPPORTED_MEDIA_TYPE,
  429: ErrorCode.RATE_LIMITED,
  500: ErrorCode.SERVER_ERROR
};

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=15552000; includeSubDomains'
};

export function jsonResponse(data, status = 200, extraHeaders = null) {
  const headers = extraHeaders ? { ...BASE_HEADERS, ...extraHeaders } : BASE_HEADERS;
  return new Response(JSON.stringify(data), { status, headers });
}

// 统一错误体：{ success:false, error:<给用户看的文案>, code:<机器可读错误码> }
export function errorResponse(message, status = 400, code, extraHeaders = null) {
  return jsonResponse(
    { success: false, error: message, code: code || STATUS_TO_CODE[status] || ErrorCode.SERVER_ERROR },
    status,
    extraHeaders
  );
}

// 业务异常：在处理流程中 throw，由 handleError 统一转为响应
export class HttpError extends Error {
  constructor(status, message, code, headers = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code || STATUS_TO_CODE[status] || ErrorCode.SERVER_ERROR;
    this.headers = headers || null;
  }
}

// 统一异常出口：已知业务异常原样返回；未知异常只记日志，绝不把内部信息返回客户端
export function handleError(err, label) {
  if (err instanceof HttpError) {
    return errorResponse(err.message, err.status, err.code, err.headers);
  }
  if (err && err.code === ErrorCode.CONFIG_ERROR) {
    console.error(`[${label}] 配置错误:`, err.message);
    return errorResponse('服务端配置缺失，请联系管理员', 500, ErrorCode.CONFIG_ERROR);
  }
  console.error(`[${label}]`, err);
  return errorResponse('服务器内部错误，请稍后重试', 500, ErrorCode.SERVER_ERROR);
}

export function requireDb(env) {
  if (!env || !env.DB) {
    throw new HttpError(500, '数据库未绑定，请联系管理员', ErrorCode.CONFIG_ERROR);
  }
  return env.DB;
}

// 读取并校验 JSON 请求体：先校验 Content-Length 与 Content-Type，再流式限制字节上限与严格 UTF-8 解码
export async function readJsonBody(request, maxBytes, { allowEmpty = false } = {}) {
  const rawContentLength = request.headers.get('content-length');
  let declaredLength = null;
  if (rawContentLength !== null && rawContentLength.trim() !== '') {
    if (!/^\d+$/.test(rawContentLength.trim())) {
      throw new HttpError(400, '无效的 Content-Length 请求头', ErrorCode.BAD_REQUEST);
    }
    declaredLength = parseInt(rawContentLength.trim(), 10);
    if (declaredLength > maxBytes) {
      throw new HttpError(413, '请求体过大', ErrorCode.PAYLOAD_TOO_LARGE);
    }
  }

  // 防跨站 text/plain 简单 POST 绕过预检请求：在读取/解码大包前拦截非 JSON Content-Type
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  const mediaType = contentType.split(';')[0].trim();
  const mustHaveJsonHeader = !allowEmpty || (declaredLength !== null && declaredLength > 0);
  if (mustHaveJsonHeader && mediaType !== 'application/json') {
    throw new HttpError(415, '请求头 Content-Type 必须为 application/json', ErrorCode.UNSUPPORTED_MEDIA_TYPE);
  }

  let text = '';
  if (request.body && typeof request.body.getReader === 'function') {
    const reader = request.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value ? value.byteLength : 0;
        if (totalBytes > maxBytes) {
          try { await reader.cancel(); } catch (_) {}
          throw new HttpError(413, '请求体过大', ErrorCode.PAYLOAD_TOO_LARGE);
        }
        if (value) text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, '请求体读取失败或包含非法 UTF-8 字节', ErrorCode.BAD_REQUEST);
    }
  } else {
    text = await request.text();
    if (new TextEncoder().encode(text).length > maxBytes) {
      throw new HttpError(413, '请求体过大', ErrorCode.PAYLOAD_TOO_LARGE);
    }
  }

  if (allowEmpty && !text.trim()) {
    return {};
  }

  if (mediaType !== 'application/json') {
    throw new HttpError(415, '请求头 Content-Type 必须为 application/json', ErrorCode.UNSUPPORTED_MEDIA_TYPE);
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new HttpError(400, '请求参数格式错误 (必须为有效 JSON)', ErrorCode.BAD_REQUEST);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, '请求参数格式错误 (必须为 JSON 对象)', ErrorCode.BAD_REQUEST);
  }
  return parsed;
}
