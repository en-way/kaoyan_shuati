/**
 * 120Hz 纯 GPU 动效协调层 (js/ui/motion.js)
 * 职责：
 * - 单次微动效触发器 (triggerOneShotClass)
 * - 分段控件 GPU 滑动高亮胶囊 (syncSlidingPill)
 * - 长列表视口裁剪 FLIP 平滑补位 (runListFlip)
 * - 模考成绩单 SVG 环形进度与数字平滑滚动 (animateScoreRing)
 */

const SLIDING_PILL_ENTRIES = [];
let resizeListenerBound = false;
let resizeRafId = null;

/**
 * 判断当前是否处于零动效 / 减弱动态效果模式
 */
export function isMotionReduced() {
  const motionOff = typeof document !== 'undefined'
    && document.documentElement?.dataset?.motion === 'off';
  const reduced = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return Boolean(motionOff || reduced);
}

/**
 * 触发单次 CSS 关键帧微动效（rAF 触发 + animationend/兜底自动清理，零合成层残留）
 */
export function triggerOneShotClass(el, className, fallbackMs = 320) {
  if (!el || !el.classList || !className || isMotionReduced()) return;

  if (!el._oneShotState) {
    el._oneShotState = new Map();
  }
  const prev = el._oneShotState.get(className);
  if (prev) {
    if (prev.rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(prev.rafId);
    }
    if (prev.timer) clearTimeout(prev.timer);
    if (prev.cleanup) prev.cleanup();
  }

  el.classList.remove(className);

  const state = { rafId: null, timer: null, cleanup: null };
  el._oneShotState.set(className, state);

  const start = () => {
    state.rafId = null;
    if (!el.classList) return;
    el.classList.add(className);

    const finish = () => {
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      if (state.cleanup) {
        const fn = state.cleanup;
        state.cleanup = null;
        fn();
      }
      if (el.classList) el.classList.remove(className);
      if (el._oneShotState && el._oneShotState.get(className) === state) {
        el._oneShotState.delete(className);
      }
    };

    if (typeof el.addEventListener === 'function') {
      const onEnd = (e) => {
        if (e && e.target !== el) return;
        finish();
      };
      el.addEventListener('animationend', onEnd);
      state.cleanup = () => {
        if (typeof el.removeEventListener === 'function') {
          el.removeEventListener('animationend', onEnd);
        }
      };
    }

    if (typeof setTimeout === 'function') {
      state.timer = setTimeout(finish, fallbackMs);
    }
  };

  if (typeof requestAnimationFrame === 'function') {
    state.rafId = requestAnimationFrame(start);
  } else {
    start();
  }
}

function bindSlidingPillResizeOnce() {
  if (resizeListenerBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return;
  }
  resizeListenerBound = true;
  window.addEventListener('resize', () => {
    if (resizeRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(resizeRafId);
    }
    const refreshAll = () => {
      resizeRafId = null;
      for (let i = SLIDING_PILL_ENTRIES.length - 1; i >= 0; i--) {
        const entry = SLIDING_PILL_ENTRIES[i];
        if (!entry.container || entry.container.isConnected === false) {
          SLIDING_PILL_ENTRIES.splice(i, 1);
          continue;
        }
        syncSlidingPill(entry.container, entry.activeSelector, true);
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      resizeRafId = requestAnimationFrame(refreshAll);
    } else {
      refreshAll();
    }
  }, { passive: true });
}

function registerSlidingPill(container, activeSelector) {
  const existing = SLIDING_PILL_ENTRIES.find(item => item.container === container);
  if (existing) {
    existing.activeSelector = activeSelector;
  } else {
    SLIDING_PILL_ENTRIES.push({ container, activeSelector });
  }
  bindSlidingPillResizeOnce();
}

/**
 * 在分段控件容器内同步纯 GPU 滑动高亮胶囊 (.sliding-pill-indicator)
 * 使用 offsetLeft / offsetTop / offsetWidth / offsetHeight，不受父级弹窗 scale 缩放影响
 */
export function syncSlidingPill(container, activeSelector = '.active', instant = false) {
  if (!container || typeof document === 'undefined' || !container.classList) return;

  // 移动端 2 行科目网格禁用滑块，回退按钮自身高亮态
  const isMobileSubjectGrid = container.classList.contains('subject-tabs')
    && typeof window !== 'undefined'
    && window.innerWidth <= 768;

  let indicator = typeof container.querySelector === 'function'
    ? container.querySelector(':scope > .sliding-pill-indicator')
    : null;

  if (isMobileSubjectGrid) {
    container.classList.remove('has-sliding-pill');
    if (indicator) {
      indicator.style.opacity = '0';
      indicator._positioned = false;
    }
    registerSlidingPill(container, activeSelector);
    return;
  }

  registerSlidingPill(container, activeSelector);

  const activeEl = typeof container.querySelector === 'function'
    ? container.querySelector(activeSelector)
    : null;

  if (!activeEl) {
    if (indicator) {
      indicator.style.opacity = '0';
      indicator._positioned = false;
    }
    return;
  }

  const updateGeometry = () => {
    const w = activeEl.offsetWidth || 0;
    const h = activeEl.offsetHeight || 0;
    if (w <= 0 || h <= 0) {
      return;
    }

    if (!indicator && typeof document.createElement === 'function') {
      indicator = document.createElement('span');
      indicator.className = 'sliding-pill-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      if (typeof container.insertBefore === 'function') {
        container.insertBefore(indicator, container.firstChild);
      } else if (typeof container.appendChild === 'function') {
        container.appendChild(indicator);
      }
    }
    if (!indicator) return;

    const x = activeEl.offsetLeft || 0;
    const y = activeEl.offsetTop || 0;
    const skipAnim = Boolean(instant || !indicator._positioned || isMotionReduced());

    container.classList.add('has-sliding-pill');

    if (indicator._noTransRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(indicator._noTransRafId);
      indicator._noTransRafId = null;
    }

    if (skipAnim) {
      indicator.classList.add('no-transition');
    } else {
      indicator.classList.remove('no-transition');
    }

    indicator.style.width = `${w}px`;
    indicator.style.height = `${h}px`;
    indicator.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    indicator.style.opacity = '1';
    indicator._positioned = true;

    if (skipAnim && typeof requestAnimationFrame === 'function') {
      indicator._noTransRafId = requestAnimationFrame(() => {
        indicator._noTransRafId = null;
        if (indicator && indicator.classList) {
          indicator.classList.remove('no-transition');
        }
      });
    }
  };

  if (typeof requestAnimationFrame === 'function') {
    if (container._pillRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(container._pillRafId);
    }
    container._pillRafId = requestAnimationFrame(() => {
      container._pillRafId = null;
      updateGeometry();
    });
  } else {
    updateGeometry();
  }
}

