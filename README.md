# 考研政治 1000 题 · 沉浸式刷题与跨端云同步系统 (`kaoyan_shuati`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Cloudflare Pages](https://img.shields.io/badge/Deployed%20on-Cloudflare%20Pages%20%2B%20D1-F38020?logo=cloudflare)](DEPLOY_TO_CLOUDFLARE.md)

基于 **原生 ES Modules + 零依赖构建脚本 (`scripts/build.mjs`) + Cloudflare Pages + Pages Functions + Cloudflare D1** 构建的离线优先（Offline-First PWA）考研政治沉浸式刷题系统。

---

## ✨ 核心功能

- **多题库/多年份扩展架构**：通过 `data/catalog.json` 与 `data/banks/<bankId>.json` 静态题库清单管理，支持一键切换不同年份或专项题库，做题进度与错题本按 `bankId` 独立隔离。
- **三种沉浸式刷题模式**：
  - ⚡ **即做即判模式**：单选点选即判、多选确认提交，即时展开官方答案与核心解析；
  - 📝 **模考自测模式**：隐藏答案与解析，章节完成后统一交卷评分并生成详细诊断报告；
  - 📖 **背题速览模式**：直接高亮正确答案与核心考点解析，适合考前冲刺复盘。
- **智能错题本与斩题机制**：自动归集历史错题，记录错误次数与最近误选，支持按板块/章节过滤、错题重练与“标记已掌握（斩题）”。
- **离线 PWA 秒开体验**：Service Worker 对核心 App Shell 预缓存，对题库 JSON 采用带版本 Cache-First 策略与旧版缓存自动清理，断网环境下依然可完整刷题。
- **Cloudflare D1 跨端云同步**：
  - 单用户单题库单行紧凑 JSON 存储（`[choice, isCorrect, time, isFlagged]`），极致节约 D1 免费读写配额；
  - 支持多设备单题最新时间戳智能合并、按题粒度的显式章节重置（`resetMap`）、乐观锁 `version`（HTTP 409）原子 CAS 冲突重试。
- **本地 JSON 备份导入/导出**：无需注册登录亦可通过 JSON 文件跨设备迁移学习记录。

---

## 🛠️ 技术栈与架构约束

| 层级 | 技术选型 | 设计考量 |
| :--- | :--- | :--- |
| **前端视图与逻辑** | 原生 HTML5 / CSS3 / ES Modules (`<script type="module">`) | 无重型框架依赖，`scripts/build.mjs` 输出纯净 `dist/` |
| **本地持久化** | `localStorage`（带损坏隔离备份、内存缓存与账号归属校验） | 同步读写零延迟，兼容历史版本存档 |
| **离线缓存** | Service Worker (`sw.js`) | 核心外壳原子安装 + 题库 JSON 版本化 Cache-First |
| **Serverless 接口** | Cloudflare Pages Functions (`functions/`) | `_middleware.js` + Web Crypto PBKDF2 + HMAC-SHA256 JWT |
| **云端数据库** | Cloudflare D1 (SQLite) | 复合主键 `(user_id, bank_id)` 与限流/重置码索引 |
| **自动化测试** | Node.js 原生 `node:test` + `node:assert/strict` | 零第三方依赖，CI 自动校验契约、构建隔离与题库 Schema |

---

## 📂 目录结构

```text
.
├── index.html                        # 响应式单页应用入口 (Desktop + Mobile PWA)
├── manifest.json                     # PWA 应用清单
├── sw.js                             # Service Worker (App Shell + 题库 Cache-First)
├── _headers                          # Cloudflare Pages 响应头与严格 CSP 策略
├── wrangler.toml.example             # Cloudflare Pages & D1 绑定配置模板（本地 wrangler.toml 已忽略）
├── DEPLOY_TO_CLOUDFLARE.md           # Cloudflare Pages + D1 完整部署指南
├── .github/
│   └── workflows/
│       └── ci.yml                    # 自动化测试、构建隔离、版本同步与题库校验
├── scripts/
│   └── build.mjs                     # 零依赖构建脚本（输出纯净 dist/ 并生成 dist/data/questions.json）
├── css/
│   ├── tokens.css                    # 双主题 Token、流体字号引擎与关键帧动效
│   ├── base.css                      # 全局重置、吸顶导航栏、无障碍工具类与全局 Toast
│   ├── hub.css                       # 题库大厅、多题库切换栏与章节卡片
│   ├── practice.css                  # 刷题卡片、工具栏与选项交互样式
│   ├── modals.css                    # 弹窗/抽屉 (.is-open)、备份/错题与认证面板
│   └── responsive.css                # 移动端/平板/宽屏双栏与横屏自适应
├── data/
│   ├── catalog.json                  # 多题库/多年份目录清单
│   ├── questions.sample.json         # 5 道脱敏示例题 (公开演示/本地联调)
│   └── banks/
│       └── 2027_1000.json            # 2027 考研政治 1000 题标准题库
├── js/
│   ├── main.js                       # 前端 ES Module 主入口与全局事件挂载
│   ├── config.js                     # 全局常量、ASSET_VERSION 与多题库存储键工厂
│   ├── api.js                        # 弹性超时、指数退避重试与响应解析
│   ├── state/
│   │   └── store.js                  # 状态管理、多题库隔离存储与旧版数据无损迁移
│   ├── core/
│   │   ├── quiz.js                   # 纯函数判题、紧凑数组编解码、统计与错题引擎
│   │   ├── exam.js                   # 章节模考计分与成绩单引擎
│   │   ├── sync.js                   # 账号认证与云同步控制器聚合入口
│   │   ├── auth-ui.js                # 登录/注册/密码重置弹窗、跨账号保护与账号状态 UI
│   │   ├── admin-ui.js               # 管理员重置码面板与会话级密钥管理
│   │   └── cloud-sync.js             # 多题库云同步、队列防并发与 409 冲突合并重试
│   └── ui/
│       ├── views.js                  # 视图聚合与全站事件委托 (data-action)
│       ├── hub-view.js               # 大厅统计总览、多题库切换与章节卡片
│       ├── practice-view.js          # 刷题流、模式切换、答题卡抽屉与模考复盘
│       ├── practice-controls.js      # 计时器、移动端手势切题与键盘快捷键 (M 打开答题卡)
│       ├── mistakes-view.js          # 错题本筛选、单题重刷与已攻克标记
│       ├── explanation-renderer.js   # 移动内嵌与桌面粘性双解析面板共享渲染
│       ├── motion.js                 # 视图切换、滑块与低性能设备动效工具
│       ├── icons.js                  # Material Symbols SVG Sprite 引用与工具函数
│       ├── sanitize.js               # HTML 与属性安全转义工具
│       └── modals.js                 # 弹窗/抽屉焦点陷阱、双主题、字号、JSON备份与 PWA
├── functions/
│   ├── api/
│   │   ├── _middleware.js            # 仅作用于 /api/* 的路由兜底（JSON 405/Allow、空体 HEAD 与 404）
│   │   ├── auth/                     # 注册 (201)、登录、会话校验与原子密码重置
│   │   ├── admin/                    # 管理员密钥校验与重置码签发
│   │   └── progress/
│   │       └── sync.js               # 多题库云端进度拉取 (GET) 与 CAS 合并/覆盖同步 (POST)
│   ├── schema.sql                    # D1 数据库最新完整建表规范与索引
│   ├── migrations/
│   │   ├── 001_add_bank_id.sql       # 老库无损升级复合主键 (user_id, bank_id) 迁移脚本
│   │   └── 002_indexes_and_constraints.sql # 限流与重置码索引幂等迁移脚本
│   └── utils/                        # Web Crypto 鉴权、原子限流、自动迁移、校验与 HTTP 辅助
└── tests/                            # 基于 node:test 的 7 套零依赖自动化回归测试套件
```

