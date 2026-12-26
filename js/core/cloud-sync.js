/**
 * 多题库云端同步调度、指纹防抖、409 乐观锁合并、跨标签协同与登出清理模块 (js/core/cloud-sync.js)
 */
import { KY_CONFIG } from '../config.js';
import { KyApi } from '../api.js';
import { DB } from '../state/store.js';
import { computeDataFingerprint as quizComputeDataFingerprint } from './quiz.js';

export function createCloudSyncMethods(getApp) {
  return {
    _lsGet(key) {
      try {
        return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
      } catch (_) {
        return null;
      }
    },

    _lsSet(key, value) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(key, String(value));
        }
      } catch (_) {}
    },

    _lsRemove(key) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem(key);
        }
      } catch (_) {}
    },

    fetchWithRetry(url, options = {}, maxRetries, timeoutMs, onRetry = null) {
      return KyApi.fetchWithRetry(url, options, { maxRetries, timeoutMs, onRetry });
    },

    getApiUrl(path) {
      return path;
    },

    getActiveSyncKeys(bankId = DB.currentBankId) {
      return DB.getActiveKeys(bankId);
    },

    isCrossAccountBlocked() {
      if (this._crossAccountBlocked) return true;
      const persistedFlag = this._lsGet(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED);
      if (persistedFlag === '1') {
        this._crossAccountBlocked = true;
        return true;
      }
      const ownerId = this._lsGet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID);
      if (ownerId && this.token && (!this.currentUser || !this.currentUser.id || String(ownerId) !== String(this.currentUser.id))) {
        return true;
      }
      return false;
    },

    setCrossAccountBlocked(blocked) {
      this._crossAccountBlocked = Boolean(blocked);
      if (blocked) {
        this._lsSet(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED, '1');
      } else {
        this._lsRemove(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED);
      }
    },

    _clearUploadQueue() {
      if (this._queuedBankIds && typeof this._queuedBankIds.clear === 'function') {
        this._queuedBankIds.clear();
      }
    },

    _nextQueuedBankId() {
      if (!this.token || this.isCrossAccountBlocked()) {
        this._clearUploadQueue();
        return null;
      }
      if (this._queuedBankIds && this._queuedBankIds.size > 0) {
        const nextId = this._queuedBankIds.values().next().value;
        this._queuedBankIds.delete(nextId);
        return nextId;
      }
      return null;
    },

    /**
     * 清理全部或跨题库同步元数据（防止登录切换账号/重置后遗留旧脏标记或旧题库进度）
     */
    purgeBankSyncMeta({ clearActiveProgress = false, clearOtherBanksProgress = false, activeBankId = DB.currentBankId } = {}) {
      const activeKeys = this.getActiveSyncKeys(activeBankId);
      const exactSyncKeys = new Set([
        KY_CONFIG.STORAGE_KEYS.LAST_SYNC_TIME,
        KY_CONFIG.STORAGE_KEYS.LAST_UPLOAD_HASH,
        KY_CONFIG.STORAGE_KEYS.IS_DIRTY
      ]);
      const syncPrefixes = [
        'kaoyan_last_sync_time_',
        'kaoyan_last_upload_hash_',
        'kaoyan_is_dirty_',
        'kaoyan_cloud_version_',
        'kaoyan_pending_overwrite_',
        'kaoyan_pending_reset_'
      ];

      let removedAnyProgress = false;
      let removedCount = 0;
      let ok = true;
      try {
        if (typeof localStorage === 'undefined') return { ok: true, removedCount: 0 };
        const allKeys = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k) allKeys.push(k);
        }
        for (const k of allKeys) {
          if (exactSyncKeys.has(k) || syncPrefixes.some(p => k.startsWith(p))) {
            try { localStorage.removeItem(k); } catch (_) { ok = false; }
            continue;
          }
          const isActiveProgressKey = k === activeKeys.PROGRESS || (activeKeys.LEGACY_PROGRESS && k === activeKeys.LEGACY_PROGRESS);
          if (k.startsWith('kaoyan_progress_') || k === KY_CONFIG.STORAGE_KEYS.USER_DATA) {
            if (isActiveProgressKey ? clearActiveProgress : clearOtherBanksProgress) {
              try {
                localStorage.removeItem(k);
                removedAnyProgress = true;
                removedCount++;
                if (DB._blockedBanks && typeof DB._blockedBanks.delete === 'function') {
                  const removedBankId = k.startsWith('kaoyan_progress_')
                    ? k.slice('kaoyan_progress_'.length)
                    : KY_CONFIG.DEFAULT_BANK_ID;
                  DB._blockedBanks.delete(removedBankId);
                  if (removedBankId === DB.currentBankId) DB._storageWriteBlocked = false;
                }
              } catch (_) {
                ok = false;
              }
            }
          }
        }
      } catch (_) {
        ok = false;
      }
      if (removedAnyProgress && typeof DB.invalidateUserDataCache === 'function') {
        DB.invalidateUserDataCache();
      }
      return { ok, removedCount };
    },

    refreshBankSyncState(bankId = DB.currentBankId) {
      const keys = this.getActiveSyncKeys(bankId);
      const rawTime = this._lsGet(keys.LAST_SYNC_TIME);
      this.lastSyncTime = rawTime ? parseInt(rawTime, 10) : null;

      try {
        const compactData = DB.toCompact(bankId);
        const currentHash = this.computeDataFingerprint(compactData);
        const lastUploadHash = this._lsGet(keys.LAST_UPLOAD_HASH);
        const isExplicitDirty = this._lsGet(keys.IS_DIRTY) === '1';
        const hasPendingReset = DB.hasPendingOverwrite(bankId) || Boolean(DB.getPendingChapterReset(bankId));
        this.isDirty = Boolean(isExplicitDirty || hasPendingReset || (lastUploadHash && currentHash !== lastUploadHash));
      } catch (e) {
        this.isDirty = false;
      }
      this.updateSyncUI();
    },

    async syncAllDirtyBanks() {
      if (!this.token || this.isSyncing || this.isCrossAccountBlocked()) return;
      const candidateIds = new Set([DB.currentBankId]);
      const banks = (DB.catalog && Array.isArray(DB.catalog.banks)) ? DB.catalog.banks : [];
      for (const b of banks) {
        if (b && b.id) candidateIds.add(b.id);
      }

      for (const bId of candidateIds) {
        const keys = this.getActiveSyncKeys(bId);
        const dirtyFlag = this._lsGet(keys.IS_DIRTY) === '1';
        const hasPending = DB.hasPendingOverwrite(bId) || Boolean(DB.getPendingChapterReset(bId));
        const isCurrentDirty = (bId === DB.currentBankId) && (this.isDirty || this.isNetworkWeak);
        if (dirtyFlag || hasPending || isCurrentDirty) {
          await this.uploadToCloud(true, bId);
        }
      }
    },

    handleStorageEvent(e) {
      if (!e || typeof localStorage === 'undefined') return;
      const App = getApp();

      // 其他标签页执行了 localStorage.clear()
      if (e.key === null) {
        this.token = null;
        this.currentUser = null;
        this.isDirty = false;
        this.lastSyncTime = null;
        this.isNetworkWeak = false;
        this._crossAccountBlocked = false;
        this._clearUploadQueue();
        if (DB._blockedBanks && typeof DB._blockedBanks.clear === 'function') DB._blockedBanks.clear();
        DB._storageWriteBlocked = false;
        if (typeof DB.invalidateUserDataCache === 'function') DB.invalidateUserDataCache();
        if (App && typeof App.clearPendingMasterTimers === 'function') App.clearPendingMasterTimers();
        this.renderAuthUI();
        this.refreshBankSyncState(DB.currentBankId);
        if (App && typeof App.refreshActiveViewData === 'function') {
          App.refreshActiveViewData();
        }
        return;
      }

      if (e.key === KY_CONFIG.STORAGE_KEYS.TOKEN) {
        if (typeof DB.invalidateUserDataCache === 'function') DB.invalidateUserDataCache();
        if (!e.newValue) {
          this.token = null;
          this.currentUser = null;
          this.isDirty = false;
          this.lastSyncTime = null;
          this.isNetworkWeak = false;
          this._crossAccountBlocked = false;
          this._clearUploadQueue();
          if (DB._blockedBanks && typeof DB._blockedBanks.forEach === 'function') {
            const toUnblock = [];
            DB._blockedBanks.forEach((bId) => {
              const bKeys = this.getActiveSyncKeys(bId);
              const hasProg = this._lsGet(bKeys.PROGRESS);
              const hasLegacy = bKeys.LEGACY_PROGRESS ? this._lsGet(bKeys.LEGACY_PROGRESS) : null;
              if (!hasProg && !hasLegacy) toUnblock.push(bId);
            });
            for (const bId of toUnblock) {
              DB._blockedBanks.delete(bId);
            }
            DB._storageWriteBlocked = DB._blockedBanks.has(DB.currentBankId);
          }
          if (App && typeof App.clearPendingMasterTimers === 'function') App.clearPendingMasterTimers();
          this.renderAuthUI();
          if (App && typeof App.refreshActiveViewData === 'function') {
            App.refreshActiveViewData();
          } else if (App && typeof App.loadOverview === 'function' && App.state && App.state.currentView === 'hub') {
            App.loadOverview();
          }
          return;
        }
        if (e.newValue !== this.token) {
          this.token = e.newValue;
          this._clearUploadQueue();
          if (App && typeof App.clearPendingMasterTimers === 'function') App.clearPendingMasterTimers();
          const rawUser = this._lsGet(KY_CONFIG.STORAGE_KEYS.USER_INFO);
          try {
            this.currentUser = rawUser ? JSON.parse(rawUser) : null;
          } catch (_) {
            this.currentUser = null;
          }
          this._crossAccountBlocked = this._lsGet(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED) === '1';
          this.refreshBankSyncState(DB.currentBankId);
          this.renderAuthUI();
          if (App && typeof App.refreshActiveViewData === 'function') {
            App.refreshActiveViewData();
          } else if (App && typeof App.loadOverview === 'function' && App.state && App.state.currentView === 'hub') {
            App.loadOverview();
          }
        }
        return;
      }

      if (e.key === KY_CONFIG.STORAGE_KEYS.USER_INFO && this.token) {
        try {
          this.currentUser = e.newValue ? JSON.parse(e.newValue) : null;
          this.renderAuthUI();
        } catch (_) {}
        return;
      }

      if (e.key === KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED || e.key === KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID) {
        this._crossAccountBlocked = this._lsGet(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED) === '1';
        this.updateSyncUI();
        return;
      }

      const activeKeys = this.getActiveSyncKeys(DB.currentBankId);
      const isProgressChanged = e.key === activeKeys.PROGRESS
        || (activeKeys.LEGACY_PROGRESS && e.key === activeKeys.LEGACY_PROGRESS);
      const isSyncMetaChanged = e.key === activeKeys.IS_DIRTY
        || e.key === activeKeys.LAST_SYNC_TIME
        || e.key === activeKeys.PENDING_OVERWRITE
        || e.key === activeKeys.PENDING_CHAPTER_RESET;

      if (isProgressChanged || isSyncMetaChanged) {
        if (isProgressChanged && typeof DB.invalidateUserDataCache === 'function') {
          DB.invalidateUserDataCache(DB.currentBankId);
        }
        this.refreshBankSyncState(DB.currentBankId);
        if (isProgressChanged && App && typeof App.refreshActiveViewData === 'function') {
          App.refreshActiveViewData();
        }
      }
    },

    init() {
      if (typeof document !== 'undefined' && !this._clickListenerBound) {
        this._clickListenerBound = true;
        document.addEventListener('click', (e) => {
          if (e && e.target && typeof e.target.closest === 'function' && e.target.closest('#userDropdownMenu, [data-action="auth-toggle-menu"]')) {
            return;
          }
          this.closeUserMenu();
        });
      }

      if (typeof window !== 'undefined') {
        if (!this._onlineListenerBound) {
          this._onlineListenerBound = true;
          window.addEventListener('online', () => {
            console.log('[Network] Connection restored to online.');
            if (this.token && !this.isCrossAccountBlocked()) {
              this.syncAllDirtyBanks().catch(e => {
                console.warn('[Network] Auto-resume upload deferred:', e);
              });
            }
          });
        }
        if (!this._storageListenerBound) {
          this._storageListenerBound = true;
          window.addEventListener('storage', (e) => this.handleStorageEvent(e));
        }
      }

      this._crossAccountBlocked = this._lsGet(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED) === '1';
      this.refreshBankSyncState(DB.currentBankId);

      if (this.token) {
        this.checkSession();
      } else {
        this.renderAuthUI();
      }
      this.updateSyncUI();
    },

    markDirty(bankId = DB.currentBankId) {
      const targetId = bankId || DB.currentBankId;
      const keys = this.getActiveSyncKeys(targetId);
      this._lsSet(keys.IS_DIRTY, '1');
      if (targetId === DB.currentBankId) {
        this.isDirty = true;
        this.updateSyncUI();
      }
    },

    purgeAllUserData(reason) {
      const App = getApp();
      const exactKeys = new Set([
        KY_CONFIG.STORAGE_KEYS.TOKEN,
        KY_CONFIG.STORAGE_KEYS.USER_INFO,
        KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID,
        KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED,
        KY_CONFIG.STORAGE_KEYS.LAST_SESSION_CHECK,
        KY_CONFIG.STORAGE_KEYS.CURRENT_BANK_ID,
        KY_CONFIG.STORAGE_KEYS.MIGRATED_V38,
        'kaoyan_admin_secret_saved'
      ]);

      this.purgeBankSyncMeta({ clearActiveProgress: true, clearOtherBanksProgress: true });
      for (const k of exactKeys) {
        this._lsRemove(k);
      }
      try {
        if (typeof localStorage !== 'undefined') {
          const toDelete = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith('kaoyan_corrupt_bak_')) toDelete.push(k);
          }
          for (const k of toDelete) localStorage.removeItem(k);
        }
      } catch (_) {}
      this._setSavedAdminSecret('');
      this._lastAdminResult = null;
      this.setCrossAccountBlocked(false);
      this._clearUploadQueue();
      if (App && typeof App.clearPendingMasterTimers === 'function') App.clearPendingMasterTimers();
      DB._storageWriteBlocked = false;
      if (DB._blockedBanks && typeof DB._blockedBanks.clear === 'function') DB._blockedBanks.clear();
      if (typeof DB.invalidateUserDataCache === 'function') DB.invalidateUserDataCache();

      this.token = null;
      this.currentUser = null;
      this.isDirty = false;
      this.lastSyncTime = null;
      this.isNetworkWeak = false;

      if (App && App.state) {
        App.state.questions = [];
        App.state.mistakesList = [];
        App.state.overview = null;
        App.state.currentIndex = 0;
        App.state.selectedOptions = [];
        App.state.examDraftAnswers = {};
        App.state.lastExamSnapshot = null;
        App.state.isEvaluated = false;
        App.state.isFlagged = false;
      }

      this.renderAuthUI();

      if (this._reloadTimer) clearTimeout(this._reloadTimer);
      if (reason && App && typeof App.showToast === 'function') {
        App.showToast(reason, 'info', 2000);
        this._reloadTimer = setTimeout(() => location.reload(), 650);
      } else if (typeof location !== 'undefined') {
        location.reload();
      }
    },

    handleSessionExpired(isSilent = false) {
      const App = getApp();
      this.token = null;
      this.currentUser = null;
      this._clearUploadQueue();
      if (App && typeof App.clearPendingMasterTimers === 'function') App.clearPendingMasterTimers();
      this._lsRemove(KY_CONFIG.STORAGE_KEYS.TOKEN);
      this._lsRemove(KY_CONFIG.STORAGE_KEYS.USER_INFO);
      this._lsRemove(KY_CONFIG.STORAGE_KEYS.LAST_SESSION_CHECK);
      this.renderAuthUI();
      if (!isSilent && App && typeof App.showToast === 'function') {
        App.showToast('🔑 您的登录凭证已过期或失效，本地做题记录已完整保留，请重新登录！', 'warning', 4200);
        this.openAuthModal('login');
      }
    },

    async handleUserDeleted() {
      const App = getApp();
      this._clearUploadQueue();
      if (App && typeof App.clearPendingMasterTimers === 'function') App.clearPendingMasterTimers();
      const shouldPurge = await App.showConfirm({
        title: '账号云端状态异常',
        message: '您的账号在云端已被注销或不存在。\n\n如需完整保留当前做题记录并转为离线访客模式，请点击「保留本地继续离线」；如确认清空本机所有答题缓存，请点击「清空本地缓存」。',
        confirmText: '清空本地缓存',
        cancelText: '保留本地继续离线',
        danger: true
      });
      if (shouldPurge) {
        this.purgeAllUserData('账号已在云端注销，本地数据已清空');
      } else {
        this.token = null;
        this.currentUser = null;
        this._lsRemove(KY_CONFIG.STORAGE_KEYS.TOKEN);
        this._lsRemove(KY_CONFIG.STORAGE_KEYS.USER_INFO);
        this._lsRemove(KY_CONFIG.STORAGE_KEYS.LAST_SESSION_CHECK);
        this.renderAuthUI();
        App.showToast('已保留本地做题记录，当前转为离线访客模式', 'info', 3500);
      }
    },

    setSession(token, user) {
      this.token = token;
      this.currentUser = user;
      // 先写 USER_INFO 再写 TOKEN，防止其他标签页收到 TOKEN 事件时读到旧 USER_INFO
      if (user) {
        this._lsSet(KY_CONFIG.STORAGE_KEYS.USER_INFO, JSON.stringify(user));
      }
      this._lsSet(KY_CONFIG.STORAGE_KEYS.TOKEN, token);
      this.renderAuthUI();
    },

    /**
     * 复用 quiz.js 中无时间戳干扰且按题号排序的确定性 FNV-1a 指纹
     */
    computeDataFingerprint(compactData) {
      return quizComputeDataFingerprint(compactData);
    },

    async checkSession() {
      if (!this.token) return;
      try {
        const cachedUser = this._lsGet(KY_CONFIG.STORAGE_KEYS.USER_INFO);
        if (cachedUser) {
          try {
            this.currentUser = JSON.parse(cachedUser);
            this.renderAuthUI();
          } catch (e) {}
        }

        if (this.token && this.token.includes('.')) {
          try {
            const parts = this.token.split('.');
            if (parts.length === 3) {
              const payloadPart = parts[1];
              let base64 = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
              while (base64.length % 4) base64 += '=';
              const bin = atob(base64);
              const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
              const jsonStr = typeof TextDecoder === 'function' ? new TextDecoder().decode(bytes) : bin;
              const payload = JSON.parse(jsonStr);
              if (payload && payload.exp && (Date.now() / 1000) > payload.exp) {
                this.handleSessionExpired(true);
                return;
              }
            }
          } catch (_) {}
        }

        // 老版本升级兼容：若已验证当前用户且未记录 DATA_OWNER_USER_ID 且无跨账号阻塞，自动回填
        const existingOwner = this._lsGet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID);
        if (!existingOwner && this.currentUser && this.currentUser.id && this._lsGet(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED) !== '1') {
          this._lsSet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID, this.currentUser.id);
        }

        const now = Date.now();
        const lastCheck = parseInt(this._lsGet(KY_CONFIG.STORAGE_KEYS.LAST_SESSION_CHECK) || '0', 10);
        if (lastCheck && (now - lastCheck < KY_CONFIG.SESSION.CHECK_INTERVAL_MS) && this.currentUser) {
          return;
        }

        const res = await KyApi.fetchWithRetry(
          this.getApiUrl('/api/auth/me'),
          { headers: { 'Authorization': `Bearer ${this.token}` } },
          { maxRetries: 0, timeoutMs: KY_CONFIG.SYNC.TIMEOUT_MS }
        );

        if (res.status === 401) {
          this.handleSessionExpired(true);
          return;
        }
        const parsed = await KyApi.parseResponse(res);
        if (res.status === 404 && parsed.code === 'USER_DELETED') {
          await this.handleUserDeleted();
          return;
        }

        if (res.ok) {
          const data = parsed.data;
          if (parsed.ok && data.user) {
            this.currentUser = data.user;
            this._lsSet(KY_CONFIG.STORAGE_KEYS.USER_INFO, JSON.stringify(data.user));
            this._lsSet(KY_CONFIG.STORAGE_KEYS.LAST_SESSION_CHECK, String(now));
            const ownerAfterMe = this._lsGet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID);
            if (!ownerAfterMe && data.user.id && this._lsGet(KY_CONFIG.STORAGE_KEYS.CROSS_ACCOUNT_BLOCKED) !== '1') {
              this._lsSet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID, data.user.id);
            }
            this.renderAuthUI();
          }
        }
      } catch (e) {}
    },

    async logout(promptUser = true) {
      const App = getApp();
      if (promptUser) {
        const confirmLogout = await App.showConfirm({
          title: '退出登录确认',
          message: '确定要退出当前账号登录吗？退出后将清空本机各题库的答题缓存。',
          confirmText: '确认退出',
          cancelText: '取消',
          danger: true
        });
        if (!confirmLogout) return;
        this.purgeAllUserData('已成功退出登录，本地答题记录已清空');
        return;
      }
      this.purgeAllUserData();
    },

    async resetLocalData() {
      const App = getApp();
      const confirmed = await App.showConfirm({
        title: '清空本机记录',
        message: '确定要清空本机当前题库所有的刷题记录与错题本吗？\n清空后本机进度归零。若需同步清空云端，可在刷新后点击「上传云端」覆盖。',
        confirmText: '确定清空',
        cancelText: '取消',
        danger: true
      });
      if (!confirmed) return;

      if (App && typeof App.clearPendingMasterTimers === 'function') App.clearPendingMasterTimers();
      const keys = this.getActiveSyncKeys();
      this._lsRemove(keys.PROGRESS);
      if (keys.LEGACY_PROGRESS) this._lsRemove(keys.LEGACY_PROGRESS);
      DB._storageWriteBlocked = false;
      if (DB._blockedBanks && typeof DB._blockedBanks.delete === 'function') {
        DB._blockedBanks.delete(DB.currentBankId);
      }
      DB.saveUserData({ answers: {}, mistakes: {} });
      DB.clearPendingChapterReset();
      const overwriteSaved = DB.setPendingOverwrite(true);
      if (!overwriteSaved && App && typeof App.showToast === 'function') {
        App.showToast('⚠️ 清空标记写入失败（存储空间可能已满），请重试', 'warning', 3500);
      }
      this._lsRemove(keys.LAST_SYNC_TIME);
      this._lsRemove(keys.LAST_UPLOAD_HASH);
      this._lsSet(keys.IS_DIRTY, '1');
      this.isDirty = true;
      this.lastSyncTime = null;

      if (App && App.state) {
        App.state.questions = [];
        App.state.mistakesList = [];
        App.state.overview = null;
        App.state.currentIndex = 0;
        App.state.selectedOptions = [];
        App.state.examDraftAnswers = {};
        App.state.lastExamSnapshot = null;
        App.state.isEvaluated = false;
        App.state.isFlagged = false;
      }

      App.showToast('🧹 已清空本机当前题库所有刷题记录与错题本！', 'success', 2000);
      if (this._reloadTimer) clearTimeout(this._reloadTimer);
      this._reloadTimer = setTimeout(() => location.reload(), 700);
    },

    _applyLocalChapterReset(bankId, resetInfo) {
      if (!resetInfo) return true;
      const curData = DB.getUserData(bankId);
      let resetMap = {};
      if (resetInfo.resetMap && typeof resetInfo.resetMap === 'object') {
        resetMap = resetInfo.resetMap;
      } else if (Array.isArray(resetInfo.qids) && Number.isFinite(resetInfo.resetAt) && resetInfo.resetAt > 0) {
        resetMap = Object.fromEntries(resetInfo.qids.map(q => [q, resetInfo.resetAt]));
      }
      let changed = false;
      for (const [qid, ts] of Object.entries(resetMap)) {
        if (!Number.isFinite(ts) || ts <= 0) continue;
        const ans = curData.answers && curData.answers[qid];
        const ansTime = ans && ans.updated_at ? (Date.parse(ans.updated_at) || 0) : 0;
        if (ans && ansTime <= ts) {
          delete curData.answers[qid];
          changed = true;
        }
        const mis = curData.mistakes && curData.mistakes[qid];
        const misTime = mis && mis.last_wrong_time ? (Date.parse(mis.last_wrong_time) || 0) : 0;
        if (mis && misTime <= ts) {
          delete curData.mistakes[qid];
          changed = true;
        }
      }
      if (changed) {
        const keys = this.getActiveSyncKeys(bankId);
        const s = JSON.stringify(curData);
        const ok = DB._lsSet(keys.PROGRESS, s);
        DB._lastSaveOk = ok;
        if (!ok) {
          if (typeof DB.invalidateUserDataCache === 'function') DB.invalidateUserDataCache(bankId);
          return false;
        }
        if (keys.LEGACY_PROGRESS) DB._lsSet(keys.LEGACY_PROGRESS, s);
        if (typeof DB.invalidateUserDataCache === 'function') DB.invalidateUserDataCache(bankId);
      }
      return true;
    },

    /**
     * ☁️ 上传指定题库进度到云端（支持 bankId、resetMap、上传队列、expectedVersion 乐观锁 409 多轮重试、整库 overwrite）
     */
    async uploadToCloud(isSilent = false, targetBankId = null) {
      const App = getApp();
      if (!this.token) {
        if (!isSilent) this.openAuthModal('login');
        return;
      }

      const startToken = this.token;
      const bankId = targetBankId || DB.currentBankId;
      if (this.isCrossAccountBlocked()) {
        if (!isSilent && App && typeof App.showToast === 'function') {
          App.showToast('⚠️ 检测到尚未完成的跨账号同步，请先从云端拉取新账号进度', 'warning', 4000);
        }
        return;
      }

      const keys = this.getActiveSyncKeys(bankId);

      try {
        const preCompact = DB.toCompact(bankId);
        const preHash = this.computeDataFingerprint(preCompact);
        const lastUploadHash = this._lsGet(keys.LAST_UPLOAD_HASH);
        const isBankDirty = this._lsGet(keys.IS_DIRTY) === '1' || (bankId === DB.currentBankId && this.isDirty);
        const hasPendingReset = DB.hasPendingOverwrite(bankId) || Boolean(DB.getPendingChapterReset(bankId));

        if (!isBankDirty && !hasPendingReset && lastUploadHash && lastUploadHash === preHash) {
          if (!isSilent) {
            App.showToast('💡 当前做题进度已与云端一致，无需重复保存！', 'info');
          }
          if (bankId === DB.currentBankId) {
            this.isNetworkWeak = false;
            this.updateSyncUI();
          }
          return;
        }
      } catch (e) {
        console.warn('[CloudSync] Pre-upload check skipped:', e);
      }

      if (!isSilent) {
        const ok = await App.showConfirm({
          title: '上传进度至云端',
          message: '确定要将当前题库做题进度与错题本保存至云端吗？',
          confirmText: '立即上传',
          cancelText: '取消',
          danger: false
        });
        if (!ok) return;
        if (!this.token || this.token !== startToken || this.isCrossAccountBlocked()) {
          return;
        }
      }

      if (this.isSyncing) {
        if (!this._queuedBankIds) this._queuedBankIds = new Set();
        this._queuedBankIds.add(bankId);
        if (!isSilent && App && typeof App.showToast === 'function') {
          App.showToast('正在同步中，将在完成后自动补传...', 'info', 2500);
        }
        return;
      }

      const isUploadStale = () => !this.token || this.token !== startToken || this.isCrossAccountBlocked();
      let nextQueuedBankId = null;
      try {
        this.isSyncing = true;
        this.retryStatusText = '';
        this.updateSyncUI();

        // 在确认弹窗后现取最新数据，并快照重置序列号与待重置条目，防止在途新增重置被误清
        let compactData = DB.toCompact(bankId);
        let sentHash = this.computeDataFingerprint(compactData);
        const shouldOverwrite = DB.hasPendingOverwrite(bankId);
        const sentOverwriteSeq = typeof DB.getOverwriteSeq === 'function' ? DB.getOverwriteSeq(bankId) : 0;
        const chapterReset = shouldOverwrite ? null : DB.getPendingChapterReset(bankId);
        const sentResetMap = (chapterReset && chapterReset.resetMap) ? { ...chapterReset.resetMap } : null;
        let expectedVersion = DB.getCloudVersion(bankId);

        const doPost = async (payloadCompact, ver, overwriteFlag, resetInfo = null) => {
          const bodyObj = {
            bankId,
            ...payloadCompact,
            overwrite: !!overwriteFlag
          };
          if (ver !== null && ver !== undefined) {
            bodyObj.expectedVersion = ver;
          }
          if (!overwriteFlag && resetInfo && resetInfo.resetMap && Object.keys(resetInfo.resetMap).length > 0) {
            bodyObj.resetMap = resetInfo.resetMap;
          } else if (!overwriteFlag && resetInfo && Array.isArray(resetInfo.qids) && resetInfo.qids.length > 0) {
            bodyObj.resetQids = resetInfo.qids;
            bodyObj.resetAt = resetInfo.resetAt;
          }
          return this.fetchWithRetry(
            this.getApiUrl('/api/progress/sync'),
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${startToken}`
              },
              body: JSON.stringify(bodyObj)
            },
            2,
            KY_CONFIG.SYNC.TIMEOUT_MS,
            (attempt, maxRetries) => {
              this.retryStatusText = `重试中 (${attempt}/${maxRetries})...`;
              this.updateSyncUI();
            }
          );
        };

        let res = null;
        let parsed = null;
        let data = null;
        const MAX_CONFLICT_RETRIES = 3;

        for (let conflictAttempt = 0; conflictAttempt <= MAX_CONFLICT_RETRIES; conflictAttempt++) {
          if (isUploadStale()) return;
          res = await doPost(compactData, expectedVersion, shouldOverwrite, chapterReset);
          if (isUploadStale()) return;

          if (res.status === 401) {
            this.handleSessionExpired(isSilent);
            return;
          }
          parsed = await KyApi.parseResponse(res);
          data = parsed.data;
          if (isUploadStale()) return;

          if (res.status === 404 && parsed.code === 'USER_DELETED') {
            await this.handleUserDeleted();
            return;
          }

          if (res.status === 409 && data && data.code === 'VERSION_CONFLICT' && conflictAttempt < MAX_CONFLICT_RETRIES) {
            expectedVersion = data.version;
            if (shouldOverwrite) {
              DB.setCloudVersion(data.version, bankId);
            } else {
              DB.mergeFromCompact(data, bankId);
              if (!DB.wasLastSaveOk()) {
                throw new Error('本地存储写入失败（存储空间可能已满）');
              }
              const latestResetForMerge = DB.getPendingChapterReset(bankId) || chapterReset;
              if (latestResetForMerge) {
                this._applyLocalChapterReset(bankId, latestResetForMerge);
              }
              compactData = DB.toCompact(bankId);
              sentHash = this.computeDataFingerprint(compactData);
            }
            continue;
          }
          break;
        }

        if (isUploadStale()) return;
        if (!parsed.ok) {
          throw new Error(parsed.error || (data && data.error) || '上传保存失败');
        }

        const preMergeLocalHash = this.computeDataFingerprint(DB.toCompact(bankId));
        const hasInFlightLocalEdits = preMergeLocalHash !== sentHash;

        // 合并云端结果前现读最新的待重置标记，避免已删除的在途章节在合并时复活
        const currentPendingReset = DB.getPendingChapterReset(bankId);
        if (data.answers && data.mistakes && !shouldOverwrite) {
          DB.mergeFromCompact(data, bankId);
          if (!DB.wasLastSaveOk()) {
            throw new Error('本地存储写入失败（存储空间可能已满）');
          }
          if (currentPendingReset) {
            this._applyLocalChapterReset(bankId, currentPendingReset);
          } else if (chapterReset) {
            this._applyLocalChapterReset(bankId, chapterReset);
          }
        }
        if (Number.isFinite(data.version)) {
          DB.setCloudVersion(data.version, bankId);
        }

        // 仅清理本次实际上传且未被并发更新的重置/覆盖标记
        const currentOverwriteSeq = typeof DB.getOverwriteSeq === 'function' ? DB.getOverwriteSeq(bankId) : 0;
        if (shouldOverwrite && currentOverwriteSeq === sentOverwriteSeq) {
          DB.setPendingOverwrite(false, bankId);
        }
        if (sentResetMap && typeof DB.prunePendingChapterReset === 'function') {
          DB.prunePendingChapterReset(sentResetMap, bankId);
        } else if (sentResetMap) {
          DB.clearPendingChapterReset(bankId);
        }

        const hasRemainingReset = DB.hasPendingOverwrite(bankId) || Boolean(DB.getPendingChapterReset(bankId));

        // 老会话上传成功后回填 DATA_OWNER_USER_ID
        if (!this._lsGet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID) && this.currentUser && this.currentUser.id) {
          this._lsSet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID, this.currentUser.id);
        }

        const syncTime = data.updatedAt || Date.now();
        this._lsSet(keys.LAST_SYNC_TIME, String(syncTime));
        if (hasInFlightLocalEdits || hasRemainingReset) {
          const serverSyncedHash = (data.answers && data.mistakes)
            ? this.computeDataFingerprint({ answers: data.answers, mistakes: data.mistakes })
            : sentHash;
          this._lsSet(keys.LAST_UPLOAD_HASH, serverSyncedHash);
          this._lsSet(keys.IS_DIRTY, '1');
          if (bankId === DB.currentBankId) {
            this.lastSyncTime = syncTime;
            this.isDirty = true;
            this.isNetworkWeak = false;
          }
        } else {
          const updatedCompact = DB.toCompact(bankId);
          this._lsSet(keys.LAST_UPLOAD_HASH, this.computeDataFingerprint(updatedCompact));
          this._lsRemove(keys.IS_DIRTY);
          if (bankId === DB.currentBankId) {
            this.lastSyncTime = syncTime;
            this.isDirty = false;
            this.isNetworkWeak = false;
          }
        }
        this.retryStatusText = '';
        this.updateSyncUI();

        if (!isSilent) {
          if (data.notModified) {
            App.showToast('💡 当前做题进度已与云端一致，无需重复保存！', 'info');
          } else {
            App.showToast('☁️ 当前最新做题记录与错题本已成功保存至云端！', 'success');
          }
        }
      } catch (err) {
        console.error('Upload failed:', err);
        this._lsSet(keys.IS_DIRTY, '1');
        if (bankId === DB.currentBankId) {
          this.isNetworkWeak = true;
          this.isDirty = true;
        }
        this.retryStatusText = '';
        this.updateSyncUI();

        if (!isSilent) {
          const isTimeout = err && (err.name === 'TimeoutError' || (err.message && err.message.toLowerCase().includes('timeout')));
          if (isTimeout) {
            App.showToast('⚠️ 网络连接较弱（已重试2次）。答题进度已暂存本地，联网后自动同步！', 'warning', 4000);
          } else {
            App.showToast(`⚠️ 云端连接异常，答题已暂存本机（${err.message || '网络不稳定'}）`, 'warning', 4000);
          }
        }
      } finally {
        this.isSyncing = false;
        this.retryStatusText = '';
        this.updateSyncUI();
        nextQueuedBankId = this._nextQueuedBankId();
      }

      if (nextQueuedBankId) {
        await this.uploadToCloud(true, nextQueuedBankId);
      }
    },

    /**
     * 📥 从云端下载当前题库进度
     */
    async downloadFromCloud(isSilent = false, options = {}) {
      const {
        forceFull = false,
        throwOnError = false,
        bankId: explicitBankId = null,
        allowOverwriteDirty = false,
        clearOtherBanksOnSuccess = false
      } = options || {};
      const App = getApp();
      if (!this.token) {
        if (!isSilent) this.openAuthModal('login');
        if (throwOnError) throw new Error('尚未登录');
        return;
      }

      const startToken = this.token;
      const isDownloadStale = () => !this.token || this.token !== startToken;
      const bankId = explicitBankId || DB.currentBankId;
      const keys = this.getActiveSyncKeys(bankId);
      const isBankDirty = this._lsGet(keys.IS_DIRTY) === '1' || (bankId === DB.currentBankId && this.isDirty);

      if (!isSilent) {
        const dirtyNote = isBankDirty
          ? '\n\n⚠️ 注意：本机当前存在尚未同步的答题记录，继续下载将被云端进度覆盖！'
          : '';
        const ok = await App.showConfirm({
          title: '从云端下载覆盖',
          message: `确定要从云端下载数据吗？\n下载后将用云端保存的进度覆盖本机当前题库进度。${dirtyNote}`,
          confirmText: '确定下载覆盖',
          cancelText: '取消',
          danger: true
        });
        if (!ok || isDownloadStale()) return;
      }

      if (this.isSyncing) {
        if (throwOnError) throw new Error('同步正在进行中，请稍后重试');
        return;
      }

      let nextQueuedBankId = null;
      try {
        this.isSyncing = true;
        this.retryStatusText = '';
        this.updateSyncUI();

        const bankLastSync = parseInt(this._lsGet(keys.LAST_SYNC_TIME) || '0', 10) || (bankId === DB.currentBankId ? this.lastSyncTime : 0);
        const clientTime = (isSilent && !forceFull && !isBankDirty && bankLastSync && !this.isCrossAccountBlocked()) ? bankLastSync : 0;

        const qs = new URLSearchParams({
          bankId,
          clientTime: String(clientTime)
        });
        const res = await this.fetchWithRetry(
          this.getApiUrl(`/api/progress/sync?${qs.toString()}`),
          {
            method: 'GET',
            headers: {
              'Authorization': `Bearer ${startToken}`
            }
          },
          2,
          KY_CONFIG.SYNC.TIMEOUT_MS,
          (attempt, maxRetries) => {
            this.retryStatusText = `重试中 (${attempt}/${maxRetries})...`;
            this.updateSyncUI();
          }
        );
        if (isDownloadStale()) return;

        if (res.status === 401) {
          this.handleSessionExpired(isSilent);
          if (throwOnError) throw new Error('登录凭证已失效，请重新登录');
          return;
        }
        const parsed = await KyApi.parseResponse(res);
        const data = parsed.data;
        if (isDownloadStale()) return;
        if (res.status === 404 && parsed.code === 'USER_DELETED') {
          await this.handleUserDeleted();
          if (throwOnError) throw new Error('账号不存在或已被删除');
          return;
        }
        if (!parsed.ok) {
          throw new Error(parsed.error || data.error || '从云端下载失败');
        }

        if (data.notModified) {
          if (clearOtherBanksOnSuccess) {
            throw new Error('跨账号切换需要完整拉取云端进度，请稍后重试');
          }
          if (Number.isFinite(data.version)) {
            DB.setCloudVersion(data.version, bankId);
          }
          if (!this.isCrossAccountBlocked()) {
            this.setCrossAccountBlocked(false);
            if (!this._lsGet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID) && this.currentUser && this.currentUser.id) {
              this._lsSet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID, this.currentUser.id);
            }
          }
          if (bankId === DB.currentBankId) {
            this.isNetworkWeak = false;
            this.updateSyncUI();
          }
          if (!isSilent) {
            App.showToast('💡 云端数据与本机一致（无更新），无需重复覆盖！', 'info');
          }
          return;
        }

        if (App && typeof App.clearPendingMasterTimers === 'function') App.clearPendingMasterTimers();
        // 静默下载遇到本地未同步脏数据时改为双向合并，避免无提示抹除用户离线答题记录
        const shouldMerge = isSilent && isBankDirty && !allowOverwriteDirty;
        if (shouldMerge) {
          const pendingOverwrite = DB.hasPendingOverwrite(bankId);
          if (pendingOverwrite) {
            // 保留离线清空意图，跳过把云端旧数据合并复活，等下次 overwrite: true 上传覆盖
            DB._lastSaveOk = true;
          } else {
            const pendingReset = DB.getPendingChapterReset(bankId);
            DB.mergeFromCompact(data, bankId);
            if (!DB.wasLastSaveOk()) {
              this.retryStatusText = '';
              this.updateSyncUI();
              if (throwOnError) throw new Error('本地存储写入失败（存储空间可能已满）');
              return;
            }
            if (pendingReset) {
              this._applyLocalChapterReset(bankId, pendingReset);
            }
          }
        } else {
          DB.setFromCloud(data, bankId);
          if (!DB.wasLastSaveOk()) {
            this.retryStatusText = '';
            this.updateSyncUI();
            if (throwOnError) throw new Error('本地存储写入失败（存储空间可能已满）');
            return;
          }
        }

        if (clearOtherBanksOnSuccess) {
          this.purgeBankSyncMeta({
            clearActiveProgress: false,
            clearOtherBanksProgress: true,
            activeBankId: bankId
          });
          this._clearUploadQueue();
          if (Number.isFinite(data.version)) {
            DB.setCloudVersion(data.version, bankId);
          }
        }

        this.setCrossAccountBlocked(false);
        if (this.currentUser && this.currentUser.id) {
          this._lsSet(KY_CONFIG.STORAGE_KEYS.DATA_OWNER_USER_ID, this.currentUser.id);
        }

        if (!shouldMerge) {
          DB.setPendingOverwrite(false, bankId);
          DB.clearPendingChapterReset(bankId);
          this._lsRemove(keys.IS_DIRTY);
        }

        const syncTime = data.updatedAt || Date.now();
        this._lsSet(keys.LAST_SYNC_TIME, String(syncTime));
        const newCompact = DB.toCompact(bankId);
        if (!shouldMerge) {
          this._lsSet(keys.LAST_UPLOAD_HASH, this.computeDataFingerprint(newCompact));
        }

        if (bankId === DB.currentBankId) {
          this.lastSyncTime = syncTime;
          this.isDirty = shouldMerge;
          this.isNetworkWeak = false;
        }
        this.retryStatusText = '';
        this.updateSyncUI();

        if (!isSilent) {
          App.showToast('📥 云端数据同步成功！即将刷新呈现最新进度...', 'success', 2000);
          if (this._reloadTimer) clearTimeout(this._reloadTimer);
          this._reloadTimer = setTimeout(() => location.reload(), 1200);
        }
      } catch (err) {
        console.error('Download failed:', err);
        if (bankId === DB.currentBankId) {
          this.isNetworkWeak = true;
          this.updateSyncUI();
        }

        if (!isSilent) {
          const isTimeout = err && (err.name === 'TimeoutError' || (err.message && err.message.toLowerCase().includes('timeout')));
          if (isTimeout) {
            App.showToast('⚠️ 云端下载超时（已重试2次）。请检查网络，本机答题记录完好保留！', 'warning', 4000);
          } else {
            App.showToast(`⚠️ 从云端下载失败: ${err.message || '网络不稳定'}`, 'warning', 4000);
          }
        }
        if (throwOnError) throw err;
      } finally {
        this.isSyncing = false;
        this.retryStatusText = '';
        this.updateSyncUI();
        nextQueuedBankId = this._nextQueuedBankId();
      }

      if (nextQueuedBankId) {
        await this.uploadToCloud(true, nextQueuedBankId);
      }
    }
  };
}
