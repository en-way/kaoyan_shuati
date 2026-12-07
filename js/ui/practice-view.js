/**
 * 沉浸式刷题视图层 (js/ui/practice-view.js)
 * 负责做题主界面、做题模式切换、选项判题、答题卡抽屉与模考交卷成绩单渲染。
 */
import { DB } from '../state/store.js';
import { escapeHtml } from './sanitize.js';
import { triggerOneShotClass, syncSlidingPill, animateScoreRing, isMotionReduced } from './motion.js';

export const practiceViewMethods = {
  // ================== VIEW 2: PRACTICE STREAM ==================
  startPractice(part, chapter, type = '', mode = 'instant', resumeQid = null) {
    this.state.currentPart = part;
    this.state.currentChapter = chapter;
    this.state.currentType = type;
    this.state.practiceMode = mode;
    this.state.explanationVisible = true;
    this.state.manualPeek = false;
    this.state.isSingleMistakeRetry = false;
    this.state.examDraftAnswers = {};

    const shortSub = part ? this.getSubjectShortName(part) : '全科错题';
    const chTitle = chapter || (mode === 'mistakes_only' ? '专项特训' : '全部章节');
    this.updateBreadcrumb(`${shortSub} · ${chTitle}`);

    const data = DB.getQuestions(part, chapter, type, mode);
    this.state.questions = data.questions || [];

    if (resumeQid && this.state.questions.length > 0) {
      const foundIdx = this.state.questions.findIndex(q => q.id === resumeQid);
      this.state.currentIndex = foundIdx >= 0 ? foundIdx : 0;
    } else if ((mode === 'instant' || mode === 'recite') && this.state.questions.length > 0) {
      const firstUnansweredIdx = this.state.questions.findIndex(
        q => !q.user_selected || q.user_selected.length === 0
      );

      if (firstUnansweredIdx > 0) {
        this.state.currentIndex = firstUnansweredIdx;
        if (typeof this.showToast === 'function') {
          this.showToast(`📍 已自动定位至未刷题目：第 ${firstUnansweredIdx + 1} 题`, 'info');
        }
      } else if (firstUnansweredIdx === -1) {
        this.state.currentIndex = 0;
        if (typeof this.showToast === 'function') {
          this.showToast('🎉 本章题目已全部刷完，从第 1 题开始复习', 'success');
        }
      } else {
        this.state.currentIndex = 0;
      }
    } else {
      this.state.currentIndex = 0;
    }

    this.navigateTo('practice', { skipRender: true });
    this._scrollPracticeToTopIfNeeded();
    this.updateModePillsUI();
    this.renderQuestion();
    this.animateCard('left');
  },

  switchMode(newMode) {
    if (this.state.practiceMode === newMode) return;
    if (this.state.practiceMode === 'mistakes_only' && !this.state.currentChapter && newMode !== 'mistakes_only') {
      if (typeof this.showToast === 'function') {
        this.showToast('⚠️ 全部错题特训不支持跨章切换全库模式，请返回大厅选择具体章节', 'warning', 3200);
      }
      return;
    }
    const currentQ = this.state.questions && this.state.questions[this.state.currentIndex];
    const resumeQid = currentQ ? currentQ.id : null;

    this.state.practiceMode = newMode;
    this.updateModePillsUI();
    this.startPractice(this.state.currentPart, this.state.currentChapter, this.state.currentType, newMode, resumeQid);
  },

  updateModePillsUI() {
    const mode = this.state.practiceMode;
    const btnInstant = document.getElementById('modeBtnInstant');
    const btnExam = document.getElementById('modeBtnExam');
    const btnRecite = document.getElementById('modeBtnRecite');
    if (btnInstant) btnInstant.classList.toggle('active', mode === 'instant');
    if (btnExam) btnExam.classList.toggle('active', mode === 'exam');
    if (btnRecite) btnRecite.classList.toggle('active', mode === 'recite');
    if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      const modeGroup = document.querySelector('.mode-switch-group');
      if (modeGroup) syncSlidingPill(modeGroup, '.btn-mode-pill.active');
    }

    const mIcon = document.getElementById('mModePillIcon');
    const mText = document.getElementById('mModePillText');
    const modeMap = {
      'instant': { icon: '⚡', text: '即做即判' },
      'exam': { icon: '📝', text: '模考自测' },
      'recite': { icon: '📖', text: '直接背题' },
      'mistakes_only': { icon: '❌', text: '错题专训' },
      'exam_review': { icon: '🔍', text: '模考复盘' }
    };
    const info = modeMap[mode] || { icon: '⚡', text: '做题模式' };
    if (mIcon) mIcon.textContent = info.icon;
    if (mText) mText.textContent = info.text;

    ['Instant', 'Exam', 'Recite'].forEach(k => {
      const opt = document.getElementById(`mModeOption${k}`);
      if (opt) opt.classList.toggle('active', mode === k.toLowerCase());
    });

    const modeTag = document.getElementById('pModeTag');
    if (modeTag) {
      if (mode === 'mistakes_only') {
        modeTag.textContent = '错题专训';
        modeTag.style.display = 'inline-block';
      } else if (mode === 'exam_review') {
        modeTag.textContent = '模考复盘（只读）';
        modeTag.style.display = 'inline-block';
      } else {
        modeTag.style.display = 'none';
      }
    }

    const btnExamSubmit = document.getElementById('btnExamSubmit');
    const drawerExam = document.getElementById('drawerExamSubmitBtn');
    if (btnExamSubmit) btnExamSubmit.style.display = (mode === 'exam') ? 'inline-flex' : 'none';
    if (drawerExam) drawerExam.style.display = (mode === 'exam') ? 'block' : 'none';
    const bottomBar = document.querySelector('.practice-bottom-bar');
    if (bottomBar) bottomBar.classList.toggle('exam-mode-active', mode === 'exam');
  },

  getCurrentQuestion() {
    return this.state.questions[this.state.currentIndex];
  },

  renderQuestion(justEvaluated = false) {
    const q = this.getCurrentQuestion();
    const card = document.getElementById('questionCard');
    const progBar = document.getElementById('practiceProgressBar');
    if (progBar) {
      const totalLen = Array.isArray(this.state.questions) ? this.state.questions.length : 0;
      const pct = (q && totalLen > 0) ? Math.round(((this.state.currentIndex + 1) / totalLen) * 100) : 0;
      if (progBar.style && typeof progBar.style.setProperty === 'function') {
        progBar.style.setProperty('--progress', (pct / 100).toFixed(4));
      }
      if (progBar.classList) {
        progBar.classList.toggle('progress-shimmer', pct > 0 && pct < 100);
      }
    }
    if (!q) {
      if (this.state.questionTimerTimer) {
        clearInterval(this.state.questionTimerTimer);
        this.state.questionTimerTimer = null;
      }
      if (card) {
        const stem = document.getElementById('qStem');
        if (stem) stem.textContent = '此分类下暂无题目。';
        const opts = document.getElementById('qOptions');
        if (opts) {
          if (opts.dataset) opts.dataset.qid = '';
          opts.innerHTML = '';
        }
        const subItems = document.getElementById('qSubItems');
        if (subItems) subItems.style.display = 'none';
        this._setMultiSubmitBarVisible(false, true);
        const qNumBadge = document.getElementById('qNumberBadge');
        if (qNumBadge) qNumBadge.textContent = '—';
        const tagEl = document.getElementById('qSpecialTag');
        if (tagEl) tagEl.style.display = 'none';
        const pCurrent = document.getElementById('pCurrentNum');
        if (pCurrent) pCurrent.textContent = '0';
        const pTotal = document.getElementById('pTotalNum');
        if (pTotal) pTotal.textContent = '0';
        const mProgress = document.getElementById('mCardProgress');
        if (mProgress) mProgress.textContent = '0/0';
      }
      if (typeof this.renderExplanationPanel === 'function') {
        this.renderExplanationPanel(null, { immediate: true });
      }
      return;
    }

    const shortSub = this.getSubjectShortName(q.part);
    document.getElementById('pSubjectTag').textContent = shortSub;
    document.getElementById('pChapterTag').textContent = q.chapter;

    const typeTag = document.getElementById('pTypeTag');
    typeTag.textContent = q.type;
    typeTag.className = `p-type-tag ${q.type === '单项选择题' ? 'type-single' : 'type-multi'}`;

    document.getElementById('pCurrentNum').textContent = this.state.currentIndex + 1;
    document.getElementById('pTotalNum').textContent = this.state.questions.length;
    const mHeaderProg = document.getElementById('mHeaderProgress');
    if (mHeaderProg) {
      mHeaderProg.textContent = `${this.state.currentIndex + 1}/${this.state.questions.length}`;
    }
    document.getElementById('qNumberBadge').textContent = `第 ${q.num} 题`;

    const tagEl = document.getElementById('qSpecialTag');
    if (q.tag) {
      tagEl.textContent = q.tag;
      tagEl.style.display = 'inline-block';
    } else {
      tagEl.style.display = 'none';
    }

    this.state.isFlagged = !!q.is_flagged;
    const flagBtn = document.getElementById('pFlagBtn');
    const flagIcon = document.getElementById('flagIcon');
    const mFlagBtn = document.getElementById('mFlagBtn');
    const mFlagIcon = document.getElementById('mFlagIcon');
    if (this.state.isFlagged) {
      if (flagBtn) flagBtn.classList.add('active');
      if (flagIcon) flagIcon.textContent = '★';
      if (mFlagBtn) mFlagBtn.classList.add('active');
      if (mFlagIcon) mFlagIcon.textContent = '★';
    } else {
      if (flagBtn) flagBtn.classList.remove('active');
      if (flagIcon) flagIcon.textContent = '☆';
      if (mFlagBtn) mFlagBtn.classList.remove('active');
      if (mFlagIcon) mFlagIcon.textContent = '☆';
    }

    const mProgress = document.getElementById('mCardProgress');
    if (mProgress) {
      mProgress.textContent = `${this.state.currentIndex + 1}/${this.state.questions.length}`;
    }
    const mType = document.getElementById('mCardTypeTag');
    if (mType) {
      mType.textContent = q.type === '多项选择题' ? '多选' : '单选';
      mType.className = `p-type-tag ${q.type === '单项选择题' ? 'type-single' : 'type-multi'}`;
    }
    const mSub = document.getElementById('mCardSubjectTag');
    if (mSub) {
      mSub.textContent = shortSub;
    }
    const mSpecTag = document.getElementById('mCardSpecialTag');
    if (mSpecTag) {
      if (q.tag) {
        mSpecTag.textContent = q.tag;
        mSpecTag.style.display = 'inline-block';
      } else {
        mSpecTag.style.display = 'none';
      }
    }

    document.getElementById('qStem').textContent = q.stem;

    const subItemsContainer = document.getElementById('qSubItems');
    if (q.sub_items && q.sub_items.length > 0) {
      subItemsContainer.style.display = 'flex';
      subItemsContainer.innerHTML = q.sub_items.map(s => `<div class="sub-item-line">${escapeHtml(s)}</div>`).join('');
    } else {
      subItemsContainer.style.display = 'none';
    }

    this.state.selectedOptions = [...(q.user_selected || [])];
    this.state.isEvaluated = (q.is_correct !== null && q.is_correct !== undefined);

    const mode = this.state.practiceMode;
    const optionsContainer = document.getElementById('qOptions');
    const stdAns = q.answer || '';
    const activeEl = (typeof document !== 'undefined') ? document.activeElement : null;
    const prevFocusedKey = (
      activeEl
      && activeEl.classList
      && activeEl.classList.contains('option-item')
      && optionsContainer
      && typeof optionsContainer.contains === 'function'
      && optionsContainer.contains(activeEl)
      && typeof activeEl.getAttribute === 'function'
    ) ? activeEl.getAttribute('data-key') : null;

    if (optionsContainer && optionsContainer.dataset) {
      optionsContainer.dataset.qid = String(q.id || '');
    }
    optionsContainer.innerHTML = q.options.map(opt => {
      const isSelected = this.state.selectedOptions.includes(opt.key);
      let extraClass = isSelected ? 'selected' : '';

      if (mode === 'recite') {
        if (stdAns.includes(opt.key)) {
          extraClass += ' is-correct-std';
        }
      } else if (mode === 'instant' || mode === 'mistakes_only' || mode === 'exam_review') {
        if (this.state.isEvaluated) {
          if (stdAns.includes(opt.key)) {
            extraClass += justEvaluated ? ' is-correct-std just-evaluated' : ' is-correct-std';
          } else if (isSelected) {
            extraClass += justEvaluated ? ' is-wrong-selected just-evaluated' : ' is-wrong-selected';
          }
        }
      }

      const safeKey = escapeHtml(opt.key);
      const roleType = q.type === '单项选择题' ? 'radio' : 'checkbox';
      return `
        <div class="option-item ${extraClass}" role="${roleType}" tabindex="0" aria-checked="${isSelected ? 'true' : 'false'}" data-action="select-option" data-key="${safeKey}">
          <div class="option-key-badge">${safeKey}</div>
          <div class="option-text">${escapeHtml(opt.text)}</div>
        </div>
      `;
    }).join('');

    if (prevFocusedKey && typeof optionsContainer.querySelector === 'function') {
      const safeKeySel = String(prevFocusedKey).replace(/["\\]/g, '\\$&');
      const refocusTarget = optionsContainer.querySelector(`.option-item[data-key="${safeKeySel}"]`);
      if (refocusTarget && typeof refocusTarget.focus === 'function') {
        try { refocusTarget.focus({ preventScroll: true }); } catch (_) { try { refocusTarget.focus(); } catch (__) {} }
      }
    }

    const shouldShowMultiBar = q.type === '多项选择题'
      && (mode === 'instant' || mode === 'mistakes_only')
      && !this.state.isEvaluated;
    this._setMultiSubmitBarVisible(shouldShowMultiBar, true);

    this.renderExplanationPanel(q, { immediate: true });
    this.resetQuestionTimer();
  },

  _setMultiSubmitBarVisible(visible, immediate = false) {
    const multiBar = document.getElementById('multiSubmitBar');
    if (!multiBar) return;
    if (multiBar._collapseTimer) {
      clearTimeout(multiBar._collapseTimer);
      multiBar._collapseTimer = null;
    }
    if (visible) {
      if (multiBar.classList) multiBar.classList.remove('is-collapsing');
      multiBar.style.display = 'flex';
      return;
    }
    if (immediate || multiBar.style.display === 'none' || isMotionReduced() || typeof setTimeout !== 'function') {
      if (multiBar.classList) multiBar.classList.remove('is-collapsing');
      multiBar.style.display = 'none';
      return;
    }
    if (multiBar.classList) multiBar.classList.add('is-collapsing');
    multiBar._collapseTimer = setTimeout(() => {
      multiBar._collapseTimer = null;
      if (multiBar.classList) multiBar.classList.remove('is-collapsing');
      multiBar.style.display = 'none';
    }, 135);
  },

  /**
   * 选项点击与判题时的 DOM 就地增量更新（不销毁 #qOptions.innerHTML，保留焦点与 120Hz 过渡微动效）
   */
  _syncOptionStates(q, justEvaluated = false, clickedKey = null) {
    const optionsContainer = document.getElementById('qOptions');
    const canPatchInPlace = Boolean(
      q
      && optionsContainer
      && optionsContainer.dataset
      && optionsContainer.dataset.qid === String(q.id || '')
      && typeof optionsContainer.querySelectorAll === 'function'
    );
    const optionEls = canPatchInPlace
      ? Array.from(optionsContainer.querySelectorAll('.option-item'))
      : [];

    if (!canPatchInPlace || !Array.isArray(q.options) || optionEls.length !== q.options.length) {
      this.renderQuestion(Boolean(justEvaluated));
      return;
    }

    const mode = this.state.practiceMode;
    const stdAns = q.answer || '';

    optionEls.forEach((optEl) => {
      const optKey = typeof optEl.getAttribute === 'function' ? optEl.getAttribute('data-key') : '';
      const isSelected = this.state.selectedOptions.includes(optKey);

      if (typeof optEl.setAttribute === 'function') {
        optEl.setAttribute('aria-checked', isSelected ? 'true' : 'false');
      }
      if (!optEl.classList) return;

      optEl.classList.toggle('selected', isSelected);

      let isCorrectStd = false;
      let isWrongSelected = false;
      if (mode === 'recite') {
        isCorrectStd = stdAns.includes(optKey);
      } else if ((mode === 'instant' || mode === 'mistakes_only' || mode === 'exam_review') && this.state.isEvaluated) {
        if (stdAns.includes(optKey)) {
          isCorrectStd = true;
        } else if (isSelected) {
          isWrongSelected = true;
        }
      }

      optEl.classList.toggle('is-correct-std', isCorrectStd);
      optEl.classList.toggle('is-wrong-selected', isWrongSelected);

      if (justEvaluated && (isCorrectStd || isWrongSelected)) {
        triggerOneShotClass(optEl, 'just-evaluated', 420);
      } else {
        optEl.classList.remove('just-evaluated');
      }

      if (!justEvaluated && clickedKey && optKey === clickedKey && isSelected) {
        triggerOneShotClass(optEl, 'is-just-selected', 260);
      }
    });

    const shouldShowMultiBar = q.type === '多项选择题'
      && (mode === 'instant' || mode === 'mistakes_only')
      && !this.state.isEvaluated;
    this._setMultiSubmitBarVisible(shouldShowMultiBar, false);

    this.renderExplanationPanel(q);
  },

  // ================== ANSWERING INTERACTIONS ==================
  onOptionClick(key) {
    const q = this.getCurrentQuestion();
    if (!q) return;
    const mode = this.state.practiceMode;

    if (mode === 'recite' || mode === 'exam_review') return;
    if ((mode === 'instant' || mode === 'mistakes_only') && this.state.isEvaluated) return;

    if (q.type === '单项选择题') {
      this.state.selectedOptions = [key];
      q.user_selected = [key];
      q.user_time = this.state.questionSeconds;

      if (mode === 'exam') {
        this.state.examDraftAnswers[q.id] = {
          selected: [...this.state.selectedOptions],
          time_spent: this.state.questionSeconds,
          is_flagged: this.state.isFlagged
        };
        this._syncOptionStates(q, false, key);
      } else if (mode === 'instant' || mode === 'mistakes_only') {
        this.submitAnswerNow(true);
      }
    } else {
      if (this.state.selectedOptions.includes(key)) {
        this.state.selectedOptions = this.state.selectedOptions.filter(k => k !== key);
      } else {
        this.state.selectedOptions.push(key);
        this.state.selectedOptions.sort();
      }
      q.user_selected = [...this.state.selectedOptions];
      q.user_time = this.state.questionSeconds;

      if (mode === 'exam') {
        this.state.examDraftAnswers[q.id] = {
          selected: [...this.state.selectedOptions],
          time_spent: this.state.questionSeconds,
          is_flagged: this.state.isFlagged
        };
      }
      this._syncOptionStates(q, false, key);
    }
  },

  submitCurrentMultiChoice() {
    const q = this.getCurrentQuestion();
    if (!q) return;

    if (this.state.selectedOptions.length === 0) {
      this.showToast('⚠️ 请先至少勾选一个选项后再提交！', 'warning', 2600);
      return;
    }
    this.submitAnswerNow(true);
  },

  submitAnswerNow(evalNow = true) {
    const q = this.getCurrentQuestion();
    if (!q) return;

    const res = DB.saveAnswer(
      q.id,
      this.state.selectedOptions,
      this.state.questionSeconds,
      this.state.isFlagged,
      evalNow
    );

    if (evalNow) {
      this.state.isEvaluated = true;
      q.is_correct = res.is_correct;
      if (this.state.questionTimerTimer) {
        clearInterval(this.state.questionTimerTimer);
        this.state.questionTimerTimer = null;
      }
      if (typeof this.updateMistakeBadges === 'function') {
        this.updateMistakeBadges();
      }
    }
    this._syncOptionStates(q, Boolean(evalNow), null);
    if (evalNow && typeof window !== 'undefined' && window.innerWidth <= 768 && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const panel = document.getElementById('explanationPanel');
        if (panel && panel.style.display !== 'none' && typeof panel.scrollIntoView === 'function') {
          panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
  },

  _scrollPracticeToTopIfNeeded() {
    if (typeof window !== 'undefined' && window.scrollY > 0 && typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
  },

  animateCard(direction = 'left') {
    const card = document.getElementById('questionCard');
    if (!card) return;
    if (card._slideRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(card._slideRafId);
      card._slideRafId = null;
    }
    if (typeof card._slideEndCleanup === 'function') {
      card._slideEndCleanup();
      card._slideEndCleanup = null;
    }
    const wasAnimating = Boolean(
      card.classList && (card.classList.contains('anim-slide-left') || card.classList.contains('anim-slide-right'))
    );
    card.classList.remove('anim-slide-left', 'anim-slide-right');
    if (isMotionReduced()) return;

    const animClass = direction === 'left' ? 'anim-slide-left' : 'anim-slide-right';
    const triggerSlide = () => {
      card._slideRafId = null;
      card.classList.add(animClass);
      if (typeof card.addEventListener === 'function') {
        const onEnd = (e) => {
          if (e && e.target !== card) return;
          card.classList.remove('anim-slide-left', 'anim-slide-right');
          card.removeEventListener('animationend', onEnd);
          card._slideEndCleanup = null;
        };
        card.addEventListener('animationend', onEnd);
        card._slideEndCleanup = () => card.removeEventListener('animationend', onEnd);
      }
    };

    if (!wasAnimating) {
      triggerSlide();
    } else if (typeof requestAnimationFrame === 'function') {
      card._slideRafId = requestAnimationFrame(triggerSlide);
    } else {
      triggerSlide();
    }
  },

  _persistCurrentQuestionElapsed() {
    const curQ = this.getCurrentQuestion();
    const mode = this.state.practiceMode;
    if (!curQ || this.state.isEvaluated || mode === 'recite' || mode === 'exam_review') return;
    curQ.user_time = this.state.questionSeconds;
    if (mode === 'exam' && this.state.examDraftAnswers && this.state.examDraftAnswers[curQ.id]) {
      this.state.examDraftAnswers[curQ.id].time_spent = this.state.questionSeconds;
    }
  },

  prevQuestion() {
    if (this.state.currentIndex > 0) {
      this._persistCurrentQuestionElapsed();
      this.state.manualPeek = false;
      this.state.currentIndex--;
      this._scrollPracticeToTopIfNeeded();
      this.renderQuestion();
      this.animateCard('right');
    }
  },

  nextQuestion() {
    if (!this.state.questions || this.state.questions.length === 0) return;
    const q = this.getCurrentQuestion();
    const mode = this.state.practiceMode;

    if (q && q.type === '多项选择题' && (mode === 'instant' || mode === 'mistakes_only') && !this.state.isEvaluated && this.state.selectedOptions.length > 0) {
      this.submitCurrentMultiChoice();
      return;
    }

    if (this.state.currentIndex < this.state.questions.length - 1) {
      this._persistCurrentQuestionElapsed();
      this.state.manualPeek = false;
      this.state.currentIndex++;
      this._scrollPracticeToTopIfNeeded();
      this.renderQuestion();
      this.animateCard('left');
    } else {
      if (mode === 'exam') {
        this.submitExam();
      } else if (mode === 'exam_review') {
        this.showToast('🔍 已浏览完本次模考全部复盘题目', 'info', 2600);
        this.navigateTo('hub');
      } else if (this.state.isSingleMistakeRetry) {
        this.state.isSingleMistakeRetry = false;
        this.showToast('✅ 已完成该错题重刷！', 'success', 2600);
        this.navigateTo('mistakes');
      } else if (mode === 'mistakes_only') {
        this.showToast('✅ 已完成本轮错题专训！', 'success', 2800);
        this.navigateTo('mistakes');
      } else {
        this.showToast('🎉 恭喜！你已完成本章节的所有题目！', 'success', 3200);
        this.navigateTo('hub');
      }
    }
  },

  jumpToQuestion(index) {
    if (index >= 0 && index < this.state.questions.length) {
      this._persistCurrentQuestionElapsed();
      this.state.manualPeek = false;
      const dir = index >= this.state.currentIndex ? 'left' : 'right';
      this.state.currentIndex = index;
      this._scrollPracticeToTopIfNeeded();
      this.renderQuestion();
      this.animateCard(dir);
      this.closeDrawer();
    }
  },

  toggleFlagCurrent() {
    const q = this.getCurrentQuestion();
    if (!q) return;

    this.state.isFlagged = !this.state.isFlagged;
    q.is_flagged = this.state.isFlagged;
    DB.toggleFlag(q.id);
    if (this.state.practiceMode === 'exam' && this.state.examDraftAnswers && this.state.examDraftAnswers[q.id]) {
      this.state.examDraftAnswers[q.id].is_flagged = this.state.isFlagged;
    }

    const flagBtn = document.getElementById('pFlagBtn');
    const flagIcon = document.getElementById('flagIcon');
    const mFlagBtn = document.getElementById('mFlagBtn');
    const mFlagIcon = document.getElementById('mFlagIcon');
    if (this.state.isFlagged) {
      if (flagBtn) flagBtn.classList.add('active');
      if (flagIcon) flagIcon.textContent = '★';
      if (mFlagBtn) mFlagBtn.classList.add('active');
      if (mFlagIcon) mFlagIcon.textContent = '★';
    } else {
      if (flagBtn) flagBtn.classList.remove('active');
      if (flagIcon) flagIcon.textContent = '☆';
      if (mFlagBtn) mFlagBtn.classList.remove('active');
      if (mFlagIcon) mFlagIcon.textContent = '☆';
    }

    const sideFlagIcon = document.getElementById('sideFlagIcon');
    if (sideFlagIcon) sideFlagIcon.textContent = this.state.isFlagged ? '★' : '☆';

    triggerOneShotClass(flagIcon, 'flag-icon-pop', 280);
    triggerOneShotClass(mFlagIcon, 'flag-icon-pop', 280);
    triggerOneShotClass(sideFlagIcon, 'flag-icon-pop', 280);

    this.updateDrawerIfOpen();
  },

  // ================== EXAM SUBMISSION ==================
  async submitExam() {
    const confirmed = await this.showConfirm({
      title: '模考交卷确认',
      message: '确定要提交本次模考交卷吗？系统将立即统一批改并生成成绩单。',
      confirmText: '立即交卷',
      cancelText: '继续检查',
      danger: false
    });
    if (!confirmed) return;
    this._persistCurrentQuestionElapsed();
    if (this.state.questionTimerTimer) {
      clearInterval(this.state.questionTimerTimer);
      this.state.questionTimerTimer = null;
    }

    const data = DB.submitExam(this.state.currentPart, this.state.currentChapter, this.state.examDraftAnswers);
    const resultByQid = new Map((data.results || []).map(r => [r.id, r]));
    const latestAnswers = (DB.getUserData && DB.getUserData().answers) ? DB.getUserData().answers : {};
    this.state.lastExamSnapshot = {
      part: this.state.currentPart,
      chapter: this.state.currentChapter,
      questions: this.state.questions.map(qItem => {
        const r = resultByQid.get(qItem.id);
        const draft = this.state.examDraftAnswers[qItem.id];
        const liveAns = latestAnswers[qItem.id];
        const rawQ = (DB.questionsMap && DB.questionsMap[qItem.id]) ? DB.questionsMap[qItem.id] : qItem;
        return {
          ...rawQ,
          ...qItem,
          answer: rawQ.answer || (r ? r.standard_ans : ''),
          source: rawQ.source || '',
          analysis: rawQ.analysis || '',
          tips: rawQ.tips || '',
          user_selected: draft ? [...draft.selected] : [],
          user_time: draft ? (draft.time_spent || 0) : (qItem.user_time || 0),
          is_correct: r ? Boolean(r.is_correct) : false,
          is_flagged: Boolean(draft ? draft.is_flagged : (liveAns ? liveAns.is_flagged : qItem.is_flagged)),
          exam_user_ans_text: r ? r.user_ans : '未作答'
        };
      })
    };
    this.state.examDraftAnswers = {};
    if (typeof this.updateMistakeBadges === 'function') {
      this.updateMistakeBadges();
    }

    const accEl = document.getElementById('examReportAccuracy');
    if (accEl) accEl.textContent = `${data.score_rate}%`;
    const scorePointsEl = document.getElementById('examScorePoints');
    if (scorePointsEl) scorePointsEl.textContent = `${data.earned_points} / ${data.total_points} 分`;
    const totEl = document.getElementById('examTotalQ');
    if (totEl) totEl.textContent = data.total;
    const corrEl = document.getElementById('examCorrectQ');
    if (corrEl) corrEl.textContent = data.correct_count;
    const wrgEl = document.getElementById('examWrongQ');
    if (wrgEl) wrgEl.textContent = data.wrong_count;
    const unEl = document.getElementById('examUnansweredQ');
    if (unEl) unEl.textContent = data.unanswered_count;

    const listContainer = document.getElementById('examReportList');
    if (listContainer) {
      listContainer.innerHTML = data.results.map(r => {
        const rowClass = r.is_correct ? 'row-correct' : 'row-wrong';
        const icon = r.is_correct ? '<span style="color:var(--accent-green)">✓</span>' : '<span style="color:var(--accent-coral)">✗</span>';
        const scoreTag = r.is_correct
          ? `<strong style="color:var(--accent-green);font-size:12px;margin-left:6px;">+${r.score_earned}分</strong>`
          : `<span style="color:var(--accent-coral);font-size:12px;margin-left:6px;">+0分</span>`;
        return `
          <div class="report-row ${rowClass}">
            <span>${icon} <strong>第 ${escapeHtml(r.num)} 题</strong> (${escapeHtml(r.type)} ${escapeHtml(r.max_score)}分) ${scoreTag}</span>
            <span>你的选择: <code>${escapeHtml(r.user_ans)}</code></span>
            <span>正确答案: <strong style="color:var(--accent-green)">${escapeHtml(r.standard_ans)}</strong></span>
          </div>
        `;
      }).join('');
    }

    this.closeDrawer();
    this.openModal('examReportModal');
    const ringEl = document.getElementById('examReportRingProgress');
    animateScoreRing(ringEl, accEl, data.score_rate);
  },

  closeExamReportModal(event) {
    if (this.closeModal('examReportModal', event)) {
      this.navigateTo('hub');
    }
  },

  reviewExamQuestions() {
    this.closeModal('examReportModal');
    const snap = this.state.lastExamSnapshot;
    if (snap && Array.isArray(snap.questions) && snap.questions.length > 0) {
      this.state.currentPart = snap.part;
      this.state.currentChapter = snap.chapter;
      this.state.currentType = '';
      this.state.practiceMode = 'exam_review';
      this.state.explanationVisible = true;
      this.state.manualPeek = false;
      this.state.isSingleMistakeRetry = false;
      this.state.questions = snap.questions.map(item => ({
        ...item,
        user_selected: [...(item.user_selected || [])]
      }));
      this.state.currentIndex = 0;
      const shortSub = this.getSubjectShortName(snap.part);
      this.updateBreadcrumb(`${shortSub} · ${snap.chapter} (复盘)`);
      this.navigateTo('practice', { skipRender: true });
      this.updateModePillsUI();
      this.renderQuestion();
      this.animateCard('left');
      return;
    }
    this.startPractice(this.state.currentPart, this.state.currentChapter, '', 'instant');
  },

  // ================== QUESTION PALETTE & DRAWER ==================
  generatePaletteGridHtml() {
    const mode = this.state.practiceMode;

    return this.state.questions.map((q, idx) => {
      let stateClass = '';
      if (idx === this.state.currentIndex) stateClass += ' current';
      if (q.is_flagged) stateClass += ' is-flagged';

      if (mode === 'exam') {
        if (q.user_selected && q.user_selected.length > 0) {
          stateClass += ' has-answered';
        }
      } else {
        if (q.is_correct === true) {
          stateClass += ' is-correct';
        } else if (q.is_correct === false) {
          stateClass += ' is-wrong';
        } else if (q.user_selected && q.user_selected.length > 0) {
          stateClass += ' has-answered';
        }
      }

      const safeNum = escapeHtml(q.num);
      return `
        <button type="button" class="grid-q-btn ${stateClass}" data-action="jump-question" data-index="${idx}" title="第 ${safeNum} 题">
          ${safeNum}
        </button>
      `;
    }).join('');
  },

  updateDrawerIfOpen() {
    const drawer = document.getElementById('questionDrawer');
    if (drawer && drawer.classList.contains('is-open')) {
      const drawerContainer = document.getElementById('drawerGridContainer');
      if (drawerContainer) {
        drawerContainer.innerHTML = this.generatePaletteGridHtml();
      }
    }
  },

  openDrawer() {
    const container = document.getElementById('drawerGridContainer');
    if (!container) return;

    container.innerHTML = this.generatePaletteGridHtml();
    this.openModal('questionDrawer');

    requestAnimationFrame(() => {
      const curBtn = container.querySelector('.grid-q-btn.current');
      if (curBtn && typeof curBtn.scrollIntoView === 'function') {
        curBtn.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
      }
    });
  },

  closeDrawer(event) {
    this.closeModal('questionDrawer', event);
  }
};