---

## 🚀 本地开发与测试

### 1. 环境准备
需要安装 **Node.js 22+**。克隆项目后，根据模板创建本地 Wrangler 配置文件（该文件已被 `.gitignore` 忽略，不会被提交至仓库）：

```bash
cp wrangler.toml.example wrangler.toml
```

### 2. 构建与运行测试
本项目使用零依赖构建与 Node.js 内置测试运行器，无需 `npm install`：

```bash
# 运行全部 7 套测试套件
npm test

# 构建纯净发布目录 dist/（自动复制运行时资源并生成 dist/data/questions.json）
npm run build
```

### 3. 启动本地开发服务器
- **纯静态模式**（测试刷题、错题本、本地导入导出）：
  先执行 `npm run build`，然后使用任意静态服务器托管 `dist/`（如 `npx serve dist` 或 `python3 -m http.server 8080 -d dist`）。
- **完整全栈模式**（含 Cloudflare Pages Functions 与本地 D1 数据库）：
  ```bash
  # 初始化本地 D1 表结构
  npx wrangler d1 execute kaoyan-quiz-db --local --file=./functions/schema.sql

  # 构建 dist/ 并启动 Pages 本地开发服务
  npm run dev
  ```

---

## ✅ 发布前检查清单

1. **版本号三端同步**：修改前端静态资源后，同步更新 `js/config.js` (`ASSET_VERSION`)、`sw.js` (`ASSET_VER`) 和 `index.html` (`?v=...`)。
2. **题库缓存版本同步**：修改 `data/banks/*.json` 内容后，**必须**同步更新 `data/catalog.json` 中对应条目的 `version` 与 `sha256` 前 12 位（CI 会强制校验，避免 Cache-First 永久命中旧题库）。
3. **CSP 内联脚本哈希同步**：若修改 `index.html` 头部内联脚本，必须重新计算 SHA-256 并同步更新 `_headers` 中的 `Content-Security-Policy`（CI 自动校验）。
4. **构建产物隔离**：确认 `npm run build` 成功且 `dist/` 包含 `sw.js` 中全部 `CORE_SHELL_ASSETS`、且不包含 `wrangler.toml`、`tests/`、`functions/`、`package.json` 或文档文件。
5. **自动化校验**：推送前确保 `npm test` 通过，GitHub Actions CI（Node 22）将自动复核语法（含 `sw.js`）、测试、构建隔离、版本与 CSP 哈希同步、`manifest.json`、CSS 括号平衡、`_headers` 结构与题库 Schema。

---

## 📦 题库合规隔离说明

- `data/questions.sample.json` 提供了 5 道完全脱敏的示例题目（含单选、多选与带 `sub_items` 的组合题），与正式题库具有完全一致的 JSON Schema。
- 仓库已移除重复的 `data/questions.json`，仅在构建阶段由 `scripts/build.mjs` 从 `data/banks/2027_1000.json` 复制生成 `dist/data/questions.json` 以保持兼容入口。

---

## ☁️ 生产部署与 D1 迁移

详细的 GitHub 推送、Cloudflare Pages 构建配置、D1 数据库创建与环境变量（`JWT_SECRET`、`ADMIN_SECRET`）配置步骤，请参考：
👉 **[DEPLOY_TO_CLOUDFLARE.md](DEPLOY_TO_CLOUDFLARE.md)**

---

## 📄 开源协议

本项目基于 [MIT License](LICENSE) 开源。
