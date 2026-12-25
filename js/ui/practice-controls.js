/**
 * 刷题控制层 (js/ui/practice-controls.js)
 * 负责单题/总计计时器、移动端 120Hz 跟手物理拖拽切题与桌面端全局盲打快捷键。
 */
import { isMotionReduced } from './motion.js';

export const practiceControlMethods = {
  // ================== TIMERS ==================
  startSessionTimer() {
    if (this.state.sessionTimerTimer) {
      clearInterval(this.state.sessionTimerTimer);
      this.state.sessionTimerTimer = null;
    }
    this.state.sessionTimerTimer = setInterval(() => {
      this.state.sessionSeconds++;
      const h = Math.floor(this.state.sessionSeconds / 3600);
      const m = Math.floor((this.state.sessionSeconds % 3600) / 60);
      const s = this.state.sessionSeconds % 60;
      const formatted = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      const el = document.getElementById('sessionTimer');
      if (el) el.textContent = formatted;
      const mEl = document.getElementById('mSheetSessionTimer');
      if (mEl) mEl.textContent = formatted;
      const sideExamTimer = document.getElementById('sideExamTimer');
      if (sideExamTimer) sideExamTimer.textContent = formatted;
    }, 1000);
  },

  resetQuestionTimer() {
    if (this.state.questionTimerTimer) {
      clearInterval(this.state.questionTimerTimer);
      this.state.questionTimerTimer = null;
    }
    const currentQ = this.getCurrentQuestion();
    this.state.questionSeconds = currentQ ? (currentQ.user_time || 0) : 0;
    this.updateQuestionTimerDisplay();

    const isEvaluated = currentQ && (currentQ.is_correct !== null && currentQ.is_correct !== undefined);
    if (!currentQ || isEvaluated || this.state.practiceMode === 'recite' || this.state.practiceMode === 'exam_review') {
      return;
    }

    this.state.questionTimerTimer = setInterval(() => {
      this.state.questionSeconds++;
      this.updateQuestionTimerDisplay();
    }, 1000);
  },

  updateQuestionTimerDisplay() {
    const m = Math.floor(this.state.questionSeconds / 60);
    const s = this.state.questionSeconds % 60;
    const formatted = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    const el = document.getElementById('questionTimer');
    if (el) el.textContent = formatted;
    const mEl = document.getElementById('mSheetQuestionTimer');
    if (mEl) mEl.textContent = formatted;
  },

  // ================== TOUCH GESTURES (MOBILE 120Hz PHYSICS SWIPE) ==================
  bindTouchGestures() {
    const card = document.getElementById('questionCard');
    if (!card || card._touchGesturesBound) return;
    card._touchGesturesBound = true;

    let touchStartX = 0;
    let touchStartY = 0;
    let touchStartTime = 0;
    let isSingleTouch = false;
    let axisLock = null; // null | 'x' | 'y'
    let latestVisualDx = 0;
    let latestVisualOpacity = 1;
    let dragRafId = null;
    let snapTimer = null;

    const clearInlineDragStyles = () => {
      if (snapTimer) {
        clearTimeout(snapTimer);
        snapTimer = null;
      }
      if (dragRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragRafId);
        dragRafId = null;
      }
      card.classList.remove('is-dragging', 'is-snapping-back');
      card.style.transform = '';
      card.style.opacity = '';
    };

    const snapBack = () => {
      if (dragRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragRafId);
        dragRafId = null;
      }
      card.classList.remove('is-dragging');
      if (!card.style.transform || isMotionReduced()) {
        clearInlineDragStyles();
        return;
      }
      card.classList.add('is-snapping-back');
      card.style.transform = 'translate3d(0, 0, 0)';
      card.style.opacity = '1';

      const finishSnap = () => {
        card.removeEventListener('transitionend', onEnd);
        clearInlineDragStyles();
      };
      const onEnd = (ev) => {
        if (ev && ev.target !== card) return;
        finishSnap();
      };
      card.addEventListener('transitionend', onEnd);
      snapTimer = setTimeout(finishSnap, 230);
    };

    card.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches.length === 1) {
        clearInlineDragStyles();
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchStartTime = Date.now();
        axisLock = null;
        latestVisualDx = 0;
        latestVisualOpacity = 1;
        isSingleTouch = true;
      } else {
        isSingleTouch = false;
        axisLock = null;
      }
    }, { passive: true });

    card.addEventListener('touchmove', (e) => {
      if (!isSingleTouch || !e.touches || e.touches.length !== 1) return;
      if (!this.state.questions || this.state.questions.length === 0) return;

      const dx = e.touches[0].clientX - touchStartX;
      const dy = e.touches[0].clientY - touchStartY;

      if (axisLock === null) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        axisLock = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'x' : 'y';
      }
      if (axisLock !== 'x') return;

      const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null;
      if (sel && sel.toString && sel.toString().trim().length > 0) {
        isSingleTouch = false;
        axisLock = null;
        snapBack();
        return;
      }

      if (e.cancelable && typeof e.preventDefault === 'function') {
        e.preventDefault();
      }

      if (isMotionReduced()) return;

      const canPrev = this.state.currentIndex > 0;
      const canNext = this.state.currentIndex < this.state.questions.length - 1;
      const atBoundary = (dx > 0 && !canPrev) || (dx < 0 && !canNext);
      latestVisualDx = atBoundary
        ? Math.max(-52, Math.min(52, dx * 0.28))
        : Math.max(-160, Math.min(160, dx * 0.85));
      latestVisualOpacity = Math.max(0.86, 1 - Math.abs(latestVisualDx) / 960);

      if (!dragRafId && typeof requestAnimationFrame === 'function') {
        dragRafId = requestAnimationFrame(() => {
          dragRafId = null;
          if (!isSingleTouch || axisLock !== 'x') return;
          card.classList.add('is-dragging');
          card.style.transform = `translate3d(${latestVisualDx.toFixed(1)}px, 0, 0)`;
          card.style.opacity = latestVisualOpacity.toFixed(3);
        });
      }
    }, { passive: false });

    card.addEventListener('touchcancel', () => {
      isSingleTouch = false;
      axisLock = null;
      snapBack();
    }, { passive: true });

    card.addEventListener('touchend', (e) => {
      if (!isSingleTouch) return;
      const lockedAxis = axisLock;
      isSingleTouch = false;
      axisLock = null;

      if (!this.state.questions || this.state.questions.length === 0) {
        clearInlineDragStyles();
        return;
      }
      const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null;
      if (sel && sel.toString && sel.toString().trim().length > 0) {
        snapBack();
        return;
      }

      if (e.changedTouches && e.changedTouches.length === 1) {
        const touchEndX = e.changedTouches[0].clientX;
        const touchEndY = e.changedTouches[0].clientY;
        const diffX = touchEndX - touchStartX;
        const diffY = touchEndY - touchStartY;
        const elapsed = Math.max(1, Date.now() - touchStartTime);
        const velocity = Math.abs(diffX) / elapsed;

        const isHorizontalIntent = lockedAxis === 'x'
          || (lockedAxis === null && Math.abs(diffX) > 50 && Math.abs(diffX) > Math.abs(diffY) * 1.5);
        const meetsThreshold = Math.abs(diffX) > 64 || (velocity > 0.45 && Math.abs(diffX) > 28);

        if (isHorizontalIntent && meetsThreshold) {
          const canPrev = this.state.currentIndex > 0;
          const canNext = this.state.currentIndex < this.state.questions.length - 1;
          if (diffX < 0 && (canNext || Math.abs(diffX) > 88)) {
            clearInlineDragStyles();
            this.nextQuestion();
            return;
          }
          if (diffX > 0 && canPrev) {
            clearInlineDragStyles();
            this.prevQuestion();
            return;
          }
        }
      }

      snapBack();
    }, { passive: true });
  },

  // ================== GLOBAL KEYBOARD SHORTCUTS ==================
  bindGlobalKeys() {
    if (this._globalKeysBound) return;
    this._globalKeysBound = true;
    const isActuallyOpen = (el) => el && el.classList.contains('is-open') && !el.classList.contains('is-closing');
    window.addEventListener('keydown', (e) => {
      if (!e.key || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      const tag = (e.target && e.target.tagName ? e.target.tagName : '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (e.key === 'Escape') {
          if (this.auth && typeof this.auth.closeUserMenu === 'function') this.auth.closeUserMenu();
          this.closeAllModals();
        } else if (e.key === 'Tab') {
          const activeDialog = Array.from(document.querySelectorAll('.modal-backdrop, .drawer-backdrop')).find(isActuallyOpen);
          if (activeDialog && typeof this._trapFocusInActiveDialog === 'function') {
            this._trapFocusInActiveDialog(e, activeDialog);
          }
        }
        return;
      }

      if (e.key === 'Escape') {
        if (this.auth && typeof this.auth.closeUserMenu === 'function') this.auth.closeUserMenu();
        const examReport = document.getElementById('examReportModal');
        if (examReport && isActuallyOpen(examReport)) {
          this.closeExamReportModal();
        } else {
          this.closeAllModals();
        }
        return;
      }

      const activeModal = Array.from(document.querySelectorAll('.modal-backdrop')).find(isActuallyOpen);
      if (activeModal) {
        if (e.key === 'Tab' && typeof this._trapFocusInActiveDialog === 'function') {
          this._trapFocusInActiveDialog(e, activeModal);
        }
        return;
      }

      const key = e.key.toUpperCase();
      const activeDrawer = Array.from(document.querySelectorAll('.drawer-backdrop')).find(isActuallyOpen);
      if (activeDrawer) {
        if (key === 'M') {
          e.preventDefault();
          this.closeDrawer();
        } else if (e.key === 'Tab' && typeof this._trapFocusInActiveDialog === 'function') {
          this._trapFocusInActiveDialog(e, activeDrawer);
        }
        return;
      }

      if (this.state.currentView === 'practice') {
        if (['A', 'B', 'C', 'D'].includes(key)) {
          e.preventDefault();
          this.onOptionClick(key);
          return;
        }
        if (['1', '2', '3', '4'].includes(key)) {
          e.preventDefault();
          const map = { '1': 'A', '2': 'B', '3': 'C', '4': 'D' };
          this.onOptionClick(map[key]);
          return;
        }

        if (key === 'E') {
          e.preventDefault();
          this.toggleExplanationFold();
          return;
        }

        if (key === 'F') {
          e.preventDefault();
          this.toggleFlagCurrent();
          return;
        }

        if (key === 'M') {
          e.preventDefault();
          this.openDrawer();
          return;
        }

        if (e.key === 'ArrowLeft' || key === 'J') {
          e.preventDefault();
          this.prevQuestion();
          return;
        }
        if (e.key === 'ArrowRight' || key === 'K') {
          e.preventDefault();
          this.nextQuestion();
          return;
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
          if (activeEl && activeEl.classList && activeEl.classList.contains('option-item')) {
            const opts = Array.from(document.querySelectorAll('#qOptions .option-item'));
            const curIdx = opts.indexOf(activeEl);
            if (curIdx >= 0 && opts.length > 0) {
              e.preventDefault();
              const nextIdx = e.key === 'ArrowDown'
                ? (curIdx + 1) % opts.length
                : (curIdx - 1 + opts.length) % opts.length;
              opts[nextIdx].focus();
              return;
            }
          }
        }
        if (e.key === 'Enter' || e.key === ' ') {
          const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
          if (activeEl && activeEl.getAttribute && activeEl.getAttribute('data-action') === 'select-option') {
            const optKey = activeEl.getAttribute('data-key');
            if (optKey) {
              e.preventDefault();
              this.onOptionClick(optKey);
              return;
            }
          }
          const activeTag = activeEl && activeEl.tagName ? activeEl.tagName.toLowerCase() : '';
          const isInteractiveFocus = activeTag === 'button' || activeTag === 'a' || activeTag === 'summary'
            || (activeEl && typeof activeEl.getAttribute === 'function' && activeEl.getAttribute('role') === 'button');
          if (isInteractiveFocus) {
            return;
          }
          e.preventDefault();
          this.nextQuestion();
          return;
        }
      }
    });
  }
};
