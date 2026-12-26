import { getAuthUser, isTokenRevoked } from '../../utils/auth.js';
import { jsonResponse, errorResponse, readJsonBody, handleError, HttpError, ErrorCode } from '../../utils/http.js';
import {
  MAX_SYNC_BODY_BYTES,
  MAX_FUTURE_CLOCK_SKEW_MS,
  MAX_RESET_QIDS,
  MAX_SYNC_ENTRIES,
  MAX_CHOICE_LENGTH,
  MAX_MISTAKE_COUNT
} from '../../utils/constants.js';
import { resolveBankId, isSafeQid } from '../../utils/validate.js';
import { ensureMultiBankSchema } from '../../utils/db-migrate.js';

function clampItemTime(ts, now = Date.now()) {
  if (!Number.isFinite(ts) || ts <= 0) return 0;
  return Math.min(Math.floor(ts), now + MAX_FUTURE_CLOCK_SKEW_MS);
}

function normalizeChoice(raw) {
  let str = '';
  if (Array.isArray(raw)) {
    str = raw.join('');
  } else if (typeof raw === 'string') {
    str = raw;
  } else {
    return '';
  }
  const letters = str.toUpperCase().replace(/[^A-Z]/g, '').slice(0, MAX_CHOICE_LENGTH);
  if (!letters) return '';
  return [...new Set(letters.split(''))].sort().join('');
}

