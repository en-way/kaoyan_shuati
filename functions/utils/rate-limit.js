/**
 * D1 轻量级防爆破限流工具 (functions/utils/rate-limit.js)
 * 使用 auth_rate_limits 表按 IP / 账号统计短时失败次数，阻止暴力破解与刷量。
 */
import { HttpError, ErrorCode } from './http.js';

function normalizeIpv6Prefix(raw) {
  let addr = raw.toLowerCase();
  // Strip optional zone ID (e.g. %eth0)
  const pctIdx = addr.indexOf('%');
  if (pctIdx !== -1) addr = addr.slice(0, pctIdx);

  // Handle IPv4-mapped IPv6 addresses including compressed zero forms (e.g. ::ffff:1.2.3.4, 0::ffff:1.2.3.4, ::0:ffff:1.2.3.4)
  const mappedMatch = addr.match(/^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mappedMatch) {
    const prefix = mappedMatch[1];
    const v4 = mappedMatch[2];
    const octets = v4.split('.').map(n => parseInt(n, 10));
    const isValidV4 = octets.length === 4 && octets.every(n => n >= 0 && n <= 255);
    if (isValidV4) {
      const pNoTrail = prefix.slice(0, -1); // remove trailing ':'
      let pGroups = null;
      if (pNoTrail.includes('::')) {
        const parts = pNoTrail.split('::');
        if (parts.length === 2) {
          const left = parts[0] ? parts[0].split(':') : [];
          const right = parts[1] ? parts[1].split(':') : [];
          const missing = 6 - left.length - right.length;
          if (missing >= 0) {
            pGroups = [...left, ...Array(missing).fill('0'), ...right];
          }
        }
      } else {
        const parts = pNoTrail ? pNoTrail.split(':') : [];
        if (parts.length === 6) pGroups = parts;
      }
      if (
        pGroups &&
        pGroups.length === 6 &&
        pGroups.every(g => /^[0-9a-f]{1,4}$/.test(g)) &&
        pGroups.slice(0, 5).every(g => parseInt(g, 16) === 0) &&
        parseInt(pGroups[5], 16) === 0xffff
      ) {
        return octets.join('.');
      }
      const h1 = ((octets[0] << 8) | octets[1]).toString(16);
      const h2 = ((octets[2] << 8) | octets[3]).toString(16);
      addr = `${prefix}${h1}:${h2}`;
    }
  }

  let groups = [];
  if (addr.includes('::')) {
    const parts = addr.split('::');
    if (parts.length !== 2) return raw.toLowerCase();
    const left = parts[0] ? parts[0].split(':') : [];
    const right = parts[1] ? parts[1].split(':') : [];
    const missing = 8 - left.length - right.length;
    if (missing < 0) return raw.toLowerCase();
    groups = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    groups = addr.split(':');
    if (groups.length !== 8) return raw.toLowerCase();
  }

  if (!groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) {
    return raw.toLowerCase();
  }
  const canonical = groups.map(g => g.replace(/^0+/, '') || '0');
  return `${canonical.slice(0, 4).join(':')}::/64`;
}

function normalizeIp(raw) {
  const ip = String(raw || '').trim().slice(0, 64);
  if (!ip) return '';
  if (ip.includes(':')) {
    return normalizeIpv6Prefix(ip);
  }
  return ip;
}

export function getClientIp(request) {
  if (!request || !request.headers) return 'unknown';
  const cfIp = normalizeIp(request.headers.get('cf-connecting-ip'));
  if (cfIp) return cfIp;
  return 'unknown';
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