/**
 * 轻量视口裁剪 FLIP 列表补位动画（仅测量视口附近的卡片，单帧 <0.5ms，双 rAF 零同步回流）
 */
export function runListFlip(container, itemSelector, mutateDomFn) {
  if (typeof mutateDomFn !== 'function') return;
  if (
    !container
    || typeof container.querySelectorAll !== 'function'
    || typeof window === 'undefined'
    || typeof requestAnimationFrame !== 'function'
    || isMotionReduced()
  ) {
    mutateDomFn();
    return;
  }

  const vh = window.innerHeight || 900;
  const firstRects = new Map();
  const candidates = Array.from(container.querySelectorAll(itemSelector));

  for (const el of candidates) {
    if (firstRects.size >= 36) break;
    if (typeof el.getBoundingClientRect !== 'function') continue;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.bottom >= -260 && rect.top <= vh + 260) {
      firstRects.set(el, { left: rect.left, top: rect.top });
    }
  }

  mutateDomFn();

  if (firstRects.size === 0) return;

  const moving = [];
  for (const [el, first] of firstRects.entries()) {
    if (el.isConnected === false || typeof el.getBoundingClientRect !== 'function') continue;
    const last = el.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      el.style.transition = 'none';
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      moving.push(el);
    }
  }

  if (moving.length === 0) return;

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      for (const el of moving) {
        if (el.isConnected === false) continue;
        el.style.transition = 'transform 220ms cubic-bezier(0.16, 1, 0.3, 1)';
        el.style.transform = 'translate3d(0, 0, 0)';

        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          el.style.transition = '';
          el.style.transform = '';
          if (typeof el.removeEventListener === 'function') {
            el.removeEventListener('transitionend', onEnd);
          }
          if (el._flipTimer) {
            clearTimeout(el._flipTimer);
            el._flipTimer = null;
          }
        };
        const onEnd = (e) => {
          if (e && e.target !== el) return;
          cleanup();
        };
        if (typeof el.addEventListener === 'function') {
          el.addEventListener('transitionend', onEnd);
        }
        if (typeof setTimeout === 'function') {
          el._flipTimer = setTimeout(cleanup, 260);
        }
      }
    });
  });
}

/**
 * 模考成绩单 SVG 环形进度扫动 + 得分率数字平滑滚动 (120Hz rAF)
 */
export function animateScoreRing(svgCircleEl, textEl, targetPct = 0) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(targetPct) || 0)));
  const radius = 42;
  const circumference = 2 * Math.PI * radius;

  if (svgCircleEl) {
    if (svgCircleEl._scoreRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(svgCircleEl._scoreRafId);
      svgCircleEl._scoreRafId = null;
    }
    svgCircleEl.style.strokeDasharray = `${circumference.toFixed(2)}`;
  }

  if (isMotionReduced() || typeof requestAnimationFrame !== 'function' || typeof performance === 'undefined') {
    if (svgCircleEl) {
      svgCircleEl.style.strokeDashoffset = `${(circumference * (1 - pct / 100)).toFixed(2)}`;
    }
    if (textEl) textEl.textContent = `${pct}%`;
    return;
  }

  if (svgCircleEl) {
    svgCircleEl.style.strokeDashoffset = `${circumference.toFixed(2)}`;
  }
  if (textEl) textEl.textContent = '0%';

  const duration = 560;
  const startTime = performance.now();

  const tick = (now) => {
    const elapsed = Math.max(0, now - startTime);
    const t = Math.min(1, elapsed / duration);
    // Ease-out expo curve matching --ease-spring feel
    const eased = t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
    const curPct = pct * eased;

    if (svgCircleEl) {
      svgCircleEl.style.strokeDashoffset = `${(circumference * (1 - curPct / 100)).toFixed(2)}`;
    }
    if (textEl) {
      textEl.textContent = `${Math.round(curPct)}%`;
    }

    if (t < 1) {
      const id = requestAnimationFrame(tick);
      if (svgCircleEl) svgCircleEl._scoreRafId = id;
    } else if (svgCircleEl) {
      svgCircleEl._scoreRafId = null;
    }
  };

  const firstId = requestAnimationFrame(tick);
  if (svgCircleEl) svgCircleEl._scoreRafId = firstId;
}