function safeParseObject(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch (_) {}
  return {};
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      Allow: 'GET, POST, OPTIONS',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

// 辅助：从作答条目中提取时间戳（兼容紧凑数组 [choice, isCorrect, time, isFlagged] 与对象格式）
export function getItemTime(item, now = Date.now()) {
  if (!item) return 0;
  if (Array.isArray(item)) return clampItemTime(Number.isFinite(item[2]) ? item[2] : 0, now);
  if (typeof item === 'object') {
    if (Number.isFinite(item.time) && item.time > 0) return clampItemTime(item.time, now);
    if (typeof item.time === 'string' && !isNaN(Date.parse(item.time))) return clampItemTime(Date.parse(item.time), now);
    if (typeof item.updated_at === 'string' && !isNaN(Date.parse(item.updated_at))) return clampItemTime(Date.parse(item.updated_at), now);
    if (typeof item.last_wrong_time === 'string' && !isNaN(Date.parse(item.last_wrong_time))) return clampItemTime(Date.parse(item.last_wrong_time), now);
  }
  return 0;
}

// 辅助：标准化为紧凑数组格式 [choice, isCorrect (-1|0|1), time, isFlagged (1|0)]
export function toCompactAnswer(item, now = Date.now()) {
  if (!item || typeof item !== 'object') return null;
  if (Array.isArray(item)) {
    const choice = normalizeChoice(item[0]);
    const isCorr = item[1] === 1 ? 1 : (item[1] === 0 ? 0 : -1);
    const time = clampItemTime(Number.isFinite(item[2]) ? item[2] : 0, now);
    const isFlagged = item[3] ? 1 : 0;
    return [choice, isCorr, time, isFlagged];
  }
  const choice = normalizeChoice(item.choice !== undefined ? item.choice : item.selected);
  const isCorr = (item.is_correct === true || item.correct === true) ? 1 : ((item.is_correct === false || item.correct === false) ? 0 : -1);
  const rawTime = (Number.isFinite(item.time) && item.time > 0)
    ? item.time
    : (typeof item.time === 'string' && !isNaN(Date.parse(item.time))
      ? Date.parse(item.time)
      : (typeof item.updated_at === 'string' && !isNaN(Date.parse(item.updated_at)) ? Date.parse(item.updated_at) : 0));
  const time = clampItemTime(rawTime, now);
  const isFlagged = (item.is_flagged || item.flagged) ? 1 : 0;
  return [choice, isCorr, time, isFlagged];
}

// 辅助：标准化为紧凑错题格式 [count, lastChoice, time, mastered (1|0)]
export function toCompactMistake(item, now = Date.now()) {
  if (!item || typeof item !== 'object') return null;
  if (Array.isArray(item)) {
    const rawCount = Number.isFinite(item[0]) && item[0] > 0 ? Math.floor(item[0]) : 1;
    return [
      Math.min(Math.max(1, rawCount), MAX_MISTAKE_COUNT),
      normalizeChoice(item[1]),
      clampItemTime(Number.isFinite(item[2]) ? item[2] : 0, now),
      item[3] ? 1 : 0
    ];
  }
  const rawCount = Number.isFinite(item.count) && item.count > 0
    ? Math.floor(item.count)
    : (Number.isFinite(item.wrong_count) && item.wrong_count > 0 ? Math.floor(item.wrong_count) : 1);
  const lastChoice = normalizeChoice(item.lastChoice !== undefined ? item.lastChoice : item.last_selected);
  const rawTime = (Number.isFinite(item.time) && item.time > 0)
    ? item.time
    : (typeof item.time === 'string' && !isNaN(Date.parse(item.time))
      ? Date.parse(item.time)
      : (typeof item.last_wrong_time === 'string' && !isNaN(Date.parse(item.last_wrong_time)) ? Date.parse(item.last_wrong_time) : 0));
  const time = clampItemTime(rawTime, now);
  const mastered = item.mastered ? 1 : 0;
  return [Math.min(Math.max(1, rawCount), MAX_MISTAKE_COUNT), lastChoice, time, mastered];
}

// GET: 拉取指定题库 (bankId，默认 '2027_1000') 的云端最新刷题进度
export async function onRequestGet(context) {
  const { request, env } = context;

  try {
    const authUser = await getAuthUser(request, env);
    if (!authUser) {
      return errorResponse('未登录或登录已失效，请先登录', 401);
    }

    if (!env.DB) {
      return errorResponse('Cloudflare D1 数据库未绑定', 500, ErrorCode.CONFIG_ERROR);
    }

    await ensureMultiBankSchema(env.DB);
    const url = new URL(request.url);
    const bankId = resolveBankId(url.searchParams.get('bankId'));
    const clientTimeParam = (url.searchParams.get('clientTime') || '').trim();
    const clientTime = /^\d+$/.test(clientTimeParam) ? parseInt(clientTimeParam, 10) : 0;

    // 单次 LEFT JOIN 合并查询：同时检查用户存在性、Token 吊销状态与该题库进度
    const row = await env.DB.prepare(`
      SELECT u.id AS uid, u.updated_at AS user_updated_at, u.token_version AS user_token_version, p.answers_data, p.mistakes_data, p.version, p.updated_at
      FROM users u
      LEFT JOIN user_progress p ON u.id = p.user_id AND p.bank_id = ?
      WHERE u.id = ?
    `).bind(bankId, authUser.id).first();

    if (!row || !row.uid) {
      return errorResponse('账号在云端已被删除', 404, ErrorCode.USER_DELETED);
    }

    if (isTokenRevoked(authUser, row.user_updated_at, row.user_token_version)) {
      return errorResponse('密码已变更，请重新登录', 401, ErrorCode.TOKEN_REVOKED);
    }

    const hasProgressRow = row.updated_at !== null && row.updated_at !== undefined;
    const updatedAt = row.updated_at || 0;
    const version = Number.isFinite(row.version) && row.version > 0 ? row.version : 1;

    // 防无用下载：如果客户端带有本地版本时间戳，且云端更新时间未变动，返回轻量 notModified 响应
    if (clientTime > 0 && updatedAt > 0 && clientTime >= updatedAt) {
      return jsonResponse({
        success: true,
        notModified: true,
        bankId,
        version,
        updatedAt,
        message: '云端数据未发生变化'
      });
    }

    if (!hasProgressRow) {
      return jsonResponse({
        success: true,
        bankId,
        version: 1,
        answers: {},
        mistakes: {},
        updatedAt: 0
      });
    }

    const answers = safeParseObject(row.answers_data);
    const mistakes = safeParseObject(row.mistakes_data);

    return jsonResponse({
      success: true,
      bankId,
      version,
      answers,
      mistakes,
      updatedAt
    });
  } catch (err) {
    return handleError(err, 'progress/sync:get');
  }
}

// POST: 多题库云端进度同步（支持单题时间戳智能合并、显式 overwrite 快照覆盖、局部章节 resetMap / resetQids、version 乐观锁 409 检测）
export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const authUser = await getAuthUser(request, env);
    if (!authUser) {
      return errorResponse('未登录或登录已失效，请先登录', 401);
    }

    if (!env.DB) {
      return errorResponse('Cloudflare D1 数据库未绑定', 500, ErrorCode.CONFIG_ERROR);
    }

    const body = await readJsonBody(request, MAX_SYNC_BODY_BYTES);
    await ensureMultiBankSchema(env.DB);
    const url = new URL(request.url);
    let rawBankId;
    if (body && body.bankId !== undefined && body.bankId !== null) {
      rawBankId = typeof body.bankId === 'string'
        ? (body.bankId.trim() !== '' ? body.bankId.trim() : url.searchParams.get('bankId'))
        : body.bankId;
    } else {
      rawBankId = url.searchParams.get('bankId');
    }
    const bankId = resolveBankId(rawBankId);

    const {
      answers: localAnswers,
      mistakes: localMistakes,
      overwrite = false,
      resetQids = null,
      resetAt = 0,
      resetMap = null
    } = body || {};

    const expectedVersionRaw = body && (body.expectedVersion !== undefined ? body.expectedVersion : body.version);
    const hasExpectedVersion = expectedVersionRaw !== undefined && expectedVersionRaw !== null && expectedVersionRaw !== '';
    let expectedVersion = null;
    if (hasExpectedVersion) {
      if (typeof expectedVersionRaw !== 'number' && typeof expectedVersionRaw !== 'string') {
        throw new HttpError(400, '无效的版本号 expectedVersion', ErrorCode.BAD_REQUEST);
      }
      const trimmedVer = String(expectedVersionRaw).trim();
      if (!/^\d+$/.test(trimmedVer)) {
        throw new HttpError(400, '无效的版本号 expectedVersion', ErrorCode.BAD_REQUEST);
      }
      expectedVersion = parseInt(trimmedVer, 10);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion <= 0) {
        throw new HttpError(400, '无效的版本号 expectedVersion', ErrorCode.BAD_REQUEST);
      }
    }

    // 单次 LEFT JOIN 查询：确认用户存活、Token 未吊销并获取该题库现有进度
    const existing = await env.DB.prepare(`
      SELECT u.id AS uid, u.updated_at AS user_updated_at, u.token_version AS user_token_version, p.version, p.updated_at, p.answers_data, p.mistakes_data
      FROM users u
      LEFT JOIN user_progress p ON u.id = p.user_id AND p.bank_id = ?
      WHERE u.id = ?
    `).bind(bankId, authUser.id).first();

    if (!existing || !existing.uid) {
      return errorResponse('账号在云端已被删除', 404, ErrorCode.USER_DELETED);
    }

    if (isTokenRevoked(authUser, existing.user_updated_at, existing.user_token_version)) {
      return errorResponse('密码已变更，请重新登录', 401, ErrorCode.TOKEN_REVOKED);
    }

    const hasCloudRow =
      (existing.updated_at !== null && existing.updated_at !== undefined) ||
      (existing.version !== null && existing.version !== undefined);
    const cloudVersionRaw = existing.version;
    const cloudVersion = hasCloudRow && Number.isFinite(existing.version) && existing.version > 0 ? existing.version : 1;

    const cloudAnswers = hasCloudRow ? safeParseObject(existing.answers_data) : {};
    const cloudMistakes = hasCloudRow ? safeParseObject(existing.mistakes_data) : {};

    // 乐观锁冲突检测：当客户端显式携带 expectedVersion / version 且与云端已有版本不一致时，返回 409 Conflict
    if (hasExpectedVersion && hasCloudRow && expectedVersion !== cloudVersion) {
      return jsonResponse({
        success: false,
        code: ErrorCode.VERSION_CONFLICT,
        error: '云端进度已在其他设备更新，请合并后重试',
        bankId,
        version: cloudVersion,
        updatedAt: existing.updated_at || 0,
        answers: cloudAnswers,
        mistakes: cloudMistakes
      }, 409);
    }

    const now = Date.now();

    // 规范化客户端上传的 answers 与 mistakes（限制最大键数防 CPU/存储放大）
    const sanitizedLocalAnswers = {};
    if (localAnswers && typeof localAnswers === 'object' && !Array.isArray(localAnswers)) {
      const entries = Object.entries(localAnswers);
      if (entries.length > MAX_SYNC_ENTRIES) {
        throw new HttpError(400, `答题记录条数超出上限 (${MAX_SYNC_ENTRIES})`, ErrorCode.BAD_REQUEST);
      }
      for (const [qid, item] of entries) {
        if (!isSafeQid(qid)) continue;
        const compact = toCompactAnswer(item, now);
        if (compact) sanitizedLocalAnswers[qid] = compact;
      }
    }

    const sanitizedLocalMistakes = {};
    if (localMistakes && typeof localMistakes === 'object' && !Array.isArray(localMistakes)) {
      const entries = Object.entries(localMistakes);
      if (entries.length > MAX_SYNC_ENTRIES) {
        throw new HttpError(400, `错题记录条数超出上限 (${MAX_SYNC_ENTRIES})`, ErrorCode.BAD_REQUEST);
      }
      for (const [qid, item] of entries) {
        if (!isSafeQid(qid)) continue;
        const compact = toCompactMistake(item, now);
        if (compact) sanitizedLocalMistakes[qid] = compact;
      }
    }

    let finalAnswers = {};
    let finalMistakes = {};

    if (overwrite === true) {
      // 显式快照权威覆盖模式（如清空本机后同步清空云端）
      finalAnswers = sanitizedLocalAnswers;
      finalMistakes = sanitizedLocalMistakes;
    } else {
      // 默认：单题最新时间戳双向智能合并（防止多设备做题互相冲掉进度）
      for (const [qid, item] of Object.entries(cloudAnswers)) {
        if (!isSafeQid(qid)) continue;
        const compact = toCompactAnswer(item, now);
        if (compact) finalAnswers[qid] = compact;
      }
      for (const [qid, localCompact] of Object.entries(sanitizedLocalAnswers)) {
        const cloudCompact = finalAnswers[qid];
        if (!cloudCompact || getItemTime(localCompact, now) >= getItemTime(cloudCompact, now)) {
          finalAnswers[qid] = localCompact;
        }
      }

      for (const [qid, item] of Object.entries(cloudMistakes)) {
        if (!isSafeQid(qid)) continue;
        const compact = toCompactMistake(item, now);
        if (compact) finalMistakes[qid] = compact;
      }
      for (const [qid, localCompact] of Object.entries(sanitizedLocalMistakes)) {
        const cloudCompact = finalMistakes[qid];
        if (!cloudCompact || getItemTime(localCompact, now) >= getItemTime(cloudCompact, now)) {
          finalMistakes[qid] = localCompact;
        }
      }

      // 局部章节重置标记：优先使用逐题 resetMap ({ qid: resetAt })，兼容旧版 resetQids + resetAt
      const effectiveResets = [];
      if (resetMap && typeof resetMap === 'object' && !Array.isArray(resetMap)) {
        const resetEntries = Object.entries(resetMap);
        if (resetEntries.length > MAX_RESET_QIDS) {
          throw new HttpError(400, `单次重置题目数量超出上限 (${MAX_RESET_QIDS})`, ErrorCode.BAD_REQUEST);
        }
        for (const [rawQid, ts] of resetEntries) {
          if (!isSafeQid(rawQid) || !Number.isFinite(ts) || ts <= 0) continue;
          effectiveResets.push([rawQid, clampItemTime(ts, now)]);
        }
      } else if (Array.isArray(resetQids) && resetQids.length > 0) {
        if (resetQids.length > MAX_RESET_QIDS) {
          throw new HttpError(400, `单次重置题目数量超出上限 (${MAX_RESET_QIDS})`, ErrorCode.BAD_REQUEST);
        }
        if (Number.isFinite(resetAt) && resetAt > 0) {
          const clampedResetAt = clampItemTime(resetAt, now);
          for (const rawQid of resetQids) {
            if (!isSafeQid(rawQid)) continue;
            effectiveResets.push([rawQid, clampedResetAt]);
          }
        }
      }

      for (const [qid, ts] of effectiveResets) {
        if (finalAnswers[qid] && getItemTime(finalAnswers[qid], now) <= ts) {
          delete finalAnswers[qid];
        }
        if (finalMistakes[qid] && getItemTime(finalMistakes[qid], now) <= ts) {
          delete finalMistakes[qid];
        }
      }
    }

    const answersJson = JSON.stringify(finalAnswers);
    const mistakesJson = JSON.stringify(finalMistakes);

    // 服务端二次拦截：如果数据库中已有记录，且内容完全一致，跳过 D1 写入，节约写入配额！
    if (hasCloudRow && existing.answers_data === answersJson && existing.mistakes_data === mistakesJson) {
      return jsonResponse({
        success: true,
        notModified: true,
        bankId,
        version: cloudVersion,
        answers: finalAnswers,
        mistakes: finalMistakes,
        updatedAt: existing.updated_at || now,
        message: '数据与云端一致，无需重复写入'
      });
    }

    const nextVersion = hasCloudRow ? cloudVersion + 1 : 1;

    // 写入 D1：原子 CAS 乐观锁更新 / 首次互斥插入（使用 IS 处理潜在 NULL version）
    let writeRes;
    if (hasCloudRow) {
      writeRes = await env.DB.prepare(
        `UPDATE user_progress
         SET answers_data = ?, mistakes_data = ?, version = ?, updated_at = ?
         WHERE user_id = ? AND bank_id = ? AND version IS ?`
      ).bind(answersJson, mistakesJson, nextVersion, now, authUser.id, bankId, cloudVersionRaw).run();
    } else {
      try {
        writeRes = await env.DB.prepare(
          `INSERT OR IGNORE INTO user_progress (user_id, bank_id, answers_data, mistakes_data, stats_data, version, updated_at)
           VALUES (?, ?, ?, ?, '{}', ?, ?)`
        ).bind(authUser.id, bankId, answersJson, mistakesJson, 1, now).run();
      } catch (e) {
        if (/FOREIGN KEY/i.test(String(e && e.message))) {
          return errorResponse('账号在云端已被删除', 404, ErrorCode.USER_DELETED);
        }
        throw e;
      }
    }

    if (writeRes && writeRes.meta && writeRes.meta.changes === 0) {
      const latest = await env.DB.prepare(
        `SELECT version, updated_at, answers_data, mistakes_data
         FROM user_progress
         WHERE user_id = ? AND bank_id = ?`
      ).bind(authUser.id, bankId).first();

      if (!latest) {
        const stillExists = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(authUser.id).first();
        if (!stillExists) {
          return errorResponse('账号在云端已被删除', 404, ErrorCode.USER_DELETED);
        }
      }

      const latestAnswers = latest ? safeParseObject(latest.answers_data) : {};
      const latestMistakes = latest ? safeParseObject(latest.mistakes_data) : {};

      return jsonResponse({
        success: false,
        code: ErrorCode.VERSION_CONFLICT,
        error: '云端进度已在其他设备更新，请合并后重试',
        bankId,
        version: latest && Number.isFinite(latest.version) && latest.version > 0 ? latest.version : cloudVersion,
        updatedAt: (latest && latest.updated_at) || 0,
        answers: latestAnswers,
        mistakes: latestMistakes
      }, 409);
    }

    return jsonResponse({
      success: true,
      bankId,
      version: nextVersion,
      answers: finalAnswers,
      mistakes: finalMistakes,
      updatedAt: now,
      message: '云端做题数据保存成功'
    });
  } catch (err) {
    return handleError(err, 'progress/sync:post');
  }
}
