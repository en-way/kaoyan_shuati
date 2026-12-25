/**
 * 错题攻坚集视图层 (js/ui/mistakes-view.js)
 * 负责错题本加载、科目/章节二级联动筛选、错题卡片渲染、单题重刷与标为已攻克。
 */
import { DB } from '../state/store.js';
import { escapeHtml } from './sanitize.js';
import { triggerOneShotClass, runListFlip, isMotionReduced } from './motion.js';
import { icon } from './icons.js';

export const mistakesViewMethods = {
  // ================== VIEW 3: MISTAKES VAULT ==================
  updateMistakeBadges(count = null) {
    const total = (count !== null && count !== undefined) ? count : DB.getMistakes('', '').count;
    const changed = typeof this._lastMistakeBadgeCount === 'number' && this._lastMistakeBadgeCount !== total;
    this._lastMistakeBadgeCount = total;
    const globalBadge = document.getElementById('globalMistakeBadge');
    if (globalBadge) {
      globalBadge.textContent = total;
      if (changed) triggerOneShotClass(globalBadge, 'is-bumping', 260);
    }
    const mGlobalBadge = document.getElementById('mGlobalMistakeBadge');
    if (mGlobalBadge) {
      mGlobalBadge.textContent = total;
      if (changed) triggerOneShotClass(mGlobalBadge, 'is-bumping', 260);
    }
  },

  loadMistakes() {
    const part = this.state.filterPart;
    const chapter = this.state.filterChapter;
    const allMistakesData = DB.getMistakes('', '');
    const data = (!part && !chapter) ? allMistakesData : DB.getMistakes(part, chapter);
    this.state.mistakesList = data.mistakes || [];

    const totalMistakesCount = allMistakesData.count;
    const mCountEl = document.getElementById('mMistakesCountText');
    if (mCountEl) mCountEl.textContent = `共 ${data.count} 道待攻克错题`;

    this.updateMistakeBadges(totalMistakesCount);

    this.populateMistakeFilters(allMistakesData);
    this.renderMistakesList();
  },

  populateMistakeFilters(preloadedAll = null) {
    const allMistakesData = preloadedAll || DB.getMistakes('', '');
    const allList = allMistakesData.mistakes || [];
    const totalAllCount = allList.length;

    const statsByPart = {};
    allList.forEach(m => {
      const p = m.part || '其他';
      const ch = m.chapter || '未分类';
      if (!statsByPart[p]) {
        statsByPart[p] = { count: 0, chapters: {} };
      }
      statsByPart[p].count++;
      statsByPart[p].chapters[ch] = (statsByPart[p].chapters[ch] || 0) + 1;
    });

    const pSelect = document.getElementById('mPartFilter');
    if (pSelect) {
      const currentPart = this.state.filterPart || '';
      let partHtml = `<option value="">全部科目 (${totalAllCount}题)</option>`;

      if (this.state.overview && this.state.overview.subjects) {
        this.state.overview.subjects.forEach(s => {
          const count = statsByPart[s.name] ? statsByPart[s.name].count : 0;
          const shortName = this.getSubjectShortName(s.name);
          const sel = s.name === currentPart ? 'selected' : '';
          partHtml += `<option value="${escapeHtml(s.name)}" ${sel}>${escapeHtml(shortName)} (${count}题)</option>`;
        });
      } else {
        Object.entries(statsByPart).forEach(([pName, pStat]) => {
          const shortName = this.getSubjectShortName(pName);
          const sel = pName === currentPart ? 'selected' : '';
          partHtml += `<option value="${escapeHtml(pName)}" ${sel}>${escapeHtml(shortName)} (${pStat.count}题)</option>`;
        });
      }
      pSelect.innerHTML = partHtml;
    }

    this.populateMistakeChapterOptions(statsByPart, totalAllCount);
    this.updateMistakesTrainingBtn(this.state.mistakesList.length);
  },

  populateMistakeChapterOptions(statsByPart, totalAllCount) {
    const chSelect = document.getElementById('mChapterFilter');
    if (!chSelect) return;

    const currentPart = this.state.filterPart || '';
    const currentChapter = this.state.filterChapter || '';

    let chHtml = '';
    if (currentPart) {
      const pStat = (statsByPart && statsByPart[currentPart]) || { count: 0, chapters: {} };
      chHtml += `<option value="">全部章节 (${pStat.count}题)</option>`;
      Object.entries(pStat.chapters).forEach(([chName, count]) => {
        const sel = chName === currentChapter ? 'selected' : '';
        chHtml += `<option value="${escapeHtml(chName)}" ${sel}>${escapeHtml(chName)} (${count}题)</option>`;
      });
    } else {
      chHtml += `<option value="">全部章节 (${totalAllCount}题)</option>`;
      if (statsByPart) {
        Object.entries(statsByPart).forEach(([pName, pStat]) => {
          const shortPart = this.getSubjectShortName(pName);
          Object.entries(pStat.chapters).forEach(([chName, count]) => {
            const compoundVal = JSON.stringify([pName, chName]);
            chHtml += `<option value="${escapeHtml(compoundVal)}">${escapeHtml(shortPart)} · ${escapeHtml(chName)} (${count}题)</option>`;
          });
        });
      }
    }
    chSelect.innerHTML = chHtml;
  },

  onPartFilterChange() {
    const pSelect = document.getElementById('mPartFilter');
    this.state.filterPart = pSelect ? pSelect.value : '';
    this.state.filterChapter = '';
    this.loadMistakes();
  },

  onChapterFilterChange() {
    const chSelect = document.getElementById('mChapterFilter');
    const rawVal = chSelect ? chSelect.value : '';
    if (rawVal.startsWith('[')) {
      try {
        const pair = JSON.parse(rawVal);
        if (Array.isArray(pair) && pair.length === 2) {
          this.state.filterPart = String(pair[0] || '');
          this.state.filterChapter = String(pair[1] || '');
          this.loadMistakes();
          return;
        }
      } catch (_) {}
    }
    this.state.filterChapter = rawVal;
    this.loadMistakes();
  },

  updateMistakesTrainingBtn(count) {
    const btn = document.getElementById('btnStartMistakesTraining');
    if (!btn) return;

    const part = this.state.filterPart || '';
    const chapter = this.state.filterChapter || '';

    let label = '';
    if (part && chapter) {
      const shortPart = this.getSubjectShortName(part);
      const shortCh = chapter.length > 10 ? chapter.slice(0, 9) + '…' : chapter;
      label = `专项特训【${shortPart}·${shortCh}】(${count}题)`;
    } else if (part) {
      const shortPart = this.getSubjectShortName(part);
      label = `专项特训【${shortPart}】(${count}题)`;
    } else {
      label = `立即全部错题特训 (${count}题)`;
    }
    btn.innerHTML = `${icon('bolt', { size: 17 })} ${escapeHtml(label)}`;

    btn.disabled = (count === 0);
    btn.style.opacity = count === 0 ? '0.5' : '1';
    btn.style.cursor = count === 0 ? 'not-allowed' : 'pointer';
  },

  renderMistakesList() {
    const container = document.getElementById('mistakesListContainer');
    if (!container) return;

    if (!this.state.mistakesList.length) {
      container.innerHTML = `
        <div style="text-align:center; padding: 48px 20px; color: var(--md-on-surface-subtle); grid-column: 1 / -1;">
          <div style="margin-bottom: 10px; color: var(--md-success);">${icon('check_circle', { size: 40 })}</div>
          <h3 style="color: var(--md-on-surface);">暂无待攻克错题</h3>
          <p style="margin-top: 8px;">在沉浸刷题中做错的题目将自动收录在此处供你专项特训。</p>
        </div>
      `;
      return;
    }

    container.innerHTML = this.state.mistakesList.map((m, idx) => {
      const userAns = (m.user_selected && m.user_selected.length > 0) ? m.user_selected.join('') : '未作答';
      const stdAns = m.answer || '—';
      const snippet = m.analysis
        ? (m.analysis.length > 120 ? `${m.analysis.slice(0, 120)}...` : m.analysis)
        : '';

      const safeQid = escapeHtml(m.id);
      return `
        <div class="mistake-card-item stagger-item" data-qid="${safeQid}" style="--i:${Math.min(idx, 12)}">
          <div class="m-item-meta">
            <span class="p-subject-tag">${escapeHtml(this.getSubjectShortName(m.part))}</span>
            <span class="p-chapter-tag">${escapeHtml(m.chapter)}</span>
            <span class="q-badge">第 ${escapeHtml(m.num)} 题</span>
            <span class="p-type-tag ${m.type === '单项选择题' ? 'type-single' : 'type-multi'}">${escapeHtml(m.type)}</span>
            ${m.source ? `<span style="font-size:11px; color:var(--md-primary);">${escapeHtml(m.source)}</span>` : ''}
          </div>

          <div class="m-item-stem">${escapeHtml(m.stem)}</div>

          <div class="m-item-answers">
            <span>你的作答: <strong style="color:var(--md-error)">${escapeHtml(userAns)}</strong></span>
            <span>标准答案: <strong style="color:var(--md-success)">${escapeHtml(stdAns)}</strong></span>
          </div>

          ${snippet ? `<div class="m-item-expl-snippet"><strong>【简析要点】</strong> ${escapeHtml(snippet)}</div>` : ''}

          <div class="m-item-footer">
            <button type="button" class="btn-sm-action" data-action="master-mistake" data-qid="${safeQid}">${icon('check', { size: 15 })} 标为已攻克</button>
            <button type="button" class="btn-primary btn-sm-action btn-sheen" data-action="retry-mistake" data-qid="${safeQid}">
              ${icon('bolt', { size: 15 })} 重刷这道题
            </button>
          </div>
        </div>
      `;
    }).join('');
  },

  retrySingleMistake(qid) {
    let q = DB.questionsMap[qid];
    if (!q) {
      const num = parseInt(String(qid).replace(/\D/g, ''), 10);
      if (!isNaN(num)) {
        const padId = `Q_${String(num).padStart(4, '0')}`;
        q = DB.questionsMap[padId] || (DB.questionsData && DB.questionsData.questions.find(item => item.num === num));
      }
    }
    if (!q) return;
    this.state.currentPart = q.part;
    this.state.currentChapter = q.chapter;
    this.state.currentType = '';
    this.state.practiceMode = 'instant';
    this.state.currentIndex = 0;
    this.state.explanationVisible = true;
    this.state.manualPeek = false;
    this.state.isSingleMistakeRetry = true;
    this.state.examDraftAnswers = {};

    const savedAns = (DB.getUserData && DB.getUserData().answers) ? DB.getUserData().answers[q.id] : null;
    const qCopy = {
      ...q,
      user_selected: [],
      user_time: 0,
      is_flagged: Boolean(savedAns ? savedAns.is_flagged : q.is_flagged),
      is_correct: null,
      in_mistakes: true
    };
    this.state.questions = [qCopy];

    const shortSub = this.getSubjectShortName(q.part);
    this.navigateTo('practice', { skipRender: true });
    this.updateBreadcrumb(`${shortSub} · 错题精练`);
    this.updateModePillsUI();
    this.renderQuestion();
    this.animateCard('left');
  },

  markMistakeMastered(qid) {
    const commitMaster = (removedCard = null) => {
      const actionRes = DB.mistakeAction(qid, 'master');
      if (!actionRes || !actionRes.success) {
        if (removedCard && removedCard.classList) removedCard.classList.remove('is-removing');
        if (typeof this.showToast === 'function') {
          this.showToast('⚠️ 错题状态保存失败，请检查存储空间', 'warning');
        }
        return;
      }
      let filtersReset = false;
      if (this.state.filterChapter && DB.getMistakes(this.state.filterPart, this.state.filterChapter).count === 0) {
        this.state.filterChapter = '';
        filtersReset = true;
      }
      if (this.state.filterPart && DB.getMistakes(this.state.filterPart, '').count === 0) {
        this.state.filterPart = '';
        this.state.filterChapter = '';
        filtersReset = true;
      }

      const container = typeof document !== 'undefined' ? document.getElementById('mistakesListContainer') : null;
      const latestData = DB.getMistakes(this.state.filterPart, this.state.filterChapter);
      const canFlipRemove = Boolean(
        this.state.currentView === 'mistakes'
        && !filtersReset
        && removedCard
        && container
        && removedCard.parentNode === container
        && latestData.count > 0
      );

      if (canFlipRemove) {
        this.state.mistakesList = latestData.mistakes || [];
        const allLatest = DB.getMistakes('', '');
        const mCountEl = document.getElementById('mMistakesCountText');
        if (mCountEl) mCountEl.textContent = `共 ${latestData.count} 道待攻克错题`;

        runListFlip(container, '.mistake-card-item', () => {
          if (removedCard.parentNode === container) {
            container.removeChild(removedCard);
          }
        });

        this.updateMistakeBadges(allLatest.count);
        this.populateMistakeFilters(allLatest);
        return;
      }

      this.loadMistakes();
      if (this.state.currentView === 'hub') this.loadOverview();
    };

    const safeSelectorVal = String(qid || '').replace(/["\\]/g, '\\$&');
    const card = typeof document !== 'undefined' && typeof document.querySelector === 'function'
      ? document.querySelector(`.mistake-card-item[data-qid="${safeSelectorVal}"]`)
      : null;
    if (!card || isMotionReduced() || typeof setTimeout !== 'function') {
      commitMaster(card);
      return;
    }
    if (card.classList && card.classList.contains('is-removing')) return;
    if (card.classList) card.classList.add('is-removing');
    if (!(this._masterTimers instanceof Map)) {
      this._masterTimers = new Map();
    }
    const timerKey = String(qid || '');
    if (this._masterTimers.has(timerKey)) {
      clearTimeout(this._masterTimers.get(timerKey));
    }
    const timerId = setTimeout(() => {
      if (this._masterTimers instanceof Map) {
        this._masterTimers.delete(timerKey);
      }
      commitMaster(card);
    }, 200);
    this._masterTimers.set(timerKey, timerId);
  },

  clearPendingMasterTimers() {
    if (!(this._masterTimers instanceof Map)) return;
    for (const timerId of this._masterTimers.values()) {
      clearTimeout(timerId);
    }
    this._masterTimers.clear();
  },

  startMistakesTraining() {
    if (!this.state.mistakesList.length) {
      this.showToast('🎉 当前筛选条件下暂无待攻克错题！', 'info', 2800);
      return;
    }
    const part = this.state.filterPart || '';
    const chapter = this.state.filterChapter || '';
    this.startPractice(part, chapter, '', 'mistakes_only');
  }
};
