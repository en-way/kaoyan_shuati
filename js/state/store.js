/**
 * 多题库状态管理与本地持久化层 (js/state/store.js)
 * - 支持按 bankId 隔离存储 (`kaoyan_progress_<bankId>`)
 * - 100% 自动无损迁移老版本 `quiz_user_data_2027` 进度数据，并在默认题库下保持双向镜像写入
 * - 支持损坏 JSON 容灾隔离备份与旧版无 bankId 备份文件的导入兼容
 */
import {
  KY_CONFIG,
  DEFAULT_BANK_ID,
  ASSET_VERSION,
  getBankStorageKeys
} from '../config.js';
import {
  isSafeQid,
  normalizeSelection,
  evaluateAnswer,
  toCompactPayload,
  mergeFromCompactPayload,
  snapshotFromCompactPayload,
  computeOverview,
  filterQuestions,
  computeMistakesList
} from '../core/quiz.js';
import { gradeChapterExam } from '../core/exam.js';

const MAX_RESET_QIDS = 2000;

function cloneUserData(data) {
  const src = (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone({
        answers: (src.answers && typeof src.answers === 'object' && !Array.isArray(src.answers)) ? src.answers : {},
        mistakes: (src.mistakes && typeof src.mistakes === 'object' && !Array.isArray(src.mistakes)) ? src.mistakes : {}
      });
    } catch (_) {}
  }
  return JSON.parse(JSON.stringify({
    answers: (src.answers && typeof src.answers === 'object' && !Array.isArray(src.answers)) ? src.answers : {},
    mistakes: (src.mistakes && typeof src.mistakes === 'object' && !Array.isArray(src.mistakes)) ? src.mistakes : {}
  }));
}

