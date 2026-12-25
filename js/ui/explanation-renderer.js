/**
 * 解析面板共享渲染层 (js/ui/explanation-renderer.js)
 * 消除移动端/单栏内嵌解析卡片 (#explanationPanel) 与桌面端右侧粘性解析面板 (#desktopSidePanel) 的重复渲染逻辑。
 */
import { triggerOneShotClass, isMotionReduced } from './motion.js';
import { icon } from './icons.js';

/**
 * 计算当前状态下是否应展示答案与解析
 * @param {object} state - App.state
 * @returns {boolean}
 */
export function computeExplanationVisibility(state) {
  const mode = state.practiceMode;
  if (mode === 'recite' || mode === 'exam_review') {
    return Boolean(state.explanationVisible);
  }
  if (mode === 'instant' || mode === 'mistakes_only') {
    if (state.isEvaluated) {
      return Boolean(state.explanationVisible);
    }
    return Boolean(state.manualPeek);
  }
  return false;
}

/**
 * 统一填充解析 DOM 字段（标准答案、考点出处、核心简析、名师点拨）
 * @param {object} q - 当前题目对象
 * @param {object} ids - 目标 DOM 元素 ID 映射
 */
export function populateExplanationFields(q, ids) {
  const ansEl = document.getElementById(ids.ansId);
  if (ansEl) ansEl.textContent = q.answer || '—';

  const srcWrap = document.getElementById(ids.srcWrapId);
  if (q.source) {
    if (srcWrap) srcWrap.style.display = 'inline-flex';
    const srcText = document.getElementById(ids.srcTextId);
    if (srcText) srcText.textContent = q.source;
  } else if (srcWrap) {
    srcWrap.style.display = 'none';
  }

  const analysisText = document.getElementById(ids.analysisId);
  if (analysisText) {
    analysisText.textContent = q.analysis || '本题为基础记忆考点，教材未附扩展文字解析，请结合标准答案与考点出处复习。';
  }

  const tipsWrap = document.getElementById(ids.tipsWrapId);
  if (q.tips) {
    if (tipsWrap) tipsWrap.style.display = 'flex';
    const tipsText = document.getElementById(ids.tipsTextId);
    if (tipsText) tipsText.textContent = q.tips;
  } else if (tipsWrap) {
    tipsWrap.style.display = 'none';
  }
}

