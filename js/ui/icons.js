/**
 * Material Symbols Rounded 内联 SVG 图标工具层 (js/ui/icons.js)
 * 配合 index.html 顶部隐藏 SVG Sprite (<symbol id="i-...">) 使用：
 * - 100% 离线零外链、零 CSP 放宽、自动跟随 currentColor 适配深浅主题
 * - 统一提供 icon() 渲染函数、ICON_NAMES 契约清单与 stripLeadingEmoji() 文案清理工具
 */

export const ICON_NAMES = Object.freeze([
  'library_books',
  'bolt',
  'cancel',
  'quiz',
  'menu_book',
  'star',
  'star_outline',
  'lightbulb',
  'list_alt',
  'settings',
  'light_mode',
  'dark_mode',
  'brightness_auto',
  'inventory_2',
  'delete_sweep',
  'cloud_upload',
  'cloud_download',
  'cloud_done',
  'sync',
  'cloud_off',
  'person',
  'logout',
  'content_copy',
  'check_circle',
  'error',
  'warning',
  'info',
  'arrow_back',
  'arrow_forward',
  'expand_more',
  'refresh',
  'download',
  'upload',
  'admin_panel_settings',
  'timer',
  'hourglass',
  'emoji_events',
  'manage_search',
  'install_mobile',
  'verified',
  'lock',
  'check',
  'close',
  'add_circle_outline'
]);

const ICON_NAME_SET = new Set(ICON_NAMES);

/**
 * 生成引用 index.html SVG Sprite 的轻量内联图标 HTML
 * @param {string} name - Material Symbols 图标名（必须在 ICON_NAMES 中）
 * @param {{ size?: number, className?: string }} [options]
 * @returns {string}
 */
export function icon(name, options = {}) {
  const safeName = ICON_NAME_SET.has(name) ? name : 'info';
  const size = Number.isFinite(options.size) && options.size > 0 ? options.size : 18;
  const extraClass = typeof options.className === 'string' && options.className.trim()
    ? ` ${options.className.trim()}`
    : '';
  return `<svg class="md-icon${extraClass}" width="${size}" height="${size}" aria-hidden="true" focusable="false"><use href="#i-${safeName}"></use></svg>`;
}

/**
 * 剥离 Toast / 提示文案开头的 emoji、肤色修饰符、国旗、键帽序列、变体选择符与冗余空白，避免与 Material 图标重复堆叠
 * @param {string} text
 * @returns {string}
 */
export function stripLeadingEmoji(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/^(?:(?:[0-9#*]\uFE0F?\u20E3)|(?:\p{Regional_Indicator}{2})|[\p{Extended_Pictographic}\p{Emoji_Modifier}\u2600-\u27BF\uFE0E\uFE0F\u200D])+\s*/u, '')
    .trim();
}
