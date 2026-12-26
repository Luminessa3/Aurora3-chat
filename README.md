# Aurora Chat

**Aurora Chat** 是一个零依赖、单进程的实时聊天社交平台：好友、群组、实时消息、系统公告与内置管理后台，原生支持中文 / English。
没有信息流、没有推荐、没有广告，消息只属于对话里的人。

**Aurora Chat** is a zero-dependency, single-process real-time chat platform: friends, groups, real-time messaging, system announcements and a built-in admin console, with native Chinese / English support.
No feed, no recommendations, no ads — messages belong only to the people in the conversation.

在线演示 / Live demo：**https://aurora3.traesite.cn** · License：MIT · Node.js ≥ 20

**中文** | [English](#english)

---

## 中文

### 简介

Aurora 是一个安静、私密的聊天空间，用原生 Node.js 与原生 JavaScript 手写而成：没有后端框架、没有前端框架、没有构建步骤、没有任何 npm 依赖，`node server.js` 就能跑起来。
代码结构刻意保持「一眼能看完」，方便阅读、审计和二次开发；安全实现（密码、限流、会话、上传、审计）的详细说明见 [Aurora-宣传文案.md](Aurora-宣传文案.md)。

### 功能

- **实时消息**：SSE 长连接推送，在线 / 输入状态，未读角点与标签页计数
- **消息操作**：回复引用、编辑（15 分钟）、撤回（2 分钟）、转发、复制、置顶、图片消息（PNG / JPG / WebP / GIF，≤ 2 MB）、会话内与全局搜索
- **关系与社群**：双向确认的好友系统、屏蔽、举报、群组（邀请 / 踢人 / 角色与禁言 / 公告 / 仅公告模式 / 转让 / 解散）
- **账号安全**：scrypt 加盐哈希、邮箱验证码注册与找回、管理员恢复码、改密即全端下线、双层登录限流、防账号枚举
- **管理后台**：用户与邀请码管理、内容审核、群组管理、系统公告、操作日志（CSV / JSON 导出）、系统运维与数据修复、账号安全面板
- **国际化**：中文 / English 一键切换，界面语言随用户资料持久化

### 技术栈

| 层 | 实现 |
| --- | --- |
| 后端 | Node.js 20 原生 `http`，自写极简路由，单文件 `server.js` |
| 实时 | Server-Sent Events（一次性票据鉴权） |
| 前端 | 原生 JavaScript / HTML / CSS，无构建、无依赖 |
| 存储 | JSON 快照 + 原子写盘 + 本地备份；可选 Upstash Redis REST 远程持久化 |
| 邮件 | EmailThing API（可选） |
| 人机验证 | MShield（可选） |

### 快速开始

环境要求：Node.js ≥ 20。无需 `npm install`。

```bash
git clone https://github.com/Luminessa3/Aurora3-chat.git
cd Aurora3-chat
npm start            # 等价于 node server.js
```

打开 http://localhost:8000 。首次启动会创建默认管理员 `admin / admin123`，请登录后立即修改密码。

### 配置

所有配置项均为可选，通过环境变量或项目根目录的 `secrets.json`（已被 `.gitignore` 排除，勿提交）提供：

| 环境变量 | `secrets.json` 字段 | 说明 |
| --- | --- | --- |
| `PORT` | — | 监听端口，默认 `8000` |
| `AURORA_DATA_DIR` | — | 数据目录；默认依次尝试 `~/.aurora-chat`、`./storage`、`/tmp/aurora-chat` |
| `SITE_URL` | `siteUrl` | 站点对外地址，用于邮件中的链接 |
| `EMAILTHING_TOKEN` | `emailthingToken` | EmailThing API 令牌；未配置则无法发送验证码邮件，可改用管理员生成的邀请码注册 |
| `EMAIL_FROM` | `emailFrom` | 发件人 |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | `upstashUrl` / `upstashToken` | 远程持久化；未配置则仅使用本地 JSON 文件 |
| `MSHIELD_SECRET` | — | 人机验证密钥；未配置则关闭人机验证 |

### 项目结构

```
server.js             后端：路由、鉴权、限流、SSE、存储、管理 API（单文件）
public/
  index.html          页面入口
  core.js             公共工具、i18n（A.t）、会话与状态管理
  app.js              主应用：会话列表、好友、群组、搜索
  chat.js             聊天视图：消息渲染、输入、回复、搜索
  admin.js            管理后台
  maintenance.js      维护页与数据修复
  styles.css          样式
  locales/en.js       英文语言包（中文为源语言，文案即键名）
scripts/snapshot.js   生成 seed-data.json 数据快照（可选）
build.sh / run.sh     部署脚本：build.sh 产出 dist/，run.sh 启动服务
```

### 国际化

中文是源语言，代码中的文案即翻译键名；英文语言包位于 `public/locales/en.js`，需在 `core.js` 之前加载。
语言判定顺序：本地存储 → 用户资料 → 浏览器语言。新增文案只需在 `en.js` 中补充对应键即可。

### 部署

```bash
sh build.sh          # 产出 dist/（server.js、public/、run.sh）
cd dist && ./run.sh  # exec node server.js
```

运行时数据写入 `AURORA_DATA_DIR`，不会修改程序文件；通过 `PORT` 指定监听端口（需绑定 `0.0.0.0`，默认已如此）。

### 已知限制

- 单实例、JSON 存储，适合几十到几百人的社群
- 无原生 App 与推送通知；无语音视频；非端到端加密（消息在服务端可读，以便管理审核）

### 许可证

[MIT](LICENSE) © 2026 Luminessa3

---

## English

### About

Aurora is a quiet, private chat space written in plain Node.js and vanilla JavaScript: no server framework, no frontend framework, no build step and no npm dependencies — `node server.js` is all it takes.
The codebase is deliberately kept small enough to read end to end, so it can be audited and adapted easily. A detailed write-up of the security design (passwords, rate limiting, sessions, uploads, audit logging) is available in [Aurora-宣传文案.md](Aurora-宣传文案.md) (Chinese).

### Features

- **Real-time messaging**: SSE push, presence / typing indicators, unread badges and tab-title counters
- **Message actions**: reply with quote, edit (15 min), recall (2 min), forward, copy, pin, image messages (PNG / JPG / WebP / GIF, ≤ 2 MB), per-conversation and global search
- **People & communities**: mutual-confirm friend system, blocking, reporting, groups (invite / kick / roles & mute / announcement / announcement-only mode / transfer / dissolve)
- **Account security**: salted scrypt hashes, email-code registration & recovery, admin recovery codes, log out everywhere on password change, two-layer login rate limiting, account-enumeration protection
- **Admin console**: users & invite codes, content moderation, group management, system announcements, audit log (CSV / JSON export), operations & data repair, account-security dashboard
- **i18n**: Chinese / English switch, persisted per user profile

### Tech Stack

| Layer | Implementation |
| --- | --- |
| Backend | Node.js 20 native `http`, hand-written minimal router, single `server.js` |
| Real-time | Server-Sent Events (one-time ticket authentication) |
| Frontend | Vanilla JavaScript / HTML / CSS, no build, no dependencies |
| Storage | JSON snapshot with atomic writes and local backup; optional Upstash Redis REST persistence |
| Email | EmailThing API (optional) |
| CAPTCHA | MShield (optional) |

### Getting Started

Requires Node.js ≥ 20. No `npm install` needed.

```bash
git clone https://github.com/Luminessa3/Aurora3-chat.git
cd Aurora3-chat
npm start            # same as: node server.js
```

Open http://localhost:8000 . On first start a default admin account `admin / admin123` is created — change the password immediately after logging in.

### Configuration

Every setting is optional and can be provided via environment variables or a `secrets.json` in the project root (excluded by `.gitignore` — never commit it):

| Environment variable | `secrets.json` key | Description |
| --- | --- | --- |
| `PORT` | — | Listening port, default `8000` |
| `AURORA_DATA_DIR` | — | Data directory; defaults try `~/.aurora-chat`, `./storage`, then `/tmp/aurora-chat` |
| `SITE_URL` | `siteUrl` | Public site URL used in email links |
| `EMAILTHING_TOKEN` | `emailthingToken` | EmailThing API token; without it no verification emails can be sent — register with an admin-generated invite code instead |
| `EMAIL_FROM` | `emailFrom` | From address |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | `upstashUrl` / `upstashToken` | Remote persistence; local JSON files only if unset |
| `MSHIELD_SECRET` | — | CAPTCHA secret; CAPTCHA disabled if unset |

### Project Structure

```
server.js             Backend: routing, auth, rate limiting, SSE, storage, admin API (single file)
public/
  index.html          Page entry
  core.js             Shared utilities, i18n (A.t), session & state
  app.js              Main app: conversation list, friends, groups, search
  chat.js             Chat view: rendering, input, replies, search
  admin.js            Admin console
  maintenance.js      Maintenance page & data repair
  styles.css          Styles
  locales/en.js       English locale (Chinese is the source language; text is the key)
scripts/snapshot.js   Generates the optional seed-data.json snapshot
build.sh / run.sh     Deployment scripts: build.sh produces dist/, run.sh starts the server
```

### Internationalization

Chinese is the source language — text in code doubles as the translation key. The English locale lives in `public/locales/en.js` and must be loaded before `core.js`.
Language resolution order: local storage → user profile → browser language. Adding a new string only requires adding its key to `en.js`.

### Deployment

```bash
sh build.sh          # produces dist/ (server.js, public/, run.sh)
cd dist && ./run.sh  # exec node server.js
```

Runtime data is written to `AURORA_DATA_DIR` and never touches program files. Use `PORT` to set the listening port (the server binds to `0.0.0.0` by default).

### Known Limitations

- Single instance with JSON storage — suited to communities of tens to a few hundred people
- No native app or push notifications; no voice / video; no end-to-end encryption (messages are readable server-side for moderation)

### License

[MIT](LICENSE) © 2026 Luminessa3
