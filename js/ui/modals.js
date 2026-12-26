/**
 * 弹窗、设置、字号控制、双主题切换、本地备份导入导出与 PWA 安装交互层 (js/ui/modals.js)
 * 统一通过 .is-open 类名管理弹窗与抽屉显隐状态及滚动穿透锁定，消除硬编码弹窗 ID 列表。
 */
import { KY_CONFIG } from '../config.js';
import { DB } from '../state/store.js';
import { syncSlidingPill } from './motion.js';
import { icon, stripLeadingEmoji } from './icons.js';

export const modalMethods = {
  _lastFocusedEl: null,

  _getFocusableElements(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return [];
    const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(container.querySelectorAll(selector)).filter((node) => {
      if (node.closest && node.closest('[hidden]')) return false;
      if (typeof node.checkVisibility === 'function') {
        return node.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
      }
      let cur = node;
      while (cur && cur !== container) {
        const style = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(cur)
          : null;
        if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
        cur = cur.parentElement;
      }
      return true;
    });
  },

  _trapFocusInActiveDialog(e, dialogBackdrop) {
    if (!e || e.key !== 'Tab' || !dialogBackdrop) return;
    const focusables = this._getFocusableElements(dialogBackdrop);
    if (focusables.length === 0) {
      e.preventDefault();
      if (typeof dialogBackdrop.focus === 'function') dialogBackdrop.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (e.shiftKey) {
      if (!active || active === first || !dialogBackdrop.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !dialogBackdrop.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  },

  _restoreFocusAfterDialog() {
    if (typeof document === 'undefined') return;
    const anyStillOpen = Array.from(document.querySelectorAll('.modal-backdrop, .drawer-backdrop')).some(node => {
      return node.classList.contains('is-open') && !node.classList.contains('is-closing');
    });
    if (anyStillOpen) return;
    const prev = this._lastFocusedEl;
    this._lastFocusedEl = null;
    if (prev && typeof prev.focus === 'function' && prev.isConnected !== false) {
      try { prev.focus(); } catch (_) {}
    }
  },

  _animateCloseElement(el, onComplete = null) {
    if (!el || el.classList.contains('is-closing')) return;
    if (typeof el._closeAnimCleanup === 'function') {
      el._closeAnimCleanup();
    }
    if (el._closeTimer) {
      clearTimeout(el._closeTimer);
      el._closeTimer = null;
    }
    const motionOff = typeof document !== 'undefined' && document.documentElement?.dataset?.motion === 'off';
    const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const canAnimate = typeof window !== 'undefined' && typeof requestAnimationFrame === 'function' && !reducedMotion && !motionOff;

    if (!el.classList.contains('is-open') || !canAnimate) {
      el.classList.remove('is-open', 'is-closing');
      this.updateBodyScrollLock();
      this._restoreFocusAfterDialog();
      if (typeof onComplete === 'function') onComplete();
      return;
    }

    el.classList.add('is-closing');
    this.updateBodyScrollLock();
    this._restoreFocusAfterDialog();

    const animTarget = (typeof el.querySelector === 'function' && el.querySelector('.modal-bottom-sheet, .drawer-panel, .modal-card')) || el;
    let finished = false;
    const cleanup = () => {
      if (typeof el._closeAnimCleanup === 'function') {
        const fn = el._closeAnimCleanup;
        el._closeAnimCleanup = null;
        fn();
      }
      if (el._closeTimer) {
        clearTimeout(el._closeTimer);
        el._closeTimer = null;
      }
    };
    const finalize = () => {
      if (finished) return;
      finished = true;
      cleanup();
      el.classList.remove('is-open', 'is-closing');
      this.updateBodyScrollLock();
      if (typeof onComplete === 'function') onComplete();
    };

    if (typeof animTarget.addEventListener === 'function') {
      const handler = (e) => {
        if (e && e.target !== animTarget) return;
        finalize();
      };
      animTarget.addEventListener('animationend', handler);
      el._closeAnimCleanup = () => {
        if (typeof animTarget.removeEventListener === 'function') {
          animTarget.removeEventListener('animationend', handler);
        }
      };
    }
    el._closeTimer = setTimeout(finalize, 180);
  },

  // ================== 统一弹窗/抽屉控制器 (.is-open + 滚动锁管理) ==================
  openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    if (typeof el._closeAnimCleanup === 'function') {
      el._closeAnimCleanup();
      el._closeAnimCleanup = null;
    }
    if (el._closeTimer) {
      clearTimeout(el._closeTimer);
      el._closeTimer = null;
    }
    el.classList.remove('is-closing');
    if (typeof document !== 'undefined' && document.activeElement && !this._lastFocusedEl) {
      const cur = document.activeElement;
      if (cur !== document.body && cur !== document.documentElement) {
        this._lastFocusedEl = cur;
      }
    }
    el.classList.add('is-open');
    this.updateBodyScrollLock();

    const focusFirst = () => {
      if (!el.classList.contains('is-open') || el.classList.contains('is-closing')) return;
      if (typeof el.querySelectorAll === 'function') {
        el.querySelectorAll('.theme-segmented').forEach(seg => syncSlidingPill(seg, '.theme-seg-btn.active', true));
        el.querySelectorAll('.font-size-segmented').forEach(seg => syncSlidingPill(seg, '.font-seg-btn.active', true));
        el.querySelectorAll('.auth-tabs').forEach(seg => syncSlidingPill(seg, '.auth-tab-btn.active', true));
      }
      const focusables = this._getFocusableElements(el);
      const target = focusables.find(n => n && n.tagName === 'INPUT') || focusables[0] || el;
      if (target && typeof target.focus === 'function') {
        if (!target.hasAttribute('tabindex') && target === el) {
          el.setAttribute('tabindex', '-1');
        }
        try { target.focus({ preventScroll: true }); } catch (_) { try { target.focus(); } catch (__) {} }
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(focusFirst);
    } else {
      focusFirst();
    }
  },

  closeModal(id, event) {
    if (event && event.target) {
      const isBackdropClick = event.target.id === id;
      const isCloseBtn = typeof event.target.closest === 'function'
        ? Boolean(event.target.closest('.modal-close, .drawer-close, .btn-secondary'))
        : (event.target.classList.contains('modal-close') || event.target.classList.contains('drawer-close') || event.target.classList.contains('btn-secondary'));
      if (!isBackdropClick && !isCloseBtn) {
        return false;
      }
    }
    const el = document.getElementById(id);
    if (!el) return false;
    this._animateCloseElement(el);
    return true;
  },

  closeAllModals() {
    if (typeof document === 'undefined') return;
    const examReport = document.getElementById('examReportModal');
    const wasExamReportOpen = Boolean(examReport && examReport.classList.contains('is-open') && !examReport.classList.contains('is-closing'));
    document.querySelectorAll('.modal-backdrop, .drawer-backdrop').forEach(el => {
      if (el.classList.contains('is-open')) {
        this._animateCloseElement(el);
      }
    });
    if (typeof this.resolveConfirm === 'function') {
      this.resolveConfirm(false);
    }
    if (this.auth && typeof this.auth.showNotice === 'function') {
      this.auth.showNotice('', 'none');
    }
    this.updateBodyScrollLock();
    this._restoreFocusAfterDialog();
    if (wasExamReportOpen && typeof this.navigateTo === 'function') {
      this.navigateTo('hub');
    }
  },

  _confirmResolver: null,

  /**
   * 全局统一自定义确认弹窗（替代浏览器原生阻塞 confirm()）
   * @returns {Promise<boolean>}
   */
  showConfirm({
    title = '操作确认',
    message = '',
    confirmText = '确认',
    cancelText = '取消',
    danger = false
  } = {}) {
    if (typeof document === 'undefined') return Promise.resolve(true);
    const modal = document.getElementById('confirmDialogModal');
    const titleEl = document.getElementById('confirmDialogTitle');
    const msgEl = document.getElementById('confirmDialogMessage');
    const cancelBtn = document.getElementById('confirmDialogCancelBtn');
    const okBtn = document.getElementById('confirmDialogOkBtn');

    if (!modal || !okBtn) {
      return Promise.resolve(false);
    }

    if (this._confirmResolver) {
      const prev = this._confirmResolver;
      this._confirmResolver = null;
      prev(false);
    }

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    if (cancelBtn) cancelBtn.textContent = cancelText;
    okBtn.textContent = confirmText;
    okBtn.className = danger ? 'btn-danger' : 'btn-primary';

    return new Promise((resolve) => {
      this._confirmResolver = resolve;
      this.openModal('confirmDialogModal');
    });
  },

  resolveConfirm(result = false, event = null) {
    if (event && event.target) {
      const isBackdrop = event.target.id === 'confirmDialogModal';
      const isCloseBtn = typeof event.target.closest === 'function'
        ? Boolean(event.target.closest('.modal-close, #confirmDialogCancelBtn'))
        : (event.target.classList.contains('modal-close') || event.target.id === 'confirmDialogCancelBtn');
      const isOkBtn = event.target.id === 'confirmDialogOkBtn';
      if (!isBackdrop && !isCloseBtn && !isOkBtn) return false;
    }
    const modal = document.getElementById('confirmDialogModal');
    if (modal) this._animateCloseElement(modal);
    const resolver = this._confirmResolver;
    this._confirmResolver = null;
    if (typeof resolver === 'function') {
      resolver(Boolean(result));
    }
    return true;
  },

  updateBodyScrollLock() {
    if (typeof document === 'undefined') return;
    const isAnyOpen = Array.from(document.querySelectorAll('.modal-backdrop, .drawer-backdrop')).some(el => {
      return el.classList.contains('is-open') && !el.classList.contains('is-closing');
    });
    if (document.body) {
      document.body.classList.toggle('modal-open', isAnyOpen);
    }
  },

  // ================== Material 3 双主题与跟随系统 (light | dark | system) ==================
  _resolveEffectiveTheme(pref) {
    if (pref === 'light') return 'light';
    if (pref === 'dark') return 'dark';
    const prefersDark = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-color-scheme: dark)').matches;
    return prefersDark ? 'dark' : 'light';
  },

  initTheme() {
    let saved = 'system';
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(KY_CONFIG.STORAGE_KEYS.THEME);
        if (raw === 'light' || raw === 'dark' || raw === 'system') {
          saved = raw;
        }
      }
    } catch (_) {}

    if (
      !this._systemThemeListenerBound
      && typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
    ) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onSystemThemeChange = () => {
        if (this.state && this.state.themePref === 'system') {
          this.setTheme('system', true);
        }
      };
      if (mq && typeof mq.addEventListener === 'function') {
        this._systemThemeListenerBound = true;
        mq.addEventListener('change', onSystemThemeChange);
      } else if (mq && typeof mq.addListener === 'function') {
        this._systemThemeListenerBound = true;
        mq.addListener(onSystemThemeChange);
      }
    }

    this.setTheme(saved, true);
  },

  setTheme(theme, silent = false, originEvent = null) {
    const pref = (theme === 'light' || theme === 'dark' || theme === 'system') ? theme : 'system';
    const effective = this._resolveEffectiveTheme(pref);
    const prevEffective = this.state.theme;
    this.state.themePref = pref;
    this.state.theme = effective;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(KY_CONFIG.STORAGE_KEYS.THEME, pref);
      }
    } catch (_) {}

    const applyThemeDom = () => {
      if (typeof document === 'undefined') return;
      document.documentElement.setAttribute('data-theme', effective);
      if (document.body) {
        document.body.setAttribute('data-theme', effective);
        document.body.classList.toggle('theme-light', effective === 'light');
        document.body.classList.toggle('theme-dark', effective === 'dark');
      }

      const metaThemes = document.querySelectorAll('meta[name="theme-color"]');
      metaThemes.forEach(meta => {
        if (pref === 'system') {
          const media = meta.getAttribute('media') || '';
          if (media.includes('dark')) {
            meta.setAttribute('content', '#131314');
          } else if (media.includes('light')) {
            meta.setAttribute('content', '#F8FAFD');
          } else {
            meta.setAttribute('content', effective === 'dark' ? '#131314' : '#F8FAFD');
          }
        } else {
          meta.setAttribute('content', effective === 'dark' ? '#131314' : '#F8FAFD');
        }
      });
      const metaAppleStatus = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
      if (metaAppleStatus) {
        metaAppleStatus.setAttribute('content', effective === 'dark' ? 'black-translucent' : 'default');
      }

      const toggleBtn = document.getElementById('btnThemeToggle');
      const iconEl = document.getElementById('themeToggleIcon');
      const textEl = document.getElementById('themeToggleText');
      const toggleIconName = pref === 'system'
        ? 'brightness_auto'
        : (pref === 'dark' ? 'dark_mode' : 'light_mode');
      const toggleLabel = pref === 'system'
        ? '自动'
        : (pref === 'dark' ? '深色' : '浅色');
      const toggleTitle = pref === 'system'
        ? `外观：跟随系统（当前${effective === 'dark' ? '深色' : '浅色'}），点击切换`
        : `外观：${pref === 'dark' ? '深色' : '浅色'}模式，点击切换`;
      if (iconEl) iconEl.innerHTML = icon(toggleIconName, { size: 17 });
      if (textEl) textEl.textContent = toggleLabel;
      if (toggleBtn) {
        toggleBtn.setAttribute('title', toggleTitle);
        toggleBtn.setAttribute('aria-label', toggleTitle);
      }

      const curLabel = pref === 'system'
        ? `跟随系统 (${effective === 'dark' ? '深色' : '浅色'})`
        : (effective === 'light' ? '浅色外观' : '深色外观');
      document.querySelectorAll('.m-theme-cur-label').forEach(el => {
        el.textContent = curLabel;
      });

      document.querySelectorAll('.theme-seg-btn').forEach(btn => {
        const opt = btn.getAttribute('data-theme-opt');
        const active = opt === pref;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      document.querySelectorAll('.theme-segmented').forEach(seg => {
        syncSlidingPill(seg, '.theme-seg-btn.active', Boolean(silent));
      });
    };

    const motionMode = typeof document !== 'undefined' ? (document.documentElement?.dataset?.motion || 'full') : 'off';
    const isDesktopWide = typeof window !== 'undefined' && window.innerWidth > 768;
    const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const canViewTransition = !silent
      && prevEffective !== effective
      && isDesktopWide
      && motionMode === 'full'
      && !reducedMotion
      && typeof document !== 'undefined'
      && typeof document.startViewTransition === 'function';

    if (canViewTransition) {
      const vw = window.innerWidth || 0;
      const vh = window.innerHeight || 0;
      let x = vw / 2;
      let y = vh / 2;
      if (originEvent && typeof originEvent.clientX === 'number' && originEvent.clientX > 0) {
        x = originEvent.clientX;
        y = originEvent.clientY;
      } else {
        const toggleBtn = document.getElementById('btnThemeToggle');
        if (toggleBtn && typeof toggleBtn.getBoundingClientRect === 'function') {
          const rect = toggleBtn.getBoundingClientRect();
          if (rect.width > 0) {
            x = rect.left + rect.width / 2;
            y = rect.top + rect.height / 2;
          }
        }
      }
      const maxRadius = Math.ceil(Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y)));
      const rootEl = document.documentElement;
      rootEl.style.setProperty('--theme-x', `${Math.round(x)}px`);
      rootEl.style.setProperty('--theme-y', `${Math.round(y)}px`);
      rootEl.style.setProperty('--theme-r', `${maxRadius}px`);
      rootEl.classList.add('theme-switching');
      try {
        const vt = document.startViewTransition(applyThemeDom);
        if (vt && vt.ready && typeof vt.ready.catch === 'function') {
          vt.ready.catch(() => {});
        }
        if (vt && vt.finished && typeof vt.finished.finally === 'function') {
          vt.finished.catch(() => {}).finally(() => {
            rootEl.classList.remove('theme-switching');
          });
        } else {
          rootEl.classList.remove('theme-switching');
        }
      } catch (_) {
        rootEl.classList.remove('theme-switching');
        applyThemeDom();
      }
    } else {
      applyThemeDom();
    }

    if (!silent && typeof this.showToast === 'function') {
      const msg = pref === 'system'
        ? `已切换为跟随系统外观（当前${effective === 'dark' ? '深色' : '浅色'}）`
        : (effective === 'light' ? '已切换为浅色外观' : '已切换为深色外观');
      this.showToast(msg, 'info');
    }
  },

  toggleTheme(originEvent = null) {
    const pref = this.state.themePref || 'system';
    const sysDark = this._resolveEffectiveTheme('system') === 'dark';
    const order = sysDark ? ['system', 'light', 'dark'] : ['system', 'dark', 'light'];
    const idx = order.indexOf(pref);
    const next = order[(idx + 1) % order.length];
    this.setTheme(next, false, originEvent);
  },

  // ================== 四档阅读字号自适应与记忆引擎 ==================
  initFontSize() {
    let saved = 'md';
    try {
      if (typeof localStorage !== 'undefined') {
        saved = localStorage.getItem(KY_CONFIG.STORAGE_KEYS.FONT_SIZE) || 'md';
      }
    } catch (_) {}
    this.setFontSize(saved, true);
  },

  setFontSize(size, silent = false) {
    const validSizes = ['sm', 'md', 'lg', 'xl'];
    const target = validSizes.includes(size) ? size : 'md';
    this.state.fontSize = target;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(KY_CONFIG.STORAGE_KEYS.FONT_SIZE, target);
      }
    } catch (_) {}

    document.documentElement.setAttribute('data-font-size', target);
    if (document.body) {
      document.body.setAttribute('data-font-size', target);
    }

    const labelMap = {
      sm: { short: '小号', full: '小号 (紧凑)' },
      md: { short: '标准', full: '标准 (默认)' },
      lg: { short: '大字', full: '大字 (舒适)' },
      xl: { short: '特大', full: '特大 (护眼)' }
    };
    const info = labelMap[target] || labelMap.md;

    const pLabel = document.getElementById('pFontSizeLabel');
    if (pLabel) pLabel.textContent = info.short;

    document.querySelectorAll('.m-font-size-cur-label').forEach(el => {
      el.textContent = info.full;
    });

    document.querySelectorAll('.font-seg-btn').forEach(btn => {
      const opt = btn.getAttribute('data-font-opt');
      const active = opt === target;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    document.querySelectorAll('.font-size-segmented').forEach(seg => {
      syncSlidingPill(seg, '.font-seg-btn.active', Boolean(silent));
    });

    if (!silent && typeof this.showToast === 'function') {
      this.showToast(`🔤 已切换为「${info.full}」字号`);
    }
  },

  cycleFontSize() {
    const order = ['md', 'lg', 'xl', 'sm'];
    const idx = order.indexOf(this.state.fontSize || 'md');
    const next = order[(idx + 1) % order.length];
    this.setFontSize(next, false);
  },

  // 轻量级非阻塞 Toast 提示组件
  showToast(message, type = 'info', duration = 3000) {
    let container = document.getElementById('appToastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'appToastContainer';
      container.className = 'app-toast-container';
      container.setAttribute('role', 'status');
      container.setAttribute('aria-live', 'polite');
      document.body.appendChild(container);
    }
    const containerExists = container.children && container.children.length >= 3;
    if (containerExists) {
      while (container.children.length >= 3) {
        const oldest = container.firstElementChild || container.children[0];
        if (oldest) {
          if (oldest._hideTimer) {
            clearTimeout(oldest._hideTimer);
            oldest._hideTimer = null;
          }
          if (oldest._removeTimer) {
            clearTimeout(oldest._removeTimer);
            oldest._removeTimer = null;
          }
          container.removeChild(oldest);
        } else {
          break;
        }
      }
    }
    const toast = document.createElement('div');
    toast.className = `app-toast toast-${type}`;
    const iconNameMap = {
      success: 'check_circle',
      warning: 'warning',
      error: 'error',
      info: 'info'
    };
    const iconSpan = document.createElement('span');
    iconSpan.className = 'toast-icon';
    iconSpan.innerHTML = icon(iconNameMap[type] || 'info', { size: 17 });
    const textSpan = document.createElement('span');
    textSpan.className = 'toast-text';
    textSpan.textContent = stripLeadingEmoji(String(message || ''));
    toast.appendChild(iconSpan);
    toast.appendChild(textSpan);
    container.appendChild(toast);

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (toast.isConnected !== false) {
            toast.classList.add('show');
          }
        });
      });
    } else {
      toast.classList.add('show');
    }

    toast._hideTimer = setTimeout(() => {
      toast._hideTimer = null;
      toast.classList.remove('show');
      toast.classList.add('hide');
      toast._removeTimer = setTimeout(() => {
        toast._removeTimer = null;
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 300);
    }, duration);
  },

  // ================== 本地 JSON 备份导出与导入 ==================
  openBackupModal() {
    const meta = DB.getBankMeta(DB.currentBankId);
    const userData = DB.getUserData(DB.currentBankId);
    const answeredCount = Object.values(userData.answers || {}).filter(a => a && Array.isArray(a.selected) && a.selected.length > 0).length;
    const mistakeCount = Object.values(userData.mistakes || {}).filter(m => m && !m.mastered).length;
    const nameEl = document.getElementById('backupBankName');
    const statsEl = document.getElementById('backupBankStats');
    if (nameEl) nameEl.textContent = (meta && (meta.title || meta.shortTitle)) || DB.currentBankId;
    if (statsEl) statsEl.textContent = `已作答 ${answeredCount} 题 · 待攻克错题 ${mistakeCount} 题`;
    this.openModal('backupModal');
  },

  pickBackupFile() {
    const input = document.getElementById('backupFileInput');
    if (!input) return;
    input.value = '';
    input.click();
  },

  async handleBackupFileChange(input) {
    const file = input && input.files && input.files[0];
    if (!file) return;
    const clearInput = () => {
      try { input.value = ''; } catch (_) {}
    };

    if (file.size > 5 * 1024 * 1024) {
      clearInput();
      this.showToast('❌ 备份文件过大（上限 5MB）', 'error');
      return;
    }

    let rawText = '';
    try {
      rawText = await file.text();
    } catch (_) {
      clearInput();
      this.showToast('❌ 无法读取所选备份文件', 'error');
      return;
    }

    let previewParsed = null;
    try {
      previewParsed = JSON.parse(rawText);
    } catch (_) {}
    if (!previewParsed || typeof previewParsed !== 'object' || Array.isArray(previewParsed)) {
      clearInput();
      this.showToast('❌ 备份文件格式无效（非合法 JSON 对象）', 'error');
      return;
    }
    const backupBankId = (typeof previewParsed.bankId === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(previewParsed.bankId))
      ? previewParsed.bankId
      : DB.currentBankId;
    const backupAnswerCount = (previewParsed.answers && typeof previewParsed.answers === 'object' && !Array.isArray(previewParsed.answers))
      ? Object.keys(previewParsed.answers).length
      : -1;
    if (backupAnswerCount < 0) {
      clearInput();
      this.showToast('❌ 备份文件缺少有效的 answers 答题记录对象', 'error');
      return;
    }
    const backupMistakeCount = (previewParsed && previewParsed.mistakes && typeof previewParsed.mistakes === 'object' && !Array.isArray(previewParsed.mistakes))
      ? Object.keys(previewParsed.mistakes).length
      : 0;

    const targetData = DB.getUserData(backupBankId);
    const targetHasLocal = Object.keys(targetData.answers || {}).length > 0 || Object.keys(targetData.mistakes || {}).length > 0;
    const isCrossBank = backupBankId !== DB.currentBankId;

    if (backupAnswerCount === 0 && backupMistakeCount === 0 && targetHasLocal) {
      const targetDesc = isCrossBank ? `题库「${backupBankId}」` : '本地当前题库';
      const okEmpty = await this.showConfirm({
        title: isCrossBank ? '跨题库空备份提醒' : '检测到空备份文件',
        message: `该备份文件中没有任何答题或错题记录，继续导入将清空${targetDesc}进度，是否确定继续？`,
        confirmText: '仍要导入',
        cancelText: '取消',
        danger: true
      });
      if (!okEmpty) {
        clearInput();
        return;
      }
    } else if (isCrossBank) {
      const okSwitch = await this.showConfirm({
        title: '题库不一致提醒',
        message: `该备份属于题库「${backupBankId}」，与当前题库「${DB.currentBankId}」不同。确认将其导入到「${backupBankId}」存档中吗？`,
        confirmText: '导入到对应题库',
        cancelText: '取消',
        danger: false
      });
      if (!okSwitch) {
        clearInput();
        return;
      }
    } else if (targetHasLocal) {
      const ok = await this.showConfirm({
        title: '确认导入本地备份',
        message: '导入备份将用文件中的做题与错题记录替换本机当前题库存档（如已登录账号，上传云端时将按最新时间戳智能合并）。确定继续导入吗？',
        confirmText: '确认导入',
        cancelText: '取消',
        danger: false
      });
      if (!ok) {
        clearInput();
        return;
      }
    }

    clearInput();
    const res = this.importProgress(rawText);
    if (res && res.success) {
      this.closeModal('backupModal');
    }
  },

  exportProgress() {
    const payload = DB.exportBackupPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kaoyan_backup_${payload.bankId}_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    this.showToast('📦 已导出当前题库学习记录备份 JSON', 'success');
  },

  importProgress(rawJsonText) {
    const res = DB.importBackupPayload(rawJsonText, DB.currentBankId);
    if (!res.success) {
      this.showToast(`❌ 导入失败: ${res.error}`, 'error');
      return res;
    }
    if (typeof this.clearPendingMasterTimers === 'function') this.clearPendingMasterTimers();
    if (this.auth && typeof this.auth.refreshBankSyncState === 'function') {
      this.auth.refreshBankSyncState(res.bankId || DB.currentBankId);
    }
    if (!res.bankId || res.bankId === DB.currentBankId) {
      this.loadOverview();
      if (this.state.currentView === 'mistakes' && typeof this.loadMistakes === 'function') {
        this.loadMistakes();
      } else if (
        this.state.currentView === 'practice'
        && this.state.currentPart
        && this.state.practiceMode !== 'exam'
        && this.state.practiceMode !== 'exam_review'
        && typeof this.startPractice === 'function'
      ) {
        const curQ = typeof this.getCurrentQuestion === 'function' ? this.getCurrentQuestion() : null;
        this.startPractice(this.state.currentPart, this.state.currentChapter, this.state.currentType, this.state.practiceMode, curQ ? curQ.id : null);
      }
    }
    const targetTip = res.bankId && res.bankId !== DB.currentBankId ? `至题库「${res.bankId}」` : '';
    this.showToast(`✅ 成功导入 ${res.answeredCount} 条作答与 ${res.mistakesCount} 条错题记录${targetTip}`, 'success');
    return res;
  },

  // ================== MOBILE MORE MENU ==================
  openMoreMenu() {
    this.syncPwaStandaloneUI();
    this.openModal('moreMenuModal');
  },

  closeMoreMenu(event) {
    this.closeModal('moreMenuModal', event);
  },

  // ================== MOBILE MODE SELECTOR ==================
  openModeSelect() {
    this.openModal('modeSelectModal');
  },

  closeModeSelect(event) {
    this.closeModal('modeSelectModal', event);
  },

  selectModeFromSheet(mode) {
    this.closeModeSelect();
    this.switchMode(mode);
  },

  // ================== PWA & SERVICE WORKER ==================
  deferredInstallPrompt: null,
  _swRegistration: null,

  isStandaloneMode() {
    if (typeof window === 'undefined') return false;
    const mqStandalone = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
    return Boolean(mqStandalone || window.navigator?.standalone === true);
  },

  syncPwaStandaloneUI() {
    if (typeof document === 'undefined') return;
    const standalone = this.isStandaloneMode();
    const tipBox = document.getElementById('mobileAppTipBox');
    if (tipBox) tipBox.style.display = standalone ? 'none' : '';
    const iconEl = document.getElementById('pwaActionIcon');
    const titleEl = document.getElementById('pwaActionTitle');
    const subEl = document.getElementById('pwaActionSub');
    if (standalone) {
      if (iconEl) iconEl.innerHTML = icon('refresh', { size: 22 });
      if (titleEl) titleEl.textContent = '检查应用版本与离线缓存';
      if (subEl) subEl.textContent = '检测最新题库资源并查看当前离线可用状态';
    } else {
      if (iconEl) iconEl.innerHTML = icon('install_mobile', { size: 22 });
      if (titleEl) titleEl.textContent = '下载安装到手机桌面 (App)';
      if (subEl) subEl.textContent = '一键添加到主屏幕，享受全屏沉浸与离线刷题';
    }
  },

  initPwaInstall() {
    this.syncPwaStandaloneUI();
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e;
      this.syncPwaStandaloneUI();
      console.log('[PWA] beforeinstallprompt captured, ready to install.');
    });

    window.addEventListener('appinstalled', () => {
      this.deferredInstallPrompt = null;
      this.syncPwaStandaloneUI();
      console.log('[PWA] App successfully installed to desktop/home screen.');
      this.showToast('🎉 应用已成功添加到手机桌面，后续可直接从主屏幕全屏启动！', 'success', 4500);
    });
  },

  async triggerPwaInstall() {
    if (this.isStandaloneMode()) {
      let cachedBankCount = 0;
      try {
        if (typeof caches !== 'undefined') {
          const bankCache = await caches.open(KY_CONFIG.BANK_CACHE_NAME || 'ky-quiz-banks-v1');
          const keys = await bankCache.keys();
          cachedBankCount = keys.length;
        }
      } catch (_) {}
      if (this._swRegistration && typeof this._swRegistration.update === 'function') {
        try { await this._swRegistration.update(); } catch (_) {}
      }
      const cacheNote = cachedBankCount > 0 ? `，已离线缓存 ${cachedBankCount} 份题库` : '';
      this.showToast(`✅ 当前已在独立 App 模式运行（版本 ${KY_CONFIG.ASSET_VERSION}${cacheNote}）`, 'success', 3800);
      return;
    }

    const ua = navigator.userAgent.toLowerCase();
    const isWeChat = /micromessenger/.test(ua);
    const isQQ = /qq\//.test(ua);
    if (isWeChat || isQQ) {
      this.showToast('⚠️ 微信/QQ 内置浏览器受限，请点击右上角「⋯」选择「在浏览器打开」以添加到桌面', 'warning', 5000);
      return;
    }

    if (this.deferredInstallPrompt) {
      const promptEvent = this.deferredInstallPrompt;
      this.deferredInstallPrompt = null;
      try {
        await promptEvent.prompt();
        const choiceResult = await promptEvent.userChoice;
        if (choiceResult && choiceResult.outcome === 'accepted') {
          console.log('[PWA] User accepted the install prompt');
        } else {
          console.log('[PWA] User dismissed the install prompt');
        }
      } catch (err) {
        console.warn('[PWA] Install prompt failed:', err);
      }
      return;
    }

    const isIOS = /iphone|ipad|ipod/.test(ua);
    if (isIOS) {
      this.showToast('iPhone/iPad：请点击 Safari 底部「分享」-> 选择「添加到主屏幕」', 'info', 5200);
    } else {
      this.showToast('请点击浏览器右上角菜单「⋮」-> 选择「安装应用 / 添加到主屏幕」', 'info', 4800);
    }
  },

  registerServiceWorker() {
    if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
      const doRegister = () => {
        navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
          .then((reg) => {
            this._swRegistration = reg;
            console.log('[PWA] Service Worker registered with scope:', reg.scope);
            reg.update().catch(() => {});
            reg.onupdatefound = () => {
              const installingWorker = reg.installing;
              if (installingWorker) {
                installingWorker.onstatechange = () => {
                  if (installingWorker.state === 'installed' && navigator.serviceWorker.controller) {
                    console.log('[PWA] New version installed in background.');
                  }
                };
              }
            };
          })
          .catch((err) => {
            console.warn('[PWA] Service Worker registration failed:', err);
          });
      };

      if (document.readyState === 'complete') {
        doRegister();
      } else {
        window.addEventListener('load', doRegister);
      }

      const hadPreviousController = !!navigator.serviceWorker.controller;
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!refreshing && hadPreviousController) {
          const isActiveExam = this.state.currentView === 'practice' && this.state.practiceMode === 'exam'
            && this.state.examDraftAnswers && Object.keys(this.state.examDraftAnswers).length > 0;
          const isUnsubmittedMulti = this.state.currentView === 'practice'
            && (this.state.practiceMode === 'instant' || this.state.practiceMode === 'mistakes_only')
            && this.state.selectedOptions && this.state.selectedOptions.length > 0 && !this.state.isEvaluated;
          if (isActiveExam || isUnsubmittedMulti) {
            this.state.pendingSwReload = true;
            if (typeof this.showToast === 'function') {
              this.showToast('🆕 发现新版本，交卷或返回大厅后将自动更新生效', 'info', 4000);
            }
            return;
          }
          refreshing = true;
          window.location.reload();
        }
      });
    }
  }
};
