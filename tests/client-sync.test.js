import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DB } from '../js/state/store.js';
import { KY_CONFIG, DEFAULT_BANK_ID, getBankStorageKeys } from '../js/config.js';
import { createAuthController } from '../js/core/sync.js';

function createMockStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    get length() { return store.size; },
    key(idx) { return Array.from(store.keys())[idx] ?? null; },
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); },
    keys() { return Array.from(store.keys()); }
  };
}

describe('前端云同步控制器 (cloud-sync.js + auth-ui.js) 状态机与并发安全测试', () => {
  let mockStorage;
  let origFetch;
  let origLocalStorage;
  let origDocument;
  let toasts;
  let mockApp;

  beforeEach(() => {
    mockStorage = createMockStorage();
    origFetch = globalThis.fetch;
    origLocalStorage = globalThis.localStorage;
    origDocument = globalThis.document;
    globalThis.localStorage = mockStorage;
    globalThis.document = {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    };

    DB._customStorage = mockStorage;
    DB._storageWriteBlocked = false;
    DB.currentBankId = DEFAULT_BANK_ID;
    const sampleBank = JSON.parse(fs.readFileSync(new URL('../data/questions.sample.json', import.meta.url), 'utf8'));
    DB.questionsData = sampleBank;
    DB.questionsMap = Object.fromEntries(sampleBank.questions.map(q => [q.id, q]));

    toasts = [];
    mockApp = {
      state: { questions: [], currentIndex: 0, selectedOptions: [], examDraftAnswers: {}, mistakesList: [], overview: {} },
      showToast(msg, type) { toasts.push({ msg, type }); },
      async showConfirm() { return true; },
      loadOverview() {}
    };
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = origLocalStorage;
    if (origDocument === undefined) delete globalThis.document;
    else globalThis.document = origDocument;
  });

  it('uploadToCloud 应携带当前/指定 bankId 并在收到 409 时先自动合并后重试携带最新版本号', async () => {
    const requests = [];
    let attempt = 0;
    globalThis.fetch = async (url, opts) => {
      requests.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
      attempt++;
      if (attempt === 1) {
        return new Response(JSON.stringify({
          success: false,
          code: 'VERSION_CONFLICT',
          version: 4,
          answers: { Q_0002: ['ABD', 1, 9000, 1] },
          mistakes: {},
          updatedAt: 9000
        }), { status: 409, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        success: true,
        version: 5,
        answers: { Q_0001: ['A', 1, 5000, 0], Q_0002: ['ABD', 1, 9000, 1] },
        mistakes: {},
        updatedAt: 9500
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    DB.saveUserData({
      answers: { Q_0001: { selected: ['A'], is_correct: true, updated_at: new Date(5000).toISOString() } },
      mistakes: {}
    }, '2027_1000');
    DB.setCloudVersion(2, '2027_1000');

    const auth = createAuthController(() => mockApp);
    auth.token = 'jwt.valid.token';
    auth.isDirty = true;
    mockStorage.setItem(KY_CONFIG.STORAGE_KEYS.IS_DIRTY, '1');

    await auth.uploadToCloud(true, '2027_1000');

    assert.equal(requests.length, 2);
    assert.equal(requests[0].body.bankId, '2027_1000');
    assert.equal(requests[0].body.expectedVersion, 2);
    assert.equal(requests[1].body.expectedVersion, 4);
    assert.ok(requests[1].body.answers.Q_0001);
    assert.ok(requests[1].body.answers.Q_0002);
    assert.equal(DB.getCloudVersion('2027_1000'), 5);
    assert.equal(auth.isDirty, false);
  });

  it('uploadToCloud 发送 resetMap 部分章节重置后，成功后应自动清除 PENDING_CHAPTER_RESET', async () => {
    const sentBodies = [];
    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      sentBodies.push(body);
      return new Response(JSON.stringify({
        success: true,
        version: 3,
        answers: {},
        mistakes: {},
        updatedAt: Date.now()
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    DB.saveUserData({
      answers: { Q_0001: { selected: ['A'], is_correct: true, updated_at: '2026-11-01T00:00:00.000Z' } },
      mistakes: {}
    }, '2027_1000');
    DB.resetChapter('第一部分 马克思主义基本原理', '导论');
    assert.equal(DB.hasPendingOverwrite('2027_1000'), false);
    const pendingReset = DB.getPendingChapterReset('2027_1000');
    assert.ok(pendingReset);
    assert.equal(pendingReset.qids.length, 2);

    const auth = createAuthController(() => mockApp);
    auth.token = 'jwt.valid.token';
    auth.isDirty = true;

    await auth.uploadToCloud(true, '2027_1000');

    assert.equal(sentBodies.length, 1);
    assert.equal(sentBodies[0].overwrite, false);
    assert.ok(sentBodies[0].resetMap);
    assert.ok(sentBodies[0].resetMap.Q_0001 > 0);
    assert.ok(sentBodies[0].resetMap.Q_0002 > 0);
    assert.equal(DB.getPendingChapterReset('2027_1000'), null);
  });

  it('409 重试返回 401 时必须触发 handleSessionExpired 并终止', async () => {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({ code: 'VERSION_CONFLICT', version: 2, answers: {}, mistakes: {} }), {
          status: 409,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ error: 'Token expired' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const auth = createAuthController(() => mockApp);
    auth.token = 'jwt.expiring';
    mockStorage.setItem(KY_CONFIG.STORAGE_KEYS.TOKEN, 'jwt.expiring');

    await auth.uploadToCloud(true, '2027_1000');

    assert.equal(calls, 2);
    assert.equal(auth.token, null);
    assert.equal(mockStorage.getItem(KY_CONFIG.STORAGE_KEYS.TOKEN), null);
  });

  it('syncAllDirtyBanks 仅上传有脏标记或待同步章节重置的题库', async () => {
    const uploadedBanks = [];
    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      uploadedBanks.push(body.bankId);
      return new Response(JSON.stringify({
        success: true,
        version: 2,
        answers: body.answers || {},
        mistakes: body.mistakes || {},
        updatedAt: Date.now()
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    DB.catalog = { defaultBankId: '2027_1000', banks: [{ id: '2027_1000' }, { id: '2028_1000' }] };
    const keys2028 = getBankStorageKeys('2028_1000');
    mockStorage.setItem(keys2028.PROGRESS, JSON.stringify({ answers: { Q_0001: { selected: ['B'], is_correct: false } }, mistakes: {} }));
    mockStorage.setItem(keys2028.IS_DIRTY, '1');

    const auth = createAuthController(() => mockApp);
    auth.token = 'jwt.valid.token';
    auth.isDirty = false;

    await auth.syncAllDirtyBanks();
    assert.deepEqual(uploadedBanks, ['2028_1000']);
    assert.equal(mockStorage.getItem(keys2028.IS_DIRTY), null);
  });

  it('登录时若云端下载失败，必须完整保留用户本机做题数据不清空', async () => {
    const keys = getBankStorageKeys('2027_1000');
    DB.saveUserData({
      answers: { Q_0001: { selected: ['B'], is_correct: true, updated_at: '2026-11-10T00:00:00.000Z' } },
      mistakes: {}
    }, '2027_1000');

    let step = 0;
    globalThis.fetch = async () => {
      step++;
      if (step === 1) {
        // /api/auth/login 成功
        return new Response(JSON.stringify({
          success: true,
          token: 'new.jwt.token',
          user: { id: 'u1', username: 'test01', nickname: '测试同学' }
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      // /api/progress/sync 下载失败 (500)
      return new Response(JSON.stringify({ error: 'D1 temporary outage' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const auth = createAuthController(() => mockApp);
    // 提供最小表单元素 mock
    const inputValues = {
      loginUsername: { value: 'test01' },
      loginPassword: { value: 'Secret123' },
      btnLoginSubmit: { disabled: false, textContent: '立即登录并同步' },
      authNotice: { style: {} }
    };
    globalThis.document.getElementById = (id) => inputValues[id] || null;

    await auth.handleLogin({ preventDefault() {} });

    // 虽然云端拉取失败，但本地已有 Q_0001 记录绝不能被误清
    const preserved = JSON.parse(mockStorage.getItem(keys.PROGRESS));
    assert.deepEqual(preserved.answers.Q_0001.selected, ['B']);
  });

  it('uploadToCloud 在途期间若用户继续答题，完成后不得清除 IS_DIRTY 或写入含新题的 LAST_UPLOAD_HASH', async () => {
    const keys = getBankStorageKeys('2027_1000');
    DB.saveUserData({
      answers: { Q_0001: { selected: ['B'], is_correct: true, updated_at: new Date(5000).toISOString() } },
      mistakes: {}
    }, '2027_1000');

    globalThis.fetch = async (_url, opts) => {
      const reqBody = JSON.parse(opts.body);
      // 模拟上传请求在途期间用户在本地答了 Q_0002
      DB.saveAnswer('Q_0002', ['A', 'B', 'D'], 12, false, true);
      return new Response(JSON.stringify({
        success: true,
        version: 2,
        answers: reqBody.answers,
        mistakes: reqBody.mistakes,
        updatedAt: Date.now()
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const auth = createAuthController(() => mockApp);
    auth.token = 'jwt.valid.token';
    auth.isDirty = true;
    mockStorage.setItem(keys.IS_DIRTY, '1');

    await auth.uploadToCloud(true, '2027_1000');

    // 在途新增的 Q_0002 尚未上传，必须保持 dirty 状态以便下次补传
    assert.equal(auth.isDirty, true);
    assert.equal(mockStorage.getItem(keys.IS_DIRTY), '1');
    const finalLocal = DB.getUserData('2027_1000');
    assert.ok(finalLocal.answers.Q_0002);
  });

  it('回归: 跨账号阻塞跨刷新持久化、在途 resetChapter 不被吞噬、downloadFromCloud 完成后排空上传队列', async () => {
    // 1. CROSS_ACCOUNT_BLOCKED 持久化：新创建的 auth 实例（模拟页面刷新）必须拦截 uploadToCloud
    mockStorage.setItem(KY_CONFIG.STORAGE_KEYS.TOKEN, 'jwt.user.b');
    mockStorage.setItem(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID, 'user-a');
    mockStorage.setItem(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED, '1');
    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount++;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    };
    const reloadedAuth = createAuthController(() => mockApp);
    reloadedAuth.token = 'jwt.user.b';
    reloadedAuth.currentUser = { id: 'user-b' };
    assert.equal(reloadedAuth.isCrossAccountBlocked(), true);
    await reloadedAuth.uploadToCloud(true, '2027_1000');
    assert.equal(fetchCount, 0);

    // 2. 在途上传期间重置另一章节 Q_0002，200 返回后仅清理 Q_0001，保留 Q_0002 待重置标记
    mockStorage.removeItem(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED);
    mockStorage.setItem(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID, 'user-b');
    reloadedAuth.setCrossAccountBlocked(false);
    DB.saveUserData({
      answers: {
        Q_0001: { selected: ['B'], is_correct: true, updated_at: new Date(1000).toISOString() },
        Q_0002: { selected: ['A'], is_correct: false, updated_at: new Date(2000).toISOString() }
      },
      mistakes: {}
    }, '2027_1000');
    DB.clearPendingChapterReset('2027_1000');
    DB.addPendingChapterReset(['Q_0001'], '2027_1000', 3000);
    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts.body);
      DB.addPendingChapterReset(['Q_0002'], '2027_1000', 5000);
      return new Response(JSON.stringify({
        success: true,
        version: 4,
        answers: body.answers,
        mistakes: body.mistakes,
        updatedAt: Date.now()
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    await reloadedAuth.uploadToCloud(true, '2027_1000');
    const leftoverReset = DB.getPendingChapterReset('2027_1000');
    assert.ok(leftoverReset && leftoverReset.resetMap);
    assert.equal(leftoverReset.resetMap.Q_0001, undefined);
    assert.equal(leftoverReset.resetMap.Q_0002, 5000);
    assert.equal(reloadedAuth.isDirty, true);

    // 3. downloadFromCloud 完成后应自动排空 _queuedBankIds
    const calls = [];
    let releaseDownload;
    const downloadStarted = new Promise(resolve => { releaseDownload = resolve; });
    globalThis.fetch = async (url, opts) => {
      const method = (opts && opts.method) || 'GET';
      calls.push(method);
      if (method === 'GET') {
        releaseDownload();
        await new Promise(r => setTimeout(r, 15));
        return new Response(JSON.stringify({
          success: true,
          version: 5,
          answers: {},
          mistakes: {},
          updatedAt: Date.now()
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        success: true,
        version: 6,
        answers: {},
        mistakes: {},
        updatedAt: Date.now()
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const dlPromise = reloadedAuth.downloadFromCloud(true, { bankId: '2027_1000' });
    await downloadStarted;
    await reloadedAuth.uploadToCloud(true, '2027_1000'); // 应进入队列
    await dlPromise;
    assert.deepEqual(calls, ['GET', 'POST']);

    // 4. handleStorageEvent(e.key === null) 应清空内存登录态并解除写入隔离
    DB._blockedBanks.add('2027_1000');
    DB._storageWriteBlocked = true;
    reloadedAuth.handleStorageEvent({ key: null });
    assert.equal(reloadedAuth.token, null);
    assert.equal(reloadedAuth.currentUser, null);
    assert.equal(DB._blockedBanks.size, 0);
    assert.equal(DB._storageWriteBlocked, false);
  });

  it('回归(Round 3): 切号时 isDirty=true 且队列含其他题库时，绝不 merge 或上传旧账号数据给新账号', async () => {
    const auth = createAuthController(() => mockApp);
    // 旧账号 A 留存活跃题库与另一题库进度 + 脏标记 + 队列
    mockStorage.setItem('kaoyan_data_owner_user_id_2027', 'user-a');
    mockStorage.setItem('kaoyan_progress_2027_1000', JSON.stringify({
      answers: { Q_0001: { selected: ['A'], is_correct: true, time: 1000 } },
      mistakes: {}
    }));
    mockStorage.setItem('kaoyan_progress_2028_1000', JSON.stringify({
      answers: { Q_9999: { selected: ['D'], is_correct: true, time: 2000 } },
      mistakes: {}
    }));
    auth.setSession('tok-b', { id: 'user-b', username: 'b', nickname: 'B' });
    auth.isDirty = true;
    auth._queuedBankIds = new Set(['2028_1000']);

    const calls = [];
    globalThis.fetch = async (url, opts) => {
      const method = (opts && opts.method) || 'GET';
      calls.push({ method, url: String(url) });
      if (method === 'GET') {
        return new Response(JSON.stringify({
          success: true,
          version: 3,
          answers: { Q_0002: ['C', 1, 5000, 0] },
          mistakes: {},
          updatedAt: 5000
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ success: true, version: 4, answers: {}, mistakes: {}, updatedAt: 6000 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const res = await auth._hydrateAfterAuth({ id: 'user-b', username: 'b', nickname: 'B' }, true, '[Test]');
    assert.equal(res.downloadOk, true);
    // 不应触发任何 POST 上传旧账号 2028_1000
    assert.deepEqual(calls.map(c => c.method), ['GET']);
    // 活跃题库只应有 user-b 的 Q_0002，不应合并 user-a 的 Q_0001
    const activeData = DB.getUserData('2027_1000');
    assert.equal(activeData.answers.Q_0001, undefined);
    assert.ok(activeData.answers.Q_0002);
    // 旧账号其他题库进度应已被原子清除
    assert.equal(mockStorage.getItem('kaoyan_progress_2028_1000'), null);
    assert.equal(auth.isDirty, false);
    assert.equal(mockStorage.getItem('kaoyan_data_owner_user_id_2027'), 'user-b');
    assert.equal(auth.isCrossAccountBlocked(), false);

    // 跨标签页 TOKEN 变更应清空 _queuedBankIds
    auth._queuedBankIds = new Set(['2028_1000']);
    auth.handleStorageEvent({ key: 'kaoyan_jwt_token_2027', newValue: 'tok-c' });
    assert.equal(auth._queuedBankIds.size, 0);

    // 已登录但 USER_INFO 暂缺失且存在 DATA_OWNER_USER_ID 时，isCrossAccountBlocked 应保守返回 true
    mockStorage.setItem('kaoyan_data_owner_user_id_2027', 'user-b');
    auth.token = 'tok-c';
    auth.currentUser = null;
    auth._crossAccountBlocked = false;
    mockStorage.removeItem('kaoyan_cross_account_blocked_2027');
    assert.equal(auth.isCrossAccountBlocked(), true);
  });

  it('回归(Round 4): 在途 uploadToCloud 遇 409 重试切号立即中止；同账号重登保留离线记录；notModified 切号拒收；跨标签登出清 _blockedBanks', async () => {
    const auth = createAuthController(() => mockApp);

    // 1. uploadToCloud 遇 409 期间若切号，绝不能用新 token 重试 POST
    auth.setSession('tok-old', { id: 'u1', username: 'u1', nickname: 'U1' });
    mockStorage.setItem('kaoyan_data_owner_user_id_2027', 'u1');
    mockStorage.setItem('kaoyan_progress_2027_1000', JSON.stringify({
      answers: { Q_0001: { selected: ['A'], is_correct: true, time: 1000 } },
      mistakes: {}
    }));
    DB.invalidateUserDataCache();
    auth.isDirty = true;
    const seenAuthHeaders = [];
    globalThis.fetch = async (url, opts) => {
      seenAuthHeaders.push(opts.headers.Authorization);
      // 模拟在第一次请求期间用户切换为 u2
      auth.setSession('tok-new', { id: 'u2', username: 'u2', nickname: 'U2' });
      auth.setCrossAccountBlocked(true);
      return new Response(JSON.stringify({
        success: false,
        code: 'VERSION_CONFLICT',
        version: 2,
        answers: {},
        mistakes: {}
      }), { status: 409, headers: { 'Content-Type': 'application/json' } });
    };
    await auth.uploadToCloud(true, '2027_1000');
    assert.deepEqual(seenAuthHeaders, ['Bearer tok-old']);

    // 2. 同账号重登 (isDifferentUser === false) 时本地离线未同步记录应双向合并保留
    auth.setCrossAccountBlocked(false);
    auth.setSession('tok-u1', { id: 'u1', username: 'u1', nickname: 'U1' });
    mockStorage.setItem('kaoyan_data_owner_user_id_2027', 'u1');
    mockStorage.setItem('kaoyan_is_dirty_2027', '1');
    mockStorage.setItem('kaoyan_progress_2027_1000', JSON.stringify({
      answers: { Q_LOCAL: { selected: ['B'], is_correct: true, time: 8000 } },
      mistakes: {}
    }));
    DB.invalidateUserDataCache();
    auth.isDirty = true;
    globalThis.fetch = async () => new Response(JSON.stringify({
      success: true,
      version: 5,
      answers: { Q_CLOUD: ['C', 1, 5000, 0] },
      mistakes: {},
      updatedAt: 5000
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    await auth._hydrateAfterAuth({ id: 'u1', username: 'u1', nickname: 'U1' }, false, '[Test]');
    const merged = DB.getUserData('2027_1000');
    assert.ok(merged.answers.Q_LOCAL, '离线答题记录应被保留');
    assert.ok(merged.answers.Q_CLOUD, '云端记录应被合并');

    // 3. 切号下载若收到 notModified 必须抛出异常而不是误领旧账号数据
    globalThis.fetch = async () => new Response(JSON.stringify({
      success: true,
      notModified: true,
      version: 5
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    await assert.rejects(() => auth.downloadFromCloud(true, {
      bankId: '2027_1000',
      forceFull: true,
      throwOnError: true,
      allowOverwriteDirty: true,
      clearOtherBanksOnSuccess: true
    }));

    // 4. 跨标签页登出 (TOKEN -> null) 应仅清理进度键已不存在的 _blockedBanks 条目
    mockStorage.setItem('kaoyan_progress_2028_corrupt', '{bad-json');
    mockStorage.removeItem('kaoyan_progress_2027_1000');
    mockStorage.removeItem('quiz_user_data_2027');
    DB._blockedBanks.add('2027_1000');
    DB._blockedBanks.add('2028_corrupt');
    DB._storageWriteBlocked = true;
    auth.handleStorageEvent({ key: 'kaoyan_jwt_token_2027', newValue: null });
    assert.equal(DB._blockedBanks.has('2027_1000'), false);
    assert.equal(DB._blockedBanks.has('2028_corrupt'), true);
    assert.equal(DB._storageWriteBlocked, false);
    DB._blockedBanks.clear();
  });

  it('回归(Round 5): 同账号重登保留离线清空/重置意图；downloadFromCloud 遇切号立即中止；uploadToCloud 合并失败抛错', async () => {
    const auth = createAuthController(() => mockApp);

    // 1. 离线 resetLocalData (PENDING_OVERWRITE=true) 后同账号重登不应复活云端数据
    auth.setSession('tok-u1', { id: 'u1', username: 'u1', nickname: 'U1' });
    mockStorage.setItem('kaoyan_data_owner_user_id_2027', 'u1');
    mockStorage.setItem('kaoyan_progress_2027_1000', JSON.stringify({ answers: {}, mistakes: {} }));
    mockStorage.setItem('kaoyan_is_dirty_2027', '1');
    DB.setPendingOverwrite(true, '2027_1000');
    DB.invalidateUserDataCache();
    auth.isDirty = true;
    globalThis.fetch = async () => new Response(JSON.stringify({
      success: true,
      version: 8,
      answers: { Q_OLD: ['A', 1, 5000, 0] },
      mistakes: {},
      updatedAt: 5000
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    await auth._hydrateAfterAuth({ id: 'u1', username: 'u1', nickname: 'U1' }, false, '[Test]');
    assert.equal(DB.getUserData('2027_1000').answers.Q_OLD, undefined);
    assert.equal(DB.hasPendingOverwrite('2027_1000'), true);
    DB.setPendingOverwrite(false, '2027_1000');

    // 2. 离线章节重置 (PENDING_CHAPTER_RESET) 后同账号重登不应复活已重置题目
    mockStorage.setItem('kaoyan_progress_2027_1000', JSON.stringify({
      answers: { Q_KEEP: { selected: ['B'], is_correct: true, time: 6000 } },
      mistakes: {}
    }));
    DB.addPendingChapterReset(['Q_RESET'], '2027_1000', 7000);
    DB.invalidateUserDataCache();
    auth.isDirty = true;
    globalThis.fetch = async () => new Response(JSON.stringify({
      success: true,
      version: 9,
      answers: { Q_RESET: ['A', 1, 5000, 0], Q_CLOUD: ['C', 1, 5000, 0] },
      mistakes: {},
      updatedAt: 5000
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    await auth._hydrateAfterAuth({ id: 'u1', username: 'u1', nickname: 'U1' }, false, '[Test]');
    const afterResetMerge = DB.getUserData('2027_1000');
    assert.equal(afterResetMerge.answers.Q_RESET, undefined);
    assert.ok(afterResetMerge.answers.Q_CLOUD);
    assert.ok(afterResetMerge.answers.Q_KEEP);
    DB.clearPendingChapterReset('2027_1000');

    // 3. downloadFromCloud 在途期间切换/注册新账号 u2，旧响应必须被丢弃
    auth.setSession('tok-u1-dl', { id: 'u1', username: 'u1', nickname: 'U1' });
    mockStorage.setItem('kaoyan_progress_2027_1000', JSON.stringify({ answers: {}, mistakes: {} }));
    DB.invalidateUserDataCache();
    globalThis.fetch = async () => {
      auth.setSession('tok-u2', { id: 'u2', username: 'u2', nickname: 'U2' });
      return new Response(JSON.stringify({
        success: true,
        version: 10,
        answers: { Q_U1_LEAK: ['D', 1, 9000, 0] },
        mistakes: {},
        updatedAt: 9000
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    await auth.downloadFromCloud(true, { bankId: '2027_1000', forceFull: true, allowOverwriteDirty: true });
    assert.equal(DB.getUserData('2027_1000').answers.Q_U1_LEAK, undefined);

    // 4. uploadToCloud 合并写入失败时应抛出异常，不能被 _applyLocalChapterReset 掩盖
    auth.setSession('tok-u2', { id: 'u2', username: 'u2', nickname: 'U2' });
    auth.setCrossAccountBlocked(false);
    mockStorage.setItem('kaoyan_data_owner_user_id_2027', 'u2');
    DB.setCloudVersion(1, '2027_1000');
    DB.addPendingChapterReset(['Q_R'], '2027_1000', 8000);
    auth.isDirty = true;
    const origSetItem = mockStorage.setItem.bind(mockStorage);
    let failMergeOnce = true;
    mockStorage.setItem = (k, v) => {
      if (k === 'kaoyan_progress_2027_1000' && failMergeOnce) {
        failMergeOnce = false;
        throw new Error('QuotaExceededError');
      }
      return origSetItem(k, v);
    };
    try {
      globalThis.fetch = async () => new Response(JSON.stringify({
        success: true,
        version: 12,
        answers: { Q_R: ['A', 1, 5000, 0], Q_BIG: ['B', 1, 5000, 0] },
        mistakes: {},
        updatedAt: 5000
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      await auth.uploadToCloud(true, '2027_1000');
      assert.equal(DB.getCloudVersion('2027_1000'), 1, '合并失败时云端版本号不应推进');
    } finally {
      mockStorage.setItem = origSetItem;
    }
  });
});
