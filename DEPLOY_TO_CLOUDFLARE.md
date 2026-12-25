# 考研政治 1000 题 · GitHub 推送与 Cloudflare Pages 部署完整指南

本项目现已全面完成**静态资源隔离构建与 Serverless 适配**，无需运行任何后端服务器，即可 100% 在浏览器中全功能运行（包含 1,148 道题目、官方答案与核心解析、即做即判、模考自测、错题本以及进度备份/恢复功能）。

部署到 **Cloudflare Pages** 拥有以下优势：
- 🌐 **全球免费顶级 CDN 加速**：手机、iPad、电脑秒开页面；
- 🔒 **自带免费 SSL 证书**：建议在 Cloudflare 控制台开启 TLS 1.2+ 与 HSTS；
- 💰 **完全永久免费**：零服务器费用、零维护负担；
- 📱 **随时随地跨端刷题**：支持安装为离线 PWA，随时随地打开刷题。

---

## 第一阶段：推送到 GitHub 仓库

### 步骤 1：确认电脑已安装 Git
在终端中输入以下命令检查 Git：
```bash
git --version
```
如果提示没有安装 Git，可以使用系统包管理器安装（如 Windows 上运行 `winget install --id Git.Git -e --source winget`），安装完成后重新打开终端。

### 步骤 2：在 GitHub 创建一个新仓库
1. 打开并登录 [GitHub](https://github.com/)；
2. 点击右上角的 **`+`** 号 -> 选择 **New repository**；
3. 填写仓库名称（例如 `kaoyan-politics-1000`）；
4. 可以选择 **Public**（公开）或 **Private**（私有，Cloudflare 同样完全支持私有仓库）；
5. **不要勾选** "Add a README file"（因为本地已有），直接点击 **Create repository**。

### 步骤 3：在本地提交并推送代码
在项目根目录（`<project-root>`）打开终端。若需要本地运行 Wrangler，请先复制模板配置：
```bash
cp wrangler.toml.example wrangler.toml
```
> ⚠️ `wrangler.toml` 已加入 `.gitignore`，**仅保存在本地**，请勿强制提交到 Git 仓库。线上生产环境的 D1 绑定与密钥均在 Cloudflare Pages 控制台统一管理。

然后依次执行：
```bash
git init
git add .
git commit -m "feat: 2027 考研政治 1000 题沉浸式做题系统"
git branch -M main
git remote add origin https://github.com/你的用户名/kaoyan-politics-1000.git
git push -u origin main
```

---

## 第二阶段：在 Cloudflare Pages 部署

### 步骤 1：登录 Cloudflare 控制台
1. 打开并登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)。
2. 在左侧菜单栏中点击 **Workers 和 Pages**（Workers & Pages）。

### 步骤 2：创建 Pages 应用程序
1. 点击右上角的 **创建**（Create）按钮；
2. 选择 **Pages** 选项卡；
3. 点击 **连接到 Git**（Connect to Git）；
4. 授权并选择你的 GitHub 账号与仓库，点击 **开始设置**（Begin setup）。

### 步骤 3：填写构建配置（核心步骤）
在配置页面中，按如下方式设置以隔离构建产物（防止 `wrangler.toml`、`tests/`、`package.json` 等文件被公网访问）：
- **项目名称**：自定义，例如 `kaoyan-shuati`；
- **生产分支 (Production branch)**：`main`；
- **框架预设 (Framework preset)**：选择 **`None`**；
- **构建命令 (Build command)**：**`node scripts/build.mjs`**；
- **构建输出目录 (Build output directory)**：**`dist`**。

> 💡 建议同时在 **设置 -> 构建与部署** 中：
> - 关闭 **Web Analytics** 注入（避免与严格的纯 `'self'` CSP 策略冲突）；
> - 如无需自动创建 Preview 部署，可将 **Preview deployments** 设为 `None`，避免 Preview 环境缺少绑定或泄露配置；
> - 若自定义域名所在 Zone 开启了 **Rocket Loader** 或 **Browser Integrity Check**，请通过 Configuration Rule 仅针对本站点域名关闭，避免破坏 ES Modules 与 CSP。

### 步骤 4：保存并部署
点击底部的 **保存并部署**（Save and Deploy）按钮，Cloudflare 会自动运行 `node scripts/build.mjs` 并发布 `dist/` 到全球边缘节点。

