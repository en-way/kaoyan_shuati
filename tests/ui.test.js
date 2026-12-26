import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DB } from '../js/state/store.js';
import { viewMethods } from '../js/ui/views.js';
import { modalMethods } from '../js/ui/modals.js';
import { escapeHtml } from '../js/ui/sanitize.js';
import { ICON_NAMES, icon, stripLeadingEmoji } from '../js/ui/icons.js';
import { createAuthController } from '../js/core/sync.js';

const UI_DIR = path.resolve('js/ui');

test('UI 模块静态契约与防回归校验', async (t) => {
  const uiFiles = fs.readdirSync(UI_DIR).filter(f => f.endsWith('.js'));

  await t.test('js/ui/*.js 中所有 DB.<method>() 调用必须真实存在于 DB 对象上', () => {
    const missing = [];
    for (const file of uiFiles) {
      const content = fs.readFileSync(path.join(UI_DIR, file), 'utf8');
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        for (const match of line.matchAll(/\bDB\.([a-zA-Z0-9_]+)\s*\(/g)) {
          const method = match[1];
          if (typeof DB[method] !== 'function') {
            missing.push(`${file}:${idx + 1} -> DB.${method}()`);
          }
        }
      });
    }
    assert.deepEqual(missing, [], `发现未定义的 DB 方法调用:\n${missing.join('\n')}`);
  });

  await t.test('js/ui/*.js 中所有 this.<method>() 调用必须已正确挂载到 App', () => {
    const appMethods = new Set([
      ...Object.keys(viewMethods),
      ...Object.keys(modalMethods),
      'init'
    ]);
    const missing = [];
    for (const file of uiFiles) {
      const content = fs.readFileSync(path.join(UI_DIR, file), 'utf8');
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        for (const match of line.matchAll(/\bthis\.([a-zA-Z0-9_]+)\s*\(/g)) {
          const method = match[1];
          if (!appMethods.has(method)) {
            missing.push(`${file}:${idx + 1} -> this.${method}()`);
          }
        }
      });
    }
    assert.deepEqual(missing, [], `发现未挂载到 App 的 this 方法调用:\n${missing.join('\n')}`);
  });

  await t.test('js/ui/*.js 中所有 this.auth.<method>() 调用必须真实存在于 auth 控制器上', () => {
    const dummyAuth = createAuthController(() => ({}));
    const authMethods = new Set(Object.keys(dummyAuth).filter(k => typeof dummyAuth[k] === 'function'));
    const missing = [];
    for (const file of uiFiles) {
      const content = fs.readFileSync(path.join(UI_DIR, file), 'utf8');
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        for (const match of line.matchAll(/\bthis\.auth\.([a-zA-Z0-9_]+)\s*\(/g)) {
          const method = match[1];
          if (!authMethods.has(method)) {
            missing.push(`${file}:${idx + 1} -> this.auth.${method}()`);
          }
        }
      });
    }
    assert.deepEqual(missing, [], `发现未挂载到 App.auth 的方法调用:\n${missing.join('\n')}`);
  });

  await t.test('css/modals.css 中 .modal-backdrop 与 .drawer-backdrop 默认隐藏且仅 .is-open 时显示', () => {
    const modalsCss = fs.readFileSync(path.resolve('css/modals.css'), 'utf8');
    assert.match(modalsCss, /\.modal-backdrop,\s*\.drawer-backdrop\s*\{\s*display:\s*none;\s*\}/);
    assert.match(modalsCss, /\.modal-backdrop\.is-open,\s*\.drawer-backdrop\.is-open\s*\{[^}]*display:\s*flex;/);
  });

  await t.test('escapeHtml 应完整转义危险 HTML 与属性字符', () => {
    const dirty = `<img src="x" onerror='alert(1)'>&`;
    assert.equal(
      escapeHtml(dirty),
      '&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt;&amp;'
    );
    assert.equal(escapeHtml(null), '');
    assert.equal(escapeHtml(undefined), '');
  });

  await t.test('_headers 应配置严格 CSP (Inline-Script SHA-256 精确匹配)、安全响应头与不缓存策略', () => {
    const headersFile = fs.readFileSync(path.resolve('_headers'), 'utf8');
    assert.match(headersFile, /X-Content-Type-Options:\s*nosniff/);
    assert.match(headersFile, /X-Frame-Options:\s*DENY/);
    assert.match(headersFile, /Referrer-Policy:\s*strict-origin-when-cross-origin/);
    assert.match(headersFile, /\/sw\.js[\s\S]*Cache-Control:\s*no-cache,\s*no-store,\s*must-revalidate/);
    assert.match(headersFile, /Content-Security-Policy:/);
    assert.equal(/'unsafe-inline'[^;]*script-src|script-src[^;]*'unsafe-inline'/i.test(headersFile), false, 'CSP script-src 不应使用 unsafe-inline');

    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    const inlineScripts = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/g)]
      .filter((m) => !/\ssrc=/i.test(m[0]))
      .map((m) => m[1]);
    assert.equal(inlineScripts.length, 2, 'index.html 应仅包含 2 段必要头部内联脚本');
    for (const scriptBody of inlineScripts) {
      assert.equal(/[\r\n]/.test(scriptBody), false, '内联脚本保持单行以避免 CRLF/LF 哈希漂移');
      const digest = 'sha256-' + crypto.createHash('sha256').update(scriptBody, 'utf8').digest('base64');
      assert.ok(headersFile.includes(`'${digest}'`), `_headers CSP 缺失内联脚本哈希 ${digest}`);
    }
  });

  await t.test('重构后应消除硬编码霓虹青、内联事件及原生阻塞 alert/confirm 弹窗', () => {
    const cssFiles = fs.readdirSync(path.resolve('css')).filter(f => f.endsWith('.css'));
    for (const f of cssFiles) {
      const css = fs.readFileSync(path.resolve('css', f), 'utf8');
      assert.equal(/0,\s*240,\s*255|#00f0ff/i.test(css), false, `${f} 不应存在硬编码霓虹青`);
    }

    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.equal(/\bon(click|submit|change)=/i.test(html), false, 'index.html 不应存在内联 onclick/onsubmit/onchange');
    assert.equal(/href\s*=\s*["']javascript:/i.test(html), false, 'index.html 不应使用违反严格 CSP 的 href="javascript:..."');

    const jsDirs = ['js', 'js/core', 'js/state', 'js/ui'];
    for (const dir of jsDirs) {
      for (const f of fs.readdirSync(path.resolve(dir)).filter(x => x.endsWith('.js'))) {
        const content = fs.readFileSync(path.resolve(dir, f), 'utf8');
        const stripped = content.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
        assert.equal(/\bwindow\.(alert|confirm|prompt)\s*\(|\b(?<!\.)(alert|confirm|prompt)\s*\(/.test(stripped), false, `${dir}/${f} 不应调用原生阻塞弹窗`);
      }
    }
  });

  await t.test('sw.js 的 CORE_SHELL_ASSETS 清单中的所有本地文件必须在磁盘存在', () => {
    const swContent = fs.readFileSync(path.resolve('sw.js'), 'utf8');
    const match = swContent.match(/const\s+CORE_SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(match, 'sw.js 应定义 CORE_SHELL_ASSETS');
    const entries = [...match[1].matchAll(/['"`]([^'"`]+)['"`]/g)].map((m) => m[1]);
    assert.ok(entries.length >= 20, 'CORE_SHELL_ASSETS 清单应完整');
    assert.equal(entries.includes('/'), true, 'sw.js 预缓存清单应包含根路径 /');
    assert.equal(
      entries.some((entry) => /(^|\/)index\.html(\?|$)/.test(entry)),
      false,
      'sw.js 不应预缓存 ./index.html，防止触发 Cloudflare 308 重定向响应拦截'
    );
    const cleanedPaths = [];
    for (const raw of entries) {
      const clean = raw.replace(/\?.*$/, '').replace(/^\.?\/+/, '');
      if (!clean) continue;
      cleanedPaths.push(clean);
      assert.equal(fs.existsSync(path.resolve(clean)), true, `sw.js 预缓存资源缺失: ${raw}`);
    }
    for (const splitMod of [
      'js/core/auth-ui.js',
      'js/core/admin-ui.js',
      'js/core/cloud-sync.js',
      'js/ui/practice-controls.js',
      'js/ui/motion.js',
      'js/ui/icons.js'
    ]) {
      assert.ok(cleanedPaths.includes(splitMod), `sw.js 预缓存应包含拆分模块 ${splitMod}`);
    }
  });

  await t.test('manifest.json 应为合法 JSON 且采用根路径 id / start_url / scope 与一致背景色', () => {
    const raw = fs.readFileSync(path.resolve('manifest.json'), 'utf8');
    const manifest = JSON.parse(raw);
    assert.equal(manifest.id, '/');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    assert.equal(manifest.background_color, '#F8FAFD');
    assert.equal(manifest.theme_color, '#F8FAFD');
    assert.equal(manifest.orientation, 'any');
  });

  await t.test('index.html 与 css/tokens.css 应具备浅色护眼首屏防闪屏及 iOS 状态栏联动机制', () => {
    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    const scriptMatch = html.match(/<meta\s+name="theme-color"[^>]*>[\s\S]*?<script>([\s\S]*?)<\/script>[\s\S]*?<link\s+rel="stylesheet"\s+href="css\/tokens\.css/);
    assert.ok(scriptMatch, 'index.html 应在 <meta name="theme-color"> 之后、tokens.css 之前内联同步主题脚本');
    const inlineCode = scriptMatch[1];
    assert.match(inlineCode, /try\s*\{[\s\S]*\}\s*catch\s*\(/);
    assert.match(inlineCode, /kaoyan_theme_2027/);
    assert.match(inlineCode, /prefers-color-scheme:\s*dark/);
    assert.match(inlineCode, /data-theme/);
    assert.match(inlineCode, /#F8FAFD/i);
    assert.match(inlineCode, /#131314/i);
    assert.match(inlineCode, /dataset\.motion/);
    assert.match(inlineCode, /apple-mobile-web-app-status-bar-style/);

    const tokensCss = fs.readFileSync(path.resolve('css/tokens.css'), 'utf8');
    assert.match(tokensCss, /html\[data-theme="light"\][\s\S]*?#F8FAFD/i);
    assert.match(tokensCss, /html\[data-theme="dark"\][\s\S]*?#131314/i);
    assert.match(tokensCss, /--md-primary:\s*#0B57D0/i);
    assert.match(tokensCss, /--md-primary:\s*#A8C7FA/i);
    assert.match(tokensCss, /--md-outline:\s*#747775/i);
    assert.match(tokensCss, /--md-outline:\s*#8E918F/i);
    assert.match(tokensCss, /html\[data-motion="lite"\]/);
    assert.match(tokensCss, /html\[data-motion="off"\]/);
    assert.match(tokensCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    for (const kf of [
      'staggerIn', 'q-slide-next', 'q-slide-prev', 'tab-fade-in', 'nudge-correct',
      'shake', 'modal-in', 'modal-out', 'slide-up-sheet', 'slide-down-sheet',
      'row-exiting', 'themeReveal', 'viewFadeSlideIn',
      'panelFadeIn', 'popoverIn', 'popoverOut', 'panelFadeOut', 'optionPop',
      'starPop', 'badgeBump', 'contentRefresh'
    ]) {
      assert.match(tokensCss, new RegExp(`@keyframes\\s+${kf}`), `css/tokens.css 缺失关键帧 ${kf}`);
    }
    assert.match(tokensCss, /\.anim-slide-left[\s\S]*backwards/);
    assert.equal(/@keyframes\s+nudge-correct\s*\{[\s\S]*?box-shadow[\s\S]*?\}/.test(tokensCss.slice(tokensCss.indexOf('@keyframes nudge-correct'), tokensCss.indexOf('@keyframes shake'))), false, 'nudge-correct 不应动画 box-shadow');
    assert.match(tokensCss, /animation:\s*themeReveal\s+320ms/);
    assert.match(tokensCss, /prefers-reduced-motion:\s*reduce[\s\S]*::view-transition-new\(root\)/);
  });

  await t.test('CI 工作流、云同步安全、移动端防遮挡/退场动画、Standalone PWA 与状态机防回归校验', () => {
    const ci = fs.readFileSync(path.resolve('.github/workflows/ci.yml'), 'utf8');
    assert.match(ci, /permissions:\s*\n\s*contents:\s*read/);
    assert.match(ci, /run:\s*npm test/);
    assert.match(ci, /node scripts\/build\.mjs/);

    const cloudSync = fs.readFileSync(path.resolve('js/core/cloud-sync.js'), 'utf8');
    assert.match(cloudSync, /isSilent && !forceFull && !isBankDirty && bankLastSync/);
    assert.match(cloudSync, /if\s*\(shouldPurge\)\s*\{\s*this\.purgeAllUserData\(/);

    const swContent = fs.readFileSync(path.resolve('sw.js'), 'utf8');
    assert.match(swContent, /isPageNavigation\s*=\s*request\.mode\s*===\s*'navigate'/);
    assert.match(swContent, /!\\?\/\\.\[\^\/\]\+\$\/\.test\(url\.pathname\)|!\/\\\.\[\^\/\]\+\$\/\.test\(url\.pathname\)/);
    assert.match(swContent, /BANK_CACHE_NAME\s*=\s*'ky-quiz-banks-v1'/);
    assert.match(swContent, /pruneStaleBankCache\s*\(/);

    const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
    assert.equal(/user-scalable=no|maximum-scale=1/i.test(html), false, '禁止限制用户缩放 viewport');
    assert.equal(html.includes('questionMoreModal'), false, '已移除死代码弹窗 #questionMoreModal');
    assert.match(html, /id="authModal"[^>]*role="dialog"[^>]*aria-modal="true"/);
    assert.match(html, /<button[^>]*class="brand"/);
    assert.match(html, /<button[^>]*id="userBadgeBtn"[^>]*aria-expanded="false"/);
    assert.match(html, /label\s+for="loginUsername"/);
    assert.match(html, /id="mobileAppTipBox"/);

    const baseCss = fs.readFileSync(path.resolve('css/base.css'), 'utf8');
    assert.match(baseCss, /html\s*\{[\s\S]*overflow-x:\s*clip/);
    assert.match(baseCss, /overscroll-behavior-y:\s*contain/);
    assert.equal(/body::before/i.test(baseCss), false, 'M3 重构后不应保留 body::before 渐变网格');
    assert.equal(/\.btn-sheen::after/i.test(baseCss), false, 'M3 重构后不应保留 .btn-sheen::after 扫光');
    assert.equal(/\.progress-shimmer::after/i.test(baseCss), false, 'M3 重构后不应保留 .progress-shimmer::after 无限流光');
    assert.match(baseCss, /\.card-vivid-hover/);
    assert.match(baseCss, /\.btn-sheen/);
    assert.match(baseCss, /\.progress-shimmer/);
    assert.match(baseCss, /\.stagger-item\s*\{[\s\S]*260ms[\s\S]*backwards/);
    assert.match(baseCss, /@media\s*\(hover:\s*none\)/);
    assert.match(baseCss, /:focus-visible/);
    assert.match(baseCss, /\.badge-count\s*\{[\s\S]*?var\(--btn-solid-coral-bg\)/);
    assert.match(baseCss, /\.app-toast-container\s*\{[\s\S]*top:\s*calc\(70px\s*\+\s*env\(safe-area-inset-top/);
    assert.match(baseCss, /\.view-section\.active\s*\{[\s\S]*viewFadeSlideIn[\s\S]*backwards/);
    assert.match(baseCss, /\.sliding-pill-indicator/);
    assert.match(baseCss, /\.user-dropdown-menu\.is-closing/);

    // Material Symbols SVG Sprite 双向完整契约 & 零界面 emoji 校验
    for (const iconName of ICON_NAMES) {
      assert.ok(html.includes(`id="i-${iconName}"`), `index.html SVG sprite 缺失 <symbol id="i-${iconName}">`);
    }
    const htmlUseMatches = [...html.matchAll(/<use\s+href="#i-([a-z0-9_]+)"/g)];
    assert.ok(htmlUseMatches.length > 0, 'index.html 应包含 Material Symbols <use> 引用');
    for (const m of htmlUseMatches) {
      assert.ok(ICON_NAMES.includes(m[1]), `index.html 引用了未注册的图标 #i-${m[1]}`);
    }
    const emojiRe = /\p{Extended_Pictographic}/u;
    assert.equal(emojiRe.test(html), false, 'index.html 重构后不应残留图标 emoji');
    const adminUiSrc = fs.readFileSync(path.resolve('js/core/admin-ui.js'), 'utf8');
    assert.equal(emojiRe.test(adminUiSrc.replace(/showToast\([^)]*\)/g, '')), false, 'admin-ui.js DOM 渲染区不应残留原始 emoji');
    assert.match(html, /data-theme-opt="light"/);
    assert.match(html, /data-theme-opt="dark"/);
    assert.match(html, /data-theme-opt="system"/);

    for (const cssFile of fs.readdirSync(path.resolve('css')).filter(f => f.endsWith('.css'))) {
      const cssBody = fs.readFileSync(path.resolve('css', cssFile), 'utf8');
      assert.equal(/transition:\s*all\b/i.test(cssBody), false, `${cssFile} 严禁使用 transition: all`);
      assert.equal(/backdrop-filter\s*:/i.test(cssBody), false, `${cssFile} 严禁保留高开销 backdrop-filter`);
      assert.equal(/transition:[^;]*\bwidth\b/i.test(cssBody.replace(/\.sliding-pill-indicator\s*\{[^}]*\}/g, '')), false, `${cssFile} 进度条等非滑块元素严禁过渡 width`);
    }

    const hubCss = fs.readFileSync(path.resolve('css/hub.css'), 'utf8');
    assert.match(hubCss, /\.chapter-card\s*\{[\s\S]*contain:\s*layout\s+style\s+paint/);
    assert.match(hubCss, /\.progress-bar-fill\s*\{[\s\S]*translate3d\(calc\(\(var\(--progress/);

    assert.match(html, /id="examReportRingProgress"/);
    assert.match(html, /hardwareConcurrency<=2\|\|navigator\.deviceMemory<=2/);

    const respCss = fs.readFileSync(path.resolve('css/responsive.css'), 'utf8');
    assert.match(respCss, /@media\s*\(min-width:\s*769px\)\s*and\s*\(max-width:\s*1199px\)[\s\S]*?\.breadcrumb[\s\S]*?\.header-center/, '769px-1199px 应隐藏 .breadcrumb 和 .header-center 防止顶栏截断');
    assert.match(respCss, /@media\s*\(min-width:\s*1200px\)\s*and\s*\(max-width:\s*1280px\)[\s\S]*?#themeToggleText/, '1200px-1280px 应与 769px-1199px 无重叠并隐藏 #themeToggleText');
    assert.equal(/\.chapters-grid\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(respCss), false, '不应保留被覆盖的 2 列死规则');
    assert.match(respCss, /\.side-result-banner\.is-unanswered/, '桌面侧栏未作答横幅应使用中性样式');
    assert.match(respCss, /\.subject-tabs\s*\{[^}]*grid-auto-flow:\s*row/, '移动端 .subject-tabs 必须重置为 grid-auto-flow: row');
    assert.match(respCss, /grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(84px,\s*1fr\)\)/);
    assert.equal(/\.subject-tab:nth-child\([45]\)/.test(respCss), false, '禁止回退到受隐藏滑块干扰的 :nth-child(4/5)');
    assert.match(respCss, /@media\s*\(max-height:\s*500px\)\s*and\s*\(orientation:\s*landscape\)[\s\S]*?padding-top:\s*env\(safe-area-inset-top/);
    assert.match(html, /<meta\s+name="theme-color"\s+media="\(prefers-color-scheme:\s*light\)"/);
    assert.match(html, /<link\s+rel="canonical"\s+href="https:\/\/kaoyan-shuati\.0000075\.xyz\/"/);
    assert.match(html, /<meta\s+property="og:url"\s+content="https:\/\/kaoyan-shuati\.0000075\.xyz\/"/);
    assert.match(html, /<meta\s+property="og:image"\s+content="https:\/\/kaoyan-shuati\.0000075\.xyz\/icons\/icon-512\.png"/);
    assert.equal(html.includes('enway.dpdns.org'), false, 'index.html 不应再残留已下线域名 enway.dpdns.org');
    const pvCheck = fs.readFileSync(path.resolve('js/ui/practice-view.js'), 'utf8');
    assert.match(pvCheck, /this\.state\.isEvaluated\s*\|\|\s*mode === 'exam_review'/, 'exam_review 未作答也应高亮标准答案');
    const erCheck = fs.readFileSync(path.resolve('js/ui/explanation-renderer.js'), 'utf8');
    assert.match(erCheck, /未作答 · 标准答案/, 'exam_review 未作答也应展示桌面横幅提示');
    assert.match(erCheck, /side-result-banner is-unanswered/, 'exam_review 未作答桌面横幅应使用 is-unanswered');
    const mvCheck = fs.readFileSync(path.resolve('js/ui/mistakes-view.js'), 'utf8');
    assert.match(mvCheck, /_masterTimers\s+instanceof\s+Map/, 'markMistakeMastered 应按 qid 维护独立定时器避免连点取消');
    assert.match(mvCheck, /clearPendingMasterTimers\s*\(/, '应提供 clearPendingMasterTimers 清理挂起定时器');
    const swCheck = fs.readFileSync(path.resolve('sw.js'), 'utf8');
    assert.match(swCheck, /shellCache\.match\('\/'\)/, 'sw.js fallbackRoot 应限定 shellCache');
    assert.match(swCheck, /!contentType\.toLowerCase\(\)\.includes\('text\/html'\)/, 'sw.js 缓存题库/目录 JSON 前应拒绝 text/html');
    assert.match(swCheck, /event\.waitUntil\(pruneStaleBankCache\(freshCatalog\)\)/, 'sw.js 应使用 event.waitUntil 保持清理任务完成');
    assert.match(respCss, /\.question-card\s*\{[^}]*min-height:\s*clamp\(/);
    assert.match(respCss, /\.practice-bottom-bar\s*\{[^}]*position:\s*static/);
    assert.match(respCss, /\.m-badge-count\s*\{[^}]*var\(--btn-solid-coral-bg\)/);
    assert.match(respCss, /slide-down-sheet\s+160ms/);
    assert.match(respCss, /@media\s*\(max-height:\s*500px\)\s*and\s*\(orientation:\s*landscape\)/);

    const practiceCss = fs.readFileSync(path.resolve('css/practice.css'), 'utf8');
    assert.match(practiceCss, /#viewPractice\s*\{[^}]*overflow-x:\s*clip/);
    assert.match(practiceCss, /\.explanation-panel\s*\{[^}]*scroll-margin-bottom:\s*96px/);
    assert.match(practiceCss, /\.option-status-icon/);
    assert.match(practiceCss, /\.option-status-slot/);
    assert.match(practiceCss, /\.option-item\.is-missed-correct/);
    assert.match(practiceCss, /\.is-correct-std\s+\.option-key-badge\s*\{[^}]*var\(--md-badge-correct-bg\)/);
    assert.match(practiceCss, /\.is-wrong-selected\s+\.option-key-badge\s*\{[^}]*var\(--md-badge-wrong-bg\)/);

    const modalsCss = fs.readFileSync(path.resolve('css/modals.css'), 'utf8');
    assert.match(modalsCss, /#confirmDialogModal\s*\{[\s\S]*z-index:\s*1100/);
    assert.match(modalsCss, /\.btn-danger\s*\{[\s\S]*?var\(--btn-solid-coral-bg\)/);
    assert.match(modalsCss, /\.modal-backdrop\.is-closing/);
    assert.match(modalsCss, /animation:\s*modal-out\s+160ms/);
    assert.equal(/\.modal-backdrop\s*\{[^}]*backdrop-filter/i.test(modalsCss), false, '遮罩不应使用高开销 backdrop-filter');
    assert.match(modalsCss, /@keyframes\s+slideOutRight/);
    assert.match(modalsCss, /\.btn-block:not\(\.btn-secondary\):not\(\.btn-danger\)/);
    assert.match(modalsCss, /\.mistake-card-item\s*\{[\s\S]*content-visibility:\s*auto/);
    assert.match(modalsCss, /\.mistake-card-item\.is-removing/);
    assert.match(modalsCss, /\.accuracy-ring-progress/);

    // 轻量行为断言：全科无章节错题特训切全库模考应被拦截；exam_review 允许显示解析
    let warned = 0;
    const fakeApp = {
      ...viewMethods,
      state: { practiceMode: 'mistakes_only', currentChapter: '', currentPart: '', currentIndex: 0, questions: [{ id: 'Q_0001' }] },
      showToast() { warned++; },
      updateModePillsUI() {},
      startPractice() { throw new Error('不应进入全库模考'); }
    };
    fakeApp.switchMode('exam');
    assert.equal(warned, 1);
    assert.equal(fakeApp.state.practiceMode, 'mistakes_only');

    const pvSrc = fs.readFileSync(path.resolve('js/ui/practice-view.js'), 'utf8');
    assert.match(pvSrc, /DB\.questionsMap\s*&&\s*DB\.questionsMap\[qItem\.id\]/, 'exam_review 快照必须从原始题库回填答案与解析');
    assert.match(pvSrc, /practiceProgressBar/);
    assert.match(pvSrc, /renderExplanationPanel\(q,\s*\{\s*immediate:\s*true\s*\}\)/, '切题必须同步即时隐藏旧解析防止 135ms 延迟坍塌弹跳');
    assert.equal(/offsetWidth/.test(pvSrc), false, 'animateCard 不应触发同步 offsetWidth 回流');
    const pcSrc = fs.readFileSync(path.resolve('js/ui/practice-controls.js'), 'utf8');
    assert.match(pcSrc, /\{\s*passive:\s*false\s*\}/, '水平锁定时 touchmove 需 passive:false 拦截斜向纵滚');
    assert.match(pcSrc, /this\.auth\.closeUserMenu\(\)/, 'Escape 键应同步关闭用户下拉菜单');
    assert.match(html, /id="practiceProgressBar"/);

    const modalsSrc = fs.readFileSync(path.resolve('js/ui/modals.js'), 'utf8');
    assert.match(modalsSrc, /syncPwaStandaloneUI\s*\(/);
    assert.match(modalsSrc, /_animateCloseElement\s*\(/);
    assert.match(modalsSrc, /e\.target\s*!==\s*animTarget/);
    assert.match(modalsSrc, /setTimeout\(\(\)\s*=>\s*URL\.revokeObjectURL\(url\),\s*1500\)/);
    assert.match(modalsSrc, /checkVisibility\s*\(/, '焦点陷阱应使用 checkVisibility 跳过不可见祖先节点');
    assert.match(swContent, /const cached = await cache\.match\(request\);\s*if \(cached\)\s*\{\s*return cached;\s*\}/, '题库 JSON 应采用 Cache-First 避免后台重复下载');
    assert.match(swContent, /await\s+cache\.put\(request,\s*cleaned\.clone\(\)\)/);
    assert.equal(swContent.includes('js/app.js'), false, 'sw.js 不应预缓存已移除的 js/app.js');
    assert.equal(/e\.key\s*===\s*['"]Tab['"][^{]*\{[^}]*(?:openDrawer|closeDrawer)\s*\(/.test(pcSrc), false, 'practice-controls.js 不应劫持原生 Tab 键开关抽屉');
    assert.match(pcSrc, /if\s*\(key === 'M'\)\s*\{[\s\S]*?openDrawer\(\)/, '应使用 M 键打开答题卡抽屉');
    assert.match(html, /<h1\b[^>]*id="hubWelcomeTitle"/, 'index.html 应提供主语义标题 <h1>');
    assert.match(html, /id="loginUsername"[^>]*autocomplete="username"/);
    assert.match(html, /id="loginPassword"[^>]*autocomplete="current-password"/);
    assert.match(respCss, /\.practice-toolbar\s+\.btn-mode-pill[\s\S]*?white-space:\s*nowrap/);
    const authUiSrc = fs.readFileSync(path.resolve('js/core/auth-ui.js'), 'utf8');
    assert.match(authUiSrc, /setAttribute\(\s*['"]aria-selected['"]/);
    assert.match(authUiSrc, /refreshActiveViewData/);
    assert.match(modalsSrc, /el\.classList\.contains\(['"]is-closing['"]\)/);
    assert.match(modalsSrc, /aria-live['"],\s*['"]polite['"]/);
    assert.match(swContent.includes('style.css') ? 'BAD' : 'OK', /^OK$/, 'sw.js 不应再预缓存未使用的 css/style.css');
    assert.match(ci, /sha256[\s\S]*dist\/data\/questions\.json[\s\S]*data\/banks\/2027_1000\.json/);

    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
    assert.match(pkg.scripts.test, /node --test tests\/\*\.test\.js/);
    for (const suite of ['quiz.test.js', 'store.test.js', 'sync.test.js', 'api.test.js', 'auth.test.js', 'client-sync.test.js', 'ui.test.js']) {
      assert.equal(fs.existsSync(path.resolve('tests', suite)), true, `缺少测试套件 tests/${suite}`);
    }

    // 静态 DOM ID 与全部 js/ui/*.js data-action 委托闭环校验
    const declaredIds = new Set([...html.matchAll(/\bid="([^"]+)"/g), ...html.matchAll(/\bid='([^']+)'/g)].map(m => m[1]));
    for (const dir of ['js', 'js/core', 'js/state', 'js/ui']) {
      for (const f of fs.readdirSync(path.resolve(dir)).filter(x => x.endsWith('.js'))) {
        const s = fs.readFileSync(path.resolve(dir, f), 'utf8');
        for (const m of s.matchAll(/\bid=["']([^"'$]+)["']/g)) declaredIds.add(m[1]);
      }
    }
    const allowedDynamicIds = new Set(['btnSyncCloud', 'appToastContainer']);
    for (const dir of ['js', 'js/core', 'js/state', 'js/ui']) {
      for (const f of fs.readdirSync(path.resolve(dir)).filter(x => x.endsWith('.js'))) {
        const s = fs.readFileSync(path.resolve(dir, f), 'utf8');
        for (const m of s.matchAll(/getElementById\(\s*["']([^"']+)["']\s*\)/g)) {
          assert.ok(declaredIds.has(m[1]) || allowedDynamicIds.has(m[1]), `${dir}/${f} 引用了不存在的 DOM ID #${m[1]}`);
        }
      }
    }
    const viewsSrc = fs.readFileSync(path.resolve('js/ui/views.js'), 'utf8');
    assert.equal(/spawnButtonRipple|getBoundingClientRect/.test(viewsSrc), false, 'views.js 不应执行 JS 点击波纹或强制布局读取');
    const handledActions = new Set([...viewsSrc.matchAll(/case\s+['"]([^'"]+)['"]\s*:/g)].map(m => m[1]));
    const uiSources = [html, ...uiFiles.map(f => fs.readFileSync(path.join(UI_DIR, f), 'utf8'))];
    const changeActions = new Set(['filter-part', 'filter-chapter', 'backup-file-change']);
    for (const src of uiSources) {
      for (const m of src.matchAll(/data-action=["']([^"'$]+)["']/g)) {
        if (changeActions.has(m[1])) continue;
        assert.ok(handledActions.has(m[1]), `存在未处理的 data-action="${m[1]}"`);
      }
    }
  });

  await t.test('行为回归：submitExam 复盘映射 r.id、switchQuestionBank 非数组复位检查、mistakes 末题攻克联动', async () => {
    const origDocument = globalThis.document;
    const origQuestionsData = DB.questionsData;
    const origQuestionsMap = DB.questionsMap;
    const origCustomStorage = DB._customStorage;
    const origCurrentBankId = DB.currentBankId;
    const origCatalog = DB.catalog;
    try {
      const storeMap = new Map();
      DB._customStorage = {
        getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
        setItem: (k, v) => storeMap.set(k, String(v)),
        removeItem: (k) => storeMap.delete(k)
      };
      const sampleBank = JSON.parse(fs.readFileSync(new URL('../data/questions.sample.json', import.meta.url), 'utf8'));
      DB.questionsData = sampleBank;
      DB.questionsMap = Object.fromEntries(sampleBank.questions.map(q => [q.id, q]));
      DB.currentBankId = '2027_1000';
      DB.catalog = { defaultBankId: '2027_1000', banks: [{ id: '2027_1000', title: '27' }, { id: '2028_1000', title: '28' }] };

      globalThis.document = {
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => []
      };

      // 1. submitExam 复盘 snapshot 必须保留答对题目的 is_correct = true (校验 r.id 索引)
      const q1 = { ...sampleBank.questions[0] };
      const q2 = { ...sampleBank.questions[1] };
      const examApp = {
        ...viewMethods,
        state: {
          currentPart: q1.part,
          currentChapter: q1.chapter,
          practiceMode: 'exam',
          questions: [{ ...q1, answer: null }, { ...q2, answer: null }],
          examDraftAnswers: {
            [q1.id]: { selected: ['B'], time_spent: 4, is_flagged: false }
          },
          lastExamSnapshot: null
        },
        showConfirm: async () => true,
        updateMistakeBadges() {},
        closeDrawer() {},
        openModal() {}
      };
      await examApp.submitExam();
      assert.ok(examApp.state.lastExamSnapshot);
      const snapQ1 = examApp.state.lastExamSnapshot.questions.find(q => q.id === q1.id);
      const snapQ2 = examApp.state.lastExamSnapshot.questions.find(q => q.id === q2.id);
      assert.equal(snapQ1.is_correct, true);
      assert.equal(snapQ1.exam_user_ans_text, 'B');
      assert.equal(snapQ2.is_correct, null);
      assert.equal(snapQ2.exam_user_ans_text, '未作答');

      // 2. switchQuestionBank 在 !isDirty 且 getPendingChapterReset 返回 null 时不崩溃
      const origSwitchBank = DB.switchBank;
      DB.switchBank = async () => false;
      try {
        const hubApp = {
          ...viewMethods,
          auth: { token: 'jwt', isDirty: false, isSyncing: false },
          state: {},
          renderBankSelector() {},
          navigateTo() {},
          showToast() {}
        };
        await hubApp.switchQuestionBank('2028_1000');
      } finally {
        DB.switchBank = origSwitchBank;
      }

      // 3. markMistakeMastered 攻克筛选章节最后一道错题后应同步清空 filterChapter/filterPart
      DB.saveAnswer(q1.id, ['A'], 5, false, true); // 错题
      const misApp = {
        ...viewMethods,
        state: {
          filterPart: q1.part,
          filterChapter: q1.chapter,
          mistakesList: [],
          overview: { subjects: [{ name: q1.part }] }
        },
        loadOverview() {}
      };
      misApp.markMistakeMastered(q1.id);
      assert.equal(misApp.state.filterChapter, '');
      assert.equal(misApp.state.filterPart, '');

      // 4. refreshActiveViewData 跨视图刷新：mistakes 调 loadMistakes；practice(非模考) 原地重载当前题号；startPractice 清空残留 examDraftAnswers
      let overviewCalls = 0;
      let mistakesCalls = 0;
      let restartArgs = null;
      const syncViewApp = {
        ...viewMethods,
        state: {
          currentView: 'mistakes',
          currentPart: q1.part,
          currentChapter: q1.chapter,
          currentType: '',
          practiceMode: 'instant',
          questions: [{ id: q1.id }],
          currentIndex: 0
        },
        loadOverview() { overviewCalls++; },
        loadMistakes() { mistakesCalls++; },
        startPractice(...args) { restartArgs = args; }
      };
      syncViewApp.refreshActiveViewData();
      assert.equal(overviewCalls, 1);
      assert.equal(mistakesCalls, 1);

      syncViewApp.state.currentView = 'practice';
      syncViewApp.refreshActiveViewData();
      assert.equal(overviewCalls, 2);
      assert.deepEqual(restartArgs, [q1.part, q1.chapter, '', 'instant', q1.id]);

      // 5. startPractice 切离模考模式时必须清空遗留 examDraftAnswers
      const draftApp = {
        ...viewMethods,
        state: {
          currentPart: '',
          currentChapter: '',
          currentType: '',
          practiceMode: 'exam',
          questions: [],
          currentIndex: 0,
          examDraftAnswers: { [q1.id]: { selected: ['B'] } }
        },
        updateBreadcrumb() {},
        navigateTo() {},
        updateModePillsUI() {},
        renderQuestion() {},
        animateCard() {}
      };
      draftApp.startPractice(q1.part, q1.chapter, '', 'instant');
      assert.deepEqual(draftApp.state.examDraftAnswers, {});

      // 6. refreshActiveViewData 在 mistakes_only 模式遇 0 错题时应自动跳转至 mistakes 视图
      DB.mistakeAction(q1.id, 'master');
      let redirectedTo = null;
      const emptyMistakesPracticeApp = {
        ...viewMethods,
        state: {
          currentView: 'practice',
          currentPart: q1.part,
          currentChapter: q1.chapter,
          currentType: '',
          practiceMode: 'mistakes_only',
          questions: [{ id: q1.id }],
          currentIndex: 0
        },
        loadOverview() {},
        startPractice() { throw new Error('0 错题时不应重建空练习流'); },
        navigateTo(view) { redirectedTo = view; }
      };
      emptyMistakesPracticeApp.refreshActiveViewData();
      assert.equal(redirectedTo, 'mistakes');

      // 7. retrySingleMistake 应清空旧 examDraftAnswers、跳过二次 renderQuestion 且保留「错题精练」面包屑
      const breadLogs = [];
      let navOpts = null;
      let retryAnim = null;
      let retryRenderCount = 0;
      const retryApp = {
        ...viewMethods,
        state: {
          currentPart: '',
          currentChapter: '',
          currentType: '',
          practiceMode: 'exam',
          currentIndex: 0,
          questions: [],
          examDraftAnswers: { stale: { selected: ['A'] } }
        },
        navigateTo(_view, opts) { navOpts = opts; },
        updateBreadcrumb(txt) { breadLogs.push(txt); },
        updateModePillsUI() {},
        renderQuestion() { retryRenderCount++; },
        animateCard(dir) { retryAnim = dir; }
      };
      retryApp.retrySingleMistake(q1.id);
      assert.deepEqual(retryApp.state.examDraftAnswers, {});
      assert.deepEqual(navOpts, { skipRender: true });
      assert.equal(retryRenderCount, 1);
      assert.equal(retryAnim, 'left');
      assert.match(breadLogs[breadLogs.length - 1], /错题精练$/);

      // 8. resetChapter 在全科 mistakes_only 缓存态下也应清空过期题目列表
      const resetApp = {
        ...viewMethods,
        state: {
          currentPart: '',
          currentChapter: '',
          practiceMode: 'mistakes_only',
          questions: [{ id: q1.id }],
          currentIndex: 0
        },
        showConfirm: async () => true,
        loadOverview() {},
        showToast() {}
      };
      await resetApp.resetChapter(q1.part, q1.chapter);
      assert.deepEqual(resetApp.state.questions, []);

      // 9. onOptionClick 多选勾选应就地更新已有选项节点，绝不重建 #qOptions.innerHTML 或调用 renderQuestion
      const makeMockOption = (k) => {
        const classes = new Set(['option-item']);
        const attrs = { 'data-key': k, 'aria-checked': 'false' };
        return {
          getAttribute: (name) => attrs[name] || null,
          setAttribute: (name, val) => { attrs[name] = String(val); },
          classList: {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            contains: (c) => classes.has(c),
            toggle: (c, force) => (force ? classes.add(c) : classes.delete(c))
          }
        };
      };
      const optA = makeMockOption('A');
      const optB = makeMockOption('B');
      let innerHtmlRebuilt = false;
      const mockQOptions = {
        dataset: { qid: 'Q_MULTI_1' },
        querySelectorAll: () => [optA, optB],
        set innerHTML(_v) { innerHtmlRebuilt = true; }
      };
      const origGetById = globalThis.document.getElementById;
      globalThis.document.getElementById = (id) => (id === 'qOptions' ? mockQOptions : null);
      try {
        const multiQ = {
          id: 'Q_MULTI_1',
          type: '多项选择题',
          answer: 'AB',
          options: [{ key: 'A', text: 'optA' }, { key: 'B', text: 'optB' }],
          user_selected: []
        };
        const inPlaceApp = {
          ...viewMethods,
          state: {
            practiceMode: 'instant',
            questions: [multiQ],
            currentIndex: 0,
            selectedOptions: [],
            isEvaluated: false,
            questionSeconds: 3,
            isFlagged: false,
            examDraftAnswers: {}
          },
          renderQuestion() { throw new Error('多选点击不应全量重渲染 renderQuestion'); },
          renderExplanationPanel() {}
        };
        inPlaceApp.onOptionClick('A');
        assert.equal(innerHtmlRebuilt, false);
        assert.equal(optA.classList.contains('selected'), true);
        assert.equal(optA.getAttribute('aria-checked'), 'true');
        assert.equal(optB.classList.contains('selected'), false);

        inPlaceApp.onOptionClick('A');
        assert.equal(optA.classList.contains('selected'), false);
        assert.equal(optA.getAttribute('aria-checked'), 'false');
      } finally {
        globalThis.document.getElementById = origGetById;
      }

      // 10. 用户下拉菜单 toggleUserMenu / closeUserMenu 应通过 .is-open 与 aria-expanded 闭环控制
      const menuClasses = new Set();
      const badgeAttrs = { 'aria-expanded': 'false' };
      const mockMenu = {
        style: {},
        classList: {
          add: (c) => menuClasses.add(c),
          remove: (c) => menuClasses.delete(c),
          contains: (c) => menuClasses.has(c)
        }
      };
      const mockBadge = {
        setAttribute: (k, v) => { badgeAttrs[k] = String(v); }
      };
      globalThis.document.getElementById = (id) => {
        if (id === 'userDropdownMenu') return mockMenu;
        if (id === 'userBadgeBtn') return mockBadge;
        return null;
      };
      const origDocEl = globalThis.document.documentElement;
      globalThis.document.documentElement = { dataset: { motion: 'off' } };
      try {
        const authCtrl = createAuthController(() => ({}));
        authCtrl.toggleUserMenu();
        assert.equal(menuClasses.has('is-open'), true);
        assert.equal(badgeAttrs['aria-expanded'], 'true');
        authCtrl.toggleUserMenu();
        assert.equal(menuClasses.has('is-open'), false);
        assert.equal(badgeAttrs['aria-expanded'], 'false');
      } finally {
        globalThis.document.getElementById = origGetById;
        globalThis.document.documentElement = origDocEl;
      }

      // 11. renderQuestion 空题列表必须清空 #qOptions.dataset.qid、停掉计时器并同步重置解析面板
      const emptyOpts = { dataset: { qid: 'Q_STALE' }, innerHTML: '<div>old</div>' };
      const emptyPanel = { style: { display: 'flex' }, classList: { remove() {}, add() {} } };
      let clearedTimer = false;
      let explResetArgs = null;
      const origClearInterval = globalThis.clearInterval;
      globalThis.clearInterval = () => { clearedTimer = true; };
      globalThis.document.getElementById = (id) => {
        if (id === 'questionCard') return {};
        if (id === 'qOptions') return emptyOpts;
        if (id === 'explanationPanel') return emptyPanel;
        return null;
      };
      try {
        const emptyQApp = {
          ...viewMethods,
          state: { questions: [], currentIndex: 0, questionTimerTimer: 99 },
          renderExplanationPanel(qArg, optArg) { explResetArgs = [qArg, optArg]; }
        };
        emptyQApp.renderQuestion();
        assert.equal(emptyOpts.dataset.qid, '');
        assert.equal(emptyOpts.innerHTML, '');
        assert.equal(clearedTimer, true);
        assert.equal(emptyQApp.state.questionTimerTimer, null);
        assert.deepEqual(explResetArgs, [null, { immediate: true }]);
      } finally {
        globalThis.clearInterval = origClearInterval;
        globalThis.document.getElementById = origGetById;
      }

      // 12. stripLeadingEmoji / icon() 工具、桌面三态循环与多选漏选/答题卡分组回归测试
      assert.equal(stripLeadingEmoji('🎉 已切换至新版题库'), '已切换至新版题库');
      assert.equal(stripLeadingEmoji('⚠️ 网络较弱'), '网络较弱');
      assert.equal(stripLeadingEmoji('👋🏽 欢迎回来'), '欢迎回来');
      assert.equal(stripLeadingEmoji('🇨🇳 政治刷题'), '政治刷题');
      assert.equal(stripLeadingEmoji('1️⃣ 第一步'), '第一步');
      assert.equal(stripLeadingEmoji('纯文本消息'), '纯文本消息');
      assert.match(icon('check_circle', { size: 20 }), /<svg[^>]*width="20"[^>]*><use href="#i-check_circle"><\/use><\/svg>/);
      assert.match(icon('unknown_icon_xyz', { size: 16 }), /href="#i-info"/);

      // 答题卡单/多选分组标题校验
      const paletteApp = {
        ...viewMethods,
        state: {
          practiceMode: 'instant',
          currentIndex: 0,
          questions: [
            { id: 'Q_1', num: 1, type: '单项选择题', is_correct: true },
            { id: 'Q_2', num: 2, type: '单项选择题', is_correct: false },
            { id: 'Q_3', num: 1, type: '多项选择题', user_selected: ['A'] }
          ]
        }
      };
      const paletteHtml = paletteApp.generatePaletteGridHtml();
      assert.match(paletteHtml, /grid-section-header[\s\S]*单项选择题[\s\S]*2 题/);
      assert.match(paletteHtml, /grid-section-header[\s\S]*多项选择题[\s\S]*1 题/);

      // 多选题判题区分「选对 is-correct-std」「漏选 is-missed-correct」「错选 is-wrong-selected」
      const makeOptStub = (key) => {
        const classes = new Set(['option-item']);
        const attrs = { 'data-key': key };
        return {
          classList: {
            add: (...cs) => cs.forEach(c => classes.add(c)),
            remove: (...cs) => cs.forEach(c => classes.delete(c)),
            toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
            contains: (c) => classes.has(c)
          },
          getAttribute: (k) => attrs[k] || null,
          setAttribute: (k, v) => { attrs[k] = String(v); }
        };
      };
      const mOptA = makeOptStub('A');
      const mOptB = makeOptStub('B');
      const mOptC = makeOptStub('C');
      const mOptD = makeOptStub('D');
      const mOptsWrap = {
        dataset: { qid: 'Q_MULTI_1' },
        querySelectorAll: () => [mOptA, mOptB, mOptC, mOptD]
      };
      const origGetByIdMulti = globalThis.document.getElementById;
      globalThis.document.getElementById = (id) => (id === 'qOptions' ? mOptsWrap : null);
      try {
        const multiApp = {
          ...viewMethods,
          state: {
            practiceMode: 'instant',
            isEvaluated: true,
            selectedOptions: ['A', 'C']
          },
          renderExplanationPanel() {},
          _setMultiSubmitBarVisible() {}
        };
        multiApp._syncOptionStates({
          id: 'Q_MULTI_1',
          type: '多项选择题',
          answer: 'ABD',
          options: [{ key: 'A' }, { key: 'B' }, { key: 'C' }, { key: 'D' }]
        }, true);
        assert.equal(mOptA.classList.contains('is-correct-std'), true, '已选中的正确项应标 is-correct-std');
        assert.equal(mOptA.classList.contains('is-missed-correct'), false);
        assert.equal(mOptB.classList.contains('is-missed-correct'), true, '未选中的正确项应标 is-missed-correct');
        assert.equal(mOptB.classList.contains('is-correct-std'), false);
        assert.equal(mOptC.classList.contains('is-wrong-selected'), true, '误选项应标 is-wrong-selected');
        assert.equal(mOptD.classList.contains('is-missed-correct'), true, '另一漏选项也应标 is-missed-correct');
      } finally {
        globalThis.document.getElementById = origGetByIdMulti;
      }

      const origWindow = globalThis.window;
      const origLS = globalThis.localStorage;
      const lsMap = new Map();
      let prefersDark = true;
      let mqChangeCb = null;
      const docAttrs = {};
      const origDocElForTheme = globalThis.document.documentElement;
      globalThis.document.documentElement = {
        dataset: { motion: 'off' },
        setAttribute: (k, v) => { docAttrs[k] = v; }
      };
      globalThis.localStorage = {
        getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
        setItem: (k, v) => lsMap.set(k, String(v))
      };
      globalThis.window = {
        innerWidth: 1280,
        matchMedia: (query) => ({
          matches: query.includes('prefers-color-scheme: dark') ? prefersDark : false,
          addEventListener: (_ev, cb) => { mqChangeCb = cb; }
        })
      };
      try {
        const themeApp = {
          ...modalMethods,
          state: { themePref: 'system', theme: 'light' },
          showToast() {}
        };
        themeApp.initTheme();
        assert.equal(themeApp.state.themePref, 'system');
        assert.equal(themeApp.state.theme, 'dark');
        assert.equal(docAttrs['data-theme'], 'dark');

        // 系统切到浅色时应自动同步
        prefersDark = false;
        if (mqChangeCb) mqChangeCb();
        assert.equal(themeApp.state.theme, 'light');
        assert.equal(docAttrs['data-theme'], 'light');

        // 桌面端三态循环 (系统为浅色时: system -> dark -> light -> system)
        themeApp.toggleTheme();
        assert.equal(themeApp.state.themePref, 'dark');
        assert.equal(themeApp.state.theme, 'dark');
        themeApp.toggleTheme();
        assert.equal(themeApp.state.themePref, 'light');
        assert.equal(themeApp.state.theme, 'light');
        themeApp.toggleTheme();
        assert.equal(themeApp.state.themePref, 'system');
        assert.equal(themeApp.state.theme, 'light');

        // 手动切深色后不再受系统浅色影响
        themeApp.setTheme('dark', true);
        assert.equal(themeApp.state.themePref, 'dark');
        assert.equal(themeApp.state.theme, 'dark');
        prefersDark = false;
        if (mqChangeCb) mqChangeCb();
        assert.equal(themeApp.state.theme, 'dark');
      } finally {
        globalThis.window = origWindow;
        globalThis.localStorage = origLS;
        globalThis.document.documentElement = origDocElForTheme;
      }
    } finally {
      globalThis.document = origDocument;
      DB.questionsData = origQuestionsData;
      DB.questionsMap = origQuestionsMap;
      DB._customStorage = origCustomStorage;
      DB.currentBankId = origCurrentBankId;
      DB.catalog = origCatalog;
    }
  });
});