export const explanationMethods = {
  renderExplanationPanel(q, options = {}) {
    const { immediate = false } = options || {};
    const panel = document.getElementById('explanationPanel');
    const isVisible = computeExplanationVisibility(this.state);

    if (panel) {
      if (panel._collapseTimer) {
        clearTimeout(panel._collapseTimer);
        panel._collapseTimer = null;
      }
      if (!isVisible || !q) {
        const isCurrentlyShown = panel.style.display && panel.style.display !== 'none';
        if (!immediate && isCurrentlyShown && !isMotionReduced() && typeof setTimeout === 'function' && panel.classList) {
          panel.classList.add('is-collapsing');
          panel._collapseTimer = setTimeout(() => {
            panel._collapseTimer = null;
            panel.classList.remove('is-collapsing');
            panel.style.display = 'none';
          }, 135);
        } else {
          if (panel.classList) panel.classList.remove('is-collapsing');
          panel.style.display = 'none';
        }
      } else {
        if (panel.classList) panel.classList.remove('is-collapsing');
        panel.style.display = 'flex';
        populateExplanationFields(q, {
          ansId: 'explAnswerVal',
          srcWrapId: 'explSourceWrap',
          srcTextId: 'explSourceText',
          analysisId: 'explAnalysisText',
          tipsWrapId: 'explTipsWrap',
          tipsTextId: 'explTipsText'
        });
      }
    }

    this.renderSideExplanationPanel(q, isVisible);
  },

  renderSideExplanationPanel(q, isVisible) {
    const sidePanel = document.getElementById('desktopSidePanel');
    if (!sidePanel) return;

    const mode = this.state.practiceMode;
    const placeholder = document.getElementById('sideExplPlaceholder');
    const active = document.getElementById('sideExplActive');
    const exam = document.getElementById('sideExamCard');

    if (!q) {
      if (placeholder) placeholder.style.display = 'flex';
      if (active) active.style.display = 'none';
      if (exam) exam.style.display = 'none';
      return;
    }

    if (mode === 'exam') {
      if (placeholder) placeholder.style.display = 'none';
      if (active) active.style.display = 'none';
      if (exam) {
        exam.style.display = 'flex';
        const curNumEl = document.getElementById('sideExamCurNum');
        if (curNumEl) curNumEl.textContent = `${this.state.currentIndex + 1} / ${this.state.questions.length}`;
        const answeredCount = this.state.questions.filter(item => item.user_selected && item.user_selected.length > 0).length;
        const countEl = document.getElementById('sideExamAnsweredCount');
        if (countEl) countEl.textContent = `${answeredCount} 题`;
        const rulesEl = document.getElementById('sideExamRulesList');
        if (rulesEl) {
          const singleCnt = this.state.questions.filter(item => item.type === '单项选择题').length;
          const multiCnt = Math.max(0, this.state.questions.length - singleCnt);
          rulesEl.innerHTML = `
            <div class="rule-item">· 本章单选 ${singleCnt} 题，每题 1 分</div>
            <div class="rule-item">· 本章多选 ${multiCnt} 题，每题 2 分</div>
            <div class="rule-item">· 支持点击题卡快速跳题检查</div>
          `;
        }
      }
      return;
    }

    if (exam) exam.style.display = 'none';

    if (isVisible) {
      if (placeholder) placeholder.style.display = 'none';
      if (active) {
        const wasVisible = active.style.display === 'flex';
        const prevQid = active.dataset ? active.dataset.lastQid : '';
        const nextQid = String(q.id || '');
        active.style.display = 'flex';
        if (active.dataset) active.dataset.lastQid = nextQid;
        if (wasVisible && prevQid && prevQid !== nextQid && typeof active.querySelector === 'function') {
          const scrollBody = active.querySelector('.side-expl-scroll-body');
          if (scrollBody) triggerOneShotClass(scrollBody, 'is-refreshing', 180);
        }
        populateExplanationFields(q, {
          ansId: 'sideExplAnswerVal',
          srcWrapId: 'sideExplSourceWrap',
          srcTextId: 'sideExplSourceText',
          analysisId: 'sideExplAnalysisText',
          tipsWrapId: 'sideExplTipsWrap',
          tipsTextId: 'sideExplTipsText'
        });

        const banner = document.getElementById('sideResultBanner');
        const resIcon = document.getElementById('sideResultIcon');
        const resText = document.getElementById('sideResultText');
        if (banner) {
          const isUnansweredReview = this.state.practiceMode === 'exam_review' && (q.is_correct === null || q.is_correct === undefined);
          if (isUnansweredReview) {
            banner.style.display = 'flex';
            banner.className = 'side-result-banner is-unanswered';
            if (resIcon) resIcon.innerHTML = icon('info', { size: 18 });
            if (resText) resText.textContent = `未作答 · 标准答案: ${q.answer || '—'}`;
          } else if (this.state.isEvaluated && q.is_correct !== null && q.is_correct !== undefined) {
            banner.style.display = 'flex';
            if (q.is_correct) {
              banner.className = 'side-result-banner is-correct';
              if (resIcon) resIcon.innerHTML = icon('check_circle', { size: 18 });
              if (resText) resText.textContent = `回答正确！你的选择: ${(q.user_selected || []).join('')}`;
            } else {
              banner.className = 'side-result-banner is-wrong';
              if (resIcon) resIcon.innerHTML = icon('error', { size: 18 });
              const selStr = (q.user_selected || []).join('') || '未作答';
              if (resText) resText.textContent = `回答错误。你的选择: ${selStr}，标准答案: ${q.answer || '—'}`;
            }
          } else {
            banner.style.display = 'none';
          }
        }

        const sideFlagIcon = document.getElementById('sideFlagIcon');
        if (sideFlagIcon) sideFlagIcon.innerHTML = icon(this.state.isFlagged ? 'star' : 'star_outline', { size: 15 });
      }
    } else {
      if (active) active.style.display = 'none';
      if (placeholder) placeholder.style.display = 'flex';
    }
  },

  toggleExplanationFold() {
    const mode = this.state.practiceMode;
    if (this.state.isEvaluated || mode === 'recite' || mode === 'exam_review') {
      this.state.explanationVisible = !this.state.explanationVisible;
    } else {
      this.state.manualPeek = !this.state.manualPeek;
    }
    const q = this.getCurrentQuestion();
    if (q) this.renderExplanationPanel(q);
  }
};
