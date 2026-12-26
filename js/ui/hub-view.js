/**
 * 题库大厅视图层 (js/ui/hub-view.js)
 * 负责大厅统计总览、多题库胶囊切换栏、科目 Tab、章节卡片网格与顶栏面包屑导航。
 */
import { DB } from '../state/store.js';
import { escapeHtml } from './sanitize.js';
import { syncSlidingPill } from './motion.js';
import { icon } from './icons.js';

export const hubViewMethods = {
  // ================== 多题库/年份动态切换 UI（大厅卡片/胶囊切换栏） ==================
  renderBankSelector() {
    const meta = DB.getBankMeta(DB.currentBankId);
    const yearBadge = document.getElementById('brandYearBadge');
    if (yearBadge && meta && meta.year) {
      yearBadge.textContent = String(meta.year);
    }

    const titleEl = document.getElementById('hubWelcomeTitle');
    if (titleEl && meta && meta.title) {
      titleEl.textContent = `${meta.title} · 官方全真题库`;
    }
    const descEl = document.getElementById('hubWelcomeDesc');
    if (descEl && meta && meta.description) {
      descEl.textContent = meta.description;
    }

    const switcher = document.getElementById('hubBankSwitcher');
    if (!switcher) return;

    const banks = (DB.catalog && Array.isArray(DB.catalog.banks)) ? DB.catalog.banks : [];
    if (banks.length <= 1) {
      const b = banks[0] || meta;
      const qCount = (b && b.questionCount) ? `${b.questionCount.toLocaleString()} 题` : '全量解析';
      switcher.innerHTML = `
        <div class="bank-active-badge" title="当前题库进度与错题本已独立存档">
          <span class="bank-badge-dot"></span>
          <span class="bank-badge-year">${escapeHtml(b.year || 2027)}版</span>
          <span class="bank-badge-name">${escapeHtml(b.shortTitle || b.title || '肖1000题')}</span>
          <span class="bank-badge-count">${escapeHtml(qCount)}</span>
        </div>
      `;
      return;
    }

    const pillsHtml = banks.map(b => {
      const isAct = b.id === DB.currentBankId;
      const activeClass = isAct ? 'active' : '';
      const label = b.shortTitle || `${b.year}版1000题`;
      const qCount = b.questionCount ? `${b.questionCount}题` : '';
      return `
        <button type="button"
                role="tab"
                aria-selected="${isAct ? 'true' : 'false'}"
                class="bank-pill-btn ${activeClass}"
                data-action="switch-bank"
                data-bank-id="${escapeHtml(b.id)}"
                title="${escapeHtml(b.title || label)}（做题进度与错题本按题库独立保存）">
          <span class="bank-pill-year">${escapeHtml(b.year || '')}</span>
          <span class="bank-pill-title">${escapeHtml(label)}</span>
          ${qCount ? `<span class="bank-pill-cnt">${escapeHtml(qCount)}</span>` : ''}
        </button>
      `;
    }).join('');

    switcher.innerHTML = `
      <div class="bank-pills-group" role="tablist" aria-label="切换年份题库">
        <span class="bank-switcher-label">${icon('library_books', { size: 15 })} 题库切换:</span>
        <div class="bank-pills-list">${pillsHtml}</div>
      </div>
    `;
  },

  async switchQuestionBank(targetBankId) {
    if (!targetBankId) return;
    if (targetBankId === DB.currentBankId) {
      if (typeof DB.cancelPendingBankLoad === 'function') {
        DB.cancelPendingBankLoad();
      }
      return;
    }

    // 切换前若当前已登录且当前题库有未同步进度，尽量先等待或触发上传；即便仍在同步中也由 dirty 标记保证后续多题库补传不丢失
    const hasPendingSync = Boolean(
      this.auth && this.auth.token && (
        this.auth.isDirty ||
        DB.hasPendingOverwrite(DB.currentBankId) ||
        DB.getPendingChapterReset(DB.currentBankId)
      )
    );
    if (hasPendingSync) {
      try {
        if (!this.auth.isSyncing) {
          await this.auth.uploadToCloud(true);
        }
      } catch (_) {}
    }

    const ok = await DB.switchBank(targetBankId);
    if (!ok) {
      this.renderBankSelector();
      return;
    }

    if (typeof this.clearPendingMasterTimers === 'function') this.clearPendingMasterTimers();
    this.state.activeSubjectIndex = 0;
    this.state.questions = [];
    this.state.currentIndex = 0;
    this.state.examDraftAnswers = {};
    this.state.lastExamSnapshot = null;
    this.state.filterPart = '';
    this.state.filterChapter = '';

    if (this.auth && typeof this.auth.refreshBankSyncState === 'function') {
      this.auth.refreshBankSyncState(DB.currentBankId);
    }

    this.renderBankSelector();
    this.navigateTo('hub');
    const meta = DB.getBankMeta(DB.currentBankId);
    this.showToast(`📚 已切换至「${meta.title || meta.id}」`, 'success');
  },

  // ================== NAVIGATION & BREADCRUMB ==================
  updateBreadcrumb(text) {
    const crumbEl = document.getElementById('crumbSubject');
    if (crumbEl && text) {
      crumbEl.textContent = text;
      crumbEl.setAttribute('title', text);
    }
  },

  navigateTo(viewName, options = {}) {
    const { skipRender = false } = options || {};
    if (viewName !== 'practice' && this.state.questionTimerTimer) {
      clearInterval(this.state.questionTimerTimer);
      this.state.questionTimerTimer = null;
    }
    if ((viewName === 'hub' || viewName === 'mistakes') && this.state.pendingSwReload) {
      this.state.pendingSwReload = false;
      if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
        window.location.reload();
        return;
      }
    }
    this.state.currentView = viewName;
    const mDrawerBtn = document.getElementById('mHeaderDrawerBtn');
    if (mDrawerBtn) {
      mDrawerBtn.style.display = viewName === 'practice' ? 'inline-flex' : 'none';
    }
    document.querySelectorAll('.view-section').forEach(sec => sec.classList.remove('active'));
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.classList.remove('active');
      if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-current');
    });
    document.querySelectorAll('.m-nav-item').forEach(btn => {
      btn.classList.remove('active');
      if (typeof btn.removeAttribute === 'function') btn.removeAttribute('aria-current');
    });

    if (viewName === 'hub') {
      document.getElementById('viewHub').classList.add('active');
      const dBtn = document.getElementById('navHubBtn');
      if (dBtn) {
        dBtn.classList.add('active');
        if (typeof dBtn.setAttribute === 'function') dBtn.setAttribute('aria-current', 'page');
      }
      const mBtn = document.getElementById('mNavHubBtn');
      if (mBtn) {
        mBtn.classList.add('active');
        if (typeof mBtn.setAttribute === 'function') mBtn.setAttribute('aria-current', 'page');
      }
      this.loadOverview();
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo(0, 0);
      }
    } else if (viewName === 'practice') {
      document.getElementById('viewPractice').classList.add('active');
      const dBtn = document.getElementById('navPracticeBtn');
      if (dBtn) {
        dBtn.classList.add('active');
        if (typeof dBtn.setAttribute === 'function') dBtn.setAttribute('aria-current', 'page');
      }
      const mBtn = document.getElementById('mNavPracticeBtn');
      if (mBtn) {
        mBtn.classList.add('active');
        if (typeof mBtn.setAttribute === 'function') mBtn.setAttribute('aria-current', 'page');
      }
      if (!this.state.questions.length && !skipRender) {
        const firstSub = (this.state.overview && this.state.overview.subjects && this.state.overview.subjects[0]);
        const defaultPart = firstSub ? firstSub.name : '第一部分 马克思主义基本原理';
        const defaultCh = (firstSub && firstSub.chapters && firstSub.chapters[0]) ? firstSub.chapters[0].name : '导论';
        this.startPractice(defaultPart, defaultCh, '', 'instant');
        return;
      }
      if (!skipRender) {
        const currentQ = this.getCurrentQuestion();
        if (currentQ) {
          const shortSub = this.getSubjectShortName(currentQ.part);
          this.updateBreadcrumb(`${shortSub} · ${currentQ.chapter}`);
        }
        if (typeof this.updateModePillsUI === 'function') {
          this.updateModePillsUI();
        }
        this.renderQuestion();
      }
    } else if (viewName === 'mistakes') {
      document.getElementById('viewMistakes').classList.add('active');
      const dBtn = document.getElementById('navMistakesBtn');
      if (dBtn) {
        dBtn.classList.add('active');
        if (typeof dBtn.setAttribute === 'function') dBtn.setAttribute('aria-current', 'page');
      }
      const mBtn = document.getElementById('mNavMistakesBtn');
      if (mBtn) {
        mBtn.classList.add('active');
        if (typeof mBtn.setAttribute === 'function') mBtn.setAttribute('aria-current', 'page');
      }
      this.updateBreadcrumb('错题攻坚集');
      this.loadMistakes();
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo(0, 0);
      }
    }
    if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      const navLinks = document.querySelector('.nav-links');
      if (navLinks) syncSlidingPill(navLinks, '.nav-btn.active');
    }
  },

  // ================== VIEW 1: HUB ==================
  loadOverview() {
    const data = DB.getOverview();
    this.state.overview = data;

    document.getElementById('hubTotalQ').textContent = data.total_questions.toLocaleString();
    document.getElementById('hubAnsweredQ').textContent = data.total_answered.toLocaleString();
    document.getElementById('hubMistakesQ').textContent = data.total_mistakes.toLocaleString();
    const accEl = document.getElementById('hubAccuracyRate');
    if (accEl) {
      const hasAnswered = data.total_answered > 0;
      const accNum = Number(data.overall_accuracy) || 0;
      const tierClass = !hasAnswered
        ? 'acc-empty'
        : (accNum >= 80 ? 'acc-high' : (accNum >= 60 ? 'acc-mid' : 'acc-low'));
      accEl.textContent = hasAnswered ? `${data.overall_accuracy}%` : '--';
      if (accEl.classList) {
        accEl.classList.remove('color-green', 'acc-empty', 'acc-high', 'acc-mid', 'acc-low');
        accEl.classList.add(tierClass);
      }
    }

    if (typeof this.updateMistakeBadges === 'function') {
      this.updateMistakeBadges(data.total_mistakes);
    }

    if (this.state.currentView === 'hub' && data.subjects && data.subjects[this.state.activeSubjectIndex]) {
      const curSub = data.subjects[this.state.activeSubjectIndex];
      this.updateBreadcrumb(this.getSubjectShortName(curSub.name) || curSub.name);
    }

    this.renderBankSelector();
    this.renderSubjectTabs();
    this.renderChaptersGrid();
    if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      const navLinks = document.querySelector('.nav-links');
      if (navLinks) syncSlidingPill(navLinks, '.nav-btn.active');
    }
  },

  renderSubjectTabs() {
    const container = document.getElementById('subjectTabsContainer');
    if (!container || !this.state.overview) return;

    const subjects = this.state.overview.subjects || [];
    const existingTabs = typeof container.querySelectorAll === 'function'
      ? Array.from(container.querySelectorAll('.subject-tab'))
      : [];

    if (existingTabs.length === subjects.length && existingTabs.length > 0) {
      subjects.forEach((sub, idx) => {
        const btn = existingTabs[idx];
        const isActive = idx === this.state.activeSubjectIndex;
        const fullName = sub.name.replace(/^第[一二三四五]部分\s*/, '');
        const shortName = this.getSubjectShortName(sub.name);
        btn.classList.toggle('active', isActive);
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        btn.setAttribute('data-index', String(idx));
        btn.setAttribute('title', `${fullName} (${sub.answered}/${sub.total})`);
        const fullEl = btn.querySelector('.sub-tab-name-full');
        const shortEl = btn.querySelector('.sub-tab-name-short');
        const cntEl = btn.querySelector('.sub-tab-count');
        if (fullEl) fullEl.textContent = fullName;
        if (shortEl) shortEl.textContent = shortName;
        if (cntEl) cntEl.textContent = `(${sub.answered}/${sub.total})`;
      });
      syncSlidingPill(container, '.subject-tab.active');
      return;
    }

    container.innerHTML = subjects.map((sub, idx) => {
      const active = idx === this.state.activeSubjectIndex ? 'active' : '';
      const fullName = sub.name.replace(/^第[一二三四五]部分\s*/, '');
      const shortName = this.getSubjectShortName(sub.name);
      return `
        <button type="button"
                class="subject-tab ${active}"
                role="tab"
                aria-selected="${active ? 'true' : 'false'}"
                data-action="select-subject"
                data-index="${idx}"
                title="${escapeHtml(fullName)} (${escapeHtml(sub.answered)}/${escapeHtml(sub.total)})">
          <span class="sub-tab-name-full">${escapeHtml(fullName)}</span>
          <span class="sub-tab-name-short">${escapeHtml(shortName)}</span>
          <span class="sub-tab-count">(${escapeHtml(sub.answered)}/${escapeHtml(sub.total)})</span>
        </button>
      `;
    }).join('');
    syncSlidingPill(container, '.subject-tab.active', true);
  },

  selectSubjectTab(idx) {
    this.state.activeSubjectIndex = idx;
    if (this.state.overview && this.state.overview.subjects && this.state.overview.subjects[idx]) {
      const sub = this.state.overview.subjects[idx];
      this.updateBreadcrumb(this.getSubjectShortName(sub.name) || sub.name);
    }
    this.renderSubjectTabs();
    this.renderChaptersGrid();
  },

  renderChaptersGrid() {
    const container = document.getElementById('chaptersGridContainer');
    if (!container || !this.state.overview) return;

    const currentSub = this.state.overview.subjects[this.state.activeSubjectIndex];
    if (!currentSub) return;

    container.innerHTML = currentSub.chapters.map((ch, idx) => {
      const percent = ch.total > 0 ? Math.round((ch.answered / ch.total) * 100) : 0;
      const safePart = escapeHtml(currentSub.name);
      const safeChapter = escapeHtml(ch.name);
      const chAccNum = Number(ch.accuracy) || 0;
      const chAccTier = chAccNum >= 80 ? 'acc-high' : (chAccNum >= 60 ? 'acc-mid' : 'acc-low');
      const accBadge = ch.answered > 0
        ? `<span class="ch-acc-badge ${chAccTier}">正确率 ${escapeHtml(ch.accuracy)}%</span>`
        : `<span class="ch-acc-badge empty acc-empty">未答</span>`;

      const mistakePill = ch.mistakes > 0
        ? `<button type="button" class="btn-mistake-pill" data-action="start-practice" data-part="${safePart}" data-chapter="${safeChapter}" data-mode="mistakes_only">${icon('cancel', { size: 14 })} 错题 (${escapeHtml(ch.mistakes)})</button>`
        : '';

      return `
        <div class="chapter-card card-vivid-hover stagger-item" style="--i:${idx}">
          <div class="chapter-card-header">
            <h4 class="chapter-title">${safeChapter}</h4>
            ${accBadge}
          </div>

          <div class="chapter-meta-row">
            <span>单选: <strong>${escapeHtml(ch.single_count)}</strong> | 多选: <strong>${escapeHtml(ch.multi_count)}</strong></span>
            <span>进度: <strong>${escapeHtml(ch.answered)}/${escapeHtml(ch.total)}</strong> (${percent}%)</span>
          </div>

          <div class="progress-bar-bg">
            <div class="progress-bar-fill" style="--progress: ${(percent / 100).toFixed(4)};"></div>
          </div>

          <div class="chapter-actions-row">
            <button type="button" class="btn-card-primary btn-sheen" data-action="start-practice" data-part="${safePart}" data-chapter="${safeChapter}" data-mode="instant">
              ${icon('bolt', { size: 16 })} 即时刷题
            </button>
            <button type="button" class="btn-card-secondary" data-action="start-practice" data-part="${safePart}" data-chapter="${safeChapter}" data-mode="exam">
              ${icon('quiz', { size: 15 })} 模考
            </button>
            <button type="button" class="btn-card-secondary" data-action="start-practice" data-part="${safePart}" data-chapter="${safeChapter}" data-mode="recite">
              ${icon('menu_book', { size: 15 })} 背题
            </button>
          </div>

          <div class="chapter-sub-actions">
            <div>${mistakePill}</div>
            <button type="button" class="btn-reset-ch" data-action="reset-chapter" data-part="${safePart}" data-chapter="${safeChapter}">
              ${icon('refresh', { size: 14 })} 重置本章
            </button>
          </div>
        </div>
      `;
    }).join('');
  },

  async resetChapter(part, chapter) {
    const confirmed = await this.showConfirm({
      title: '重置章节进度',
      message: `确定要重置【${chapter}】的作答记录吗？该章节的历史答题数据将被清空。`,
      confirmText: '确定重置',
      cancelText: '取消',
      danger: true
    });
    if (!confirmed) return;

    const resetRes = DB.resetChapter(part, chapter);
    if (!resetRes || !resetRes.success) {
      if (resetRes && resetRes.error === 'pending_reset_write_failed') {
        if (typeof this.clearPendingMasterTimers === 'function') this.clearPendingMasterTimers();
        if ((this.state.currentPart === part && this.state.currentChapter === chapter) || this.state.practiceMode === 'mistakes_only') {
          this.state.questions = [];
          this.state.currentIndex = 0;
        }
        this.loadOverview();
        if (typeof this.showToast === 'function') {
          this.showToast(`⚠️ 已清空本机【${chapter}】记录，但云端重置标记写入失败，请检查存储空间`, 'warning', 4500);
        }
        return;
      }
      if (typeof this.showToast === 'function') {
        this.showToast('⚠️ 重置章节失败，请检查本地存储状态', 'warning');
      }
      return;
    }
    if (typeof this.clearPendingMasterTimers === 'function') this.clearPendingMasterTimers();
    if ((this.state.currentPart === part && this.state.currentChapter === chapter) || this.state.practiceMode === 'mistakes_only') {
      this.state.questions = [];
      this.state.currentIndex = 0;
    }
    this.loadOverview();
    if (typeof this.showToast === 'function') {
      this.showToast(`🔄 已清空【${chapter}】作答记录`, 'info');
    }
  },

  getSubjectShortName(part) {
    if (!part) return '';
    if (part.includes('马克思主义基本原理')) return '马原';
    if (part.includes('毛泽东思想')) return '毛中特';
    if (part.includes('习近平新时代')) return '习思想';
    if (part.includes('近现代史纲要')) return '史纲';
    if (part.includes('思想道德与法治')) return '思修';
    return part.replace(/^第[一二三四五]部分\s*/, '');
  },

  resetLocalData() {
    this.auth.resetLocalData();
  }
};