export const DB = {
  catalog: null,
  currentBankId: DEFAULT_BANK_ID,
  questionsData: null,
  questionsMap: {},
  _storageWriteBlocked: false,
  _blockedBanks: new Set(),
  _corruptBackedUp: new Set(),
  _overwriteSeq: Object.create(null),
  _lastSaveOk: true,
  _bankLoadSeq: 0,
  _bankLoadController: null,
  _userDataCache: Object.create(null),

  invalidateUserDataCache(bankId = null) {
    if (!bankId) {
      this._userDataCache = Object.create(null);
      return;
    }
    delete this._userDataCache[bankId];
  },

  cancelPendingBankLoad() {
    this._bankLoadSeq++;
    if (this._bankLoadController) {
      try { this._bankLoadController.abort(); } catch (_) {}
      this._bankLoadController = null;
    }
  },

  getOverwriteSeq(bankId = this.currentBankId) {
    const keys = this.getActiveKeys(bankId);
    return this._overwriteSeq[keys.bankId] || 0;
  },

  /**
   * 获取当前使用的 storage 对象（支持在 Node.js 测试中注入 mockStorage）
   */
  _getStorage() {
    try {
      return this._customStorage || globalThis.localStorage;
    } catch (_) {
      return null;
    }
  },

  _lsGet(key) {
    try {
      const storage = this._getStorage();
      return storage ? storage.getItem(key) : null;
    } catch (_) {
      return null;
    }
  },

  _lsGetStrict(key) {
    try {
      const storage = this._getStorage();
      if (!storage) return { ok: false, value: null };
      return { ok: true, value: storage.getItem(key) };
    } catch (_) {
      return { ok: false, value: null };
    }
  },

  _lsSet(key, val) {
    try {
      const storage = this._getStorage();
      if (!storage) return false;
      storage.setItem(key, String(val));
      return true;
    } catch (e) {
      if (e && e.name === 'QuotaExceededError' && globalThis.App && typeof globalThis.App.showToast === 'function') {
        globalThis.App.showToast('⚠️ 本地存储空间已满，无法保存新记录，请清理缓存或上传云端', 'warning', 4500);
      }
      return false;
    }
  },

  _lsRemove(key) {
    try {
      const storage = this._getStorage();
      if (storage) storage.removeItem(key);
      return true;
    } catch (_) {
      return false;
    }
  },

  wasLastSaveOk() {
    return this._lastSaveOk !== false;
  },

  /**
   * 获取当前激活题库的存储键集
   */
  getActiveKeys(bankId = this.currentBankId) {
    return getBankStorageKeys(bankId || DEFAULT_BANK_ID);
  },

  /**
   * 一次性无损迁移老版本 v37 本地存档 (`quiz_user_data_2027` -> `kaoyan_progress_2027_1000`)
   */
  migrateLegacyStorageIfNeeded() {
    const defaultKeys = getBankStorageKeys(DEFAULT_BANK_ID);
    const newRaw = this._lsGet(defaultKeys.PROGRESS);
    const legacyRaw = this._lsGet(KY_CONFIG.STORAGE_KEYS.USER_DATA);

    if (!newRaw && legacyRaw) {
      try {
        const parsed = JSON.parse(legacyRaw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (!parsed.answers) parsed.answers = {};
          if (!parsed.mistakes) parsed.mistakes = {};
          if (this._lsSet(defaultKeys.PROGRESS, JSON.stringify(parsed))) {
            this._lsSet(KY_CONFIG.STORAGE_KEYS.MIGRATED_V38, String(Date.now()));
            return true;
          }
        }
      } catch (e) {
        // 即使旧数据损坏也绝不直接抹除，交由 getUserData 的容灾隔离处理
      }
    }
    return false;
  },

  /**
   * 加载题库目录清单 data/catalog.json（若失败则回退到内置默认 2027_1000 清单）
   */
  async loadCatalog(fetchImpl = globalThis.fetch) {
    const defaultCatalog = {
      defaultBankId: DEFAULT_BANK_ID,
      banks: [
        {
          id: DEFAULT_BANK_ID,
          title: '2027 肖秀荣考研政治 1000 题',
          shortTitle: '27版肖1000题',
          year: 2027,
          questionCount: 1148,
          version: ASSET_VERSION,
          file: 'data/banks/2027_1000.json',
          fallbackFile: 'data/questions.json',
          description: '2027 考研政治 1000 题官方答案与核心解析版'
        }
      ]
    };

    if (typeof fetchImpl !== 'function') {
      this.catalog = defaultCatalog;
      return this.catalog;
    }

    try {
      const res = await fetchImpl(`data/catalog.json?v=${ASSET_VERSION}`);
      if (res && res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.banks) && data.banks.length > 0) {
          this.catalog = data;
          return this.catalog;
        }
      }
    } catch (_) {}

    this.catalog = defaultCatalog;
    return this.catalog;
  },

  /**
   * 获取指定 bankId 的题库元数据
   */
  getBankMeta(bankId = this.currentBankId) {
    const list = (this.catalog && this.catalog.banks) || [];
    return list.find(b => b.id === bankId) || list[0] || {
      id: DEFAULT_BANK_ID,
      title: '2027 肖秀荣考研政治 1000 题',
      shortTitle: '27版肖1000题',
      year: 2027,
      version: ASSET_VERSION,
      file: 'data/banks/2027_1000.json',
      fallbackFile: 'data/questions.json'
    };
  },

  /**
   * 初始化题库与本地迁移
   */
  async init(targetBankId = null, fetchImpl = globalThis.fetch) {
    this.migrateLegacyStorageIfNeeded();

    if (!this.catalog) {
      await this.loadCatalog(fetchImpl);
    }

    const savedBankId = this._lsGet(KY_CONFIG.STORAGE_KEYS.CURRENT_BANK_ID);
    const desiredBankId = targetBankId || savedBankId || (this.catalog && this.catalog.defaultBankId) || DEFAULT_BANK_ID;

    // 校验 desiredBankId 是否在 catalog 中存在
    const existsInCatalog = this.catalog && Array.isArray(this.catalog.banks)
      && this.catalog.banks.some(b => b.id === desiredBankId);
    const nextBankId = existsInCatalog ? desiredBankId : DEFAULT_BANK_ID;

    if (this.questionsData && this.currentBankId === nextBankId) {
      return;
    }

    await this.loadBankQuestions(nextBankId, fetchImpl);
  },

  /**
   * 加载指定题库 JSON 并构建 questionsMap（带请求序号防快速切换竞态）
   */
  async loadBankQuestions(bankId = DEFAULT_BANK_ID, fetchImpl = globalThis.fetch) {
    const seq = ++this._bankLoadSeq;
    if (this._bankLoadController) {
      try { this._bankLoadController.abort(); } catch (_) {}
      this._bankLoadController = null;
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    this._bankLoadController = controller;

    const meta = this.getBankMeta(bankId);
    const ver = meta.version || ASSET_VERSION;
    const candidateUrls = [];
    if (meta.file) candidateUrls.push(`${meta.file}?v=${ver}`);
    if (meta.fallbackFile && meta.fallbackFile !== meta.file) {
      candidateUrls.push(`${meta.fallbackFile}?v=${ver}`);
    }

    let loadedData = null;
    let lastErr = null;
    for (const url of candidateUrls) {
      if (seq !== this._bankLoadSeq) return false;
      try {
        const res = controller
          ? await fetchImpl(url, { signal: controller.signal })
          : await fetchImpl(url);
        if (res && res.ok) {
          const parsedJson = await res.json();
          if (parsedJson && Array.isArray(parsedJson.questions)) {
            loadedData = parsedJson;
            break;
          }
        }
      } catch (e) {
        if (seq !== this._bankLoadSeq) return false;
        lastErr = e;
      }
    }

    if (seq !== this._bankLoadSeq) return false;
    if (this._bankLoadController === controller) {
      this._bankLoadController = null;
    }

    if (!loadedData || !Array.isArray(loadedData.questions)) {
      console.error('Failed to load question bank:', bankId, lastErr);
      if (globalThis.App && typeof globalThis.App.showToast === 'function') {
        globalThis.App.showToast(`未能加载题库文件 (${meta.file})，请检查网络或部署路径！`, 'error', 4500);
      }
      return false;
    }

    this.currentBankId = meta.id || bankId;
    this._storageWriteBlocked = this._blockedBanks.has(this.currentBankId);
    this.questionsData = loadedData;
    this.questionsMap = {};
    for (const q of loadedData.questions) {
      this.questionsMap[q.id] = q;
    }
    this.invalidateUserDataCache(this.currentBankId);

    const storage = this._getStorage();
    if (storage) {
      try {
        storage.setItem(KY_CONFIG.STORAGE_KEYS.CURRENT_BANK_ID, this.currentBankId);
      } catch (_) {}
    }
    return true;
  },

  /**
   * 切换当前题库
   */
  async switchBank(bankId, fetchImpl = globalThis.fetch) {
    if (!bankId) return true;
    if (bankId === this.currentBankId && this.questionsData) {
      this.cancelPendingBankLoad();
      return true;
    }
    return this.loadBankQuestions(bankId, fetchImpl);
  },

  /**
   * 读取指定题库（默认当前题库）的用户做题与错题记录（返回克隆副本，防止原地修改污染缓存）
   */
  getUserData(bankId = this.currentBankId) {
    const storage = this._getStorage();
    if (!storage) return { answers: {}, mistakes: {} };

    this.migrateLegacyStorageIfNeeded();
    const keys = this.getActiveKeys(bankId);

    const progRes = this._lsGetStrict(keys.PROGRESS);
    const legacyRes = (!progRes.value && keys.LEGACY_PROGRESS)
      ? this._lsGetStrict(keys.LEGACY_PROGRESS)
      : { ok: true, value: null };
    const raw = progRes.value || legacyRes.value;
    const readFailed = !progRes.ok || (!progRes.value && keys.LEGACY_PROGRESS && !legacyRes.ok);

    if (raw) {
      const cached = this._userDataCache[keys.bankId];
      if (cached && cached.raw === raw && cached.storage === storage) {
        this._blockedBanks.delete(keys.bankId);
        if (keys.bankId === this.currentBankId) this._storageWriteBlocked = false;
        return cloneUserData(cached.data);
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (!parsed.answers || typeof parsed.answers !== 'object' || Array.isArray(parsed.answers)) parsed.answers = {};
          if (!parsed.mistakes || typeof parsed.mistakes !== 'object' || Array.isArray(parsed.mistakes)) parsed.mistakes = {};
          this._blockedBanks.delete(keys.bankId);
          if (keys.bankId === this.currentBankId) this._storageWriteBlocked = false;
          this._userDataCache[keys.bankId] = { raw, storage, data: cloneUserData(parsed) };
          return parsed;
        }
      } catch (e) {
        console.error('Critical: LocalStorage corrupted, isolating bad data:', e);
        const dedupKey = `${keys.bankId}:${raw.length}:${raw.slice(0, 32)}`;
        if (!this._corruptBackedUp.has(dedupKey)) {
          this._corruptBackedUp.add(dedupKey);
          this._lsSet(`kaoyan_corrupt_bak_${keys.bankId}_${Date.now()}`, raw);
        }
        this._blockedBanks.add(keys.bankId);
        if (keys.bankId === this.currentBankId) this._storageWriteBlocked = true;
      }
      return { answers: {}, mistakes: {} };
    }
    if (!readFailed) {
      this._blockedBanks.delete(keys.bankId);
      if (keys.bankId === this.currentBankId) this._storageWriteBlocked = false;
    }
    return { answers: {}, mistakes: {} };
  },

  /**
   * 保存指定题库（默认当前题库）的用户做题与错题记录
   */
  saveUserData(data, bankId = this.currentBankId) {
    const keys = this.getActiveKeys(bankId);
    if (this._blockedBanks.has(keys.bankId) || (keys.bankId === this.currentBankId && this._storageWriteBlocked)) {
      console.warn('Storage write blocked due to corrupted data isolation protection.');
      this._lastSaveOk = false;
      return false;
    }
    const storage = this._getStorage();
    if (!storage) {
      this._lastSaveOk = false;
      return false;
    }

    const normalized = cloneUserData(data);
    const serialized = JSON.stringify(normalized);

    const ok = this._lsSet(keys.PROGRESS, serialized);
    this._lastSaveOk = ok;
    if (!ok) return false;

    this._userDataCache[keys.bankId] = { raw: serialized, storage, data: normalized };

    if (keys.LEGACY_PROGRESS) {
      this._lsSet(keys.LEGACY_PROGRESS, serialized);
    }
    if (globalThis.App && globalThis.App.auth && typeof globalThis.App.auth.markDirty === 'function') {
      globalThis.App.auth.markDirty(keys.bankId);
    }
    return true;
  },

  /**
   * 记录/读取当前题库是否需要在下次同步时执行整库 overwrite 快照覆盖（仅用于清空本地后）
   */
  setPendingOverwrite(flag, bankId = this.currentBankId) {
    const keys = this.getActiveKeys(bankId);
    if (flag) {
      this._overwriteSeq[keys.bankId] = (this._overwriteSeq[keys.bankId] || 0) + 1;
      return this._lsSet(keys.PENDING_OVERWRITE, 'true');
    }
    this._lsRemove(keys.PENDING_OVERWRITE);
    return true;
  },

  hasPendingOverwrite(bankId = this.currentBankId) {
    const keys = this.getActiveKeys(bankId);
    return this._lsGet(keys.PENDING_OVERWRITE) === 'true';
  },

  /**
   * 记录/读取章节局部重置范围（逐题独立时间戳 resetMap，旧版缺省/非法 resetAt 的条目安全丢弃避免误删新答案）
   */
  getPendingChapterReset(bankId = this.currentBankId) {
    const keys = this.getActiveKeys(bankId);
    const raw = this._lsGet(keys.PENDING_CHAPTER_RESET);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.resetMap && typeof parsed.resetMap === 'object' && !Array.isArray(parsed.resetMap)) {
        const cleanMap = {};
        let maxTs = 0;
        for (const [qid, ts] of Object.entries(parsed.resetMap)) {
          if (isSafeQid(qid) && Number.isFinite(ts) && ts > 0) {
            cleanMap[qid] = ts;
            if (ts > maxTs) maxTs = ts;
          }
        }
        const qids = Object.keys(cleanMap);
        if (qids.length > 0) {
          return { resetMap: cleanMap, qids, resetAt: maxTs };
        }
      } else if (parsed && Array.isArray(parsed.qids) && parsed.qids.length > 0) {
        if (!Number.isFinite(parsed.resetAt) || parsed.resetAt <= 0) {
          return null;
        }
        const ts = parsed.resetAt;
        const cleanMap = {};
        for (const qid of parsed.qids) {
          if (isSafeQid(qid)) cleanMap[qid] = ts;
        }
        const qids = Object.keys(cleanMap);
        if (qids.length > 0) {
          return { resetMap: cleanMap, qids, resetAt: ts };
        }
      }
    } catch (_) {}
    return null;
  },

  addPendingChapterReset(qids, bankId = this.currentBankId, resetAt = Date.now()) {
    if (!Array.isArray(qids) || qids.length === 0) return true;
    const keys = this.getActiveKeys(bankId);
    const existing = this.getPendingChapterReset(bankId);
    const nextMap = existing && existing.resetMap ? { ...existing.resetMap } : {};
    const safeTs = Number.isFinite(resetAt) && resetAt > 0 ? resetAt : Date.now();
    for (const qid of qids) {
      if (isSafeQid(qid)) {
        nextMap[qid] = Math.max(nextMap[qid] || 0, safeTs);
      }
    }
    if (Object.keys(nextMap).length > MAX_RESET_QIDS) {
      // 超出后端单次上限时升级为整库 overwrite 快照覆盖，避免永久卡在 HTTP 400
      const ok = this.setPendingOverwrite(true, bankId);
      if (ok) {
        this._lsRemove(keys.PENDING_CHAPTER_RESET);
      }
      return ok;
    }
    return this._lsSet(keys.PENDING_CHAPTER_RESET, JSON.stringify({
      resetMap: nextMap
    }));
  },

  prunePendingChapterReset(sentMap, bankId = this.currentBankId) {
    if (!sentMap || typeof sentMap !== 'object') return;
    const keys = this.getActiveKeys(bankId);
    const current = this.getPendingChapterReset(bankId);
    if (!current || !current.resetMap) return;
    const remaining = {};
    for (const [qid, curTs] of Object.entries(current.resetMap)) {
      const sentTs = sentMap[qid];
      if (!Number.isFinite(sentTs) || curTs > sentTs) {
        remaining[qid] = curTs;
      }
    }
    if (Object.keys(remaining).length === 0) {
      this._lsRemove(keys.PENDING_CHAPTER_RESET);
    } else {
      this._lsSet(keys.PENDING_CHAPTER_RESET, JSON.stringify({ resetMap: remaining }));
    }
  },

  clearPendingChapterReset(bankId = this.currentBankId) {
    const keys = this.getActiveKeys(bankId);
    this._lsRemove(keys.PENDING_CHAPTER_RESET);
  },

  /**
   * 记录/读取云端乐观锁版本号 version
   */
  getCloudVersion(bankId = this.currentBankId) {
    const keys = this.getActiveKeys(bankId);
    const v = parseInt(this._lsGet(keys.CLOUD_VERSION) || '', 10);
    return Number.isFinite(v) && v > 0 ? v : null;
  },

  setCloudVersion(version, bankId = this.currentBankId) {
    const keys = this.getActiveKeys(bankId);
    if (Number.isFinite(version) && version > 0) {
      this._lsSet(keys.CLOUD_VERSION, String(version));
    }
  },

  toCompact(bankId = this.currentBankId) {
    return toCompactPayload(this.getUserData(bankId));
  },

  mergeFromCompact(cloudData, bankId = this.currentBankId) {
    const current = this.getUserData(bankId);
    const merged = mergeFromCompactPayload(current, cloudData);
    const keys = this.getActiveKeys(bankId);
    const storage = this._getStorage();
    if (storage) {
      const s = JSON.stringify(merged);
      const ok = this._lsSet(keys.PROGRESS, s);
      this._lastSaveOk = ok;
      if (ok) {
        this._blockedBanks.delete(keys.bankId);
        if (keys.bankId === this.currentBankId) this._storageWriteBlocked = false;
        this._userDataCache[keys.bankId] = { raw: s, storage, data: cloneUserData(merged) };
        if (keys.LEGACY_PROGRESS) this._lsSet(keys.LEGACY_PROGRESS, s);
        if (cloudData && Number.isFinite(cloudData.version)) {
          this.setCloudVersion(cloudData.version, bankId);
        }
      }
    } else {
      this._lastSaveOk = false;
    }
    return merged;
  },

  setFromCloud(cloudData, bankId = this.currentBankId) {
    const newUserData = snapshotFromCompactPayload(cloudData);
    const keys = this.getActiveKeys(bankId);
    const storage = this._getStorage();
    if (storage) {
      const s = JSON.stringify(newUserData);
      const ok = this._lsSet(keys.PROGRESS, s);
      this._lastSaveOk = ok;
      if (ok) {
        this._blockedBanks.delete(keys.bankId);
        if (keys.bankId === this.currentBankId) this._storageWriteBlocked = false;
        this._userDataCache[keys.bankId] = { raw: s, storage, data: cloneUserData(newUserData) };
        if (keys.LEGACY_PROGRESS) this._lsSet(keys.LEGACY_PROGRESS, s);
        if (cloudData && Number.isFinite(cloudData.version)) {
          this.setCloudVersion(cloudData.version, bankId);
        }
      }
    } else {
      this._lastSaveOk = false;
    }
    return newUserData;
  },

  getOverview() {
    return computeOverview(this.questionsData, this.getUserData());
  },

  getQuestions(part, chapter, qType, mode) {
    return filterQuestions(this.questionsData, this.getUserData(), { part, chapter, qType, mode });
  },

  saveAnswer(qid, selected, timeSpent, isFlagged, evalNow = true) {
    const q = this.questionsMap[qid];
    if (!q) return { success: false, error: 'Question not found' };

    const userData = this.getUserData();
    const { isCorrect, stdAns } = evaluateAnswer(q, selected, evalNow);
    const userStr = Array.isArray(selected) ? selected.slice().sort().join('') : '';
    const nowIso = new Date().toISOString();

    if (!userData.answers[qid]) {
      userData.answers[qid] = {};
    }

    const rec = userData.answers[qid];
    rec.selected = selected;
    rec.time_spent = timeSpent;
    rec.is_flagged = isFlagged;
    rec.is_correct = isCorrect;
    rec.updated_at = nowIso;

    if (evalNow && userStr) {
      if (!isCorrect) {
        if (!userData.mistakes[qid]) {
          userData.mistakes[qid] = { question_id: qid, wrong_count: 0 };
        }
        userData.mistakes[qid].wrong_count = (userData.mistakes[qid].wrong_count || 0) + 1;
        userData.mistakes[qid].last_selected = selected;
        userData.mistakes[qid].standard_answer = stdAns;
        userData.mistakes[qid].mastered = false;
        userData.mistakes[qid].last_wrong_time = nowIso;
      } else if (isCorrect && userData.mistakes[qid]) {
        userData.mistakes[qid].mastered = true;
        userData.mistakes[qid].last_wrong_time = nowIso;
      }
    }

    if (!this.saveUserData(userData)) {
      this.invalidateUserDataCache(this.currentBankId);
      return { success: false, error: 'storage_write_failed' };
    }

    return {
      success: true,
      question_id: qid,
      is_correct: isCorrect,
      standard_answer: stdAns,
      source: q.source || '',
      analysis: q.analysis || '',
      tips: q.tips || '',
      tag: q.tag || ''
    };
  },

  toggleFlag(qid) {
    const userData = this.getUserData();
    const prev = userData.answers[qid] ? Boolean(userData.answers[qid].is_flagged) : false;
    const now = new Date().toISOString();
    if (!userData.answers[qid]) {
      userData.answers[qid] = { selected: [], time_spent: 0, is_flagged: true, updated_at: now };
    } else {
      userData.answers[qid].is_flagged = !prev;
      userData.answers[qid].updated_at = now;
    }
    if (!this.saveUserData(userData)) {
      this.invalidateUserDataCache(this.currentBankId);
      return prev;
    }
    return userData.answers[qid].is_flagged;
  },

  submitExam(part, chapter, examDraftAnswers = null) {
    const userData = this.getUserData();
    if (!examDraftAnswers || typeof examDraftAnswers !== 'object') {
      const report = gradeChapterExam(this.questionsData, userData, part, chapter);
      report.saved = this.saveUserData(userData);
      if (!report.saved) this.invalidateUserDataCache(this.currentBankId);
      return report;
    }

    // 考场草稿隔离判分：仅计入本次模考真实作答过的题目，绝不误判历史日常记录
    const isolatedSession = { answers: {}, mistakes: {} };
    const flaggedOnly = {};
    for (const [qid, draft] of Object.entries(examDraftAnswers)) {
      if (!draft) continue;
      if (Array.isArray(draft.selected) && draft.selected.length > 0) {
        isolatedSession.answers[qid] = {
          selected: [...draft.selected],
          time_spent: Number.isFinite(draft.time_spent) ? draft.time_spent : 0,
          is_flagged: Boolean(draft.is_flagged)
        };
      } else if (draft.is_flagged !== undefined) {
        flaggedOnly[qid] = {
          is_flagged: Boolean(draft.is_flagged),
          time_spent: Number.isFinite(draft.time_spent) && draft.time_spent >= 0 ? draft.time_spent : 0
        };
      }
    }

    const report = gradeChapterExam(this.questionsData, isolatedSession, part, chapter);

    // 交卷后将本次有效作答、标星与错题结果批量合并回本地持久化档案
    const submitIso = new Date().toISOString();
    for (const [qid, gradedAns] of Object.entries(isolatedSession.answers)) {
      userData.answers[qid] = { ...(userData.answers[qid] || {}), ...gradedAns };
    }
    for (const [qid, flagInfo] of Object.entries(flaggedOnly)) {
      if (userData.answers[qid]) {
        userData.answers[qid].is_flagged = flagInfo.is_flagged;
        userData.answers[qid].updated_at = submitIso;
      } else if (flagInfo.is_flagged) {
        userData.answers[qid] = { selected: [], time_spent: flagInfo.time_spent, is_flagged: true, updated_at: submitIso };
      }
    }
    for (const [qid, gradedMis] of Object.entries(isolatedSession.mistakes)) {
      const prev = userData.mistakes[qid];
      userData.mistakes[qid] = {
        question_id: qid,
        wrong_count: (prev ? (prev.wrong_count || 0) : 0) + (gradedMis.wrong_count || 1),
        last_selected: gradedMis.last_selected,
        standard_answer: gradedMis.standard_answer,
        mastered: false,
        last_wrong_time: gradedMis.last_wrong_time
      };
    }
    for (const r of report.results) {
      if (r.is_correct && userData.mistakes[r.id]) {
        userData.mistakes[r.id].mastered = true;
        userData.mistakes[r.id].last_wrong_time = submitIso;
      }
    }

    report.saved = this.saveUserData(userData);
    if (!report.saved) this.invalidateUserDataCache(this.currentBankId);
    return report;
  },

  resetChapter(part, chapter) {
    const userData = this.getUserData();
    if (this._blockedBanks.has(this.currentBankId) || this._storageWriteBlocked) {
      return { success: false, cleared_count: 0 };
    }
    const allQuestions = (this.questionsData && this.questionsData.questions) || [];
    const chQIds = allQuestions
      .filter(q => q.part === part && q.chapter === chapter)
      .map(q => q.id);

    for (const qid of chQIds) {
      if (userData.answers[qid]) {
        delete userData.answers[qid];
      }
      if (userData.mistakes && userData.mistakes[qid]) {
        delete userData.mistakes[qid];
      }
    }
    if (!this.saveUserData(userData)) {
      this.invalidateUserDataCache(this.currentBankId);
      return { success: false, cleared_count: 0 };
    }
    const resetMetaSaved = this.addPendingChapterReset(chQIds, this.currentBankId, Date.now());
    if (!resetMetaSaved) {
      return { success: false, cleared_count: chQIds.length, error: 'pending_reset_write_failed' };
    }
    return { success: true, cleared_count: chQIds.length };
  },

  getMistakes(part, chapter) {
    return computeMistakesList(this.questionsMap, this.getUserData(), { part, chapter });
  },

  mistakeAction(qid, action) {
    const userData = this.getUserData();
    if (userData.mistakes && userData.mistakes[qid]) {
      const nowIso = new Date().toISOString();
      if (action === 'remove' || action === 'master') {
        userData.mistakes[qid].mastered = true;
        userData.mistakes[qid].last_wrong_time = nowIso;
      } else if (action === 'unmaster') {
        userData.mistakes[qid].mastered = false;
        userData.mistakes[qid].last_wrong_time = nowIso;
      }
      if (!this.saveUserData(userData)) {
        this.invalidateUserDataCache(this.currentBankId);
        return { success: false, error: 'storage_write_failed' };
      }
      return { success: true };
    }
    return { success: false, error: 'Not found' };
  },

  /**
   * 导出当前题库进度为可备份对象（带 bankId 与版本标识）
   */
  exportBackupPayload(bankId = this.currentBankId) {
    const userData = this.getUserData(bankId);
    return {
      schemaVersion: 2,
      bankId: bankId || DEFAULT_BANK_ID,
      exportedAt: new Date().toISOString(),
      answers: userData.answers || {},
      mistakes: userData.mistakes || {}
    };
  },

  /**
   * 导入本地备份 JSON（兼容旧版无 bankId 备份文件，默认归入 '2027_1000'）
   */
  importBackupPayload(rawOrObj, fallbackBankId = DEFAULT_BANK_ID) {
    let parsed = rawOrObj;
    if (typeof rawOrObj === 'string') {
      try {
        parsed = JSON.parse(rawOrObj);
      } catch (e) {
        return { success: false, error: '备份文件不是合法的 JSON 格式' };
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { success: false, error: '备份数据结构无效' };
    }

    const targetBankId = (typeof parsed.bankId === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(parsed.bankId))
      ? parsed.bankId
      : (fallbackBankId || DEFAULT_BANK_ID);

    // 兼容紧凑格式与完整格式
    const answers = parsed.answers && typeof parsed.answers === 'object' && !Array.isArray(parsed.answers)
      ? parsed.answers
      : null;
    const mistakes = parsed.mistakes && typeof parsed.mistakes === 'object' && !Array.isArray(parsed.mistakes)
      ? parsed.mistakes
      : {};

    if (!answers) {
      return { success: false, error: '备份文件缺少有效的 answers 字段' };
    }

    // 检查第一项是否为紧凑数组，并对完整格式逐键进行原型污染防护与字段归一化
    const firstVal = Object.values(answers)[0];
    let finalUserData;
    if (Array.isArray(firstVal)) {
      finalUserData = snapshotFromCompactPayload({ answers, mistakes });
    } else {
      const fallbackIso = new Date().toISOString();
      const cleanAnswers = {};
      for (const [qid, rec] of Object.entries(answers)) {
        if (!isSafeQid(qid) || !rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
        const selStr = normalizeSelection(rec.selected !== undefined ? rec.selected : rec.choice);
        const parsedAt = rec.updated_at ? Date.parse(rec.updated_at) : NaN;
        cleanAnswers[qid] = {
          selected: selStr ? selStr.split('') : [],
          time_spent: Number.isFinite(rec.time_spent) && rec.time_spent >= 0 ? rec.time_spent : 0,
          is_flagged: Boolean(rec.is_flagged || rec.flagged),
          is_correct: rec.is_correct === true ? true : (rec.is_correct === false ? false : null),
          updated_at: Number.isFinite(parsedAt) ? new Date(parsedAt).toISOString() : fallbackIso
        };
      }
      const cleanMistakes = {};
      for (const [qid, rec] of Object.entries(mistakes)) {
        if (!isSafeQid(qid) || !rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
        const lastStr = normalizeSelection(rec.last_selected !== undefined ? rec.last_selected : rec.lastChoice);
        const stdStr = normalizeSelection(rec.standard_answer);
        const parsedAt = rec.last_wrong_time ? Date.parse(rec.last_wrong_time) : NaN;
        const normalizedMis = {
          question_id: qid,
          wrong_count: Number.isFinite(rec.wrong_count) && rec.wrong_count > 0 ? Math.floor(rec.wrong_count) : 1,
          last_selected: lastStr ? lastStr.split('') : [],
          mastered: Boolean(rec.mastered),
          last_wrong_time: Number.isFinite(parsedAt) ? new Date(parsedAt).toISOString() : fallbackIso
        };
        if (stdStr) normalizedMis.standard_answer = stdStr;
        cleanMistakes[qid] = normalizedMis;
      }
      finalUserData = { answers: cleanAnswers, mistakes: cleanMistakes };
    }

    const wasBlocked = this._blockedBanks.has(targetBankId);
    const prevCurrentBlocked = this._storageWriteBlocked;
    this._blockedBanks.delete(targetBankId);
    if (targetBankId === this.currentBankId) this._storageWriteBlocked = false;
    if (!this.saveUserData(finalUserData, targetBankId)) {
      if (wasBlocked) this._blockedBanks.add(targetBankId);
      if (targetBankId === this.currentBankId) this._storageWriteBlocked = prevCurrentBlocked;
      this.invalidateUserDataCache(targetBankId);
      return { success: false, error: '本地存储空间已满，导入失败' };
    }
    this.clearPendingChapterReset(targetBankId);
    this.setPendingOverwrite(false, targetBankId);
    return {
      success: true,
      bankId: targetBankId,
      answeredCount: Object.keys(finalUserData.answers).length,
      mistakesCount: Object.keys(finalUserData.mistakes).length
    };
  }
};

if (typeof globalThis !== 'undefined') {
  globalThis.DB = DB;
}
