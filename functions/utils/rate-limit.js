/**
 * D1 轻量级防爆破限流工具 (functions/utils/rate-limit.js)
 * 使用 auth_rate_limits 表按 IP / 账号统计短时失败次数，阻止暴力破解与刷量。
 */
import { HttpError, ErrorCode } from './http.js';

function normalizeIp(raw) {
  const ip = String(raw || '').trim().slice(0, 64);
  if (!ip) return '';
  // IPv6 按 /64 前缀归一化，降低单用户轮换地址绕过风险
  if (ip.includes(':')) {
    const groups = ip.split(':').filter(Boolean);
    if (groups.length >= 4) {
      return `${groups.slice(0, 4).join(':').toLowerCase()}::/64`;
    }
  }
  return ip;
}

export function getClientIp(request) {
  if (!request || !request.headers) return '';
  const cfIp = normalizeIp(request.headers.get('cf-connecting-ip'));
  if (cfIp) return cfIp;
  return '';
}

/**
 * 检查限流桶是否处于锁定期；若处于锁定窗口内直接抛出 429 RATE_LIMITED 并携带 Retry-After。
 */
export async function assertNotRateLimited(db, bucket, now = Date.now()) {
  if (!db || typeof db.prepare !== 'function' || !bucket) return;
  try {
    const row = await db.prepare(
      'SELECT fail_count, window_start, locked_until FROM auth_rate_limits WHERE bucket = ?'
    ).bind(bucket).first();
    if (row && Number.isFinite(row.locked_until) && row.locked_until > now) {
      const retryAfterSec = Math.max(1, Math.ceil((row.locked_until - now) / 1000));
      const waitMinutes = Math.max(1, Math.ceil(retryAfterSec / 60));
      throw new HttpError(
        429,
        `尝试过于频繁，请 ${waitMinutes} 分钟后再试`,
        ErrorCode.RATE_LIMITED,
        { 'Retry-After': String(retryAfterSec) }
      );
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error('[rate-limit] assertNotRateLimited error:', err && err.message ? err.message : err);
  }
}

/**
 * 原子记录一次失败尝试（单条 SQL upsert 消除读改写竞态），并机会式清理已过期记录。
 */
export async function recordRateLimitAttempt(db, bucket, policy, now = Date.now()) {
  if (!db || typeof db.prepare !== 'function' || !bucket || !policy) return;
  const { maxFails, windowMs, lockMs } = policy;
  try {
    await db.prepare(
      `INSERT INTO auth_rate_limits (bucket, fail_count, window_start, locked_until)
       VALUES (?, 1, ?, CASE WHEN 1 >= ? THEN ? + ? ELSE 0 END)
       ON CONFLICT(bucket) DO UPDATE SET
         fail_count = CASE
           WHEN (? - auth_rate_limits.window_start) > ? THEN 1
           ELSE auth_rate_limits.fail_count + 1
         END,
         window_start = CASE
           WHEN (? - auth_rate_limits.window_start) > ? THEN ?
           ELSE auth_rate_limits.window_start
         END,
         locked_until = CASE
           WHEN (CASE WHEN (? - auth_rate_limits.window_start) > ? THEN 1 ELSE auth_rate_limits.fail_count + 1 END) >= ?
             THEN ? + ?
           ELSE 0
         END`
    ).bind(
      bucket, now, maxFails, now, lockMs,
      now, windowMs,
      now, windowMs, now,
      now, windowMs, maxFails, now, lockMs
    ).run();

    // 低频机会式清理超过 24h 且已解锁的过期桶，防止表无限增长
    if (Math.random() < 0.05) {
      const staleBefore = now - 24 * 60 * 60 * 1000;
      await db.prepare(
        'DELETE FROM auth_rate_limits WHERE locked_until < ? AND window_start < ?'
      ).bind(now, staleBefore).run();
    }
  } catch (err) {
    console.error('[rate-limit] recordRateLimitAttempt error:', err && err.message ? err.message : err);
  }
}

/**
 * 认证成功后清理对应限流桶
 */
export async function clearRateLimit(db, bucket) {
  if (!db || typeof db.prepare !== 'function' || !bucket) return;
  try {
    await db.prepare('DELETE FROM auth_rate_limits WHERE bucket = ?').bind(bucket).run();
  } catch (err) {
    console.error('[rate-limit] clearRateLimit error:', err && err.message ? err.message : err);
  }
}
