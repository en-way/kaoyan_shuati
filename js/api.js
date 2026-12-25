/**
 * 前端统一网络层 (ES Module + 全局 window.KyApi 兼容)：
 * 弹性超时 + 指数退避重试 + 统一错误对象 + 多题库 bankId 透传。
 */
import { KY_CONFIG, DEFAULT_BANK_ID } from './config.js';

// 网络层异常（超时/断网），与「服务端返回了 4xx/5xx」严格区分
export class NetworkError extends Error {
  constructor(message, isTimeout) {
    super(message);
    this.name = isTimeout ? 'TimeoutError' : 'NetworkError';
    this.isTimeout = !!isTimeout;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function backoffFor(attempt, backoffList = KY_CONFIG.SYNC.BACKOFF_MS) {
  return backoffList[Math.min(attempt - 1, backoffList.length - 1)];
}

/**
 * 带超时与退避重试的 fetch。
 * 重试条件：超时 / 网络错误 / 网关抖动 (502,503,504)。4xx 与业务错误不重试。
 */
export async function fetchWithRetry(url, options = {}, retryOptions = {}) {
  const maxRetries = retryOptions.maxRetries ?? KY_CONFIG.SYNC.MAX_RETRIES;
  const timeoutMs = retryOptions.timeoutMs ?? KY_CONFIG.SYNC.TIMEOUT_MS;
  const backoffList = retryOptions.backoffMs ?? KY_CONFIG.SYNC.BACKOFF_MS;
  const onRetry = retryOptions.onRetry || null;
  const fetchImpl = retryOptions.fetchImpl || globalThis.fetch;
  let attempt = 0;

  for (;;) {
    const controller = new AbortController();
    const externalSignal = options && options.signal ? options.signal : null;
    const onExternalAbort = () => controller.abort(externalSignal.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        throw new NetworkError('请求已取消', false);
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => {
      const err = new Error('TimeoutError');
      err.name = 'TimeoutError';
      controller.abort(err);
    }, timeoutMs);

    try {
      const res = await fetchImpl(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);

      if (res.status >= 502 && res.status <= 504 && attempt < maxRetries) {
        try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch (_) {}
        attempt++;
        const wait = backoffFor(attempt, backoffList);
        if (onRetry) onRetry(attempt, maxRetries, wait, new Error(`HTTP ${res.status}`));
        await sleep(wait);
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      if (externalSignal && externalSignal.aborted) {
        throw new NetworkError('请求已取消', false);
      }
      const isTimeout = Boolean(
        err && (err.name === 'TimeoutError' || err.isTimeout || /timeout|aborted/i.test(err.message || ''))
      );
      const isNetwork = Boolean(
        err && (err.name === 'TypeError' || /fetch|network|failed|ECONN|ENOTFOUND/i.test(err.message || ''))
      );

      if ((isTimeout || isNetwork) && attempt < maxRetries) {
        attempt++;
        const wait = backoffFor(attempt, backoffList);
        if (onRetry) onRetry(attempt, maxRetries, wait, err);
        await sleep(wait);
        continue;
      }
      throw new NetworkError(err && err.message ? err.message : '网络异常', isTimeout);
    }
  }
}

/**
 * 统一解析响应为 { ok, status, code, error, data }。
 * 服务端非 JSON（如网关 HTML 错误页）也不会抛 SyntaxError。
 */
export async function parseResponse(res) {
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  const ok = res.ok && data && data.success !== false;
  return {
    ok: !!ok,
    status: res.status,
    code: (data && data.code) || null,
    error: (data && data.error) || (ok ? null : `请求失败 (HTTP ${res.status})`),
    data: data || {}
  };
}

export const KyApi = Object.freeze({
  NetworkError,
  fetchWithRetry,
  parseResponse
});

if (typeof globalThis !== 'undefined') {
  globalThis.KyApi = KyApi;
}