---

## 第三阶段：开启 Cloudflare D1 账号登录与跨端自动云同步

本项目自带原生 Web Crypto 鉴权与 Serverless 同步接口（位于 `functions/`），无需第三方服务即可实现账号登录、跨端做题进度即时云同步。

### 步骤 1：在 Cloudflare 创建 D1 数据库
1. 进入 Cloudflare 控制台 -> **存储与数据库** -> **D1 SQL 数据库**；
2. 点击 **创建数据库**，名称填写：`kaoyan-quiz-db`；
3. 在该数据库的 **控制台** 选项卡运行 `functions/schema.sql` 中的建表与索引语句（或运行 `npx wrangler d1 execute kaoyan-quiz-db --remote --file=./functions/schema.sql`）。

### 步骤 2：在 Pages 项目中绑定 D1
1. 进入 **Workers 和 Pages** -> 选择你的 Pages 项目；
2. 点击 **设置** -> **函数** -> **D1 数据库绑定**；
3. 点击 **添加绑定**：
   - **变量名称 (Variable name)**：必须严格填写为 **`DB`**；
   - **D1 数据库 (D1 database)**：选择 `kaoyan-quiz-db`；
4. 点击 **保存**。

### 步骤 3：生成并配置高强度密钥（核心）
**严禁使用弱口令或示例字符串**。请在本地终端分别生成两段 256-bit 随机密钥：
```bash
# 生成 JWT_SECRET
openssl rand -base64 32

# 生成 ADMIN_SECRET
openssl rand -base64 32
```
在 Pages 项目的 **设置** -> **环境变量** 中，为 **Production** 环境以 **Secret（加密）** 类型添加：
- `JWT_SECRET`：上面生成的第 1 段随机密钥；
- `ADMIN_SECRET`：上面生成的第 2 段随机密钥（建议不少于 16 位字符）。

> ⚠️ **安全约束（Fail-Closed）**：生产环境**必须在环境变量同时配置 `JWT_SECRET` 与 `ADMIN_SECRET`**；仓库不提供任何内置默认密钥兜底，未配置时接口将返回 `500 CONFIG_ERROR` 并拒绝服务。修改密钥后需触发一次新部署方可生效。

---

## 第四阶段：手机 / iPad / 电脑跨端同步

1. **直接随开随刷**：在手机/iPad/电脑浏览器打开你的 Pages 域名，可添加至主屏幕以 PWA 全屏模式运行；
2. **免登录离线也能刷**：游客模式下进度保存在 `localStorage`，可随时导出/导入 JSON 备份；
3. **登录账号云漫游**：登录后自动按单题时间戳合并进度，并支持乐观锁防并发覆盖。

---

## 第五阶段：D1 迁移与发布运维清单

### 1. 本地预演与回归检查
```bash
# 运行全部 7 套零依赖单元测试
npm test

# 构建纯净 dist/ 并启动本地全栈模拟
npm run dev
```

### 2. 线上数据库迁移流程
1. **第一步：将线上 D1 快照备份到仓库目录之外（切勿提交 SQL 备份到 Git）**
   ```bash
   npx wrangler d1 export kaoyan-quiz-db --remote --output="$HOME/backups/kaoyan_quiz_backup_$(date +%Y%m%d).sql"
   ```
2. **第二步：执行幂等迁移脚本**
   - 从 `v37` 单主键升级至多题库复合主键时执行：
     ```bash
     npx wrangler d1 execute kaoyan-quiz-db --remote --file=./functions/migrations/001_add_bank_id.sql
     ```
   - 补齐限流与重置码索引时执行：
     ```bash
     npx wrangler d1 execute kaoyan-quiz-db --remote --file=./functions/migrations/002_indexes_and_constraints.sql
     ```
3. **第三步：推送代码触发 CI 与 Cloudflare Pages 部署**
   ```bash
   git push origin main
   ```

### 3. 应急回滚方案
若需回滚数据库，请使用备份在仓库外部的 SQL 快照文件恢复：
```bash
npx wrangler d1 execute kaoyan-quiz-db --remote --file="$HOME/backups/kaoyan_quiz_backup_YYYYMMDD.sql"
```
