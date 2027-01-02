'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const net = require('net');

const PORT = Number(process.env.PORT) || 8000;
const PUBLIC_DIR = path.join(__dirname, 'public');

// 部署时间由构建脚本写入，运行时长按“当前时间 - 部署时间”计算，容器重启不会归零
function readDeployStamp() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'deploy-time.txt'), 'utf8').trim();
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 1600000000) return seconds * 1000;
  } catch (err) {
    /* local dev without stamp */
  }
  return null;
}
const DEPLOYED_AT = readDeployStamp() || Date.now();

// 数据目录优先使用持久化位置，避免重新部署后丢失用户与聊天记录
function resolveDataDir() {
  const candidates = [
    process.env.AURORA_DATA_DIR,
    path.join(os.homedir() || '', '.aurora-chat'),
    path.join(process.cwd(), 'storage'),
    path.join(process.env.TMPDIR || '/tmp', 'aurora-chat'),
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch (err) {
      /* try next candidate */
    }
  }
  return path.join(process.env.TMPDIR || '/tmp', 'aurora-chat');
}
const DATA_DIR = resolveDataDir();
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const BACKUP_FILE = path.join(DATA_DIR, 'data.backup.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const RECALL_WINDOW = 2 * 60 * 1000;
const EDIT_WINDOW = 15 * 60 * 1000;

const AVATARS = [
  ['#0f766e', '#84a98c'],
  ['#b45309', '#e0a458'],
  ['#4d7c0f', '#a3b18a'],
  ['#9a3412', '#e07a5f'],
  ['#a16207', '#d4a373'],
  ['#155e75', '#84a98c'],
  ['#7c6f3d', '#c2b280'],
  ['#be123c', '#e5989b'],
];

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

let db = {
  users: [],
  friendships: [],
  groups: [],
  messages: [],
  sessions: {},
  sessionTimes: {},
  sessionMeta: {},
  mediaIndex: {},
  reads: {},
  audit: [],
  moderation: [],
  prefs: {},
  pending: {},
  invites: [],
  blocks: [],
  reports: [],
  settings: {
    registrationEnabled: true,
    registrationMode: 'open',
    maintenance: false,
    announcement: '',
    maxGroupSize: 200,
    sensitiveWords: [],
    ipBans: [],
  },
  meta: { createdAt: Date.now(), seeded: false },
};
let saveTimer = null;
let dirty = false;

function scheduleSave() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistNow();
  }, 400);
}

function persistNow() {
  dirty = false;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const payload = JSON.stringify(db);
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, payload);
    fs.renameSync(tmp, DATA_FILE);
    try {
      fs.writeFileSync(BACKUP_FILE, payload);
    } catch (err) {
      /* backup is best-effort */
    }
    scheduleRemoteSave();
  } catch (err) {
    console.error('[storage] save failed:', err.message);
  }
}

function loadStorage() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const source = fs.existsSync(DATA_FILE) ? DATA_FILE : fs.existsSync(BACKUP_FILE) ? BACKUP_FILE : '';
    if (!source) return false;
    const parsed = JSON.parse(fs.readFileSync(source, 'utf8'));
    if (!parsed || !Array.isArray(parsed.users)) return false;
    db = Object.assign(db, parsed);
    db.reads = db.reads || {};
    db.audit = db.audit || [];
    db.moderation = db.moderation || [];
    db.prefs = db.prefs || {};
    db.pending = db.pending || {};
    db.invites = db.invites || [];
    db.blocks = db.blocks || [];
    db.reports = db.reports || [];
    db.sessions = db.sessions || {};
    db.sessionMeta = db.sessionMeta || {};
    db.mediaIndex = db.mediaIndex || {};
    db.settings = Object.assign(
      { registrationEnabled: true, registrationMode: 'open', maintenance: false, announcement: '', maxGroupSize: 200, sensitiveWords: [], ipBans: [] },
      db.settings || {}
    );
    if (!Array.isArray(db.settings.sensitiveWords)) db.settings.sensitiveWords = [];
    if (!Array.isArray(db.settings.ipBans)) db.settings.ipBans = [];
    if (!['open', 'invite', 'closed'].includes(db.settings.registrationMode)) db.settings.registrationMode = 'open';
    console.log('[storage] loaded', db.users.length, 'users from', source);
    return true;
  } catch (err) {
    console.error('[storage] load failed:', err.message);
    return false;
  }
}

function migrateLegacyDataDir() {  const legacy = path.join(process.env.TMPDIR || '/tmp', 'aurora-chat');
  if (path.resolve(legacy) === path.resolve(DATA_DIR)) return;
  const legacyFile = path.join(legacy, 'data.json');
  try {
    if (!fs.existsSync(legacyFile) || fs.existsSync(DATA_FILE)) return;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.copyFileSync(legacyFile, DATA_FILE);
    const legacyUploads = path.join(legacy, 'uploads');
    if (fs.existsSync(legacyUploads)) fs.cpSync(legacyUploads, UPLOAD_DIR, { recursive: true });
    console.log('[storage] migrated legacy data from', legacy);
  } catch (err) {
    console.error('[storage] legacy migration failed:', err.message);
  }
}

// 首次启动时导入随源码打包的数据快照（部署前由 scripts/snapshot.js 生成）
function importSeedSnapshot() {
  const file = path.join(__dirname, 'seed-data.json');
  try {
    if (!fs.existsSync(file)) return false;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const snapshot = parsed && Array.isArray(parsed.backup && parsed.backup.users) ? parsed.backup : parsed;
    if (!snapshot || !Array.isArray(snapshot.users) || !snapshot.users.length) return false;
    db.users = snapshot.users.map((u) => Object.assign({}, u));
    db.groups = Array.isArray(snapshot.groups) ? snapshot.groups.map((g) => Object.assign({}, g)) : [];
    db.messages = Array.isArray(snapshot.messages) ? snapshot.messages.map((m) => Object.assign({}, m)) : [];
    db.friendships = Array.isArray(snapshot.friendships) ? snapshot.friendships.map((f) => Object.assign({}, f)) : [];
    db.settings = Object.assign(db.settings, snapshot.settings || {});
    db.audit = Array.isArray(snapshot.audit) ? snapshot.audit : [];
    db.invites = Array.isArray(snapshot.invites) ? snapshot.invites : [];
    db.reads = {};
    db.prefs = {};
    db.sessions = {};
    db.sessionMeta = {};
    db.mediaIndex = {};
    db.moderation = [];
    db.blocks = [];
    db.reports = [];
    db.meta = Object.assign({}, snapshot.meta || {}, {
      seeded: true,
      demoPurged: true,
      restoredAt: now(),
      importedFromSeed: true,
    });
    persistNow();
    console.log('[storage] imported seed snapshot:', db.users.length, 'users,', db.messages.length, 'messages');
    return true;
  } catch (err) {
    console.error('[storage] seed snapshot import failed:', err.message);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const now = () => Date.now();
const uid = (prefix) => prefix + now().toString(36) + crypto.randomBytes(3).toString('hex');

// 查询参数兼容中文：前端对非 ASCII 搜索词使用 base64url 编码，避免代理层拒绝百分号编码
function queryParam(url, key) {
  const raw = url.searchParams.get(key);
  if (raw == null) return '';
  if (raw.startsWith('b64.')) {
    try {
      return Buffer.from(raw.slice(4), 'base64').toString('utf8');
    } catch (err) {
      return '';
    }
  }
  return raw;
}

// ---------------------------------------------------------------------------
// 邮件（EmailThing）
// ---------------------------------------------------------------------------
const SECRETS = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'secrets.json'), 'utf8'));
  } catch (err) {
    return {};
  }
})();
const EMAILTHING_TOKEN = process.env.EMAILTHING_TOKEN || SECRETS.emailthingToken || '';
const EMAIL_FROM = process.env.EMAIL_FROM || SECRETS.emailFrom || 'Aurora <send@sam03.org>';
const SITE_URL = process.env.SITE_URL || SECRETS.siteUrl || 'https://aurora3.traesite.cn';

// 远程持久化（Upstash Redis REST）：容器重启后从远程库恢复
const UPSTASH_URL = String(process.env.UPSTASH_REDIS_REST_URL || SECRETS.upstashUrl || '').replace(/\/+$/, '');
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || SECRETS.upstashToken || '';
const REMOTE_DB_KEY = SECRETS.upstashKey || 'aurora:db';
const remoteEnabled = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
let remoteTimer = null;
let remoteInFlight = false;
// 远程库读取失败（网络/鉴权/格式错误）时为 true：此时禁止用本地空库覆盖远程数据
let remoteLoadFailed = false;
let remoteFailures = 0;

function remoteSet(payload) {
  if (!remoteEnabled) return;
  if (remoteInFlight) {
    scheduleRemoteSave();
    return;
  }
  remoteInFlight = true;
  fetch(`${UPSTASH_URL}/set/${encodeURIComponent(REMOTE_DB_KEY)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'text/plain' },
    body: payload,
  })
    .then((res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      remoteFailures = 0;
    })
    .catch((err) => {
      remoteFailures += 1;
      console.error('[remote] save failed:', err.message);
      setTimeout(scheduleRemoteSave, Math.min(60000, 5000 * remoteFailures));
    })
    .finally(() => {
      remoteInFlight = false;
    });
}

function scheduleRemoteSave() {
  // 远程读取失败后禁止推送，否则本地空库/旧库会覆盖远程数据
  if (!remoteEnabled || remoteLoadFailed || remoteTimer) return;
  remoteTimer = setTimeout(() => {
    remoteTimer = null;
    remoteSet(JSON.stringify(db));
  }, 5000);
}

// 退出前把内存里的最新数据同步到远程（若已有保存在进行中，等它结束后再发最新快照）
function flushRemote() {
  return new Promise((resolve) => {
    if (!remoteEnabled || remoteLoadFailed) return resolve();
    if (remoteTimer) {
      clearTimeout(remoteTimer);
      remoteTimer = null;
    }
    const send = () => {
      remoteInFlight = true;
      fetch(`${UPSTASH_URL}/set/${encodeURIComponent(REMOTE_DB_KEY)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'text/plain' },
        body: JSON.stringify(db),
      })
        .then((res) => {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          console.log('[remote] flushed on shutdown');
        })
        .catch((err) => console.error('[remote] flush failed:', err.message))
        .finally(() => {
          remoteInFlight = false;
          resolve();
        });
    };
    const wait = () => (remoteInFlight ? setTimeout(wait, 50) : send());
    wait();
  });
}

async function loadRemote() {
  if (!remoteEnabled) return false;
  try {
    const res = await fetch(`${UPSTASH_URL}/get/${encodeURIComponent(REMOTE_DB_KEY)}`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data || !data.result) {
      console.log('[remote] empty database');
      return false;
    }
    const parsed = JSON.parse(data.result);
    if (!parsed || !Array.isArray(parsed.users)) {
      // 远程内容不符合预期，宁可不用也不能被本地默认数据覆盖
      remoteLoadFailed = true;
      return false;
    }
    db = Object.assign(db, parsed);
    db.reads = db.reads || {};
    db.audit = db.audit || [];
    db.moderation = db.moderation || [];
    db.prefs = db.prefs || {};
    db.pending = db.pending || {};
    db.invites = db.invites || [];
    db.blocks = db.blocks || [];
    db.reports = db.reports || [];
    db.sessions = db.sessions || {};
    db.sessionMeta = db.sessionMeta || {};
    db.mediaIndex = db.mediaIndex || {};
    db.settings = Object.assign(
      { registrationEnabled: true, registrationMode: 'open', maintenance: false, announcement: '', maxGroupSize: 200, sensitiveWords: [], ipBans: [] },
      db.settings || {}
    );
    if (!Array.isArray(db.settings.sensitiveWords)) db.settings.sensitiveWords = [];
    if (!Array.isArray(db.settings.ipBans)) db.settings.ipBans = [];
    if (!['open', 'invite', 'closed'].includes(db.settings.registrationMode)) db.settings.registrationMode = 'open';
    persistNow();
    console.log('[remote] loaded', db.users.length, 'users,', db.messages.length, 'messages');
    return true;
  } catch (err) {
    console.error('[remote] load failed:', err.message);
    remoteLoadFailed = true;
    return false;
  }
}

// ---------------------------------------------------------------------------
// 媒体持久化：上传文件写入远程存储，避免重新部署后头像/图片丢失
// ---------------------------------------------------------------------------
const REMOTE_MEDIA_PREFIX = 'aurora:media:';
// 媒体总配额（本地与远程镜像共用；超出后按时间淘汰最旧文件）
const MEDIA_QUOTA_BYTES = 64 * 1024 * 1024;

function remoteMediaSet(name, buffer) {
  if (!remoteEnabled) return;
  const key = REMOTE_MEDIA_PREFIX + name;
  fetch(`${UPSTASH_URL}/set/${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'text/plain' },
    body: buffer.toString('base64'),
  }).catch((err) => console.error('[remote] media save failed:', err.message));
}

function remoteMediaDel(name) {
  if (!remoteEnabled) return;
  const key = REMOTE_MEDIA_PREFIX + name;
  // Upstash REST 的删除命令只接受 GET / POST，使用 DELETE 方法会返回 405
  fetch(`${UPSTASH_URL}/del/${encodeURIComponent(key)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
  })
    .then((res) => {
      if (!res.ok) console.error('[remote] media delete failed: HTTP ' + res.status);
    })
    .catch((err) => console.error('[remote] media delete failed:', err.message));
}

async function remoteMediaGet(name) {
  if (!remoteEnabled) return null;
  try {
    const res = await fetch(`${UPSTASH_URL}/get/${encodeURIComponent(REMOTE_MEDIA_PREFIX + name)}`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.result) return null;
    const buffer = Buffer.from(String(data.result), 'base64');
    return buffer.length ? buffer : null;
  } catch (err) {
    console.error('[remote] media load failed:', err.message);
    return null;
  }
}

function rememberMedia(name, size) {
  db.mediaIndex = db.mediaIndex || {};
  db.mediaIndex[name] = { size, ts: now() };
  const entries = Object.keys(db.mediaIndex)
    .map((key) => [key, db.mediaIndex[key]])
    .sort((a, b) => a[1].ts - b[1].ts);
  let total = entries.reduce((sum, [, meta]) => sum + (meta.size || 0), 0);
  while (total > MEDIA_QUOTA_BYTES && entries.length > 1) {
    const [old, meta] = entries.shift();
    total -= meta.size || 0;
    delete db.mediaIndex[old];
    remoteMediaDel(old);
    try {
      fs.unlinkSync(path.join(UPLOAD_DIR, old));
    } catch (err) {
      /* already gone */
    }
  }
  scheduleSave();
}

// SMTP 对单行长度有限制（RFC5321 998 字节），纯文本按 76 列硬折行
function wrapPlain(text, width) {
  const limit = width || 76;
  return String(text || '')
    .split('\n')
    .map((line) => {
      if (line.length <= limit) return line;
      const parts = [];
      let rest = line;
      while (rest.length > limit) {
        let cut = rest.lastIndexOf(' ', limit);
        if (cut < limit * 0.5) cut = limit;
        parts.push(rest.slice(0, cut));
        rest = rest.slice(cut).replace(/^ /, '');
      }
      parts.push(rest);
      return parts.join('\n');
    })
    .join('\n');
}

async function sendEmail(options) {
  if (!EMAILTHING_TOKEN) return false;
  const payload = Object.assign({ from: EMAIL_FROM }, options);
  if (payload.text) payload.text = wrapPlain(payload.text);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch('https://api.emailthing.app/api/v0/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + EMAILTHING_TOKEN },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (res.ok) return true;
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      console.error('[mail] send failed:', res.status, detail);
      // 4xx（除限流外）说明请求本身有问题，重试无意义
      if (res.status >= 400 && res.status < 500 && res.status !== 429) return false;
    } catch (err) {
      const cause = err && err.cause ? ' · ' + err.cause.message : '';
      console.error('[mail] send error (attempt ' + attempt + '):', err.message + cause);
    } finally {
      clearTimeout(timer);
    }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
  }
  return false;
}

function sendWelcomeEmail(user) {
  if (!user || !user.email || user.welcomeEmailSent || !EMAILTHING_TOKEN) return;
  if ((user.welcomeEmailAttempts || 0) >= 3) return;
  user.welcomeEmailAttempts = (user.welcomeEmailAttempts || 0) + 1;
  const name = String(user.nickname || user.username).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const text = `${user.nickname}，欢迎加入 Aurora！\n\n你的账号已经可以正常使用：\n· 在通讯录搜索用户名即可添加好友\n· 左侧搜索框可检索联系人和历史聊天记录\n· 点好友或群头像，可置顶会话、免打扰\n\n我已经在 Aurora 里给你发了一条欢迎私信，有问题或 BUG 反馈，直接回复 Aurora 就好。\n${SITE_URL}`;
  const html = `<div style="font-family:sans-serif;padding:24px;background:#f6f4ee"><div style="max-width:480px;margin:auto;background:#fff;padding:24px;border-radius:12px"><h2 style="color:#0f766e;margin:0 0 12px">欢迎加入 Aurora</h2><p style="color:#444;line-height:1.8">${name}，你的账号已可用。在通讯录搜索用户名即可添加好友，左侧搜索框可检索联系人和聊天记录，点好友或群头像可置顶、免打扰。</p><p style="color:#444;line-height:1.8">我已经在 Aurora 里给你发了一条欢迎私信，有问题或 BUG 反馈，直接回复 Aurora 就好。</p><p style="margin:18px 0"><a href="${SITE_URL}" style="background:#0f766e;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">进入 Aurora</a></p><p style="color:#888;font-size:12px">此邮件由系统发送。</p></div></div>`;
  sendEmail({ to: [user.email], subject: `欢迎加入 Aurora，${user.nickname}`, text, html }).then((ok) => {
    if (ok) {
      user.welcomeEmailSent = true;
      console.log('[mail] welcome sent to', user.username);
    } else {
      console.error('[mail] welcome email pending retry:', user.username);
    }
    scheduleSave();
  });
}

// 欢迎邮件发送失败（网络抖动等）时自动补发，每封最多尝试 3 次
function retryPendingWelcomeEmails() {
  if (!EMAILTHING_TOKEN) return;
  for (const user of db.users) {
    if (!user.email || user.welcomeEmailSent) continue;
    if ((user.welcomeEmailAttempts || 0) >= 3) continue;
    sendWelcomeEmail(user);
  }
}

// ---------------------------------------------------------------------------
// 注册邮箱验证码
// ---------------------------------------------------------------------------
const VERIFY_CODE_TTL = 10 * 60 * 1000;

function maskEmail(email) {
  const [name, domain] = String(email).split('@');
  if (!domain) return String(email);
  return name.slice(0, 2) + '***@' + domain;
}

function sendVerificationEmail(email, code, nickname) {
  const name = String(nickname || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const text = `${nickname}，欢迎加入 Aurora。\n\n你的注册验证码是：${code}\n10 分钟内有效。如果这不是你本人的操作，请忽略本邮件。`;
  const html = `<div style="font-family:sans-serif;padding:24px;background:#f6f4ee"><div style="max-width:480px;margin:auto;background:#fff;padding:24px;border-radius:12px"><h2 style="color:#0f766e;margin:0 0 12px">验证你的邮箱</h2><p style="color:#444;line-height:1.8">${name}，欢迎加入 Aurora。请在注册页面输入下面的验证码：</p><p style="font-size:28px;font-weight:700;color:#0f766e;letter-spacing:4px;margin:16px 0">${code}</p><p style="color:#888;font-size:12px">10 分钟内有效。如果这不是你本人的操作，请忽略本邮件。</p></div></div>`;
  return sendEmail({ to: [email], subject: 'Aurora 注册验证码', text, html });
}

const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const makePassword = (password) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: hashPassword(password, salt) };
};
// 用户名不存在时也做一次等价的哈希运算，避免通过响应耗时枚举账号
const DUMMY_SALT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
function dummyPasswordCheck(password) {
  crypto.scryptSync(String(password || '').slice(0, 72), DUMMY_SALT, 64);
}

// 常见弱密码：注册、重置、改密时统一拦截
const WEAK_PASSWORDS = new Set([
  '123456', '1234567', '12345678', '123456789', '1234567890', '111111', '000000', '666666', '888888',
  'password', 'passw0rd', 'qwerty', 'qwerty123', 'abc123', 'abc123456', 'iloveyou', 'admin123', 'root123',
  'aaaaaa', '123123', '112233', '1qaz2wsx', 'qwe123', 'asd123', 'zxcvbnm', 'woaini', 'woaini1314',
  '5201314', '147258', '987654321', 'a123456', 'aa123456', 'admin888', 'letmein', 'welcome',
]);
function weakPasswordReason(password, username) {
  const pwd = String(password || '');
  const lower = pwd.toLowerCase();
  if (pwd.length < 6) return '密码至少 6 位';
  if (pwd.length > 72) return '密码不能超过 72 位';
  if (WEAK_PASSWORDS.has(lower)) return '这个密码太常见了，换一个更安全的';
  const name = String(username || '').toLowerCase();
  if (name && name.length >= 3 && lower.includes(name)) return '密码不能包含用户名';
  if (/^(\d)\1{5,}$/.test(pwd)) return '密码不能是重复字符';
  if (/^\d+$/.test(pwd) && pwd.length < 10) return '纯数字密码至少 10 位';
  return '';
}
const MEDIA_URL_RE = /^\/api\/media\/[A-Za-z0-9_.-]+$/;
// 校验文件头，避免把任意内容伪装成图片上传
function isRealImage(buffer, ext) {
  if (!buffer || buffer.length < 12) return false;
  if (ext === 'png') return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  if (ext === 'jpg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (ext === 'gif') return buffer.slice(0, 4).toString('ascii') === 'GIF8';
  if (ext === 'webp') return buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
  return false;
}

// 保存前端上传的 Base64 图片，返回可访问的媒体地址
function saveDataImage(data) {
  const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(data || ''));
  if (!match) return '';
  const ext = match[1] === 'jpeg' || match[1] === 'jpg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) return '';
  if (!isRealImage(buffer, ext)) return '';
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const name = uid('img') + '.' + ext;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buffer);
  remoteMediaSet(name, buffer);
  rememberMedia(name, buffer.length);
  return '/api/media/' + name;
}

function getUser(id) {
  return db.users.find((u) => u.id === id) || null;
}
function getUserByUsername(username) {
  const key = String(username || '').trim().toLowerCase();
  return db.users.find((u) => u.username.toLowerCase() === key) || null;
}
function nicknameTaken(nickname, exceptId) {
  const key = String(nickname || '').trim().toLowerCase();
  if (!key) return false;
  return db.users.some((u) => u.id !== exceptId && String(u.nickname || '').trim().toLowerCase() === key);
}
// 保留名称：用户名或昵称中含以下片段的一律拒绝注册与修改（管理员账号例外）
const RESERVED_NAME_PARTS = ['Anonyのmous', 'Anonymous', '系统管理员', '管理员'];
// 形近字符折叠表：防止用全角、西里尔/希腊字母、数字等变体绕过保留名检查
const NAME_CONFUSABLES = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ѕ: 's', ѵ: 'v',
  ԁ: 'd', ց: 'g', һ: 'h', ј: 'j', к: 'k', м: 'm', т: 't', в: 'b', н: 'n',
  α: 'a', ε: 'e', ο: 'o', ρ: 'p', ν: 'n', υ: 'y', χ: 'x', ι: 'i', κ: 'k', τ: 't',
  '0': 'o', '1': 'i', '2': 'z', '3': 'e', '4': 'a', '5': 's', '6': 'g', '7': 't', '8': 'b', '9': 'g',
  '@': 'a', $: 's',
  員: '员', 統: '统',
};
const NAME_CONFUSABLE_RE = new RegExp('[' + Object.keys(NAME_CONFUSABLES).join('') + ']', 'g');
const NAME_COMBINING_RE = /[\u0300-\u036f]/g;
const NAME_SEPARATORS_RE = /[\s\u200b-\u200f\u2060\ufeff\u00b7\u2022\u2027\u30fb\uff65\-_.,，。、|"'`/\\*~^()（）[\]【】<>《》{}]/g;

function normalizeName(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(NAME_COMBINING_RE, '')
    .replace(/[のノ]/g, '')
    .replace(NAME_SEPARATORS_RE, '')
    .replace(/rn/g, 'm')
    .replace(NAME_CONFUSABLE_RE, (ch) => NAME_CONFUSABLES[ch]);
}

function reservedNameHit(value) {
  const text = normalizeName(value);
  if (!text) return false;
  return RESERVED_NAME_PARTS.some((part) => text.includes(normalizeName(part)));
}
function reservedNameReason() {
  return '用户名或昵称不能包含「' + RESERVED_NAME_PARTS.join('」「') + '」等保留名称';
}
function getGroup(id) {
  return db.groups.find((g) => g.id === id) || null;
}
function getFriendship(a, b) {
  return db.friendships.find(
    (f) => (f.userA === a && f.userB === b) || (f.userA === b && f.userB === a)
  ) || null;
}
function areFriends(a, b) {
  const f = getFriendship(a, b);
  return !!(f && f.status === 'accepted');
}
function isOnline(userId) {
  const set = clients.get(userId);
  return !!(set && set.size > 0);
}
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    nickname: u.nickname,
    bio: u.bio || '',
    avatar: u.avatar,
    role: u.role,
    banned: !!u.banned,
    createdAt: u.createdAt,
    online: isOnline(u.id),
    lastSeen: u.lastSeen || u.createdAt,
    avatarUrl: u.avatarUrl || '',
    locale: u.locale || '',
  };
}
function publicSettings() {
  const s = db.settings || {};
  return {
    registrationEnabled: s.registrationMode !== 'closed' && s.registrationEnabled !== false,
    registrationMode: ['open', 'invite', 'closed'].includes(s.registrationMode) ? s.registrationMode : 'open',
    maintenance: !!s.maintenance,
    announcement: s.announcement || '',
    maxGroupSize: Number(s.maxGroupSize) || 200,
  };
}
function conversationMeta(convId) {
  if (!convId) return { type: 'unknown', title: '未知会话', avatar: 0 };
  if (convId.startsWith('g_')) {
    const g = getGroup(convId.slice(2));
    return {
      type: 'group',
      title: g ? g.name : '已解散群组',
      avatar: g ? g.avatar : 0,
      avatarUrl: g ? g.avatarUrl || '' : '',
      groupId: g ? g.id : null,
    };
  }
  if (convId.startsWith('d_')) {
    const ids = convId.slice(2).split('_');
    const users = ids.map((id) => getUser(id)).filter(Boolean);
    const rep = users.find((u) => u.avatarUrl) || users[0] || null;
    return {
      type: 'direct',
      title: ids.map((id) => (getUser(id) || {}).nickname || '已注销用户').join(' · '),
      avatar: rep ? rep.avatar : 0,
      avatarUrl: rep ? rep.avatarUrl || '' : '',
      userIds: ids,
    };
  }
  return { type: 'unknown', title: convId, avatar: 0, avatarUrl: '' };
}
function groupAvatar(g) {
  return { emoji: g.emoji || '', color: g.avatar };
}
function directConvId(a, b) {
  return 'd_' + [a, b].sort().join('_');
}
function conversationParticipants(convId) {
  if (convId.startsWith('g_')) {
    const g = getGroup(convId.slice(2));
    return g ? g.memberIds.slice() : [];
  }
  if (convId.startsWith('d_')) {
    const [a, b] = convId.slice(2).split('_');
    return [a, b];
  }
  return [];
}
function canAccessConversation(userId, convId) {
  const user = getUser(userId);
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (convId.startsWith('g_')) {
    const g = getGroup(convId.slice(2));
    return !!(g && g.memberIds.includes(userId));
  }
  if (convId.startsWith('d_')) {
    const [a, b] = convId.slice(2).split('_');
    if (a !== userId && b !== userId) return false;
    if (blockedEitherWay(a, b)) return false;
    const other = getUser(a === userId ? b : a);
    if (other && other.role === 'admin') return true;
    return areFriends(a, b);
  }
  return false;
}
function lastMessageOf(convId) {
  for (let i = db.messages.length - 1; i >= 0; i--) {
    const m = db.messages[i];
    if (m.conversationId !== convId || m.deleted || m.recalled) continue;
    return m;
  }
  return null;
}
function pinnedMessageOf(convId) {
  for (let i = db.messages.length - 1; i >= 0; i--) {
    const m = db.messages[i];
    if (m.conversationId !== convId || m.deleted || m.recalled || !m.pinned) continue;
    const sender = getUser(m.senderId);
    return {
      id: m.id,
      text: String(m.text || (m.imageUrl ? '[图片]' : '')).slice(0, 200),
      createdAt: m.createdAt,
      senderNickname: sender ? sender.nickname : '已注销用户',
    };
  }
  return null;
}
function unreadCount(userId, convId) {
  const lastRead = (db.reads[userId] && db.reads[userId][convId]) || 0;
  let count = 0;
  for (const m of db.messages) {
    if (m.conversationId !== convId) continue;
    if (m.senderId === userId || m.deleted || m.recalled) continue;
    if (m.createdAt > lastRead) count++;
  }
  return count;
}
function previewOf(m) {
  if (!m) return null;
  if (m.deleted) return { text: '消息已删除', deleted: true };
  const sender = getUser(m.senderId);
  const name = sender ? sender.nickname : '已注销用户';
  if (m.recalled) return { text: name + ' 撤回了一条消息', recalled: true };
  const body = m.imageUrl ? '[图片]' : m.text;
  return { text: (m.announcement ? '公告：' : '') + body, senderId: m.senderId, senderNickname: name };
}
function serializeMessage(m) {
  const sender = getUser(m.senderId);
  return {
    id: m.id,
    conversationId: m.conversationId,
    senderId: m.senderId,
    senderNickname: sender ? sender.nickname : '已注销用户',
    senderAvatar: sender ? sender.avatar : 0,
    senderAvatarUrl: sender ? sender.avatarUrl || '' : '',
    text: m.deleted ? '' : String(m.text || ''),
    imageUrl: m.deleted ? '' : m.imageUrl || '',
    type: m.imageUrl ? 'image' : 'text',
    createdAt: m.createdAt,
    recalled: !!m.recalled,
    deleted: !!m.deleted,
    editedAt: m.editedAt || 0,
    mentionIds: Array.isArray(m.mentionIds) ? m.mentionIds : [],
    announcement: !!m.announcement,
    forwardedFrom: m.forwardedFrom || '',
    replyTo: m.replyTo || null,
    releaseVersion: m.releaseVersion || '',
    pinned: !!m.pinned,
  };
}
function userPrefs(userId) {
  if (!db.prefs[userId]) db.prefs[userId] = { pins: [], mutes: [] };
  if (!Array.isArray(db.prefs[userId].pins)) db.prefs[userId].pins = [];
  if (!Array.isArray(db.prefs[userId].mutes)) db.prefs[userId].mutes = [];
  return db.prefs[userId];
}
const isPinned = (userId, convId) => userPrefs(userId).pins.includes(convId);
const isMuted = (userId, convId) => userPrefs(userId).mutes.includes(convId);

function buildConversation(convId, viewerId) {
  if (!canAccessConversation(viewerId, convId)) return null;
  const last = lastMessageOf(convId);
  const unread = unreadCount(viewerId, convId);
  const preview = previewOf(last);
  if (convId.startsWith('g_')) {
    const g = getGroup(convId.slice(2));
    if (!g) return null;
    let onlineCount = 0;
    for (const id of g.memberIds) if (isOnline(id)) onlineCount++;
    let announcement = null;
    for (let i = db.messages.length - 1; i >= 0; i--) {
      const m = db.messages[i];
      if (m.conversationId !== convId || m.deleted || m.recalled || !m.announcement) continue;
      announcement = {
        id: m.id,
        text: String(m.text || '').slice(0, 300),
        createdAt: m.createdAt,
        senderNickname: (getUser(m.senderId) || {}).nickname || '管理员',
      };
      break;
    }
    return {
      id: convId,
      type: 'group',
      title: g.name,
      subtitle: g.memberIds.length + ' 位成员',
      description: g.description,
      avatar: g.avatar,
      emoji: g.emoji || '',
      avatarUrl: g.avatarUrl || '',
      groupId: g.id,
      owner: g.ownerId,
      memberCount: g.memberIds.length,
      onlineCount,
      peerId: null,
      announcementOnly: Boolean(g.system || g.announcementOnly || g.id === 'gnotice'),
      announcement,
      pinnedMessage: pinnedMessageOf(convId),
      lastMessage: preview ? Object.assign({ createdAt: last.createdAt }, preview) : null,
      unread,
      pinned: isPinned(viewerId, convId),
      muted: isMuted(viewerId, convId),
      updatedAt: last ? last.createdAt : g.createdAt,
    };
  }
  const [a, b] = convId.slice(2).split('_');
  const peerId = a === viewerId ? b : a;
  const peer = getUser(peerId);
  if (!peer) return null;
  const viewer = getUser(viewerId);
  if (!viewer || (viewer.role !== 'admin' && peer.role !== 'admin' && !areFriends(viewerId, peerId))) return null;
  return {
    id: convId,
    type: 'direct',
    title: peer.nickname,
    subtitle: '@' + peer.username,
    description: peer.bio || '',
    avatar: peer.avatar,
    emoji: '',
    avatarUrl: peer.avatarUrl || '',
    peerId: peer.id,
    memberCount: 2,
    onlineCount: isOnline(peer.id) ? 1 : 0,
    pinnedMessage: pinnedMessageOf(convId),
    lastMessage: preview ? Object.assign({ createdAt: last.createdAt }, preview) : null,
    unread,
    pinned: isPinned(viewerId, convId),
    muted: isMuted(viewerId, convId),
    updatedAt: last ? last.createdAt : 0,
  };
}
function userConversations(userId) {
  const list = [];
  const seen = new Set();
  for (const g of db.groups) {
    if (!g.memberIds.includes(userId)) continue;
    const c = buildConversation('g_' + g.id, userId);
    if (c) {
      list.push(c);
      seen.add(c.id);
    }
  }
  for (const f of db.friendships) {
    if (f.status !== 'accepted') continue;
    if (f.userA !== userId && f.userB !== userId) continue;
    const convId = directConvId(f.userA, f.userB);
    if (seen.has(convId)) continue;
    const c = buildConversation(convId, userId);
    if (c) {
      list.push(c);
      seen.add(convId);
    }
  }
  for (const m of db.messages) {
    if (!m.conversationId.startsWith('d_') || seen.has(m.conversationId)) continue;
    const [a, b] = m.conversationId.slice(2).split('_');
    if (a !== userId && b !== userId) continue;
    const c = buildConversation(m.conversationId, userId);
    if (c) {
      list.push(c);
      seen.add(m.conversationId);
    }
  }
  list.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title, 'zh'));
  return list;
}
function totalUnread(userId) {
  let total = 0;
  for (const c of userConversations(userId)) total += c.unread;
  return total;
}
function audit(actor, action, target, detail) {
  db.audit.unshift({
    id: uid('a_'),
    actorId: actor.id,
    actorName: actor.nickname,
    action,
    target: target || '',
    detail: detail || '',
    createdAt: now(),
  });
  if (db.audit.length > 300) db.audit.length = 300;
  scheduleSave();
}

// 敏感词命中检测（管理员不受限制）
function sensitiveWordIn(text) {
  const words = Array.isArray(db.settings.sensitiveWords) ? db.settings.sensitiveWords : [];
  const lower = String(text || '').toLowerCase();
  for (const word of words) {
    if (word && lower.includes(String(word).toLowerCase())) return word;
  }
  return '';
}
function recordModeration(user, word, text, convId) {
  db.moderation.unshift({
    id: uid('mod_'),
    word,
    userId: user.id,
    userNickname: user.nickname,
    username: user.username,
    conversationId: convId,
    conversationTitle: conversationMeta(convId).title,
    text: String(text || '').slice(0, 200),
    createdAt: now(),
  });
  if (db.moderation.length > 300) db.moderation.length = 300;
  scheduleSave();
}

// ---------------------------------------------------------------------------
// 拉黑 / 举报 / 群组角色 / @提及
// ---------------------------------------------------------------------------

function blockRecord(blockerId, blockedId) {
  return db.blocks.find((x) => x.blockerId === blockerId && x.blockedId === blockedId);
}
function blockedEitherWay(a, b) {
  return db.blocks.some((x) => (x.blockerId === a && x.blockedId === b) || (x.blockerId === b && x.blockedId === a));
}
function groupAdminIds(g) {
  return Array.isArray(g.adminIds) ? g.adminIds.filter((id) => g.memberIds.includes(id)) : [];
}
function groupMutes(g) {
  return g.mutes && typeof g.mutes === 'object' && !Array.isArray(g.mutes) ? g.mutes : {};
}
function groupMuteRemaining(g, userId) {
  const until = Number(groupMutes(g)[userId]) || 0;
  return until > now() ? until - now() : 0;
}
function isGroupAdmin(g, userId) {
  return groupAdminIds(g).includes(userId);
}
function canManageGroup(g, user) {
  return user.role === 'admin' || g.ownerId === user.id || isGroupAdmin(g, user.id);
}
// 解析 @用户名 / @昵称（仅限候选成员），返回去重后的用户 ID
function extractMentions(text, candidates) {
  const ids = [];
  const seen = new Set();
  const list = candidates.filter(Boolean);
  const re = /@([^\s@，。！？,!?]{1,24})/g;
  let match;
  while ((match = re.exec(String(text || '')))) {
    const token = match[1];
    let hit = null;
    for (let len = token.length; len >= 1 && !hit; len--) {
      const part = token.slice(0, len).toLowerCase();
      hit = list.find((u) => String(u.username || '').toLowerCase() === part) || list.find((u) => String(u.nickname || '').toLowerCase() === part);
    }
    if (!hit || seen.has(hit.id)) continue;
    seen.add(hit.id);
    ids.push(hit.id);
    if (ids.length >= 10) break;
  }
  return ids;
}
function mentionedUsersOf(message) {
  const ids = Array.isArray(message.mentionIds) ? message.mentionIds : [];
  return ids.map((id) => publicUser(getUser(id))).filter(Boolean);
}

// 删除用户账号及其关联数据（单个删除与批量删除共用）
function deleteUserAccount(target) {
  for (const g of db.groups.slice()) {
    if (!g.memberIds.includes(target.id)) continue;
    g.memberIds.splice(g.memberIds.indexOf(target.id), 1);
    if (Array.isArray(g.adminIds)) g.adminIds = g.adminIds.filter((id) => id !== target.id);
    if (g.mutes && typeof g.mutes === 'object') delete g.mutes[target.id];
    if (g.ownerId === target.id) {
      if (g.memberIds.length) g.ownerId = g.memberIds[0];
      else {
        db.groups.splice(db.groups.indexOf(g), 1);
        db.messages = db.messages.filter((m) => m.conversationId !== 'g_' + g.id);
      }
    }
  }
  db.friendships = db.friendships.filter((f) => f.userA !== target.id && f.userB !== target.id);
  db.blocks = db.blocks.filter((x) => x.blockerId !== target.id && x.blockedId !== target.id);
  db.reports.forEach((r) => {
    if (r.reporterId === target.id) r.reporterId = null;
  });
  // 同时清除与该用户的私信（避免留下无主的聊天记录）
  db.messages = db.messages.filter((m) => {
    if (m.senderId === target.id) return false;
    if (m.conversationId.startsWith('d_')) {
      return !m.conversationId.slice(2).split('_').includes(target.id);
    }
    return true;
  });
  db.users.splice(db.users.indexOf(target), 1);
  revokeUserSessions(target.id);
  closeUserStreams(target.id);
  scheduleSave();
  broadcastPresence(target);
}
const csvCell = (value) => '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"';
function sendCsv(res, filename, rows) {
  const body = '\ufeff' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + filename + '"',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

// ---------------------------------------------------------------------------
// Realtime (SSE)
// ---------------------------------------------------------------------------

const clients = new Map(); // userId -> Set<ServerResponse>
const SSE_MAX_AGE_MS = 840 * 1000;

function sendToUser(userId, event, data) {
  const set = clients.get(userId);
  if (!set || set.size === 0) return;
  const payload = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const res of set) {
    try {
      res.write(payload);
    } catch (err) {
      /* connection dropped */
    }
  }
}
function sendToUsers(userIds, event, data) {
  for (const id of new Set(userIds)) sendToUser(id, event, data);
}
function notifyConversation(convId) {
  for (const pid of conversationParticipants(convId)) {
    const conv = buildConversation(convId, pid);
    if (conv) sendToUser(pid, 'conversation', { conversation: conv });
  }
}
function presenceRecipients(userId) {
  const set = new Set([userId]);
  for (const f of db.friendships) {
    if (f.status !== 'accepted') continue;
    if (f.userA === userId) set.add(f.userB);
    if (f.userB === userId) set.add(f.userA);
  }
  for (const g of db.groups) {
    if (g.memberIds.includes(userId)) g.memberIds.forEach((id) => set.add(id));
  }
  return [...set];
}
function broadcastPresence(user) {
  sendToUsers(presenceRecipients(user.id), 'presence', {
    userId: user.id,
    online: isOnline(user.id),
    lastSeen: user.lastSeen || now(),
  });
}
function broadcastMessage(message) {
  for (const pid of conversationParticipants(message.conversationId)) {
    const conv = buildConversation(message.conversationId, pid);
    sendToUser(pid, 'message', {
      conversationId: message.conversationId,
      message: serializeMessage(message),
      conversation: conv,
    });
  }
}
function broadcastMessageUpdate(message) {
  for (const pid of conversationParticipants(message.conversationId)) {
    const conv = buildConversation(message.conversationId, pid);
    sendToUser(pid, 'message_updated', {
      conversationId: message.conversationId,
      message: serializeMessage(message),
      conversation: conv,
    });
  }
}
function closeUserStreams(userId) {
  const set = clients.get(userId);
  if (!set) return;
  for (const res of set) {
    try {
      res.end();
    } catch (err) {
      /* ignore */
    }
  }
  clients.delete(userId);
}
function touchPresence(user, online) {
  if (online) {
    broadcastPresence(user);
  } else {
    user.lastSeen = now();
    scheduleSave();
    broadcastPresence(user);
  }
}

setInterval(() => {
  for (const set of clients.values()) {
    for (const res of set) {
      try {
        res.write(': heartbeat\n\n');
      } catch (err) {
        /* ignore */
      }
    }
  }
}, 25000).unref();

// ---------------------------------------------------------------------------
// Seed data
// ---------------------------------------------------------------------------

function seed() {
  const t = now();
  const { salt, hash } = makePassword('admin123');
  db.users = [
    {
      id: 'uadmin',
      username: 'admin',
      nickname: '系统管理员',
      salt,
      passwordHash: hash,
      bio: 'Aurora 平台管理员，负责社区秩序与产品体验。',
      avatar: 6,
      avatarUrl: '',
      role: 'admin',
      banned: false,
      createdAt: t,
      lastSeen: t,
    },
  ];
  db.friendships = [];
  db.groups = [];
  db.messages = [];
  db.reads = { uadmin: {} };
  db.meta = { createdAt: t, seeded: true, demoPurged: true };
  persistNow();
  console.log('[seed] admin account created');
}

// 清除旧版本内置的演示用户与演示群组（只执行一次）
const LEGACY_DEMO_USERNAMES = ['demo', 'linwanqing', 'chenmo', 'subei', 'guyan', 'xiazhi', 'zhouye'];
const LEGACY_DEMO_GROUP_IDS = ['gnotice', 'gcamp', 'gfe'];
function purgeLegacyDemoData() {
  if (!db.meta || db.meta.demoPurged) return;
  let removedUsers = 0;
  for (const username of LEGACY_DEMO_USERNAMES) {
    const target = db.users.find((u) => u.username.toLowerCase() === username);
    if (target && target.id !== 'uadmin') {
      deleteUserAccount(target);
      removedUsers++;
    }
  }
  for (const gid of LEGACY_DEMO_GROUP_IDS) {
    const g = db.groups.find((x) => x.id === gid);
    if (!g) continue;
    db.groups.splice(db.groups.indexOf(g), 1);
    db.messages = db.messages.filter((m) => m.conversationId !== 'g_' + gid);
  }
  db.meta.demoPurged = true;
  scheduleSave();
  if (removedUsers) console.log('[migrate] removed legacy demo users:', removedUsers);
}

// ---------------------------------------------------------------------------
// 官方公告群与版本公告（全站唯一的公告群）
// ---------------------------------------------------------------------------
const NOTICE_GROUP_ID = 'gnotice';
const RELEASE_VERSION = '1.5';
const RELEASE_ANNOUNCEMENT = `Aurora v1.5 已发布 🎉

本次更新
· 断线不丢消息：网络波动或服务重启时顶部会提示「连接中断，正在重连…」，恢复后自动补齐错过的消息，无需手动刷新
· 发送更安心：消息发送失败时输入内容会保留，网络恢复后可直接重发
· 头像显示统一：上传图片头像后，左下角导航栏也显示图片，与其他位置保持一致
· 管理后台：内容审核与会话监察的「会话范围」会标明私聊双方（昵称与用户名）和群聊名称与人数；发布群公告与全站横幅不再互相覆盖
· 稳定性提升：发版或重启时先保存数据再退出，长连接超时自动轮换，减少掉线和消息丢失

使用提示：遇到问题或想反馈 BUG，直接在本群或私信 Aurora。`;
// 发版时写入「全站横幅公告」的短文案（与群公告是两个独立入口，仅在此处一次性联动）
const RELEASE_BANNER = 'Aurora v1.5 已发布：断线自动重连不丢消息、发送失败保留输入、头像显示统一、管理后台会话标识优化。';

function ensureNoticeGroup() {
  const admin = db.users.find((u) => u.role === 'admin');
  if (!admin) return null;
  let group = getGroup(NOTICE_GROUP_ID);
  if (!group) {
    group = {
      id: NOTICE_GROUP_ID,
      name: '官方公告',
      emoji: '📢',
      avatar: 6,
      avatarUrl: '',
      ownerId: admin.id,
      memberIds: [admin.id],
      description: 'Aurora 官方动态、版本更新与社区公告。',
      createdAt: now(),
    };
    db.groups.push(group);
    scheduleSave();
  }
  // 全部未封禁用户都应在这个公告群里
  let changed = false;
  for (const u of db.users) {
    if (u.banned || group.memberIds.includes(u.id)) continue;
    group.memberIds.push(u.id);
    changed = true;
  }
  if (changed) scheduleSave();
  return group;
}

// 新用户自动加入官方公告群
function joinNoticeGroup(user) {
  const group = ensureNoticeGroup();
  if (!group || group.memberIds.includes(user.id)) return;
  group.memberIds.push(user.id);
  scheduleSave();
}

// 官方 Aurora 账号：欢迎消息统一由它以私信发出
function getOfficialUser() {
  return (
    db.users.find((u) => u.official && u.role === 'admin') ||
    db.users.find((u) => String(u.username || '').toLowerCase() === 'aurora') ||
    null
  );
}

function sendWelcomeDm(user) {
  if (!user) return;
  const official = getOfficialUser();
  if (!official || official.id === user.id) return;
  const conversationId = directConvId(official.id, user.id);
  const exists = db.messages.some(
    (m) => m.conversationId === conversationId && m.senderId === official.id && m.welcome
  );
  if (exists) return;
  const text = `你好 @${user.nickname}，我是 Aurora 👋

欢迎加入 Aurora。版本更新、活动和重要通知，我都会发在「官方公告」群；那个群只用于公告，不会打扰你正常聊天。

给你的三个小提示：
· 左侧顶部搜索既能找人，也能检索历史聊天记录
· 点右上角头像可以置顶会话或开启免打扰
· 在通讯录里可以添加好友、创建群组

有任何问题或者 BUG 反馈，请直接联系 Aurora。`;
  const message = {
    id: uid('m'),
    conversationId,
    senderId: official.id,
    text,
    createdAt: now(),
    recalled: false,
    deleted: false,
    announcement: false,
    replyTo: null,
    welcome: true,
  };
  db.messages.push(message);
  scheduleSave();
  broadcastMessage(message);
}

// 一次性清理：移除已废弃的「Aurora 系统公告」群及其全部消息
function removeLegacySystemGroup() {
  if (db.meta && db.meta.systemGroupRemoved) return;
  const conversationId = 'g_gsystem';
  const beforeMessages = db.messages.length;
  const beforeGroups = db.groups.length;
  db.messages = db.messages.filter((m) => m.conversationId !== conversationId);
  db.groups = db.groups.filter((g) => g.id !== 'gsystem');
  db.meta = Object.assign({}, db.meta || {}, {
    systemGroupRemoved: true,
    systemGroupRemovedAt: now(),
  });
  if (db.messages.length !== beforeMessages || db.groups.length !== beforeGroups) {
    console.log(
      '[migrate] removed legacy system group:',
      beforeGroups - db.groups.length,
      'group,',
      beforeMessages - db.messages.length,
      'messages'
    );
  }
  scheduleSave();
}

// 一次性补发：给从未收到 Aurora 欢迎私信的老用户补上
function backfillWelcomeDms() {
  if (db.meta && db.meta.welcomeDmBackfilled) return;
  db.meta = Object.assign({}, db.meta || {}, { welcomeDmBackfilled: true, welcomeDmBackfilledAt: now() });
  const official = getOfficialUser();
  if (!official) return;
  let sent = 0;
  for (const user of db.users) {
    if (user.id === official.id || user.banned) continue;
    const conversationId = directConvId(official.id, user.id);
    const exists = db.messages.some(
      (m) => m.conversationId === conversationId && m.senderId === official.id && m.welcome
    );
    if (exists) continue;
    sendWelcomeDm(user);
    sent += 1;
  }
  if (sent) console.log('[migrate] backfilled welcome DMs:', sent);
}

// 一次性清理：移除已被删除或撤回的消息，聊天记录不再出现「消息已被删除」等占位
function cleanupRemovedMessages() {
  if (db.meta && db.meta.removedMessagesCleaned) return;
  const before = db.messages.length;
  db.messages = db.messages.filter((m) => !m.deleted && !m.recalled);
  db.meta = Object.assign({}, db.meta || {}, {
    removedMessagesCleaned: true,
    removedMessagesCleanedAt: now(),
  });
  if (db.messages.length !== before) {
    console.log('[migrate] purged', before - db.messages.length, 'deleted/recalled messages');
    scheduleSave();
  }
}

// 清理指向已不存在用户的私信，避免留下无主聊天记录
function cleanupOrphanMessages() {
  const before = db.messages.length;
  const userIds = new Set(db.users.map((u) => u.id));
  db.messages = db.messages.filter((m) => {
    if (!m.conversationId.startsWith('d_')) return true;
    return m.conversationId.slice(2).split('_').every((id) => userIds.has(id));
  });
  if (db.messages.length !== before) {
    console.log('[migrate] removed', before - db.messages.length, 'orphan direct messages');
    scheduleSave();
  }
}

// 一次性账号迁移：原 Aurora 用户改名 HK123_，并建立官方 Aurora 管理账号
function applyOfficialAccountMigration() {
  if (db.meta && db.meta.officialRebrand) return;
  const legacy = db.users.find((u) => String(u.username || '').toLowerCase() === 'aurora');
  const hkTaken = db.users.some((u) => String(u.username || '').toLowerCase() === 'hk123_');
  if (legacy && !hkTaken) {
    legacy.username = 'HK123_';
    legacy.nickname = 'HK123_';
    console.log('[migrate] renamed legacy Aurora account to HK123_');
  }
  if (!db.users.some((u) => String(u.username || '').toLowerCase() === 'aurora')) {
    const { salt, hash } = makePassword('Aurora@2026');
    const official = {
      id: uid('u'),
      username: 'Aurora',
      nickname: 'Aurora',
      salt,
      passwordHash: hash,
      bio: 'Aurora 官方管理账号',
      avatar: 1,
      role: 'admin',
      banned: false,
      email: '',
      emailVerified: false,
      welcomeEmailSent: true,
      official: true,
      createdAt: now(),
      lastSeen: now(),
    };
    db.users.push(official);
    joinNoticeGroup(official);
    console.log('[migrate] created official Aurora admin account');
  }
  db.meta = Object.assign({}, db.meta || {}, { officialRebrand: true, officialRebrandAt: now() });
  scheduleSave();
}

// 一次性迁移：群改用固定 ID，会话 ID 随之变化（消息、已读、免打扰、举报一并跟随）
const GROUP_ID_RENAMES = [['gmxlhui48f5b98d', 'u_17ac']];
function applyGroupIdRenames() {
  for (const [from, to] of GROUP_ID_RENAMES) {
    if (db.groups.some((g) => g.id === to)) continue;
    const group = db.groups.find((g) => g.id === from);
    if (!group) continue;
    const fromConv = 'g_' + from;
    const toConv = 'g_' + to;
    group.id = to;
    for (const m of db.messages) if (m.conversationId === fromConv) m.conversationId = toConv;
    for (const r of db.reports) if (r.conversationId === fromConv) r.conversationId = toConv;
    for (const reads of Object.values(db.reads)) {
      if (reads && reads[fromConv] !== undefined) {
        reads[toConv] = reads[fromConv];
        delete reads[fromConv];
      }
    }
    for (const prefs of Object.values(db.prefs)) {
      if (prefs && Array.isArray(prefs.mutes)) prefs.mutes = prefs.mutes.map((c) => (c === fromConv ? toConv : c));
    }
    scheduleSave();
    console.log('[migrate] group id renamed:', from, '→', to);
  }
}

function publishReleaseAnnouncement() {
  const group = ensureNoticeGroup();
  if (!group) return;
  // 任何群里已有本版本的发版公告（自动推送或管理员手动发布）就不再重复推送
  const posted = db.messages.some(
    (m) =>
      m.announcement &&
      (m.releaseVersion === RELEASE_VERSION || String(m.text || '').startsWith('Aurora v' + RELEASE_VERSION + ' 已发布'))
  );
  if (posted) return;
  db.messages.push({
    id: uid('m'),
    conversationId: 'g_' + group.id,
    senderId: group.ownerId,
    text: RELEASE_ANNOUNCEMENT,
    createdAt: now(),
    recalled: false,
    deleted: false,
    announcement: true,
    replyTo: null,
    releaseVersion: RELEASE_VERSION,
  });
  // 横幅只在为空、或仍是旧版本的发版横幅时更新；管理员自定义的横幅不覆盖
  const banner = String(db.settings.announcement || '').trim();
  if (!banner || /^Aurora v\d/.test(banner)) {
    db.settings.announcement = RELEASE_BANNER;
  }
  scheduleSave();
}

// ---------------------------------------------------------------------------
// HTTP utilities
// ---------------------------------------------------------------------------

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}
const ok = (res, data) => sendJson(res, 200, data || { ok: true });
const bad = (res, message, status) => sendJson(res, status || 400, { error: message });
const unauthorized = (res) => bad(res, '登录状态已失效，请重新登录', 401);
const forbidden = (res, message) => bad(res, message || '没有权限执行此操作', 403);

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) {
        const err = new Error('请求内容过大');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        const parseErr = new Error('请求格式错误');
        parseErr.status = 400;
        reject(parseErr);
      }
    });
    req.on('error', reject);
  });
}

// 会话令牌只以 SHA-256 摘要落库：即使数据文件泄露，也无法拿摘要冒充登录态
const SESSION_TOKEN_HASH_RE = /^[0-9a-f]{64}$/;
const tokenKey = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

function dropSession(key) {
  delete db.sessions[key];
  if (db.sessionTimes) delete db.sessionTimes[key];
  if (db.sessionMeta) delete db.sessionMeta[key];
}

function authUser(req) {
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  const key = tokenKey(token);
  if (!sessionKeyAlive(key)) return null;
  const user = getUser(db.sessions[key]);
  if (!user || user.banned) return null;
  backfillSessionMeta(key, req);
  return { user, token, key };
}

// 设备/IP 记录功能上线前创建的会话没有 sessionMeta，在该设备下次请求时补上，避免显示「未知设备 / IP 未知」
function backfillSessionMeta(key, req) {
  const meta = db.sessionMeta[key] || {};
  // 内网地址说明是旧逻辑记录的代理 IP，同样视为缺失
  const ip = meta.ip && isPublicIp(meta.ip) ? meta.ip : clientIp(req);
  const ua = meta.ua || String(req.headers['user-agent'] || '').slice(0, 160);
  if (ip === meta.ip && ua === meta.ua) return;
  db.sessionMeta[key] = Object.assign({}, meta, {
    createdAt: meta.createdAt || (db.sessionTimes && db.sessionTimes[key]) || now(),
    ip,
    ua,
  });
  scheduleSave();
}

// ---- 会话有效期与限流：防止会话永久有效与暴力破解 ----
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;

function sessionKeyAlive(key) {
  if (!key || !db.sessions[key]) return false;
  if (!db.sessionTimes) db.sessionTimes = {};
  const created = db.sessionTimes[key];
  if (created === undefined) {
    db.sessionTimes[key] = now();
    return true;
  }
  if (now() - created > SESSION_TTL) {
    dropSession(key);
    scheduleSave();
    return false;
  }
  return true;
}

function sessionAlive(token) {
  return sessionKeyAlive(tokenKey(token));
}

// 撤销某用户的全部会话（可保留当前会话），并返回撤销数量
function revokeUserSessions(userId, exceptToken) {
  const keep = exceptToken ? tokenKey(exceptToken) : '';
  let revoked = 0;
  for (const key of Object.keys(db.sessions)) {
    if (db.sessions[key] !== userId || key === keep) continue;
    dropSession(key);
    revoked += 1;
  }
  if (revoked) scheduleSave();
  return revoked;
}

function listUserSessions(userId, currentKey) {
  const sessions = [];
  for (const [key, owner] of Object.entries(db.sessions)) {
    if (owner !== userId) continue;
    const meta = (db.sessionMeta && db.sessionMeta[key]) || {};
    sessions.push({
      id: key,
      current: key === currentKey,
      createdAt: meta.createdAt || (db.sessionTimes && db.sessionTimes[key]) || 0,
      ip: meta.ip || '',
      ua: meta.ua || '',
    });
  }
  return sessions.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

// 启动时清理过期会话、迁移历史明文令牌，并给历史会话补上创建时间
function pruneSessions() {
  db.sessionTimes = db.sessionTimes || {};
  db.sessionMeta = db.sessionMeta || {};
  const ts = now();
  let changed = false;
  for (const key of Object.keys(db.sessions)) {
    if (!SESSION_TOKEN_HASH_RE.test(key)) {
      const mapped = tokenKey(key);
      if (!Object.prototype.hasOwnProperty.call(db.sessions, mapped)) {
        db.sessions[mapped] = db.sessions[key];
        if (db.sessionTimes[key] !== undefined) db.sessionTimes[mapped] = db.sessionTimes[key];
        if (db.sessionMeta[key]) db.sessionMeta[mapped] = db.sessionMeta[key];
      }
      dropSession(key);
      changed = true;
      continue;
    }
    if (!db.sessionTimes[key]) {
      db.sessionTimes[key] = ts;
      changed = true;
    } else if (ts - db.sessionTimes[key] > SESSION_TTL) {
      dropSession(key);
      changed = true;
    }
  }
  for (const key of Object.keys(db.sessionTimes)) {
    if (!db.sessions[key]) {
      delete db.sessionTimes[key];
      changed = true;
    }
  }
  for (const key of Object.keys(db.sessionMeta)) {
    if (!db.sessions[key]) {
      delete db.sessionMeta[key];
      changed = true;
    }
  }
  if (changed) scheduleSave();
}

// 清理过期的注册验证码与密码重置码，避免 pending 无限增长
function prunePending() {
  db.pending = db.pending || {};
  const ts = now();
  let removed = 0;
  for (const [key, value] of Object.entries(db.pending)) {
    if (!value || !value.expiresAt || value.expiresAt < ts) {
      delete db.pending[key];
      removed++;
    }
  }
  if (removed) console.log('[cleanup] pruned', removed, 'expired pending records');
}

function createSession(user, req) {
  const token = crypto.randomBytes(24).toString('hex');
  const key = tokenKey(token);
  db.sessions[key] = user.id;
  db.sessionTimes = db.sessionTimes || {};
  db.sessionTimes[key] = now();
  db.sessionMeta = db.sessionMeta || {};
  db.sessionMeta[key] = {
    createdAt: now(),
    ip: req ? clientIp(req) : '',
    ua: String((req && req.headers['user-agent']) || '').slice(0, 160),
  };
  return token;
}

const rateBuckets = new Map();
function isPublicIp(ip) {
  const s = String(ip || '').trim().replace(/^::ffff:/i, '');
  if (!s || s === '::1' || s === 'localhost' || s === 'unknown') return false;
  if (/^f[cd][0-9a-f]{2}:/i.test(s) || /^fe80:/i.test(s)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(s)) return false;
  return !/^(127\.|10\.|192\.168\.|169\.254\.)/.test(s);
}

let ipChainLogged = 0;
function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  // 平台代理链固定为「访客 IP, 代理公网出口, 代理内网地址」，末尾 2 跳由平台追加；
  // 倒数第 3 个才是访客 IP（客户端伪造的 X-Forwarded-For 排在更前面，取不到）
  if (forwarded.length >= 3 && !isPublicIp(forwarded[forwarded.length - 1]) && isPublicIp(forwarded[forwarded.length - 2])) {
    const visitor = forwarded[forwarded.length - 3];
    if (isPublicIp(visitor)) return logIpChainOnce(req, visitor);
  }
  // 结构不符（代理链变化）时回退：取最后一个公网 IP
  for (let i = forwarded.length - 1; i >= 0; i--) {
    if (isPublicIp(forwarded[i])) return logIpChainOnce(req, forwarded[i]);
  }
  const realIp = String(req.headers['x-real-ip'] || '').trim();
  if (isPublicIp(realIp)) return logIpChainOnce(req, realIp);
  const fallback = (forwarded.length && forwarded[forwarded.length - 1]) || realIp || (req.socket && req.socket.remoteAddress) || 'unknown';
  return logIpChainOnce(req, fallback);
}
// 进程启动后仅记录前 3 次原始代理头，便于核对代理链格式
function logIpChainOnce(req, picked) {
  if (ipChainLogged >= 3) return picked;
  ipChainLogged += 1;
  console.log('[ip] chain sample xff=', JSON.stringify(req.headers['x-forwarded-for'] || ''), 'real=', JSON.stringify(req.headers['x-real-ip'] || ''), 'socket=', JSON.stringify((req.socket && req.socket.remoteAddress) || ''), 'picked=', picked);
  return picked;
}

function hitRate(key, limit, windowMs) {
  const ts = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [k, b] of rateBuckets) {
      if (ts - b.start > 15 * 60 * 1000) rateBuckets.delete(k);
    }
  }
  let bucket = rateBuckets.get(key);
  if (!bucket || ts - bucket.start > windowMs) {
    bucket = { start: ts, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

// 返回 false 表示已拦截并写好响应
function limitRequest(req, res, name, limit, windowMs) {
  if (hitRate(name + ':' + clientIp(req), limit, windowMs)) return true;
  res.setHeader('Retry-After', '60');
  bad(res, '操作过于频繁，请稍后再试', 429);
  return false;
}

function clearRate(name, req, suffix) {
  rateBuckets.delete(name + ':' + clientIp(req) + (suffix || ''));
}

// ---- 安全概览：内存滚动统计，仅保留最近 24 小时 ----
const SECURITY_WINDOW = 24 * 60 * 60 * 1000;
const securityEvents = { loginFail: [], rateLimited: [] };
function recordSecurity(kind, detail) {
  const list = securityEvents[kind];
  if (!list) return;
  const ts = Date.now();
  list.push({ ts, detail: String(detail || '').slice(0, 40) });
  if (list.length > 500) list.splice(0, list.length - 500);
}
function recentSecurity(kind) {
  const list = securityEvents[kind] || [];
  const since = Date.now() - SECURITY_WINDOW;
  while (list.length && list[0].ts < since) list.shift();
  return list;
}
function securitySummary() {
  const fails = recentSecurity('loginFail');
  const limited = recentSecurity('rateLimited');
  const uniqueUsers = new Set(fails.map((e) => e.detail).filter(Boolean));
  return {
    failedLogins24h: fails.length,
    affectedAccounts24h: uniqueUsers.size,
    rateLimited24h: limited.length,
    topFailedAccount: fails.length ? fails[fails.length - 1].detail : '',
    onlineUsers: db.users.filter((u) => isOnline(u.id)).length,
    activeSessions: Object.keys(db.sessions || {}).length,
    emailsUnverified: db.users.filter((u) => u.email && !u.emailVerified).length,
    noEmailUsers: db.users.filter((u) => !u.email).length,
    bannedUsers: db.users.filter((u) => u.banned).length,
  };
}

// ---- 实时连接票据：避免把长效 token 放进 EventSource URL ----
const eventTickets = new Map();
const EVENT_TICKET_TTL = 60 * 1000;
function issueEventTicket(userId) {
  const ticket = crypto.randomBytes(24).toString('hex');
  const ts = Date.now();
  if (eventTickets.size > 2000) {
    for (const [key, value] of eventTickets) if (value.expiresAt < ts) eventTickets.delete(key);
  }
  eventTickets.set(ticket, { userId, expiresAt: ts + EVENT_TICKET_TTL });
  return ticket;
}
function consumeEventTicket(ticket) {
  const entry = eventTickets.get(ticket);
  if (!entry) return null;
  eventTickets.delete(ticket);
  if (entry.expiresAt < Date.now()) return null;
  return entry.userId;
}

function requireUser(req, res) {
  const auth = authUser(req);
  if (!auth) {
    unauthorized(res);
    return null;
  }
  return auth.user;
}
function requireAdmin(req, res) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (user.role !== 'admin') {
    forbidden(res, '需要管理员权限');
    return null;
  }
  return user;
}

// 维护模式：给普通访问者返回独立维护页面，而不是正常应用页面
function sendMaintenancePage(res) {
  const announce = String(db.settings.announcement || '').trim();
  const text = (announce || '系统正在进行升级维护，请稍后刷新重试。').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="theme-color" content="#f6f4ee" />
<title>Aurora · 系统维护中</title>
<style>
  *,*::before,*::after{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#f6f4ee;color:#221f19;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background-image:radial-gradient(900px 600px at 80% -10%,rgba(15,118,110,.10),transparent 60%),radial-gradient(700px 500px at -10% 110%,rgba(180,83,9,.10),transparent 60%)}
  .card{width:min(520px,100%);background:#fff;border:1px solid rgba(38,34,26,.08);border-radius:24px;padding:44px 38px;box-shadow:0 24px 60px rgba(44,40,32,.10);text-align:center}
  .mark{width:52px;height:52px;margin:0 auto 22px;border-radius:16px;background:linear-gradient(135deg,#0f766e,#2f855a 60%,#84a98c);display:grid;place-items:center;color:#fff;font-weight:800;font-size:24px;box-shadow:0 12px 26px rgba(15,118,110,.22)}
  h1{margin:0 0 12px;font-size:26px;letter-spacing:-.5px}
  p{margin:0 0 26px;font-size:14px;line-height:1.8;color:#6b655a;white-space:pre-wrap;word-break:break-word}
  .btn{display:inline-flex;align-items:center;justify-content:center;height:44px;padding:0 26px;border-radius:12px;background:linear-gradient(135deg,#0f766e,#2f855a);color:#fff;font-size:14px;font-weight:600;border:0;cursor:pointer;box-shadow:0 10px 24px rgba(15,118,110,.22)}
  .btn:hover{filter:brightness(1.05)}
  .admin{display:inline-block;margin-top:18px;font-size:12.5px;color:#a39c8f;text-decoration:none}
  .admin:hover{color:#0f766e}
  .dots{display:inline-flex;gap:5px;margin-bottom:18px}
  .dots i{width:7px;height:7px;border-radius:50%;background:#0f766e;opacity:.25;animation:p 1.2s infinite}
  .dots i:nth-child(2){animation-delay:.2s}.dots i:nth-child(3){animation-delay:.4s}
  @keyframes p{0%,100%{opacity:.2;transform:translateY(0)}50%{opacity:.85;transform:translateY(-3px)}}
</style>
</head>
<body>
  <div class="card">
    <div class="mark">A</div>
    <div class="dots"><i></i><i></i><i></i></div>
    <h1>系统维护中</h1>
    <p>${text}</p>
    <button class="btn" id="maintenanceReload">重新加载</button>
    <div><a class="admin" href="/?admin=1">管理员登录</a></div>
  </div>
  <script src="/maintenance.js"></script>
</body>
</html>`;
  res.writeHead(503, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Retry-After': '120',
  });
  res.end(html);
}

// ---------------------------------------------------------------------------
// API routes
// ---------------------------------------------------------------------------

const routes = [];
function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp(
    '^' +
      pattern
        .split('/')
        .map((part) => {
          if (part.startsWith(':')) {
            keys.push(part.slice(1));
            return '([^/]+)';
          }
          return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        })
        .join('/') +
      '$'
  );
  routes.push({ method, regex, keys, handler });
}

// --- Auth ---
// 公开的站点设置（无需登录，用于登录页展示注册模式与维护状态）
route('GET', '/api/public/settings', async (req, res) => {
  ok(res, { settings: publicSettings(), version: RELEASE_VERSION });
});

// 公开的健康检查：供外部监控区分“进程刚重启”与“站点不可用”，不含任何用户数据，维护期间也可访问
const STARTED_AT = Date.now();
let STARTUP_DATA_SOURCE = 'local';
route('GET', '/api/health', async (req, res) => {
  ok(res, { ok: true, startedAt: STARTED_AT, uptimeSec: Math.floor(process.uptime()), remote: STARTUP_DATA_SOURCE });
});

route('POST', '/api/auth/register', async (req, res) => {
  if (db.settings.maintenance) return forbidden(res, '系统维护中，暂时无法注册');
  if (!limitRequest(req, res, 'register', 6, 10 * 60 * 1000)) return;
  const body = await readBody(req);
  // 登录/注册表单的人机验证令牌：校验不过一律拒绝
  const captchaToken = String(body['mshield-captcha-response'] || '').trim();
  if (!captchaToken) return bad(res, '请先完成人机验证', 403);
  console.log('[mshield] captcha verify start len=' + captchaToken.length);
  if (!(await verifyMshieldCaptcha(captchaToken))) {
    return bad(res, '人机验证未通过，请重新完成验证', 403);
  }
  const username = String(body.username || '').trim();
  const nickname = String(body.nickname || '').trim();
  const password = String(body.password || '');
  const email = String(body.email || '').trim().toLowerCase();
  const inviteCode = String(body.inviteCode || '').trim().toUpperCase();
  const regMode = publicSettings().registrationMode;
  if (regMode === 'closed') return forbidden(res, '当前已关闭新用户注册');
  if (regMode === 'invite' && !inviteCode) return forbidden(res, '当前仅限邀请注册，请填写邀请码');
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return bad(res, '用户名需为 3-20 位字母、数字或下划线');
  if (!nickname || nickname.length > 24) return bad(res, '昵称需为 1-24 个字符');
  if (/[\u0000-\u001f\u007f]/.test(nickname)) return bad(res, '昵称不能包含控制字符');
  if (reservedNameHit(username) || reservedNameHit(nickname)) return forbidden(res, reservedNameReason());
  const weak = weakPasswordReason(password, username);
  if (weak) return bad(res, weak);
  if (email) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, '邮箱格式不正确');
    if (email.length > 120) return bad(res, '邮箱过长');
    if (db.users.some((u) => u.email && u.email === email)) return bad(res, '该邮箱已被注册');
  } else if (!inviteCode) {
    return bad(res, '请输入邮箱，或使用邀请码注册');
  }
  if (getUserByUsername(username)) return bad(res, '该用户名已被注册');
  if (nicknameTaken(nickname)) return bad(res, '该昵称已被使用，请换一个');

  let invite = null;
  if (inviteCode) {
    invite = db.invites.find((i) => i.code === inviteCode);
    if (!invite || invite.disabled) return bad(res, '邀请码无效或已停用');
    if (invite.expiresAt && invite.expiresAt < now()) return bad(res, '邀请码已过期');
    if (invite.uses >= invite.maxUses) return bad(res, '邀请码使用次数已用完');
  }

  const { salt, hash } = makePassword(password);

  // 邀请码注册：跳过邮箱验证，邮箱仅用于通知
  if (invite) {
    const user = {
      id: uid('u'),
      username,
      nickname,
      salt,
      passwordHash: hash,
      bio: '',
      avatar: Math.floor(Math.random() * AVATARS.length),
      role: 'user',
      banned: false,
      email,
      emailVerified: false,
      welcomeEmailSent: false,
      inviteCode: invite.code,
      createdAt: now(),
      lastSeen: now(),
    };
    db.users.push(user);
    invite.uses += 1;
    invite.usedBy = invite.usedBy || [];
    invite.usedBy.push({ userId: user.id, nickname: user.nickname, at: now() });
    joinNoticeGroup(user);
    const token = createSession(user, req);
    db.reads[user.id] = db.reads[user.id] || {};
    scheduleSave();
    sendWelcomeDm(user);
    sendWelcomeEmail(user);
    sendToUsers(presenceRecipients(user.id), 'presence', {
      userId: user.id,
      online: false,
      lastSeen: user.lastSeen,
    });
    return ok(res, { token, user: publicUser(user), inviteUsed: true });
  }

  const code = String(crypto.randomInt(100000, 1000000));
  db.pending = db.pending || {};
  db.pending[username] = {
    username,
    nickname,
    email,
    salt,
    passwordHash: hash,
    code,
    expiresAt: now() + VERIFY_CODE_TTL,
    attempts: 0,
    lastSentAt: now(),
    createdAt: now(),
  };
  scheduleSave();
  const sent = await sendVerificationEmail(email, code, nickname);
  if (!sent) return bad(res, '验证码邮件发送失败，请稍后重试');
  ok(res, { pending: true, email: maskEmail(email), expiresIn: Math.round(VERIFY_CODE_TTL / 1000) });
});

route('POST', '/api/auth/verify-email', async (req, res) => {
  if (db.settings.maintenance) return forbidden(res, '系统维护中，暂时无法注册');
  if (!limitRequest(req, res, 'verify', 12, 10 * 60 * 1000)) return;
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const code = String(body.code || '').trim();
  const pending = db.pending && db.pending[username];
  if (!pending) return bad(res, '验证信息已失效，请重新注册');
  if (pending.expiresAt < now()) {
    delete db.pending[username];
    scheduleSave();
    return bad(res, '验证码已过期，请重新获取');
  }
  if (pending.attempts >= 5) {
    delete db.pending[username];
    scheduleSave();
    return bad(res, '尝试次数过多，请重新注册');
  }
  if (code !== pending.code) {
    pending.attempts += 1;
    scheduleSave();
    return bad(res, '验证码不正确，还可尝试 ' + (5 - pending.attempts) + ' 次');
  }
  if (getUserByUsername(username)) {
    delete db.pending[username];
    scheduleSave();
    return bad(res, '该用户名已被注册');
  }
  // 邮箱验证完成时再校验一次，避免规则更新前已提交的注册绕过保留名
  if (reservedNameHit(pending.nickname)) {
    delete db.pending[username];
    scheduleSave();
    return forbidden(res, reservedNameReason());
  }
  if (nicknameTaken(pending.nickname)) {
    delete db.pending[username];
    scheduleSave();
    return bad(res, '该昵称已被使用，请换一个昵称重新注册');
  }
  const user = {
    id: uid('u'),
    username,
    nickname: pending.nickname,
    salt: pending.salt,
    passwordHash: pending.passwordHash,
    bio: '',
    avatar: Math.floor(Math.random() * AVATARS.length),
    role: 'user',
    banned: false,
    email: pending.email,
    emailVerified: true,
    welcomeEmailSent: false,
    createdAt: now(),
    lastSeen: now(),
  };
  db.users.push(user);
  delete db.pending[username];
  joinNoticeGroup(user);
  const token = createSession(user, req);
  db.reads[user.id] = db.reads[user.id] || {};
  scheduleSave();
  sendWelcomeDm(user);
  sendWelcomeEmail(user);
  sendToUsers(presenceRecipients(user.id), 'presence', { userId: user.id, online: false, lastSeen: user.lastSeen });
  ok(res, { token, user: publicUser(user) });
});

route('POST', '/api/auth/resend-code', async (req, res) => {
  if (db.settings.maintenance) return forbidden(res, '系统维护中，暂时无法注册');
  if (!limitRequest(req, res, 'resend', 4, 10 * 60 * 1000)) return;
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const pending = db.pending && db.pending[username];
  if (!pending) return bad(res, '验证信息已失效，请重新注册');
  if (now() - pending.lastSentAt < 60000) return bad(res, '发送过于频繁，请稍后再试');
  const code = String(crypto.randomInt(100000, 1000000));
  pending.code = code;
  pending.expiresAt = now() + VERIFY_CODE_TTL;
  pending.attempts = 0;
  pending.lastSentAt = now();
  scheduleSave();
  const sent = await sendVerificationEmail(pending.email, code, pending.nickname);
  if (!sent) return bad(res, '验证码邮件发送失败，请稍后重试');
  ok(res, { pending: true, email: maskEmail(pending.email), expiresIn: Math.round(VERIFY_CODE_TTL / 1000) });
});

route('POST', '/api/auth/login', async (req, res) => {
  if (!limitRequest(req, res, 'login', 10, 60 * 1000)) return;
  const body = await readBody(req);
  // 登录/注册表单的人机验证令牌：校验不过一律拒绝
  const captchaToken = String(body['mshield-captcha-response'] || '').trim();
  if (!captchaToken) return bad(res, '请先完成人机验证', 403);
  console.log('[mshield] captcha verify start len=' + captchaToken.length);
  if (!(await verifyMshieldCaptcha(captchaToken))) {
    return bad(res, '人机验证未通过，请重新完成验证', 403);
  }
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (username && !hitRate('login-user:' + username.toLowerCase(), 8, 15 * 60 * 1000)) {
    res.setHeader('Retry-After', '300');
    recordSecurity('rateLimited', username);
    return bad(res, '该账号尝试次数过多，请 15 分钟后再试', 429);
  }
  const user = getUserByUsername(username);
  if (!user) dummyPasswordCheck(password);
  const passwordOk = user ? hashPassword(password, user.salt) === user.passwordHash : false;
  if (!user || !passwordOk) {
    recordSecurity('loginFail', username);
    return bad(res, '用户名或密码不正确');
  }
  if (user.banned) return forbidden(res, '该账号已被封禁，请联系管理员');
  if (db.settings.maintenance && user.role !== 'admin') return forbidden(res, '系统维护中，请稍后再试');
  rateBuckets.delete('login-user:' + username.toLowerCase());
  user.lastLoginAt = now();
  user.lastLoginIp = clientIp(req);
  const token = createSession(user, req);
  scheduleSave();
  sendWelcomeEmail(user);
  ok(res, { token, user: publicUser(user) });
});

const RESET_CODE_TTL = 30 * 60 * 1000;
const ADMIN_CODE_TTL = 24 * 60 * 60 * 1000;
const RESET_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去除易混淆的 0/O/1/I

function sendResetEmail(email, code, nickname, minutes) {
  const name = String(nickname || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ttl = minutes || 30;
  const text = `${nickname}，你正在重置 Aurora 密码。\n\n验证码是：${code}\n${ttl} 分钟内有效。如果这不是你本人的操作，请立即修改密码。`;
  const html = `<div style="font-family:sans-serif;padding:24px;background:#f6f4ee"><div style="max-width:480px;margin:auto;background:#fff;padding:24px;border-radius:12px"><h2 style="color:#0f766e;margin:0 0 12px">重置密码</h2><p style="color:#444;line-height:1.8">${name}，你正在重置 Aurora 密码。请在重置页面输入下面的验证码：</p><p style="font-size:28px;font-weight:700;color:#0f766e;letter-spacing:4px;margin:16px 0">${code}</p><p style="color:#888;font-size:12px">${ttl} 分钟内有效。如果这不是你本人的操作，请立即修改密码。</p></div></div>`;
  return sendEmail({ to: [email], subject: 'Aurora 密码重置验证码', text, html });
}

// 忘记密码：绑定邮箱的发邮件验证码；未绑定邮箱的提示联系管理员获取恢复码
route('POST', '/api/auth/forgot-password', async (req, res) => {
  if (db.settings.maintenance) return forbidden(res, '系统维护中，暂时无法重置密码');
  if (!limitRequest(req, res, 'forgot', 5, 10 * 60 * 1000)) return;
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return bad(res, '请输入正确的用户名');
  if (!hitRate('forgot-user:' + username.toLowerCase(), 3, 10 * 60 * 1000)) {
    res.setHeader('Retry-After', '300');
    return bad(res, '该账号尝试次数过多，请 10 分钟后再试', 429);
  }
  const user = getUserByUsername(username);
  // 账号不存在时返回与已发送相同的响应，避免用户名枚举
  if (!user) return ok(res, { emailSent: true, expiresIn: Math.round(RESET_CODE_TTL / 60000) });
  if (user.banned) return forbidden(res, '该账号已被封禁，请联系管理员');
  db.pending = db.pending || {};
  if (!user.email) {
    return ok(res, {
      emailSent: false,
      needAdmin: true,
      message: '该账号未绑定邮箱，请联系管理员获取恢复码',
    });
  }
  const code = String(crypto.randomInt(100000, 1000000));
  db.pending['reset:' + user.username.toLowerCase()] = {
    kind: 'reset',
    userId: user.id,
    code,
    channel: 'email',
    expiresAt: now() + RESET_CODE_TTL,
    attempts: 0,
    createdAt: now(),
  };
  scheduleSave();
  const sent = await sendResetEmail(user.email, code, user.nickname, Math.round(RESET_CODE_TTL / 60000));
  if (!sent) return bad(res, '验证码邮件发送失败，请稍后重试');
  ok(res, { emailSent: true, email: maskEmail(user.email), expiresIn: Math.round(RESET_CODE_TTL / 60000) });
});

// 使用邮箱验证码或管理员恢复码重置密码
route('POST', '/api/auth/reset-password', async (req, res) => {
  if (db.settings.maintenance) return forbidden(res, '系统维护中，暂时无法重置密码');
  if (!limitRequest(req, res, 'pwreset', 10, 10 * 60 * 1000)) return;
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const code = String(body.code || '').trim();
  const newPassword = String(body.newPassword || '');
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return bad(res, '请输入正确的用户名');
  if (!code) return bad(res, '请输入验证码');
  const weakReset = weakPasswordReason(newPassword, username);
  if (weakReset) return bad(res, weakReset);
  const pending = db.pending && db.pending['reset:' + username.toLowerCase()];
  if (!pending || pending.kind !== 'reset') return bad(res, '验证码已失效，请重新获取');
  if (pending.expiresAt < now()) {
    delete db.pending['reset:' + username.toLowerCase()];
    scheduleSave();
    return bad(res, '验证码已过期，请重新获取');
  }
  if (pending.attempts >= 5) {
    delete db.pending['reset:' + username.toLowerCase()];
    scheduleSave();
    return bad(res, '尝试次数过多，请重新获取验证码');
  }
  const expected = pending.channel === 'admin' ? String(pending.code).toUpperCase() : String(pending.code);
  const provided = pending.channel === 'admin' ? code.toUpperCase() : code;
  if (provided !== expected) {
    pending.attempts += 1;
    if (pending.attempts >= 5) {
      delete db.pending['reset:' + username.toLowerCase()];
      scheduleSave();
      return bad(res, '尝试次数过多，请重新获取验证码');
    }
    scheduleSave();
    return bad(res, '验证码不正确，还可尝试 ' + (5 - pending.attempts) + ' 次');
  }
  const user = getUser(pending.userId);
  if (!user) {
    delete db.pending['reset:' + username.toLowerCase()];
    scheduleSave();
    return bad(res, '账号不存在');
  }
  const { salt, hash } = makePassword(newPassword);
  user.salt = salt;
  user.passwordHash = hash;
  delete db.pending['reset:' + username.toLowerCase()];
  // 重置密码后让该账号所有会话失效
  revokeUserSessions(user.id);
  closeUserStreams(user.id);
  scheduleSave();
  if (user.email) {
    sendEmail({
      to: [user.email],
      subject: 'Aurora 密码已重置',
      text: user.nickname + '，你的 Aurora 密码刚刚被重置。如果这不是你本人的操作，请立即联系管理员。',
    }).catch(() => {});
  }
  ok(res, { success: true });
});

route('POST', '/api/auth/logout', async (req, res) => {
  const auth = authUser(req);
  if (auth) {
    dropSession(auth.key);
    scheduleSave();
    closeUserStreams(auth.user.id);
  }
  ok(res);
});

route('GET', '/api/me/sessions', async (req, res) => {
  const auth = authUser(req);
  if (!auth) return unauthorized(res);
  ok(res, { sessions: listUserSessions(auth.user.id, auth.key) });
});

route('DELETE', '/api/me/sessions/:id', async (req, res, url, params) => {
  const auth = authUser(req);
  if (!auth) return unauthorized(res);
  const key = String(params.id || '');
  if (!key || db.sessions[key] !== auth.user.id) return bad(res, '会话不存在或已失效', 404);
  if (key === auth.key) return bad(res, '当前设备请使用「退出登录」');
  dropSession(key);
  scheduleSave();
  ok(res, { revoked: 1 });
});

route('POST', '/api/me/sessions/revoke-others', async (req, res) => {
  const auth = authUser(req);
  if (!auth) return unauthorized(res);
  const revoked = revokeUserSessions(auth.user.id, auth.token);
  closeUserStreams(auth.user.id);
  ok(res, { revoked });
});

route('GET', '/api/me', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  ok(res, { user: publicUser(user) });
});

route('POST', '/api/auth/password', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!limitRequest(req, res, 'pwchange', 8, 15 * 60 * 1000)) return;
  const body = await readBody(req);
  const oldPassword = String(body.oldPassword || '');
  const newPassword = String(body.newPassword || '');
  if (hashPassword(oldPassword, user.salt) !== user.passwordHash) {
    recordSecurity('loginFail', 'pw:' + user.username);
    return bad(res, '当前密码不正确');
  }
  const weakChange = weakPasswordReason(newPassword, user.username);
  if (weakChange) return bad(res, weakChange);
  if (newPassword === oldPassword) return bad(res, '新密码不能与当前密码相同');
  const { salt, hash } = makePassword(newPassword);
  user.salt = salt;
  user.passwordHash = hash;
  const current = authUser(req);
  // 修改密码后吊销其他设备的会话，仅保留当前登录态
  revokeUserSessions(user.id, current ? current.token : '');
  closeUserStreams(user.id);
  scheduleSave();
  ok(res);
});

route('PATCH', '/api/me', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const body = await readBody(req);
  if (body.nickname !== undefined) {
    const nickname = String(body.nickname).trim();
    if (!nickname || nickname.length > 24) return bad(res, '昵称需为 1-24 个字符');
    if (/[\u0000-\u001f\u007f]/.test(nickname)) return bad(res, '昵称不能包含控制字符');
    if (user.role !== 'admin' && reservedNameHit(nickname)) return forbidden(res, reservedNameReason());
    if (nicknameTaken(nickname, user.id)) return bad(res, '该昵称已被使用，请换一个');
    user.nickname = nickname;
  }
  if (body.bio !== undefined) {
    const bio = String(body.bio).trim();
    if (/[\u0000-\u001f\u007f]/.test(bio)) return bad(res, '签名不能包含控制字符');
    user.bio = bio.slice(0, 120);
  }
  if (body.avatar !== undefined) {
    const avatar = Number(body.avatar);
    if (!Number.isInteger(avatar) || avatar < 0 || avatar >= AVATARS.length) return bad(res, '头像无效');
    user.avatar = avatar;
  }
  if (body.avatarUrl !== undefined) {
    const avatarUrl = String(body.avatarUrl || '');
    if (avatarUrl && !/^\/api\/media\/[A-Za-z0-9_.-]+$/.test(avatarUrl)) return bad(res, '头像地址无效');
    user.avatarUrl = avatarUrl;
  }
  if (body.locale !== undefined) {
    const locale = String(body.locale || '');
    if (['zh', 'en'].indexOf(locale) < 0) return bad(res, '不支持的语言');
    user.locale = locale;
  }
  scheduleSave();
  sendToUsers(presenceRecipients(user.id), 'presence', {
    userId: user.id,
    online: isOnline(user.id),
    lastSeen: user.lastSeen,
    nickname: user.nickname,
    avatarUrl: user.avatarUrl || '',
    avatar: user.avatar,
  });
  ok(res, { user: publicUser(user) });
});

// --- Uploads / media ---
route('POST', '/api/upload', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!limitRequest(req, res, 'upload', 40, 60 * 1000)) return;
  const body = await readBody(req);
  const url = saveDataImage(body.data);
  if (!url) return bad(res, '仅支持 PNG/JPG/WebP/GIF 图片，且不超过 2MB');
  ok(res, { url });
});

route('GET', '/api/media/:name', async (req, res, url, params) => {
  const name = params.name;
  if (!/^[A-Za-z0-9_.-]+$/.test(name) || name.includes('..')) return bad(res, '资源不存在', 404);
  const filePath = path.join(UPLOAD_DIR, name);
  if (!filePath.startsWith(UPLOAD_DIR + path.sep)) return bad(res, '资源不存在', 404);
  const contentType = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const serveFile = () => {
    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) return bad(res, '资源不存在', 404);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath).pipe(res);
    });
  };
  if (fs.existsSync(filePath)) return serveFile();
  // 本地文件随容器重建丢失时，从远程存储取回并缓存
  const remoteBuffer = await remoteMediaGet(name);
  if (!remoteBuffer || remoteBuffer.length > MAX_IMAGE_BYTES) return bad(res, '资源不存在', 404);
  try {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(filePath, remoteBuffer);
  } catch (err) {
    console.error('[media] cache failed:', err.message);
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': remoteBuffer.length,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (req.method === 'HEAD') return res.end();
  return res.end(remoteBuffer);
});

// --- Conversation preferences & search ---
route('POST', '/api/conversations/:id/prefs', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!canAccessConversation(user.id, params.id)) return forbidden(res, '无权操作该会话');
  const body = await readBody(req);
  const prefs = userPrefs(user.id);
  if (body.pinned !== undefined) {
    const next = !!body.pinned;
    const exists = prefs.pins.includes(params.id);
    if (next && !exists) prefs.pins.push(params.id);
    if (!next && exists) prefs.pins.splice(prefs.pins.indexOf(params.id), 1);
  }
  if (body.muted !== undefined) {
    const next = !!body.muted;
    const exists = prefs.mutes.includes(params.id);
    if (next && !exists) prefs.mutes.push(params.id);
    if (!next && exists) prefs.mutes.splice(prefs.mutes.indexOf(params.id), 1);
  }
  scheduleSave();
  ok(res, { pinned: prefs.pins.includes(params.id), muted: prefs.mutes.includes(params.id) });
});

route('GET', '/api/search', async (req, res, url) => {
  const user = requireUser(req, res);
  if (!user) return;
  const query = String(queryParam(url, 'q') || '').trim().slice(0, 80);
  if (!query) return ok(res, { messages: [] });
  const needle = query.toLowerCase();
  const hits = [];
  for (let i = db.messages.length - 1; i >= 0 && hits.length < 30; i--) {
    const m = db.messages[i];
    if (m.deleted || m.recalled || m.imageUrl || !m.text) continue;
    if (!m.text.toLowerCase().includes(needle)) continue;
    if (!canAccessConversation(user.id, m.conversationId)) continue;
    const meta = conversationMeta(m.conversationId);
    hits.push({
      id: m.id,
      conversationId: m.conversationId,
      conversationTitle: meta.title,
      conversationType: meta.type,
      avatar: meta.avatar,
      avatarUrl: meta.avatarUrl || '',
      senderNickname: (getUser(m.senderId) || {}).nickname || '已注销用户',
      text: m.text.length > 120 ? m.text.slice(0, 120) + '…' : m.text,
      createdAt: m.createdAt,
    });
  }
  ok(res, { messages: hits });
});

route('GET', '/api/bootstrap', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const conversations = userConversations(user.id);
  const friends = db.friendships
    .filter((f) => f.status === 'accepted' && (f.userA === user.id || f.userB === user.id))
    .map((f) => {
      const peerId = f.userA === user.id ? f.userB : f.userA;
      const peer = getUser(peerId);
      if (!peer) return null;
      return { user: publicUser(peer), conversationId: directConvId(user.id, peer.id) };
    })
    .filter(Boolean)
    .sort((a, b) => a.user.nickname.localeCompare(b.user.nickname, 'zh'));
  const requests = db.friendships
    .filter((f) => f.status === 'pending' && f.userB === user.id)
    .map((f) => {
      const from = getUser(f.requester);
      if (!from) return null;
      return { id: f.id, from: publicUser(from), createdAt: f.createdAt };
    })
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
  ok(res, {
    user: publicUser(user),
    conversations,
    friends,
    requests,
    unread: conversations.reduce((sum, c) => sum + c.unread, 0),
    settings: publicSettings(),
  });
});

// --- Users / friends ---
route('GET', '/api/users/search', async (req, res, url) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!limitRequest(req, res, 'user-search', 40, 60 * 1000)) return;
  const q = (queryParam(url, 'q') || '').trim().toLowerCase();
  if (!q) return ok(res, { users: [] });
  if (q.length > 40) return ok(res, { users: [] });
  const users = db.users
    .filter(
      (u) =>
        u.id !== user.id &&
        !u.banned &&
        (u.username.toLowerCase().includes(q) || u.nickname.toLowerCase().includes(q))
    )
    .slice(0, 20)
    .map((u) => {
      const f = getFriendship(user.id, u.id);
      let relation = 'none';
      if (f) {
        if (f.status === 'accepted') relation = 'friends';
        else relation = f.requester === user.id ? 'pending_out' : 'pending_in';
      }
      return Object.assign(publicUser(u), { relation });
    });
  ok(res, { users });
});

route('GET', '/api/friends', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const friends = db.friendships
    .filter((f) => f.status === 'accepted' && (f.userA === user.id || f.userB === user.id))
    .map((f) => {
      const peerId = f.userA === user.id ? f.userB : f.userA;
      const peer = getUser(peerId);
      return peer ? { user: publicUser(peer), conversationId: directConvId(user.id, peer.id), remark: (f.remarks && f.remarks[user.id]) || '' } : null;
    })
    .filter(Boolean);
  ok(res, { friends });
});

route('POST', '/api/friends/requests', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!limitRequest(req, res, 'friend-req', 15, 10 * 60 * 1000)) return;
  if (!hitRate('friend-req-user:' + user.id, 10, 60 * 60 * 1000)) {
    res.setHeader('Retry-After', '600');
    return bad(res, '发送好友申请过于频繁，请稍后再试', 429);
  }
  const body = await readBody(req);
  const target = getUser(String(body.userId || ''));
  if (!target) return bad(res, '用户不存在');
  if (target.id === user.id) return bad(res, '不能添加自己为好友');
  if (target.banned) return bad(res, '该用户不可添加');
  if (blockedEitherWay(user.id, target.id)) return bad(res, '当前无法向对方发送好友申请');
  const existing = getFriendship(user.id, target.id);
  if (existing) {
    if (existing.status === 'accepted') return bad(res, '你们已经是好友了');
    if (existing.requester === user.id) return bad(res, '已发送过好友申请，等待对方处理');
    return bad(res, '对方已向你发送好友申请，请在「新朋友」中处理');
  }
  const friendship = {
    id: uid('f'),
    userA: user.id,
    userB: target.id,
    status: 'pending',
    requester: user.id,
    createdAt: now(),
  };
  db.friendships.push(friendship);
  scheduleSave();
  sendToUser(target.id, 'friend_request', { request: { id: friendship.id, from: publicUser(user), createdAt: friendship.createdAt } });
  ok(res, { ok: true, request: { id: friendship.id, from: publicUser(user), createdAt: friendship.createdAt } });
});

route('POST', '/api/friends/requests/:id/accept', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const f = db.friendships.find((x) => x.id === params.id);
  if (!f || f.status !== 'pending' || f.userB !== user.id) return bad(res, '好友申请不存在');
  f.status = 'accepted';
  f.acceptedAt = now();
  scheduleSave();
  const requester = getUser(f.requester);
  const convId = directConvId(f.userA, f.userB);
  if (requester) {
    sendToUser(requester.id, 'friend_accepted', {
      friend: publicUser(user),
      conversation: buildConversation(convId, requester.id),
    });
    notifyConversation(convId);
  }
  ok(res, { ok: true, friend: publicUser(requester), conversation: buildConversation(convId, user.id) });
});

route('POST', '/api/friends/requests/:id/reject', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const idx = db.friendships.findIndex((x) => x.id === params.id && x.status === 'pending' && x.userB === user.id);
  if (idx === -1) return bad(res, '好友申请不存在');
  db.friendships.splice(idx, 1);
  scheduleSave();
  ok(res);
});

route('DELETE', '/api/friends/:userId', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const f = getFriendship(user.id, params.userId);
  if (!f || f.status !== 'accepted') return bad(res, '你们不是好友');
  db.friendships.splice(db.friendships.indexOf(f), 1);
  scheduleSave();
  sendToUser(params.userId, 'friend_removed', { userId: user.id });
  ok(res);
});

// 好友备注：仅自己可见
route('PATCH', '/api/friends/:userId/remark', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const f = getFriendship(user.id, params.userId);
  if (!f || f.status !== 'accepted') return bad(res, '你们不是好友');
  const body = await readBody(req);
  const remark = String(body.remark || '').trim().slice(0, 20).replace(/[\u0000-\u001f\u007f]/g, '');
  f.remarks = f.remarks && typeof f.remarks === 'object' ? f.remarks : {};
  if (remark) f.remarks[user.id] = remark;
  else delete f.remarks[user.id];
  scheduleSave();
  ok(res, { remark });
});

// 注销账号：需要密码确认
route('POST', '/api/me/delete', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (user.role === 'admin') return forbidden(res, '管理员账号不能在此注销');
  if (!limitRequest(req, res, 'me-delete', 3, 10 * 60 * 1000)) return;
  const body = await readBody(req);
  if (hashPassword(String(body.password || ''), user.salt) !== user.passwordHash) return bad(res, '密码不正确');
  deleteUserAccount(user);
  broadcastPresence(user);
  ok(res, { ok: true });
});

// 拉黑 / 屏蔽：屏蔽后双方无法私聊、无法发送好友申请
route('GET', '/api/blocks', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const list = db.blocks
    .filter((b) => b.blockerId === user.id)
    .map((b) => ({ id: b.id, user: publicUser(getUser(b.blockedId)), createdAt: b.createdAt }))
    .filter((x) => x.user);
  ok(res, { blocks: list });
});

route('POST', '/api/blocks', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('block:' + user.id, 20, 60 * 60 * 1000)) return bad(res, '操作过于频繁，请稍后再试', 429);
  const body = await readBody(req);
  const target = getUser(String(body.userId || ''));
  if (!target || target.id === user.id) return bad(res, '无效的用户');
  if (target.role === 'admin') return forbidden(res, '不能拉黑管理员');
  if (blockRecord(user.id, target.id)) return ok(res, { blocked: true });
  db.blocks.push({ id: uid('b'), blockerId: user.id, blockedId: target.id, createdAt: now() });
  const f = getFriendship(user.id, target.id);
  if (f) {
    db.friendships.splice(db.friendships.indexOf(f), 1);
    if (f.status === 'accepted') sendToUser(target.id, 'friend_removed', { userId: user.id });
  }
  scheduleSave();
  const blocks = db.blocks.filter((b) => b.blockerId === user.id).map((b) => ({ id: b.id, user: publicUser(getUser(b.blockedId)), createdAt: b.createdAt })).filter((x) => x.user);
  ok(res, { blocked: true, blocks });
});

route('DELETE', '/api/blocks/:userId', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const rec = blockRecord(user.id, params.userId);
  if (!rec) return bad(res, '未拉黑该用户');
  db.blocks.splice(db.blocks.indexOf(rec), 1);
  scheduleSave();
  ok(res, { blocked: false });
});

// 举报：消息或用户，进入管理员举报队列
const REPORT_REASONS = ['spam', 'abuse', 'porn', 'scam', 'other'];
function serializeReport(r) {
  let targetUserId = '';
  let targetUsername = '';
  let messageDeleted = false;
  if (r.targetType === 'user') {
    const t = getUser(r.targetId);
    targetUserId = t ? t.id : '';
    targetUsername = t ? t.username : '';
  } else {
    const m = db.messages.find((x) => x.id === r.targetId);
    const s = m ? getUser(m.senderId) : null;
    targetUserId = s ? s.id : '';
    targetUsername = s ? s.username : '';
    messageDeleted = !m || !!m.deleted;
  }
  return {
    id: r.id,
    reporterId: r.reporterId || '',
    reporterName: r.reporterName || '已注销用户',
    targetType: r.targetType,
    targetId: r.targetId,
    targetName: r.targetName,
    targetUserId,
    targetUsername,
    messageDeleted,
    conversationId: r.conversationId || '',
    reason: r.reason,
    detail: r.detail || '',
    snapshot: r.snapshot || '',
    status: r.status,
    createdAt: r.createdAt,
    resolvedBy: r.resolvedBy || '',
    resolvedAt: r.resolvedAt || 0,
    note: r.note || '',
  };
}
route('POST', '/api/reports', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('report:' + user.id, 10, 60 * 60 * 1000)) {
    res.setHeader('Retry-After', '600');
    return bad(res, '举报过于频繁，请稍后再试', 429);
  }
  const body = await readBody(req);
  const reason = String(body.reason || 'other');
  if (!REPORT_REASONS.includes(reason)) return bad(res, '举报类型无效');
  const detail = String(body.detail || '').trim().slice(0, 300);
  let targetType;
  let targetId;
  let targetName;
  let snapshot = '';
  let conversationId = '';
  if (body.messageId) {
    const m = db.messages.find((x) => x.id === body.messageId);
    if (!m || m.deleted || m.recalled) return bad(res, '消息不存在或已删除');
    if (!canAccessConversation(user.id, m.conversationId)) return forbidden(res, '无权举报该消息');
    const sender = getUser(m.senderId);
    targetType = 'message';
    targetId = m.id;
    conversationId = m.conversationId;
    targetName = (sender ? sender.nickname : '已注销用户') + ' 的消息';
    snapshot = m.imageUrl ? '[图片]' : String(m.text || '').slice(0, 200);
  } else if (body.userId) {
    const t = getUser(String(body.userId));
    if (!t) return bad(res, '用户不存在');
    if (t.id === user.id) return bad(res, '不能举报自己');
    targetType = 'user';
    targetId = t.id;
    targetName = t.nickname + ' (@' + t.username + ')';
  } else {
    return bad(res, '请选择要举报的消息或用户');
  }
  if (db.reports.some((r) => r.status === 'pending' && r.reporterId === user.id && r.targetId === targetId)) {
    return bad(res, '你已举报过该内容，请等待处理');
  }
  const report = {
    id: uid('r'),
    reporterId: user.id,
    reporterName: user.nickname,
    targetType,
    targetId,
    targetName,
    conversationId,
    reason,
    detail,
    snapshot,
    status: 'pending',
    createdAt: now(),
    resolvedBy: '',
    resolvedAt: 0,
    note: '',
  };
  db.reports.unshift(report);
  if (db.reports.length > 500) db.reports.length = 500;
  scheduleSave();
  ok(res, { report: serializeReport(report) });
});

// --- Conversations / messages ---
route('GET', '/api/conversations', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  ok(res, { conversations: userConversations(user.id) });
});

route('GET', '/api/conversations/:id/messages', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const convId = params.id;
  if (!canAccessConversation(user.id, convId)) return forbidden(res, '无权访问该会话');
  const before = Number(url.searchParams.get('before')) || 0;
  // peek=1：只读取不标记已读（前端断线补拉时使用，避免后台把未读清掉）
  const peek = url.searchParams.get('peek') === '1';
  const limit = Math.min(Number(url.searchParams.get('limit')) || 50, 100);
  let list = db.messages.filter((m) => m.conversationId === convId && !m.deleted && !m.recalled);
  if (before) list = list.filter((m) => m.createdAt < before);
  const slice = list.slice(-limit);
  const hasMore = list.length > limit;
  const messages = slice.map(serializeMessage);
  if (!before && !peek) {
    db.reads[user.id] = db.reads[user.id] || {};
    db.reads[user.id][convId] = now();
    scheduleSave();
  }
  ok(res, { messages, hasMore });
});

// 会话内消息搜索（仅本人可访问的会话，过滤已删除/撤回消息）
route('GET', '/api/conversations/:id/messages/search', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('msg-search:' + user.id, 30, 60 * 1000)) {
    res.setHeader('Retry-After', '30');
    return bad(res, '搜索过于频繁，请稍后再试', 429);
  }
  const convId = params.id;
  if (!canAccessConversation(user.id, convId)) return forbidden(res, '无权访问该会话');
  const q = (queryParam(url, 'q') || '').trim();
  if (!q) return ok(res, { results: [] });
  if (q.length > 50) return bad(res, '搜索词不能超过 50 个字符');
  const needle = q.toLowerCase();
  const results = [];
  for (let i = db.messages.length - 1; i >= 0 && results.length < 30; i--) {
    const m = db.messages[i];
    if (m.conversationId !== convId || m.deleted || m.recalled) continue;
    if (!String(m.text || '').toLowerCase().includes(needle)) continue;
    results.push(serializeMessage(m));
  }
  ok(res, { results, query: q });
});

// 全局聊天记录搜索：在当前用户可访问的全部会话中检索（过滤已删除/撤回）
route('GET', '/api/messages/search', async (req, res, url) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('msg-gsearch:' + user.id, 20, 60 * 1000)) {
    res.setHeader('Retry-After', '30');
    return bad(res, '搜索过于频繁，请稍后再试', 429);
  }
  const q = (queryParam(url, 'q') || '').trim();
  if (!q) return ok(res, { results: [], query: q });
  if (q.length > 50) return bad(res, '搜索词不能超过 50 个字符');
  const needle = q.toLowerCase();
  const results = [];
  const convCache = {};
  for (let i = db.messages.length - 1; i >= 0 && results.length < 50; i--) {
    const m = db.messages[i];
    if (m.deleted || m.recalled) continue;
    if (!String(m.text || '').toLowerCase().includes(needle)) continue;
    if (!canAccessConversation(user.id, m.conversationId)) continue;
    if (!(m.conversationId in convCache)) {
      const conv = buildConversation(m.conversationId, user.id);
      convCache[m.conversationId] = conv
        ? { id: conv.id, title: conv.title, type: conv.type, avatar: conv.avatar, avatarUrl: conv.avatarUrl || '', emoji: conv.emoji || '' }
        : null;
    }
    if (!convCache[m.conversationId]) continue;
    results.push(Object.assign(serializeMessage(m), { conversation: convCache[m.conversationId] }));
  }
  ok(res, { results, query: q });
});

route('POST', '/api/conversations/:id/messages', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('msg-user:' + user.id, 40, 60 * 1000)) {
    res.setHeader('Retry-After', '30');
    return bad(res, '发送过于频繁，请稍后再试', 429);
  }
  const convId = params.id;
  if (!canAccessConversation(user.id, convId)) return forbidden(res, '无权在该会话发送消息');
  if (convId.startsWith('g_')) {
    const group = getGroup(convId.slice(2));
    const official = group && (group.system || group.id === 'gnotice');
    const announcementOnly = official || (group && group.announcementOnly);
    if (announcementOnly && user.role !== 'admin') {
      return forbidden(res, official ? '官方公告群仅用于发布公告，暂时无法发言' : '该群组已开启仅公告模式，暂时无法发言');
    }
    if (group && user.role !== 'admin') {
      const remaining = groupMuteRemaining(group, user.id);
      if (remaining > 0) return forbidden(res, '你已被禁言，约 ' + Math.ceil(remaining / 60000) + ' 分钟后解除');
    }
  }
  const body = await readBody(req);
  const text = String(body.text || '').trim();
  const imageUrl = String(body.imageUrl || '').trim();
  if (imageUrl && !/^\/api\/media\/[A-Za-z0-9_.-]+$/.test(imageUrl)) return bad(res, '图片地址无效');
  if (!text && !imageUrl) return bad(res, '消息不能为空');
  if (text.length > 2000) return bad(res, '消息长度不能超过 2000 字');
  const hitWord = user.role === 'admin' ? '' : sensitiveWordIn(text);
  if (hitWord) {
    recordModeration(user, hitWord, text, convId);
    return bad(res, '消息包含敏感词「' + hitWord + '」，已被拦截');
  }
  let replyTo = null;
  if (body.replyTo) {
    const original = db.messages.find((m) => m.id === body.replyTo && m.conversationId === convId);
    if (original) {
      const sender = getUser(original.senderId);
      replyTo = {
        id: original.id,
        text: original.deleted ? '消息已删除' : original.recalled ? '消息已撤回' : String(original.text || '').slice(0, 120),
        senderNickname: sender ? sender.nickname : '已注销用户',
      };
    }
  }
  const message = {
    id: uid('m'),
    conversationId: convId,
    senderId: user.id,
    text,
    imageUrl,
    createdAt: now(),
    recalled: false,
    deleted: false,
    announcement: false,
    replyTo,
  };
  if (convId.startsWith('g_')) {
    const g = getGroup(convId.slice(2));
    message.mentionIds = g ? extractMentions(text, g.memberIds.map(getUser)) : [];
  }
  db.messages.push(message);
  db.reads[user.id] = db.reads[user.id] || {};
  db.reads[user.id][convId] = now();
  scheduleSave();
  broadcastMessage(message);
  notifyMentions(message, user);
  ok(res, { message: serializeMessage(message), conversation: buildConversation(convId, user.id) });
});

// @提及：给被提及的成员推送提醒
function notifyMentions(message, sender) {
  const ids = Array.isArray(message.mentionIds) ? message.mentionIds.filter((id) => id !== sender.id) : [];
  if (!ids.length) return;
  const view = serializeMessage(message);
  for (const id of ids) {
    sendToUser(id, 'mention', { conversationId: message.conversationId, message: view, senderNickname: sender.nickname });
  }
}

// 编辑自己发送的文本消息（15 分钟内）
route('POST', '/api/messages/:id/edit', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('msg-edit:' + user.id, 20, 60 * 1000)) {
    res.setHeader('Retry-After', '30');
    return bad(res, '操作过于频繁，请稍后再试', 429);
  }
  const m = db.messages.find((x) => x.id === params.id);
  if (!m || !canAccessConversation(user.id, m.conversationId)) return bad(res, '消息不存在', 404);
  if (m.senderId !== user.id && user.role !== 'admin') return forbidden(res, '只能编辑自己的消息');
  if (m.deleted || m.recalled) return bad(res, '消息已删除或撤回，无法编辑');
  if (m.announcement) return forbidden(res, '公告消息不能编辑');
  if (m.imageUrl) return bad(res, '图片消息暂不支持编辑');
  if (user.role !== 'admin' && now() - m.createdAt > EDIT_WINDOW) return bad(res, '消息发送超过 15 分钟，无法编辑');
  const body = await readBody(req);
  const text = String(body.text || '').trim();
  if (!text) return bad(res, '消息不能为空');
  if (text.length > 2000) return bad(res, '消息长度不能超过 2000 字');
  const hitWord = user.role === 'admin' ? '' : sensitiveWordIn(text);
  if (hitWord) {
    recordModeration(user, hitWord, text, m.conversationId);
    return bad(res, '消息包含敏感词「' + hitWord + '」，已被拦截');
  }
  if (text === m.text) return ok(res, { message: serializeMessage(m) });
  m.editHistory = Array.isArray(m.editHistory) ? m.editHistory : [];
  m.editHistory.push({ text: String(m.text || '').slice(0, 200), at: now() });
  if (m.editHistory.length > 5) m.editHistory.shift();
  m.text = text;
  m.editedAt = now();
  if (m.conversationId.startsWith('g_')) {
    const g = getGroup(m.conversationId.slice(2));
    m.mentionIds = g ? extractMentions(text, g.memberIds.map(getUser)) : [];
  }
  scheduleSave();
  broadcastMessageUpdate(m);
  notifyConversation(m.conversationId);
  notifyMentions(m, user);
  if (user.role === 'admin') audit(user, '编辑消息', conversationMeta(m.conversationId).title, text.slice(0, 40));
  ok(res, { message: serializeMessage(m) });
});

// 转发消息到其他会话
route('POST', '/api/messages/:id/pin', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('pin:' + user.id, 20, 60 * 1000)) {
    res.setHeader('Retry-After', '30');
    return bad(res, '操作过于频繁，请稍后再试', 429);
  }
  const message = db.messages.find((m) => m.id === params.id && !m.deleted && !m.recalled);
  if (!message) return bad(res, '消息不存在或已失效', 404);
  if (!canAccessConversation(user.id, message.conversationId)) return forbidden(res, '无权操作该会话');
  const isGroup = message.conversationId.startsWith('g_');
  let allowed = user.role === 'admin';
  if (!allowed && isGroup) {
    const group = getGroup(message.conversationId.slice(2));
    allowed = !!(group && group.ownerId === user.id);
  }
  if (!allowed && !isGroup) allowed = true; // 单聊双方都可以置顶
  if (!allowed) return forbidden(res, '只有群主或管理员可以置顶消息');
  const body = await readBody(req);
  const next = body.pinned === undefined ? true : !!body.pinned;
  message.pinned = next;
  message.pinnedAt = next ? now() : 0;
  message.pinnedBy = next ? user.id : '';
  scheduleSave();
  notifyConversation(message.conversationId);
  ok(res, { pinned: next, pinnedMessage: pinnedMessageOf(message.conversationId) });
});

route('POST', '/api/messages/:id/forward', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('msg-forward:' + user.id, 20, 60 * 1000)) {
    res.setHeader('Retry-After', '30');
    return bad(res, '操作过于频繁，请稍后再试', 429);
  }
  const source = db.messages.find((m) => m.id === params.id);
  if (!source || source.deleted || source.recalled) return bad(res, '原消息不存在或已删除');
  if (!canAccessConversation(user.id, source.conversationId)) return forbidden(res, '无权访问原会话');
  const body = await readBody(req);
  const targetId = String(body.conversationId || '');
  if (!targetId) return bad(res, '请选择要转发到的会话');
  if (targetId === source.conversationId) return bad(res, '不能转发到当前会话');
  if (!canAccessConversation(user.id, targetId)) return forbidden(res, '无权在该会话发送消息');
  if (targetId.startsWith('g_')) {
    const group = getGroup(targetId.slice(2));
    const official = group && (group.system || group.id === 'gnotice');
    const announcementOnly = official || (group && group.announcementOnly);
    if (announcementOnly && user.role !== 'admin') {
      return forbidden(res, official ? '官方公告群仅用于发布公告，暂时无法转发' : '该群组已开启仅公告模式，暂时无法转发');
    }
    if (group && user.role !== 'admin') {
      const remaining = groupMuteRemaining(group, user.id);
      if (remaining > 0) return forbidden(res, '你已被禁言，约 ' + Math.ceil(remaining / 60000) + ' 分钟后解除');
    }
  }
  const text = String(source.text || '').slice(0, 2000);
  const imageUrl = /^\/api\/media\/[A-Za-z0-9_.-]+$/.test(source.imageUrl || '') ? source.imageUrl : '';
  if (!text && !imageUrl) return bad(res, '该消息不支持转发');
  const hitWord = user.role === 'admin' ? '' : sensitiveWordIn(text);
  if (hitWord) {
    recordModeration(user, hitWord, text, targetId);
    return bad(res, '消息包含敏感词「' + hitWord + '」，已被拦截');
  }
  const sourceSender = getUser(source.senderId);
  const message = {
    id: uid('m'),
    conversationId: targetId,
    senderId: user.id,
    text,
    imageUrl,
    createdAt: now(),
    recalled: false,
    deleted: false,
    announcement: false,
    forwardedFrom: sourceSender ? sourceSender.nickname : '未知用户',
  };
  db.messages.push(message);
  db.reads[user.id] = db.reads[user.id] || {};
  db.reads[user.id][targetId] = now();
  scheduleSave();
  broadcastMessage(message);
  ok(res, { message: serializeMessage(message), conversation: buildConversation(targetId, user.id) });
});

route('POST', '/api/conversations/:id/read', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!canAccessConversation(user.id, params.id)) return forbidden(res, '无权访问该会话');
  db.reads[user.id] = db.reads[user.id] || {};
  db.reads[user.id][params.id] = now();
  scheduleSave();
  const conv = buildConversation(params.id, user.id);
  if (conv) sendToUser(user.id, 'conversation', { conversation: conv });
  ok(res);
});

route('DELETE', '/api/messages/:id', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const message = db.messages.find((m) => m.id === params.id);
  if (!message) return bad(res, '消息不存在');
  if (message.senderId !== user.id) return forbidden(res, '只能撤回自己的消息');
  if (message.deleted) return bad(res, '消息已被删除');
  if (now() - message.createdAt > RECALL_WINDOW) return bad(res, '超过 2 分钟，无法撤回');
  message.recalled = true;
  scheduleSave();
  broadcastMessageUpdate(message);
  ok(res);
});

route('POST', '/api/typing', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('typing:' + user.id, 60, 60 * 1000)) return ok(res);
  const body = await readBody(req);
  const convId = String(body.conversationId || '');
  if (!canAccessConversation(user.id, convId)) return ok(res);
  sendToUsers(
    conversationParticipants(convId).filter((id) => id !== user.id),
    'typing',
    { conversationId: convId, user: { id: user.id, nickname: user.nickname }, active: true }
  );
  ok(res);
});

// --- Groups ---
route('POST', '/api/groups', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!limitRequest(req, res, 'group-create', 10, 60 * 60 * 1000)) return;
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  const description = String(body.description || '').trim().slice(0, 120);
  if (!name || name.length > 24) return bad(res, '群名称需为 1-24 个字符');
  if (/[\u0000-\u001f\u007f]/.test(name)) return bad(res, '群名称不能包含控制字符');
  const group = {
    id: uid('g'),
    name,
    emoji: '',
    avatar: Math.floor(Math.random() * AVATARS.length),
    ownerId: user.id,
    memberIds: [user.id],
    description,
    createdAt: now(),
  };
  db.groups.push(group);
  scheduleSave();
  ok(res, { group: serializeGroup(group), conversation: buildConversation('g_' + group.id, user.id) });
});

function serializeGroup(g) {
  const owner = getUser(g.ownerId);
  return {
    id: g.id,
    name: g.name,
    avatar: g.avatar,
    avatarUrl: g.avatarUrl || '',
    ownerId: g.ownerId,
    ownerName: owner ? owner.nickname : '已注销用户',
    description: g.description,
    createdAt: g.createdAt,
    announcementOnly: Boolean(g.system || g.announcementOnly || g.id === 'gnotice'),
    system: !!g.system,
    adminIds: groupAdminIds(g),
    mutes: Object.fromEntries(Object.entries(groupMutes(g)).filter(([, until]) => Number(until) > now())),
    members: g.memberIds.map((id) => publicUser(getUser(id))).filter(Boolean),
  };
}

route('GET', '/api/groups/:id', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const g = getGroup(params.id);
  if (!g || (!g.memberIds.includes(user.id) && user.role !== 'admin')) return bad(res, '群组不存在', 404);
  ok(res, { group: serializeGroup(g) });
});

route('PATCH', '/api/groups/:id', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const g = getGroup(params.id);
  if (!g || (!g.memberIds.includes(user.id) && user.role !== 'admin')) return bad(res, '群组不存在', 404);
  const body = await readBody(req);
  const mgrOnly = Object.keys(body || {}).every((k) => k === 'announcement' || k === 'description');
  if (g.ownerId !== user.id && user.role !== 'admin' && !(isGroupAdmin(g, user.id) && mgrOnly)) return forbidden(res, '只有群主可以修改群信息');
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name || name.length > 24) return bad(res, '群名称需为 1-24 个字符');
    g.name = name;
  }
  if (body.description !== undefined) g.description = String(body.description).trim().slice(0, 120);
  if (body.avatarUrl !== undefined) {
    const avatarUrl = String(body.avatarUrl || '');
    if (avatarUrl && !/^\/api\/media\/[A-Za-z0-9_.-]+$/.test(avatarUrl)) return bad(res, '群头像地址无效');
    g.avatarUrl = avatarUrl;
  }
  if (body.ownerId !== undefined) {
    const nextOwner = getUser(String(body.ownerId));
    if (!nextOwner || !g.memberIds.includes(nextOwner.id)) return bad(res, '新群主必须是群成员');
    if (nextOwner.id === g.ownerId) return ok(res, { group: serializeGroup(g) });
    g.ownerId = nextOwner.id;
    if (user.role === 'admin') audit(user, '转移群主', g.name, '新群主：' + nextOwner.nickname);
  }
  scheduleSave();
  notifyConversation('g_' + g.id);
  sendToUsers(g.memberIds, 'group_updated', { group: serializeGroup(g) });
  ok(res, { group: serializeGroup(g) });
});

// 群管理员：群主设置 / 取消（站点管理员亦可操作）
route('PATCH', '/api/groups/:id/members/:userId/role', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const g = getGroup(params.id);
  if (!g || (!g.memberIds.includes(user.id) && user.role !== 'admin')) return bad(res, '群组不存在', 404);
  if (g.ownerId !== user.id && user.role !== 'admin') return forbidden(res, '只有群主可以设置群管理员');
  const target = getUser(params.userId);
  if (!target || !g.memberIds.includes(target.id)) return bad(res, '对方不是群成员');
  if (target.id === g.ownerId) return bad(res, '群主无需设置');
  const body = await readBody(req);
  const role = String(body.role || '');
  if (!['admin', 'member'].includes(role)) return bad(res, '角色无效');
  g.adminIds = groupAdminIds(g);
  if (role === 'admin' && !g.adminIds.includes(target.id)) g.adminIds.push(target.id);
  if (role === 'member') g.adminIds = g.adminIds.filter((id) => id !== target.id);
  scheduleSave();
  sendToUsers(g.memberIds, 'group_updated', { group: serializeGroup(g) });
  if (user.role === 'admin') audit(user, role === 'admin' ? '设为群管理员' : '取消群管理员', g.name, target.nickname);
  ok(res, { group: serializeGroup(g) });
});

// 群禁言：群主可禁言任何人（含管理员），群管理员只能禁言普通成员
route('POST', '/api/groups/:id/mute', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const g = getGroup(params.id);
  if (!g || (!g.memberIds.includes(user.id) && user.role !== 'admin')) return bad(res, '群组不存在', 404);
  if (!canManageGroup(g, user)) return forbidden(res, '只有群主或群管理员可以禁言');
  const body = await readBody(req);
  const target = getUser(String(body.userId || ''));
  if (!target || !g.memberIds.includes(target.id)) return bad(res, '对方不是群成员');
  if (target.id === g.ownerId) return forbidden(res, '不能禁言群主');
  if (isGroupAdmin(g, target.id) && g.ownerId !== user.id && user.role !== 'admin') return forbidden(res, '只有群主可以禁言群管理员');
  const minutes = Math.floor(Number(body.minutes) || 0);
  if (minutes < 1 || minutes > 1440) return bad(res, '禁言时长需为 1-1440 分钟');
  g.mutes = groupMutes(g);
  g.mutes[target.id] = now() + minutes * 60 * 1000;
  scheduleSave();
  sendToUsers(g.memberIds, 'group_updated', { group: serializeGroup(g) });
  sendToUser(target.id, 'group_muted', { groupId: g.id, groupName: g.name, until: g.mutes[target.id] });
  if (user.role === 'admin') audit(user, '禁言成员', g.name, target.nickname + ' ' + minutes + ' 分钟');
  ok(res, { group: serializeGroup(g), until: g.mutes[target.id] });
});

route('POST', '/api/groups/:id/unmute', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const g = getGroup(params.id);
  if (!g || (!g.memberIds.includes(user.id) && user.role !== 'admin')) return bad(res, '群组不存在', 404);
  if (!canManageGroup(g, user)) return forbidden(res, '只有群主或群管理员可以解除禁言');
  const body = await readBody(req);
  const target = getUser(String(body.userId || ''));
  if (!target || !g.memberIds.includes(target.id)) return bad(res, '对方不是群成员');
  g.mutes = groupMutes(g);
  delete g.mutes[target.id];
  scheduleSave();
  sendToUsers(g.memberIds, 'group_updated', { group: serializeGroup(g) });
  if (user.role === 'admin') audit(user, '解除禁言', g.name, target.nickname);
  ok(res, { group: serializeGroup(g) });
});

route('POST', '/api/groups/:id/announcement', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const g = getGroup(params.id);
  if (!g || (!g.memberIds.includes(user.id) && user.role !== 'admin')) return bad(res, '群组不存在', 404);
  if (!canManageGroup(g, user)) return forbidden(res, '只有群主或管理员可以发布群公告');
  const body = await readBody(req);
  const text = String(body.text || '').trim();
  if (!text) return bad(res, '公告内容不能为空');
  if (text.length > 500) return bad(res, '公告内容不能超过 500 字');
  const message = {
    id: uid('m'),
    conversationId: 'g_' + g.id,
    senderId: user.id,
    text,
    createdAt: now(),
    recalled: false,
    deleted: false,
    announcement: true,
    replyTo: null,
  };
  db.messages.push(message);
  scheduleSave();
  broadcastMessage(message);
  if (user.role === 'admin') audit(user, '发布群公告', g.name, text.slice(0, 40));
  ok(res, { message: serializeMessage(message) });
});

route('POST', '/api/groups/:id/invite', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('group-invite:' + user.id, 30, 10 * 60 * 1000)) {
    res.setHeader('Retry-After', '600');
    return bad(res, '邀请过于频繁，请稍后再试', 429);
  }
  const g = getGroup(params.id);
  if (!g || !g.memberIds.includes(user.id)) return bad(res, '群组不存在', 404);
  const body = await readBody(req);
  const target = getUser(String(body.userId || ''));
  if (!target) return bad(res, '用户不存在');
  if (target.banned) return bad(res, '该用户不可邀请');
  if (g.memberIds.includes(target.id)) return bad(res, '对方已在群内');
  if (user.role !== 'admin' && !areFriends(user.id, target.id)) return forbidden(res, '只能邀请好友入群');
  if (g.memberIds.length >= (Number(db.settings.maxGroupSize) || 200)) return bad(res, '群成员已达上限');
  g.memberIds.push(target.id);
  scheduleSave();
  const convId = 'g_' + g.id;
  notifyConversation(convId);
  sendToUsers(g.memberIds, 'group_updated', { group: serializeGroup(g) });
  const conv = buildConversation(convId, target.id);
  if (conv) sendToUser(target.id, 'conversation', { conversation: conv });
  ok(res);
});

route('DELETE', '/api/groups/:id/members/:userId', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const g = getGroup(params.id);
  if (!g) return bad(res, '群组不存在', 404);
  if (g.ownerId !== user.id && user.role !== 'admin') return forbidden(res, '只有群主可以移除成员');
  if (params.userId === g.ownerId) return bad(res, '不能移除群主');
  const idx = g.memberIds.indexOf(params.userId);
  if (idx === -1) return bad(res, '该用户不在群内');
  g.memberIds.splice(idx, 1);
  scheduleSave();
  sendToUser(params.userId, 'group_removed', { groupId: g.id });
  notifyConversation('g_' + g.id);
  sendToUsers(g.memberIds, 'group_updated', { group: serializeGroup(g) });
  ok(res);
});

route('POST', '/api/groups/:id/leave', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const g = getGroup(params.id);
  if (!g || !g.memberIds.includes(user.id)) return bad(res, '群组不存在', 404);
  g.memberIds.splice(g.memberIds.indexOf(user.id), 1);
  if (g.ownerId === user.id) {
    if (g.memberIds.length) {
      g.ownerId = g.memberIds[0];
    } else {
      db.groups.splice(db.groups.indexOf(g), 1);
      db.messages = db.messages.filter((m) => m.conversationId !== 'g_' + g.id);
    }
  }
  scheduleSave();
  sendToUser(user.id, 'group_removed', { groupId: g.id });
  notifyConversation('g_' + g.id);
  sendToUsers(g.memberIds, 'group_updated', { group: serializeGroup(g) });
  ok(res);
});

route('DELETE', '/api/groups/:id', async (req, res, url, params) => {
  const user = requireUser(req, res);
  if (!user) return;
  const g = getGroup(params.id);
  if (!g) return bad(res, '群组不存在', 404);
  if (g.ownerId !== user.id && user.role !== 'admin') return forbidden(res, '只有群主可以解散群组');
  const memberIds = g.memberIds.slice();
  db.groups.splice(db.groups.indexOf(g), 1);
  db.messages = db.messages.filter((m) => m.conversationId !== 'g_' + g.id);
  scheduleSave();
  sendToUsers(memberIds, 'group_removed', { groupId: g.id });
  if (user.role === 'admin') audit(user, '解散群组', g.name, '群组已被解散');
  ok(res);
});

// --- Admin ---
route('GET', '/api/admin/stats', async (req, res) => {
  const user = requireAdmin(req, res);
  if (!user) return;
  const day = 24 * 60 * 60 * 1000;
  const messagesPerDay = [];
  const usersPerDay = [];
  for (let i = 6; i >= 0; i--) {
    const start = new Date(now() - i * day);
    start.setHours(0, 0, 0, 0);
    const end = start.getTime() + day;
    const count = db.messages.filter((m) => m.createdAt >= start.getTime() && m.createdAt < end).length;
    messagesPerDay.push({
      date: (start.getMonth() + 1) + '/' + start.getDate(),
      count,
    });
    usersPerDay.push({
      date: (start.getMonth() + 1) + '/' + start.getDate(),
      count: db.users.filter((u) => u.createdAt >= start.getTime() && u.createdAt < end).length,
    });
  }
  const topGroups = db.groups
    .map((g) => ({
      id: g.id,
      name: g.name,
      avatar: g.avatar,
      avatarUrl: g.avatarUrl || '',
      memberCount: g.memberIds.length,
      messageCount: db.messages.filter((m) => m.conversationId === 'g_' + g.id).length,
    }))
    .sort((a, b) => b.messageCount - a.messageCount)
    .slice(0, 5);
  ok(res, {
    stats: {
      users: db.users.length,
      online: [...clients.keys()].filter((id) => clients.get(id).size > 0).length,
      messages: db.messages.filter((m) => !m.deleted).length,
      groups: db.groups.length,
      friendships: db.friendships.filter((f) => f.status === 'accepted').length,
      newUsers7: db.users.filter((u) => u.createdAt > now() - 7 * day).length,
      bannedUsers: db.users.filter((u) => u.banned).length,
      adminUsers: db.users.filter((u) => u.role === 'admin').length,
      pendingRequests: db.friendships.filter((f) => f.status === 'pending').length,
      pendingReports: db.reports.filter((r) => r.status === 'pending').length,
      blockedPairs: db.blocks.length,
      announcements: db.messages.filter((m) => m.announcement && !m.deleted).length,
      messagesPerDay,
      usersPerDay,
      topGroups,
    },
  });
});

route('GET', '/api/admin/invites', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const invites = db.invites
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((i) => {
      const remaining = Math.max(0, (Number(i.maxUses) || 0) - (Number(i.uses) || 0));
      let status = 'valid';
      if (i.disabled) status = 'disabled';
      else if (i.expiresAt && i.expiresAt < now()) status = 'expired';
      else if (!remaining) status = 'exhausted';
      return {
        code: i.code,
        maxUses: i.maxUses,
        uses: i.uses,
        remaining,
        status,
        expiresAt: i.expiresAt || 0,
        disabled: !!i.disabled,
        createdAt: i.createdAt,
        createdBy: i.createdBy || '',
        usedBy: (i.usedBy || []).slice(-8).map((u) => ({ nickname: u.nickname, at: u.at })),
      };
    });
  ok(res, { invites });
});

route('POST', '/api/admin/invites', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const body = await readBody(req);
  const count = Math.min(20, Math.max(1, Number(body.count) || 1));
  const maxUses = Math.min(1000, Math.max(1, Number(body.maxUses) || 1));
  const days = Math.min(365, Math.max(0, Number(body.expiresInDays) || 0));
  const created = [];
  for (let i = 0; i < count; i += 1) {
    let code = '';
    do {
      code = 'AUR-' + crypto.randomBytes(4).toString('hex').toUpperCase();
    } while (db.invites.some((x) => x.code === code));
    const invite = {
      code,
      maxUses,
      uses: 0,
      expiresAt: days ? now() + days * 86400000 : 0,
      disabled: false,
      createdAt: now(),
      createdBy: admin.nickname,
      usedBy: [],
    };
    db.invites.push(invite);
    created.push(invite);
  }
  scheduleSave();
  audit(admin, '生成邀请码', created.map((c) => c.code).join(', '), '共 ' + count + ' 个');
  ok(res, { invites: created });
});

route('PATCH', '/api/admin/invites/:code', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const invite = db.invites.find((i) => i.code === String(params.code || '').toUpperCase());
  if (!invite) return bad(res, '邀请码不存在', 404);
  const body = await readBody(req);
  if (body.disabled !== undefined) invite.disabled = !!body.disabled;
  if (body.maxUses !== undefined) invite.maxUses = Math.min(1000, Math.max(invite.uses, Number(body.maxUses) || 1));
  scheduleSave();
  audit(admin, invite.disabled ? '停用邀请码' : '启用邀请码', invite.code, '');
  ok(res);
});

route('DELETE', '/api/admin/invites/:code', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const code = String(params.code || '').toUpperCase();
  const index = db.invites.findIndex((i) => i.code === code);
  if (index < 0) return bad(res, '邀请码不存在', 404);
  db.invites.splice(index, 1);
  scheduleSave();
  audit(admin, '删除邀请码', code, '');
  ok(res);
});

route('GET', '/api/admin/users', async (req, res, url) => {
  const user = requireAdmin(req, res);
  if (!user) return;
  const q = (queryParam(url, 'q') || '').trim().toLowerCase();
  const messageCounts = {};
  for (const m of db.messages) {
    if (!m.deleted) messageCounts[m.senderId] = (messageCounts[m.senderId] || 0) + 1;
  }
  const friendCounts = {};
  for (const f of db.friendships) {
    if (f.status !== 'accepted') continue;
    friendCounts[f.userA] = (friendCounts[f.userA] || 0) + 1;
    friendCounts[f.userB] = (friendCounts[f.userB] || 0) + 1;
  }
  const groupCounts = {};
  for (const g of db.groups) {
    for (const id of g.memberIds || []) groupCounts[id] = (groupCounts[id] || 0) + 1;
  }
  const users = db.users
    .filter((u) => !q || u.username.toLowerCase().includes(q) || u.nickname.toLowerCase().includes(q) || String(u.email || '').toLowerCase().includes(q))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((u) =>
      Object.assign(publicUser(u), {
        email: u.email || '',
        emailVerified: !!u.emailVerified,
        inviteCode: u.inviteCode || '',
        messageCount: messageCounts[u.id] || 0,
        friendCount: friendCounts[u.id] || 0,
        groupCount: groupCounts[u.id] || 0,
      })
    );
  ok(res, { users });
});

route('POST', '/api/admin/users/:id/ban', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  if (target.role === 'admin') return forbidden(res, '不能封禁管理员账号');
  const body = await readBody(req);
  target.banned = !!body.banned;
  if (target.banned) {
    revokeUserSessions(target.id);
    sendToUser(target.id, 'banned', { reason: '账号已被管理员封禁' });
    closeUserStreams(target.id);
    audit(admin, '封禁用户', target.nickname, '@' + target.username);
  } else {
    audit(admin, '解封用户', target.nickname, '@' + target.username);
  }
  scheduleSave();
  broadcastPresence(target);
  ok(res, { user: publicUser(target) });
});

route('DELETE', '/api/admin/users/:id', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  if (target.role === 'admin') return forbidden(res, '不能删除管理员账号');
  deleteUserAccount(target);
  audit(admin, '删除用户', target.nickname, '@' + target.username);
  ok(res);
});

route('POST', '/api/admin/users', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const nickname = String(body.nickname || '').trim();
  const password = String(body.password || '');
  const role = body.role === 'admin' ? 'admin' : 'user';
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) return bad(res, '用户名需为 3-20 位字母、数字或下划线');
  if (!nickname || nickname.length > 24) return bad(res, '昵称需为 1-24 个字符');
  if (/[\u0000-\u001f\u007f]/.test(nickname)) return bad(res, '昵称不能包含控制字符');
  if (role !== 'admin' && reservedNameHit(nickname)) return forbidden(res, reservedNameReason());
  if (nicknameTaken(nickname)) return bad(res, '该昵称已被使用');
  const weakCreate = weakPasswordReason(password, username);
  if (weakCreate) return bad(res, weakCreate);
  if (getUserByUsername(username)) return bad(res, '该用户名已被占用');
  const { salt, hash } = makePassword(password);
  const user = {
    id: uid('u'),
    username,
    nickname,
    salt,
    passwordHash: hash,
    bio: '',
    avatar: Math.floor(Math.random() * AVATARS.length),
    role,
    banned: false,
    createdAt: now(),
    lastSeen: now(),
  };
  db.users.push(user);
  joinNoticeGroup(user);
  scheduleSave();
  sendWelcomeDm(user);
  audit(admin, '创建用户', nickname, '@' + username + (role === 'admin' ? ' · 管理员' : ''));
  ok(res, { user: publicUser(user) });
});

route('POST', '/api/admin/users/batch', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const body = await readBody(req);
  const action = String(body.action || '');
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  if (!['ban', 'unban', 'delete'].includes(action)) return bad(res, '不支持的批量操作');
  if (!ids.length) return bad(res, '请先选择要操作的用户');
  let done = 0;
  let skipped = 0;
  for (const id of ids) {
    const target = getUser(id);
    if (!target || target.id === admin.id || target.role === 'admin') {
      skipped++;
      continue;
    }
    if (action === 'delete') {
      deleteUserAccount(target);
    } else {
      target.banned = action === 'ban';
      if (target.banned) {
        revokeUserSessions(target.id);
        sendToUser(target.id, 'banned', { reason: '账号已被管理员封禁' });
        closeUserStreams(target.id);
      }
      broadcastPresence(target);
    }
    done++;
  }
  scheduleSave();
  const labels = { ban: '批量封禁用户', unban: '批量解封用户', delete: '批量删除用户' };
  audit(admin, labels[action], done + ' 个账号', skipped ? '跳过 ' + skipped + ' 个（管理员或不存在）' : '');
  ok(res, { done, skipped });
});

route('GET', '/api/admin/groups', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const groups = db.groups
    .map((g) => ({
      id: g.id,
      name: g.name,
      avatar: g.avatar,
      avatarUrl: g.avatarUrl || '',
      announcementOnly: Boolean(g.system || g.announcementOnly || g.id === 'gnotice'),
      system: !!g.system,
      ownerName: (getUser(g.ownerId) || {}).nickname || '已注销用户',
      memberCount: (g.memberIds || []).length,
      messageCount: db.messages.filter((m) => m.conversationId === 'g_' + g.id).length,
      createdAt: g.createdAt,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
  ok(res, { groups });
});

route('DELETE', '/api/admin/groups/:id', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const g = getGroup(params.id);
  if (!g) return bad(res, '群组不存在', 404);
  const memberIds = g.memberIds.slice();
  db.groups.splice(db.groups.indexOf(g), 1);
  db.messages = db.messages.filter((m) => m.conversationId !== 'g_' + g.id);
  scheduleSave();
  sendToUsers(memberIds, 'group_removed', { groupId: g.id });
  audit(admin, '解散群组', g.name, '成员 ' + memberIds.length + ' 人');
  ok(res);
});

route('GET', '/api/admin/messages', async (req, res, url) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const q = (queryParam(url, 'q') || '').trim().toLowerCase();
  const convFilter = url.searchParams.get('conversationId') || '';
  const status = String(url.searchParams.get('status') || '').toLowerCase();
  const fromTs = Number(url.searchParams.get('from')) || 0;
  const toTs = Number(url.searchParams.get('to')) || 0;
  const senderFilter = (queryParam(url, 'sender') || '').trim().toLowerCase();
  const senderNameCache = new Map();
  const senderName = (id) => {
    if (!senderNameCache.has(id)) {
      const u = getUser(id);
      senderNameCache.set(id, (((u || {}).nickname) || '').toLowerCase());
    }
    return senderNameCache.get(id);
  };
  const list = db.messages
    .filter((m) => !convFilter || m.conversationId === convFilter)
    .filter((m) => !fromTs || m.createdAt >= fromTs)
    .filter((m) => !toTs || m.createdAt <= toTs)
    .filter((m) => !senderFilter || senderName(m.senderId).includes(senderFilter))
    .filter((m) => {
      if (status === 'deleted') return !!m.deleted;
      if (status === 'recalled') return !m.deleted && !!m.recalled;
      if (status === 'normal') return !m.deleted && !m.recalled;
      return true;
    })
    .filter((m) => {
      if (!q) return true;
      const text = String(m.text || '').toLowerCase();
      return text.includes(q) || senderName(m.senderId).includes(q);
    })
    .slice(-300)
    .reverse()
    .map((m) => {
      const meta = conversationMeta(m.conversationId);
      return Object.assign(serializeMessage(m), {
        conversationTitle: meta.title,
        conversationType: meta.type,
      });
    });
  ok(res, { messages: list });
});

route('DELETE', '/api/admin/messages/:id', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const message = db.messages.find((m) => m.id === params.id);
  if (!message) return bad(res, '消息不存在');
  const snippet = message.deleted ? '' : String(message.text || '').slice(0, 40);
  message.deleted = true;
  scheduleSave();
  broadcastMessageUpdate(message);
  audit(admin, '删除消息', (getUser(message.senderId) || {}).nickname || '已注销用户', snippet);
  ok(res);
});

route('POST', '/api/admin/broadcast', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const body = await readBody(req);
  const text = String(body.text || '').trim();
  if (!text) return bad(res, '公告内容不能为空');
  if (text.length > 1000) return bad(res, '公告内容不能超过 1000 字');
  const group = ensureNoticeGroup();
  if (!group) return bad(res, '官方公告群暂不可用');
  const conversationId = 'g_' + group.id;
  const targetName = group.name;
  for (const u of db.users) {
    if (!u.banned && !group.memberIds.includes(u.id)) group.memberIds.push(u.id);
  }
  const message = {
    id: uid('m'),
    conversationId,
    senderId: admin.id,
    text,
    createdAt: now(),
    recalled: false,
    deleted: false,
    announcement: true,
    replyTo: null,
  };
  db.messages.push(message);
  scheduleSave();
  broadcastMessage(message);
  audit(admin, '发布公告', targetName, text.slice(0, 40));
  ok(res, { message: serializeMessage(message), targetName });
});

route('GET', '/api/admin/audit', async (req, res, url) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const q = (queryParam(url, 'q') || '').trim().toLowerCase();
  const action = (queryParam(url, 'action') || '').trim();
  const days = Math.min(3650, Math.max(0, parseInt(url.searchParams.get('days') || '0', 10) || 0));
  const cutoff = days ? now() - days * 86400000 : 0;
  const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
  const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10) || 50));
  const filtered = db.audit.filter((a) => {
    if (cutoff && (!a.createdAt || a.createdAt < cutoff)) return false;
    if (action && a.action !== action) return false;
    if (!q) return true;
    return (
      String(a.actorName || '').toLowerCase().includes(q) ||
      String(a.target || '').toLowerCase().includes(q) ||
      String(a.detail || '').toLowerCase().includes(q) ||
      String(a.action || '').toLowerCase().includes(q)
    );
  });
  ok(res, { audit: filtered.slice(offset, offset + limit), total: filtered.length });
});

// --- Admin: user management ---
route('GET', '/api/admin/users/:id', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  ok(res, {
    user: Object.assign(publicUser(target), {
      email: target.email || '',
      emailVerified: !!target.emailVerified,
      inviteCode: target.inviteCode || '',
      welcomeEmailSent: !!target.welcomeEmailSent,
      lastLoginAt: target.lastLoginAt || 0,
      lastLoginIp: target.lastLoginIp || '',
      sessionCount: Object.values(db.sessions).filter((id) => id === target.id).length,
      messageCount: db.messages.filter((m) => m.senderId === target.id && !m.deleted).length,
      friendCount: db.friendships.filter((f) => f.status === 'accepted' && (f.userA === target.id || f.userB === target.id)).length,
      groupCount: db.groups.filter((g) => g.memberIds.includes(target.id)).length,
    }),
    groups: db.groups
      .filter((g) => g.memberIds.includes(target.id))
      .map((g) => ({ id: g.id, name: g.name, avatar: g.avatar, memberCount: g.memberIds.length })),
    friends: db.friendships
      .filter((f) => f.status === 'accepted' && (f.userA === target.id || f.userB === target.id))
      .map((f) => publicUser(getUser(f.userA === target.id ? f.userB : f.userA)))
      .filter(Boolean),
    recentMessages: db.messages
      .filter((m) => m.senderId === target.id)
      .slice(-20)
      .reverse()
      .map((m) => Object.assign(serializeMessage(m), { conversationTitle: conversationMeta(m.conversationId).title })),
  });
});

route('PATCH', '/api/admin/users/:id', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  const body = await readBody(req);
  if (body.role !== undefined) {    const role = body.role === 'admin' ? 'admin' : 'user';
    if (target.id === admin.id && role !== 'admin') return bad(res, '不能取消自己的管理员权限');
    if (target.role === 'admin' && role !== 'admin') {
      const otherAdmins = db.users.filter((u) => u.role === 'admin' && u.id !== target.id && !u.banned);
      if (!otherAdmins.length) return bad(res, '至少需要保留一名管理员');
    }
    target.role = role;
    audit(admin, role === 'admin' ? '设为管理员' : '取消管理员', target.nickname, '@' + target.username);
  }
  if (body.nickname !== undefined) {
    const nickname = String(body.nickname).trim();
    if (!nickname || nickname.length > 24) return bad(res, '昵称需为 1-24 个字符');
    if (/[\u0000-\u001f\u007f]/.test(nickname)) return bad(res, '昵称不能包含控制字符');
    if (target.role !== 'admin' && reservedNameHit(nickname)) return forbidden(res, reservedNameReason());
    if (nicknameTaken(nickname, target.id)) return bad(res, '该昵称已被使用');
    target.nickname = nickname;
  }
  if (body.bio !== undefined) target.bio = String(body.bio).trim().slice(0, 120);
  if (body.avatar !== undefined) {
    const avatar = Number(body.avatar);
    if (!Number.isInteger(avatar) || avatar < 0 || avatar >= AVATARS.length) return bad(res, '头像无效');
    target.avatar = avatar;
  }
  if (body.avatarUrl !== undefined) {
    const avatarUrl = String(body.avatarUrl || '');
    if (avatarUrl && !/^\/api\/media\/[A-Za-z0-9_.-]+$/.test(avatarUrl)) return bad(res, '头像地址无效');
    target.avatarUrl = avatarUrl;
  }
  if (body.email !== undefined) {
    const email = String(body.email || '').trim().toLowerCase();
    if (email) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, '邮箱格式不正确');
      if (email.length > 120) return bad(res, '邮箱过长');
      if (db.users.some((u) => u.id !== target.id && u.email && u.email === email)) return bad(res, '该邮箱已被其他账号使用');
    }
    target.email = email;
    if (email) target.emailVerified = true;
    target.welcomeEmailSent = false;
    audit(admin, '修改邮箱', target.nickname, email || '(清空)');
  }
  if (body.banned !== undefined) target.banned = !!body.banned;
  scheduleSave();
  broadcastPresence(target);
  ok(res, { user: publicUser(target) });
});

route('POST', '/api/admin/users/:id/reset-password', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  if (target.id === admin.id) return bad(res, '请在个人设置中修改自己的密码');
  const body = await readBody(req);
  const password = String(body.password || '');
  const weakAdminReset = weakPasswordReason(password, target.username);
  if (weakAdminReset) return bad(res, weakAdminReset);
  const { salt, hash } = makePassword(password);
  target.salt = salt;
  target.passwordHash = hash;
  revokeUserSessions(target.id);
  closeUserStreams(target.id);
  scheduleSave();
  audit(admin, '重置密码', target.nickname, '@' + target.username);
  ok(res);
});

route('POST', '/api/admin/users/:id/logout', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  const revoked = revokeUserSessions(target.id);
  closeUserStreams(target.id);
  scheduleSave();
  audit(admin, '强制下线', target.nickname, '@' + target.username + ' · ' + revoked + ' 个会话');
  ok(res, { revoked });
});

route('GET', '/api/admin/users/:id/sessions', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  ok(res, { sessions: listUserSessions(target.id, '') });
});

route('DELETE', '/api/admin/users/:id/sessions/:key', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  const key = String(params.key || '');
  if (!key || db.sessions[key] !== target.id) return bad(res, '会话不存在或已失效', 404);
  dropSession(key);
  closeUserStreams(target.id);
  scheduleSave();
  audit(admin, '下线会话', target.nickname, '@' + target.username);
  ok(res, { revoked: 1 });
});

route('POST', '/api/admin/users/:id/welcome-email', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  if (!target.email) return bad(res, '该用户未绑定邮箱');
  target.welcomeEmailSent = false;
  target.welcomeEmailAttempts = 0;
  scheduleSave();
  sendWelcomeEmail(target);
  audit(admin, '重发欢迎邮件', target.nickname, target.email);
  ok(res);
});

// 生成账号恢复码：供未绑定邮箱的用户自助重置密码
route('POST', '/api/admin/users/:id/recovery-code', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  const code = Array.from({ length: 8 }, () => RESET_CODE_CHARS[crypto.randomInt(0, RESET_CODE_CHARS.length)]).join('');
  db.pending = db.pending || {};
  db.pending['reset:' + target.username.toLowerCase()] = {
    kind: 'reset',
    userId: target.id,
    code,
    channel: 'admin',
    expiresAt: now() + ADMIN_CODE_TTL,
    attempts: 0,
    createdAt: now(),
  };
  scheduleSave();
  audit(admin, '生成恢复码', target.nickname, '24 小时有效');
  ok(res, { code, expiresIn: Math.round(ADMIN_CODE_TTL / 60000) });
});

route('POST', '/api/admin/users/:id/message', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const target = getUser(params.id);
  if (!target) return bad(res, '用户不存在');
  const body = await readBody(req);
  const text = String(body.text || '').trim();
  if (!text) return bad(res, '消息内容不能为空');
  if (text.length > 1000) return bad(res, '消息内容不能超过 1000 字');
  const convId = directConvId(admin.id, target.id);
  const message = {
    id: uid('m'),
    conversationId: convId,
    senderId: admin.id,
    text,
    createdAt: now(),
    recalled: false,
    deleted: false,
    announcement: false,
    replyTo: null,
  };
  db.messages.push(message);
  scheduleSave();
  broadcastMessage(message);
  audit(admin, '管理员私信', target.nickname, text.slice(0, 40));
  ok(res, { message: serializeMessage(message), conversation: buildConversation(convId, admin.id) });
});

// --- Admin: group management ---
route('POST', '/api/admin/groups', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  const description = String(body.description || '').trim().slice(0, 120);
  if (!name || name.length > 24) return bad(res, '群名称需为 1-24 个字符');
  const memberIds = new Set([admin.id]);
  if (body.addAll) {
    for (const u of db.users) if (!u.banned) memberIds.add(u.id);
  }
  for (const id of Array.isArray(body.memberIds) ? body.memberIds : []) {
    const u = getUser(String(id));
    if (u && !u.banned) memberIds.add(u.id);
  }
  if (memberIds.size > (Number(db.settings.maxGroupSize) || 200)) return bad(res, '群成员已达上限');
  const group = {
    id: uid('g'),
    name,
    emoji: '',
    avatar: Number.isInteger(body.avatar) ? body.avatar : Math.floor(Math.random() * AVATARS.length),
    ownerId: admin.id,
    memberIds: [...memberIds],
    description,
    createdAt: now(),
  };
  db.groups.push(group);
  scheduleSave();
  notifyConversation('g_' + group.id);
  sendToUsers(group.memberIds, 'group_updated', { group: serializeGroup(group) });
  audit(admin, '创建官方群组', group.name, '成员 ' + group.memberIds.length + ' 人');
  ok(res, { group: serializeGroup(group), conversation: buildConversation('g_' + group.id, admin.id) });
});

route('GET', '/api/admin/groups/:id', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const g = getGroup(params.id);
  if (!g) return bad(res, '群组不存在', 404);
  ok(res, {
    group: serializeGroup(g),
    recentMessages: db.messages
      .filter((m) => m.conversationId === 'g_' + g.id)
      .slice(-50)
      .map(serializeMessage),
  });
});

route('PATCH', '/api/admin/groups/:id', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const g = getGroup(params.id);
  if (!g) return bad(res, '群组不存在', 404);
  const body = await readBody(req);
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name || name.length > 24) return bad(res, '群名称需为 1-24 个字符');
    g.name = name;
  }
  if (body.description !== undefined) g.description = String(body.description).trim().slice(0, 120);
  if (body.avatarUrl !== undefined) {
    const avatarUrl = String(body.avatarUrl || '');
    if (avatarUrl && !/^\/api\/media\/[A-Za-z0-9_.-]+$/.test(avatarUrl)) return bad(res, '群头像地址无效');
    g.avatarUrl = avatarUrl;
  }
  if (body.ownerId !== undefined) {
    const nextOwner = getUser(String(body.ownerId));
    if (!nextOwner || !g.memberIds.includes(nextOwner.id)) return bad(res, '新群主必须是群成员');
    g.ownerId = nextOwner.id;
    audit(admin, '转移群主', g.name, '新群主：' + nextOwner.nickname);
  }
  if (body.announcementOnly !== undefined) {
    const next = !!body.announcementOnly;
    const official = g.id === 'gnotice' || g.system;
    if (official && !next) return bad(res, '官方群组必须保持仅公告模式');
    if (Boolean(g.announcementOnly) !== next) {
      g.announcementOnly = next;
      audit(admin, '更新群组设置', g.name, next ? '开启仅公告模式' : '关闭仅公告模式');
    }
  }
  scheduleSave();
  notifyConversation('g_' + g.id);
  sendToUsers(g.memberIds, 'group_updated', { group: serializeGroup(g) });
  ok(res, { group: serializeGroup(g) });
});

route('POST', '/api/admin/groups/:id/announcement', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const g = getGroup(params.id);
  if (!g) return bad(res, '群组不存在', 404);
  const body = await readBody(req);
  const text = String(body.text || '').trim();
  if (!text) return bad(res, '公告内容不能为空');
  if (text.length > 500) return bad(res, '公告内容不能超过 500 字');
  const message = {
    id: uid('m'),
    conversationId: 'g_' + g.id,
    senderId: admin.id,
    text,
    createdAt: now(),
    recalled: false,
    deleted: false,
    announcement: true,
    replyTo: null,
  };
  db.messages.push(message);
  scheduleSave();
  broadcastMessage(message);
  audit(admin, '发布群公告', g.name, text.slice(0, 40));
  ok(res, { message: serializeMessage(message) });
});

// --- Admin: conversation inspection ---
function adminConversationSummary(convId, adminId) {
  const meta = conversationMeta(convId);
  let title = meta.title;
  let subtitle = '';
  let peerId = null;
  let participants = [];
  let withAdmin = false;
  // 面向管理员的完整会话说明（私聊：昵称 (@用户名) ↔ 昵称 (@用户名)；群聊：群名（群聊，N 人））
  let label = meta.title;
  let avatar = meta.avatar;
  let avatarUrl = '';
  if (meta.type === 'direct') {
    const ids = meta.userIds || [];
    withAdmin = ids.includes(adminId);
    participants = ids.map((id) => {
      const u = getUser(id);
      return { id, nickname: u ? u.nickname : '已注销用户', username: u ? u.username : '' };
    });
    peerId = ids.find((id) => id !== adminId) || ids[0];
    const peer = getUser(peerId);
    // 管理员本人参与的私聊：标题只显示对方；否则显示双方，避免看不出是谁和谁的会话
    title = withAdmin ? (peer ? peer.nickname : '已注销用户') : participants.map((p) => p.nickname).join(' · ');
    subtitle = withAdmin
      ? peer
        ? '@' + peer.username
        : ''
      : participants.map((p) => (p.username ? '@' + p.username : '')).filter(Boolean).join(' · ');
    label = participants.map((p) => p.nickname + (p.username ? ' (@' + p.username + ')' : '')).join(' ↔ ');
    if (withAdmin && peer) {
      avatar = peer.avatar;
      avatarUrl = peer.avatarUrl || '';
    } else if (!withAdmin) {
      // 非管理员参与的私聊：用第一位有头像的参与者作为会话头像
      const rep = ids.map((id) => getUser(id)).find((u) => u && u.avatarUrl) || getUser(ids[0]);
      if (rep) {
        avatar = rep.avatar;
        avatarUrl = rep.avatarUrl || '';
      }
    }
  } else if (meta.type === 'group') {
    const g = getGroup(meta.groupId);
    subtitle = g ? g.memberIds.length + ' 位成员' : '';
    label = title + '（群聊' + (g ? '，' + g.memberIds.length + ' 人' : '') + '）';
    avatarUrl = (g || {}).avatarUrl || '';
  }
  const msgs = db.messages.filter((m) => m.conversationId === convId);
  const last = msgs[msgs.length - 1];
  return {
    id: convId,
    type: meta.type,
    title,
    subtitle,
    label,
    participants,
    withAdmin,
    avatar,
    avatarUrl,
    peerId,
    memberCount: meta.type === 'group' ? (getGroup(meta.groupId) || { memberIds: [] }).memberIds.length : 2,
    messageCount: msgs.length,
    lastMessage: last ? Object.assign({ createdAt: last.createdAt }, previewOf(last)) : null,
    updatedAt: last ? last.createdAt : 0,
  };
}

route('GET', '/api/admin/conversations', async (req, res, url) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const q = (queryParam(url, 'q') || '').trim().toLowerCase();
  const ids = new Set();
  for (const g of db.groups) ids.add('g_' + g.id);
  for (const m of db.messages) if (m.conversationId.startsWith('d_')) ids.add(m.conversationId);
  const list = [...ids]
    .map((id) => adminConversationSummary(id, admin.id))
    .filter((c) => !q || c.title.toLowerCase().includes(q) || c.subtitle.toLowerCase().includes(q) || c.label.toLowerCase().includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  ok(res, { conversations: list });
});

route('GET', '/api/admin/conversations/:id/messages', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const convId = params.id;
  const meta = conversationMeta(convId);
  if (meta.type === 'unknown') return bad(res, '会话不存在', 404);
  if (meta.type === 'group' && !getGroup(meta.groupId)) return bad(res, '群组不存在', 404);
  const list = db.messages
    .filter((m) => m.conversationId === convId)
    .slice(-200)
    .map(serializeMessage);
  ok(res, { conversation: adminConversationSummary(convId, admin.id), messages: list });
});

route('POST', '/api/admin/conversations/:id/messages', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const convId = params.id;
  const meta = conversationMeta(convId);
  if (meta.type === 'unknown') return bad(res, '会话不存在', 404);
  if (meta.type === 'group' && !getGroup(meta.groupId)) return bad(res, '群组不存在', 404);
  if (meta.type === 'direct') {
    for (const id of meta.userIds || []) if (!getUser(id)) return bad(res, '会话用户不存在');
  }
  const body = await readBody(req);
  const text = String(body.text || '').trim();
  if (!text) return bad(res, '消息内容不能为空');
  if (text.length > 1000) return bad(res, '消息内容不能超过 1000 字');
  const message = {
    id: uid('m'),
    conversationId: convId,
    senderId: admin.id,
    text,
    createdAt: now(),
    recalled: false,
    deleted: false,
    announcement: !!body.announcement,
    replyTo: null,
  };
  db.messages.push(message);
  scheduleSave();
  broadcastMessage(message);
  audit(admin, body.announcement ? '管理员群公告' : '管理员发言', adminConversationSummary(convId, admin.id).title, text.slice(0, 40));
  ok(res, { message: serializeMessage(message) });
});

route('POST', '/api/admin/messages/:id/restore', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const message = db.messages.find((m) => m.id === params.id);
  if (!message) return bad(res, '消息不存在');
  message.deleted = false;
  scheduleSave();
  broadcastMessageUpdate(message);
  audit(admin, '恢复消息', (getUser(message.senderId) || {}).nickname || '已注销用户', String(message.text || '').slice(0, 40));
  ok(res);
});

// --- Admin: announcements ---
route('GET', '/api/admin/announcements', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const list = db.messages
    .filter((m) => m.announcement)
    .slice(-100)
    .reverse()
    .map((m) => Object.assign(serializeMessage(m), { conversationTitle: conversationMeta(m.conversationId).title }));
  ok(res, { announcements: list });
});

route('DELETE', '/api/admin/announcements/:id', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const message = db.messages.find((m) => m.id === params.id && m.announcement);
  if (!message) return bad(res, '公告不存在');
  message.deleted = true;
  scheduleSave();
  broadcastMessageUpdate(message);
  audit(admin, '撤回公告', conversationMeta(message.conversationId).title, message.text.slice(0, 40));
  ok(res);
});

// --- Admin: settings ---
route('GET', '/api/admin/settings', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  ok(res, { settings: db.settings });
});

route('PATCH', '/api/admin/settings', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const body = await readBody(req);
  if (body.registrationEnabled !== undefined) db.settings.registrationEnabled = !!body.registrationEnabled;
  if (body.registrationMode !== undefined) {
    if (!['open', 'invite', 'closed'].includes(body.registrationMode)) return bad(res, '注册模式无效');
    db.settings.registrationMode = body.registrationMode;
    db.settings.registrationEnabled = body.registrationMode !== 'closed';
  }
  if (body.maintenance !== undefined) db.settings.maintenance = !!body.maintenance;
  if (body.announcement !== undefined) db.settings.announcement = String(body.announcement).trim().slice(0, 200);
  if (body.maxGroupSize !== undefined) {
    const size = Number(body.maxGroupSize);
    if (!Number.isInteger(size) || size < 2 || size > 2000) return bad(res, '群人数上限需为 2-2000');
    db.settings.maxGroupSize = size;
  }
  if (body.sensitiveWords !== undefined) {
    const raw = Array.isArray(body.sensitiveWords)
      ? body.sensitiveWords
      : String(body.sensitiveWords).split(/[\n,，、;；]+/);
    const words = [];
    for (const item of raw) {
      const word = String(item).trim();
      if (!word) continue;
      if (word.length > 20) return bad(res, '敏感词「' + word.slice(0, 10) + '…」超过 20 个字符');
      if (!words.includes(word)) words.push(word);
      if (words.length > 200) return bad(res, '敏感词最多 200 个');
    }
    db.settings.sensitiveWords = words;
  }
  scheduleSave();
  for (const u of db.users) sendToUser(u.id, 'settings_updated', { settings: publicSettings() });
  audit(admin, '更新系统设置', '平台设置', JSON.stringify(publicSettings()));
  ok(res, { settings: db.settings });
});

// --- Admin: 举报队列 ---
route('GET', '/api/admin/reports', async (req, res, url) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const status = queryParam(url, 'status') || 'pending';
  const list = db.reports.filter((r) => status === 'all' || r.status === status);
  ok(res, {
    reports: list.slice(0, 200).map(serializeReport),
    total: db.reports.length,
    pending: db.reports.filter((r) => r.status === 'pending').length,
    resolved: db.reports.filter((r) => r.status === 'resolved').length,
    dismissed: db.reports.filter((r) => r.status === 'dismissed').length,
  });
});

route('POST', '/api/admin/reports/:id', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const report = db.reports.find((r) => r.id === params.id);
  if (!report) return bad(res, '举报记录不存在', 404);
  const body = await readBody(req);
  const status = body.status === 'dismissed' ? 'dismissed' : 'resolved';
  const note = String(body.note || '').trim().slice(0, 200);
  const action = String(body.action || '');
  let detail = status === 'dismissed' ? '忽略' : '已处理';
  if (action === 'delete_message' && report.targetType === 'message') {
    const m = db.messages.find((x) => x.id === report.targetId);
    if (m && !m.deleted) {
      m.deleted = true;
      m.deletedBy = admin.id;
      broadcastMessageUpdate(m);
      detail += '；删除消息';
    }
  }
  if (action === 'ban') {
    let targetUser = null;
    if (report.targetType === 'user') targetUser = getUser(report.targetId);
    else {
      const m = db.messages.find((x) => x.id === report.targetId);
      targetUser = m ? getUser(m.senderId) : null;
    }
    if (targetUser && targetUser.role !== 'admin') {
      targetUser.banned = true;
      revokeUserSessions(targetUser.id);
      closeUserStreams(targetUser.id);
      audit(admin, '封禁用户', targetUser.nickname, '来源：举报 ' + report.id);
      detail += '；封禁用户';
    }
  }
  report.status = status;
  report.resolvedBy = admin.nickname;
  report.resolvedAt = now();
  report.note = note;
  scheduleSave();
  audit(admin, status === 'dismissed' ? '忽略举报' : '处理举报', report.targetName, detail + (note ? '；' + note : ''));
  ok(res, { report: serializeReport(report) });
});

// --- Admin: 存储用量 ---
function storageSnapshot() {
  let dbBytes = 0;
  let backupBytes = 0;
  try {
    dbBytes = fs.statSync(DATA_FILE).size;
  } catch (err) {
    dbBytes = 0;
  }
  try {
    backupBytes = fs.statSync(BACKUP_FILE).size;
  } catch (err) {
    backupBytes = 0;
  }
  const entries = Object.entries(db.mediaIndex || {});
  const mediaBytes = entries.reduce((sum, [, meta]) => sum + (Number(meta && meta.size) || 0), 0);
  const byType = {};
  for (const [name, meta] of entries) {
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : 'bin';
    byType[ext] = (byType[ext] || 0) + (Number(meta && meta.size) || 0);
  }
  let uploadBytes = 0;
  let uploadCount = 0;
  try {
    for (const file of fs.readdirSync(UPLOAD_DIR)) {
      const st = fs.statSync(path.join(UPLOAD_DIR, file));
      if (st.isFile()) {
        uploadBytes += st.size;
        uploadCount += 1;
      }
    }
  } catch (err) {
    /* uploads dir missing */
  }
  const stamps = entries.map(([, meta]) => Number(meta && meta.ts) || 0).filter(Boolean);
  const remote = {
    enabled: remoteEnabled,
    key: REMOTE_DB_KEY,
    failures: remoteFailures,
    pending: !!remoteTimer,
    inFlight: remoteInFlight,
  };
  return {
    dbBytes,
    backupBytes,
    media: {
      count: entries.length,
      bytes: mediaBytes,
      quotaBytes: MEDIA_QUOTA_BYTES,
      oldestAt: stamps.length ? Math.min(...stamps) : 0,
      newestAt: stamps.length ? Math.max(...stamps) : 0,
      byType,
    },
    uploads: { count: uploadCount, bytes: uploadBytes },
    remote,
    limits: { maxImageBytes: MAX_IMAGE_BYTES },
    generatedAt: now(),
  };
}

route('GET', '/api/admin/storage', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  ok(res, { storage: storageSnapshot() });
});

// 清理未被引用的媒体（已删除消息、已更换的头像等）
route('POST', '/api/admin/storage/cleanup', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const referenced = new Set();
  for (const u of db.users) if (u.avatarUrl) referenced.add(u.avatarUrl);
  for (const g of db.groups) if (g.avatarUrl) referenced.add(g.avatarUrl);
  for (const m of db.messages) if (m.imageUrl && !m.deleted) referenced.add(m.imageUrl);
  let removed = 0;
  let removedFiles = 0;
  let bytes = 0;
  for (const name of Object.keys(db.mediaIndex || {})) {
    if (referenced.has('/api/media/' + name)) continue;
    bytes += Number(db.mediaIndex[name] && db.mediaIndex[name].size) || 0;
    delete db.mediaIndex[name];
    removed += 1;
    remoteMediaDel(name).catch(() => {});
    try {
      fs.unlinkSync(path.join(UPLOAD_DIR, name));
      removedFiles += 1;
    } catch (err) {
      /* already gone */
    }
  }
  try {
    for (const file of fs.readdirSync(UPLOAD_DIR)) {
      if (file in db.mediaIndex) continue;
      const full = path.join(UPLOAD_DIR, file);
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      bytes += st.size;
      fs.unlinkSync(full);
      removedFiles += 1;
    }
  } catch (err) {
    /* uploads dir missing */
  }
  scheduleSave();
  audit(admin, '清理存储', '媒体文件', '移除 ' + removed + ' 项，释放 ' + Math.round(bytes / 1024) + ' KB');
  ok(res, { removed, removedFiles, bytes, storage: storageSnapshot() });
});

// --- Admin: IP 封禁 ---
route('GET', '/api/admin/ipbans', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  ok(res, { ipBans: db.settings.ipBans || [] });
});

route('POST', '/api/admin/ipbans', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const body = await readBody(req);
  const ip = String(body.ip || '').trim();
  if (!net.isIP(ip)) return bad(res, 'IP 地址格式不正确（仅支持 IPv4 / IPv6）');
  if ((db.settings.ipBans || []).some((b) => b.ip === ip)) return bad(res, '该 IP 已在封禁列表中');
  const reason = String(body.reason || '').trim().slice(0, 100).replace(/[\u0000-\u001f\u007f]/g, '');
  db.settings.ipBans = db.settings.ipBans || [];
  db.settings.ipBans.unshift({ ip, reason, createdBy: admin.nickname, createdAt: now(), hits: 0, lastHitAt: 0 });
  scheduleSave();
  audit(admin, '封禁 IP', ip, reason || '未填写原因');
  ok(res, { ipBans: db.settings.ipBans });
});

route('DELETE', '/api/admin/ipbans/:ip', async (req, res, url, params) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const list = db.settings.ipBans || [];
  const idx = list.findIndex((b) => b.ip === params.ip);
  if (idx === -1) return bad(res, '该 IP 未被封禁', 404);
  list.splice(idx, 1);
  scheduleSave();
  audit(admin, '解除 IP 封禁', params.ip, '');
  ok(res, { ipBans: list });
});

// --- Admin: system / export / moderation ---
route('GET', '/api/admin/security', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const summary = securitySummary();
  const recent = recentSecurity('loginFail')
    .slice(-8)
    .reverse()
    .map((e) => ({ username: e.detail, at: e.ts }));
  ok(res, {
    summary,
    recentFails: recent,
    sessionTtlDays: Math.round(SESSION_TTL / (24 * 60 * 60 * 1000)),
    resetCodeTtlMinutes: Math.round(RESET_CODE_TTL / 60000),
  });
});

route('GET', '/api/admin/system', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  let dataSize = 0;
  try {
    dataSize = fs.statSync(DATA_FILE).size;
  } catch (err) {
    dataSize = 0;
  }
  const mem = process.memoryUsage();
  const onlineUsers = [];
  let connections = 0;
  for (const [userId, set] of clients) {
    if (!set || !set.size) continue;
    const u = getUser(userId);
    if (!u) continue;
    connections += set.size;
    onlineUsers.push({
      id: u.id,
      username: u.username,
      nickname: u.nickname,
      avatar: u.avatar,
      avatarUrl: u.avatarUrl || '',
      role: u.role,
      banned: !!u.banned,
      connections: set.size,
      online: true,
      lastSeen: u.lastSeen || u.createdAt,
    });
  }
  onlineUsers.sort((a, b) => b.connections - a.connections || a.nickname.localeCompare(b.nickname, 'zh'));
  ok(res, {
    system: {
      uptime: Math.floor((Date.now() - DEPLOYED_AT) / 1000),
      deployedAt: DEPLOYED_AT,
      processUptime: Math.floor(process.uptime()),
      memoryMB: Math.round(mem.rss / 1048576),
      heapUsedMB: Math.round(mem.heapUsed / 1048576),
      dataSizeKB: Math.round(dataSize / 1024),
      node: process.version,
      pid: process.pid,
      platform: os.platform() + ' / ' + os.arch(),
      cpuCount: os.cpus().length,
      dataDir: DATA_DIR,
      connections,
      sessions: Object.keys(db.sessions).length,
      onlineUsers,
      counts: {
        users: db.users.length,
        admins: db.users.filter((u) => u.role === 'admin').length,
        banned: db.users.filter((u) => u.banned).length,
        groups: db.groups.length,
        messages: db.messages.length,
        deletedMessages: db.messages.filter((m) => m.deleted).length,
        friendships: db.friendships.filter((f) => f.status === 'accepted').length,
        audit: db.audit.length,
        moderation: db.moderation.length,
      },
    },
  });
});

// 数据健康检查：扫描孤儿数据，可选自动修复
route('POST', '/api/admin/system/health', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  let body = {};
  try {
    body = (await readBody(req)) || {};
  } catch (err) {
    body = {};
  }
  const apply = body.apply === true;
  const userIds = new Set(db.users.map((u) => u.id));
  const groupIds = new Set(db.groups.map((g) => g.id));

  const validConv = (convId) => {
    if (typeof convId !== 'string' || !convId) return false;
    if (convId.startsWith('g_')) return groupIds.has(convId.slice(2));
    if (convId.startsWith('d_')) return convId.slice(2).split('_').length === 2 && convId.slice(2).split('_').every((id) => userIds.has(id));
    return false;
  };

  const report = {
    orphanFriendships: 0,
    orphanGroupMembers: 0,
    emptyGroups: 0,
    missingGroupOwners: 0,
    orphanReads: 0,
    orphanPrefs: 0,
    orphanDirectMessages: 0,
    staleSessions: 0,
    invalidConversations: 0,
  };
  const fixed = { friendships: 0, groupMembers: 0, groups: 0, ownersReassigned: 0, reads: 0, prefs: 0, messages: 0, sessions: 0 };

  for (const f of db.friendships) {
    if (!userIds.has(f.userA) || !userIds.has(f.userB)) report.orphanFriendships += 1;
  }
  for (const g of db.groups) {
    for (const memberId of g.memberIds || []) {
      if (!userIds.has(memberId)) report.orphanGroupMembers += 1;
    }
    const validMembers = (g.memberIds || []).filter((id) => userIds.has(id));
    if (!validMembers.length) report.emptyGroups += 1;
    else if (!userIds.has(g.ownerId)) report.missingGroupOwners += 1;
  }
  for (const [userId, reads] of Object.entries(db.reads || {})) {
    if (!userIds.has(userId)) report.orphanReads += 1;
    else for (const convId of Object.keys(reads || {})) if (!validConv(convId)) report.orphanReads += 1;
  }
  for (const [userId, prefs] of Object.entries(db.prefs || {})) {
    if (!userIds.has(userId)) report.orphanPrefs += 1;
  }
  for (const m of db.messages) {
    if (m.conversationId && m.conversationId.startsWith('d_') && !validConv(m.conversationId)) report.orphanDirectMessages += 1;
    if (m.conversationId && !validConv(m.conversationId) && !m.conversationId.startsWith('d_')) report.invalidConversations += 1;
  }
  for (const key of Object.keys(db.sessions || {})) {
    if (!SESSION_TOKEN_HASH_RE.test(key) || !sessionKeyAlive(key)) report.staleSessions += 1;
  }

  if (apply) {
    db.friendships = db.friendships.filter((f) => {
      if (userIds.has(f.userA) && userIds.has(f.userB)) return true;
      fixed.friendships += 1;
      return false;
    });
    db.groups = db.groups.filter((g) => {
      const before = (g.memberIds || []).length;
      g.memberIds = (g.memberIds || []).filter((id) => userIds.has(id));
      fixed.groupMembers += before - g.memberIds.length;
      if (!g.memberIds.length) {
        fixed.groups += 1;
        return false;
      }
      if (!userIds.has(g.ownerId)) {
        g.ownerId = g.memberIds[0];
        fixed.ownersReassigned += 1;
      }
      return true;
    });
    for (const [userId, reads] of Object.entries(db.reads || {})) {
      if (!userIds.has(userId)) {
        delete db.reads[userId];
        fixed.reads += 1;
        continue;
      }
      for (const convId of Object.keys(reads || {})) {
        if (!validConv(convId)) {
          delete reads[convId];
          fixed.reads += 1;
        }
      }
    }
    for (const userId of Object.keys(db.prefs || {})) {
      if (!userIds.has(userId)) {
        delete db.prefs[userId];
        fixed.prefs += 1;
      }
    }
    const beforeMsgs = db.messages.length;
    db.messages = db.messages.filter((m) => !(m.conversationId || '').startsWith('d_') || validConv(m.conversationId));
    fixed.messages = beforeMsgs - db.messages.length;
    for (const key of Object.keys(db.sessions || {})) {
      if (!SESSION_TOKEN_HASH_RE.test(key) || !sessionKeyAlive(key)) {
        dropSession(key);
        fixed.sessions += 1;
      }
    }
    if (Object.values(fixed).some((n) => n > 0)) scheduleSave();
    audit(admin, '数据体检', '系统数据', '已修复 ' + Object.values(fixed).reduce((a, b) => a + b, 0) + ' 项');
  } else {
    audit(admin, '数据体检', '系统数据', '仅检查');
  }

  const issueTotal = Object.values(report).reduce((a, b) => a + b, 0);
  ok(res, { report, fixed: apply ? fixed : null, issueTotal, apply });
});

route('GET', '/api/admin/export', async (req, res, url) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const type = String(url.searchParams.get('type') || 'users').toLowerCase();
  const stamp = new Date().toISOString().slice(0, 10);
  if (type === 'users') {
    const rows = [['用户ID', '用户名', '昵称', '邮箱', '邮箱验证', '注册方式', '角色', '状态', '消息数', '好友数', '群组数', '注册时间', '最后活跃']];
    for (const u of db.users) {
      rows.push([
        u.id,
        u.username,
        u.nickname,
        u.email || '',
        u.emailVerified ? '已验证' : '未验证',
        u.inviteCode ? '邀请码' : u.email ? '邮箱注册' : '后台创建',
        u.role === 'admin' ? '管理员' : '普通用户',
        u.banned ? '已封禁' : '正常',
        db.messages.filter((m) => m.senderId === u.id && !m.deleted).length,
        db.friendships.filter((f) => f.status === 'accepted' && (f.userA === u.id || f.userB === u.id)).length,
        db.groups.filter((g) => g.memberIds.includes(u.id)).length,
        new Date(u.createdAt).toISOString(),
        new Date(u.lastSeen || u.createdAt).toISOString(),
      ]);
    }
    audit(admin, '导出数据', '用户数据', rows.length - 1 + ' 条');
    return sendCsv(res, 'aurora-users-' + stamp + '.csv', rows);
  }
  if (type === 'groups') {
    const rows = [['群组ID', '群名称', '群主', '成员数', '消息数', '创建时间', '群简介']];
    for (const g of db.groups) {
      rows.push([
        g.id,
        g.name,
        (getUser(g.ownerId) || {}).nickname || '已注销',
        g.memberIds.length,
        db.messages.filter((m) => m.conversationId === 'g_' + g.id).length,
        new Date(g.createdAt).toISOString(),
        g.description || '',
      ]);
    }
    audit(admin, '导出数据', '群组数据', rows.length - 1 + ' 条');
    return sendCsv(res, 'aurora-groups-' + stamp + '.csv', rows);
  }
  if (type === 'messages') {
    const rows = [['消息ID', '会话', '类型', '发送者', '内容', '状态', '时间']];
    for (const m of db.messages.slice(-20000)) {
      rows.push([
        m.id,
        conversationMeta(m.conversationId).title,
        m.conversationId.startsWith('g_') ? '群聊' : '私聊',
        (getUser(m.senderId) || {}).nickname || '已注销',
        m.text,
        m.deleted ? '已删除' : m.recalled ? '已撤回' : '正常',
        new Date(m.createdAt).toISOString(),
      ]);
    }
    audit(admin, '导出数据', '消息数据', rows.length - 1 + ' 条');
    return sendCsv(res, 'aurora-messages-' + stamp + '.csv', rows);
  }
  if (type === 'audit') {
    const rows = [['时间', '操作者', '操作', '对象', '详情']];
    for (const a of db.audit) {
      rows.push([new Date(a.createdAt).toISOString(), a.actorName, a.action, a.target, a.detail || '']);
    }
    return sendCsv(res, 'aurora-audit-' + stamp + '.csv', rows);
  }
  if (type === 'backup') {
    const payload = {
      exportedAt: now(),
      exportedBy: admin.username,
      settings: db.settings,
      users: db.users.map((u) => Object.assign({}, u)),
      groups: db.groups,
      messages: db.messages.map(serializeMessage),
      friendships: db.friendships,
      audit: db.audit,
      meta: db.meta,
    };
    const body = JSON.stringify(payload, null, 2);
    audit(admin, '导出数据', '数据备份', db.users.length + ' 用户 / ' + db.messages.length + ' 消息');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="aurora-backup-' + stamp + '.json"',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
    });
    return res.end(body);
  }
  return bad(res, '不支持的导出类型');
});

route('GET', '/api/admin/moderation', async (req, res, url) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10) || 50));
  ok(res, { moderation: db.moderation.slice(0, limit), total: db.moderation.length });
});

route('DELETE', '/api/admin/moderation', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const removed = db.moderation.length;
  db.moderation = [];
  scheduleSave();
  audit(admin, '清空违规记录', '敏感词拦截', removed + ' 条');
  ok(res, { removed });
});

route('POST', '/api/admin/audit/purge', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const body = await readBody(req);
  const days = Number(body.beforeDays);
  if (!Number.isInteger(days) || days < 0 || days > 3650) return bad(res, '清理天数无效');
  const before = db.audit.length;
  if (days === 0) db.audit = [];
  else {
    const cutoff = now() - days * 24 * 60 * 60 * 1000;
    db.audit = db.audit.filter((a) => a.createdAt >= cutoff);
  }
  const removed = before - db.audit.length;
  scheduleSave();
  audit(admin, '清理操作日志', removed + ' 条记录', days === 0 ? '全部日志' : days + ' 天前的日志');
  ok(res, { removed });
});

route('POST', '/api/admin/restore', async (req, res) => {
  const admin = requireAdmin(req, res);
  if (!admin) return;
  const body = await readBody(req);
  const snapshot = body && typeof body.backup === 'object' ? body.backup : null;
  if (!snapshot) return bad(res, '备份内容为空');
  if (!Array.isArray(snapshot.users) || !snapshot.users.length) return bad(res, '备份缺少用户数据');
  const hasAdmin = snapshot.users.some((u) => u && u.role === 'admin' && u.username && u.passwordHash);
  if (!hasAdmin) return bad(res, '备份中没有可用的管理员账号，已拒绝恢复');
  db.users = snapshot.users.map((u) => Object.assign({}, u));
  db.groups = Array.isArray(snapshot.groups) ? snapshot.groups.map((g) => Object.assign({}, g)) : [];
  db.messages = Array.isArray(snapshot.messages) ? snapshot.messages.map((m) => Object.assign({}, m)) : [];
  db.friendships = Array.isArray(snapshot.friendships) ? snapshot.friendships.map((f) => Object.assign({}, f)) : [];
  db.settings = Object.assign(db.settings, snapshot.settings || {});
  db.audit = Array.isArray(snapshot.audit) ? snapshot.audit : [];
  db.reads = {};
  db.prefs = {};
  db.sessions = {};
  db.sessionMeta = {};
  db.moderation = [];
  db.meta = Object.assign({}, snapshot.meta || {}, { seeded: true, demoPurged: true, restoredAt: now() });
  persistNow();
  audit(admin, '从备份恢复', db.users.length + ' 位用户', db.messages.length + ' 条消息');
  ok(res, { users: db.users.length, groups: db.groups.length, messages: db.messages.length });
});

// --- SSE ---
// 推荐流程：先取一次性票据，再用票据建立连接；兼容旧的 token 参数
route('POST', '/api/events/ticket', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  if (!hitRate('ticket:' + user.id, 30, 60 * 1000)) {
    res.setHeader('Retry-After', '30');
    return bad(res, '请求过于频繁，请稍后再试', 429);
  }
  ok(res, { ticket: issueEventTicket(user.id), expiresIn: Math.round(EVENT_TICKET_TTL / 1000) });
});

route('GET', '/api/events', async (req, res, url) => {
  const ticket = url.searchParams.get('ticket') || '';
  const token = url.searchParams.get('token') || '';
  let userId = '';
  if (ticket) {
    userId = consumeEventTicket(ticket) || '';
    if (!userId) return unauthorized(res);
  } else {
    const key = token ? tokenKey(token) : '';
    if (!key || !sessionKeyAlive(key)) return unauthorized(res);
    userId = db.sessions[key];
  }
  const user = getUser(userId);
  if (!user || user.banned) return unauthorized(res);
  // 单用户连接数上限，避免恶意占满连接资源
  const existing = clients.get(user.id);
  if (existing && existing.size >= 6) return bad(res, '实时连接数过多，请稍后重试', 429);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  let set = clients.get(user.id);
  if (!set) {
    set = new Set();
    clients.set(user.id, set);
  }
  set.add(res);
  touchPresence(user, true);
  sendToUser(user.id, 'ready', { userId: user.id });
  let byeTimer = null;
  const cleanup = () => {
    clearTimeout(byeTimer);
    const current = clients.get(user.id);
    if (!current) return;
    current.delete(res);
    if (current.size === 0) {
      clients.delete(user.id);
      touchPresence(user, false);
    }
  };
  // 网关在 900 秒处强制断开请求；提前主动结束，让客户端按计划重新取票连接（连接后自动补拉）
  byeTimer = setTimeout(() => {
    try {
      res.write('event: bye\ndata: {"reason":"rotate"}\n\n');
      res.end();
    } catch (err) {
      /* connection already gone */
    }
    cleanup();
  }, SSE_MAX_AGE_MS);
  req.on('close', cleanup);
  req.on('error', cleanup);
});

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

// 单页应用的页面路径：/chats/<ID>、/admin/users 这类没有文件扩展名的地址（index.html 本身也算）
function isSpaRoute(pathname) {
  return pathname === '/index.html' || !/\.[A-Za-z0-9]{1,8}$/.test(pathname);
}

function serveStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (err) {
    return sendJson(res, 400, { error: 'Bad request' });
  }
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== path.join(PUBLIC_DIR, 'index.html')) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      return sendJson(res, 404, { error: 'Not found' });
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---------------------------------------------------------------------------
// M-Shield 人机验证：整站防护 + 登录/注册表单校验
// 密钥只从环境变量 MSHIELD_SECRET 读取，禁止写进代码或前端
// ---------------------------------------------------------------------------

const MSHIELD_SECRET = process.env.MSHIELD_SECRET || '';
const MSHIELD_SITEKEY = 'sk_a06ea2e495d3da5452d3';
const MSHIELD_COOKIE = '__mshield_clearance';

const MSHIELD_CHALLENGE_PAGE = "<!doctype html>\n<html lang=\"zh-CN\">\n<head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>正在验证</title>\n<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f6fa;font:15px/1.6 -apple-system,\"PingFang SC\",\"Microsoft YaHei\",sans-serif}</style>\n</head>\n<body>\n  <!-- 有这个 data 属性的元素是防护盾的容器：验证界面画在这里，通过后页面自动刷新。 -->\n  <div data-mshield-challenge style=\"width:100%;max-width:400px;padding:16px\"></div>\n  <!-- data-mshield-challenge-page 告诉脚本「这是网站后端返回的验证页」：手上有旧令牌也会重新验证（换了网络、后端不认的情况），刷新有上限。 -->\n  <script src=\"https://m-shield.traesite.cn/shield/cdn/stable/shield.js\" data-sitekey=\"sk_a06ea2e495d3da5452d3\" data-mshield-challenge-page></script>\n</body>\n</html>";

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

// 校验通行令牌：HS256 签名 + iss/typ/sub + 有效期
function verifyClearanceToken(token) {
  if (!MSHIELD_SECRET) return false;
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return false;
  const [encHeader, encPayload, encSignature] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(encHeader, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(encPayload, 'base64url').toString('utf8'));
  } catch (err) {
    return false;
  }
  if (!header || header.alg !== 'HS256') return false;
  if (!payload || typeof payload !== 'object') return false;
  const expected = crypto.createHmac('sha256', MSHIELD_SECRET).update(encHeader + '.' + encPayload).digest();
  let given;
  try {
    given = Buffer.from(encSignature, 'base64url');
  } catch (err) {
    return false;
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && payload.exp <= now) return false;
  if (typeof payload.nbf === 'number' && payload.nbf > now) return false;
  return payload.iss === 'mshield' && payload.typ === 'clearance' && payload.sub === MSHIELD_SITEKEY;
}

function hasClearance(req) {
  const cookieToken = readCookie(req.headers.cookie, MSHIELD_COOKIE);
  const headerToken = String(req.headers['x-mshield-token'] || '');
  return verifyClearanceToken(cookieToken) || verifyClearanceToken(headerToken);
}

// 放行静态资源与健康检查，其余请求都需要有效通行令牌
function mshieldShouldSkip(req, url) {
  if (req.method === 'OPTIONS') return true;
  if (url.pathname === '/api/health') return true;
  return /\.(css|js|png|jpe?g|gif|webp|svg|ico|woff2?|map)$/i.test(url.pathname);
}

function mshieldGuard(req, res, url) {
  if (mshieldShouldSkip(req, url)) return false;
  if (hasClearance(req)) return false;
  // 接口请求（fetch / XHR）没法显示验证页：返回 403，前端脚本会先完成验证再重试
  const wantsHtml = /text\/html/i.test(req.headers.accept || '') || !url.pathname.startsWith('/api/');
  if (!wantsHtml) {
    sendJson(res, 403, { error: 'challenge_required' });
  } else {
    res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(MSHIELD_CHALLENGE_PAGE);
  }
  return true;
}

// 表单令牌校验：POST 到 M-Shield siteverify，success 必须为 true
async function verifyMshieldCaptcha(token) {
  const value = String(token || '').trim();
  if (!value || !MSHIELD_SECRET) return false;
  try {
    const res = await fetch('https://m-shield.traesite.cn/shield/api/v1/captcha/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // remoteip 是可选项；平台代理会改写 X-Forwarded-For，取到的不是访客 IP，传了反而校验失败
      body: JSON.stringify({ secret: MSHIELD_SECRET, response: value }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    if (!data || data.success !== true) {
      console.log('[mshield] siteverify rejected status=' + res.status + ' result=' + JSON.stringify(data));
      return false;
    }
    console.log('[mshield] siteverify ok');
    return true;
  } catch (err) {
    // 校验接口超时或异常一律不放行
    console.log('[mshield] siteverify error ' + (err && err.name) + ' ' + (err && err.message));
    return false;
  }
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob: https://m-shield.traesite.cn; style-src 'self' 'unsafe-inline'; script-src 'self' https://m-shield.traesite.cn; connect-src 'self' https://m-shield.traesite.cn; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; frame-src https://m-shield.traesite.cn"
  );
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (err) {
    return sendJson(res, 400, { error: 'Bad request' });
  }
  if (db.settings.maintenance) {
    const auth = authUser(req);
    const isAdmin = !!(auth && auth.user.role === 'admin');
    const allowAuth = url.pathname === '/api/auth/login' || url.pathname === '/api/auth/logout' || url.pathname === '/api/health';
    if (!isAdmin && !allowAuth) {
      if (url.pathname.startsWith('/api/')) {
        return sendJson(res, 503, { error: '系统正在维护，请稍后再试', maintenance: true });
      }
      if (req.method === 'GET' && isSpaRoute(url.pathname) && url.searchParams.get('admin') !== '1') {
        return sendMaintenancePage(res);
      }
    }
  }
  if (db.settings.ipBans && db.settings.ipBans.length) {
    const ip = clientIp(req);
    const ban = db.settings.ipBans.find((b) => b.ip === ip);
    if (ban) {
      const auth = authUser(req);
      if (!(auth && auth.user.role === 'admin')) {
        ban.hits = (Number(ban.hits) || 0) + 1;
        ban.lastHitAt = Date.now();
        if (url.pathname.startsWith('/api/')) return sendJson(res, 403, { error: '该网络地址已被限制访问', ipBanned: true });
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>访问受限</title><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#f6fbf9;color:#134e4a"><div style="text-align:center;padding:24px"><h1>访问受限</h1><p>当前网络地址已被限制访问，如有疑问请联系管理员。</p></div></body></html>'
        );
      }
    }
  }
  // M-Shield 整站防护：没有有效通行令牌的请求返回验证页或 403
  if (mshieldGuard(req, res, url)) return;
  if (url.pathname.startsWith('/api/')) {
    try {
      const match = routes.find((r) => r.method === req.method && r.regex.test(url.pathname));
      if (!match) return sendJson(res, 404, { error: '接口不存在' });
      const m = url.pathname.match(match.regex);
      const params = {};
      try {
        match.keys.forEach((key, i) => {
          params[key] = decodeURIComponent(m[i + 1]);
        });
      } catch (decodeErr) {
        return sendJson(res, 400, { error: '请求地址格式错误' });
      }
      await match.handler(req, res, url, params);
    } catch (err) {
      console.error('[api]', req.method, url.pathname, err.message);
      if (!res.headersSent) bad(res, err.status ? err.message : '服务器开小差了，请稍后重试', err.status || 500);
      else res.end();
    }
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  // 单页应用：页面路径统一返回 index.html，由前端路由决定显示哪个页面（刷新、直达链接才会可用）
  if (isSpaRoute(url.pathname) && !/application\/json/i.test(req.headers.accept || '')) {
    url.pathname = '/index.html';
  }
  serveStatic(req, res, url);
});

// 优雅退出：平台每小时回收进程时先发 SIGTERM；尽快释放端口并落盘，缩短新旧进程之间的空窗
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[process] ' + signal + ' received, shutting down gracefully');
  // 兜底：无论如何 2 秒内退出
  setTimeout(() => process.exit(0), 2000).unref();
  let closed = Promise.resolve();
  try {
    closed = new Promise((resolve) => server.close(() => resolve()));
  } catch (err) {
    /* server not listening yet */
  }
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
  for (const set of clients.values()) {
    for (const res of set) {
      try {
        res.write('retry: 1000\n\nevent: bye\ndata: {"reason":"shutdown"}\n\n');
        res.end();
      } catch (err) {
        /* connection already gone */
      }
    }
  }
  clients.clear();
  try {
    if (dirty) persistNow();
  } catch (err) {
    console.error('[storage] save on shutdown failed:', err.message);
  }
  // 给在途请求最多 500ms 完成响应，再同步远程数据
  await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 500))]);
  await flushRemote();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// 兜底：未捕获的异步异常不应导致整站进程退出，记录日志并尽量保住数据
process.on('unhandledRejection', (err) => {
  console.error('[process] unhandled rejection:', err && err.message ? err.message : err);
});
process.on('uncaughtException', (err) => {
  console.error('[process] uncaught exception:', err && err.stack ? String(err.stack).split('\n').slice(0, 2).join(' | ') : err);
  if (dirty) {
    try {
      persistNow();
    } catch (saveErr) {
      /* 进程状态未知，保存失败时保持运行等待重启 */
    }
  }
});

(async () => {
  migrateLegacyDataDir();
  const remoteLoaded = await loadRemote();
  if (!remoteLoaded) {
    const storageLoaded = loadStorage();
    if (!storageLoaded) importSeedSnapshot();
  }
  if (!db.meta || !db.meta.seeded) seed();
  purgeLegacyDemoData();
  ensureNoticeGroup();
  removeLegacySystemGroup();
  applyOfficialAccountMigration();
  applyGroupIdRenames();
  cleanupRemovedMessages();
  pruneSessions();
  prunePending();
  backfillWelcomeDms();
  cleanupOrphanMessages();
  publishReleaseAnnouncement();
  if (remoteEnabled && remoteLoadFailed) {
    console.error('[remote] remote load failed at startup; remote writes disabled to protect remote data');
  } else if (remoteEnabled && !remoteLoaded) {
    // 仅当远程库确实为空（首次部署）时才把本地数据推上去
    scheduleRemoteSave();
  }
  STARTUP_DATA_SOURCE = remoteLoaded ? 'upstash' : 'local';
  console.log(
    '[aurora] ready · users:',
    db.users.length,
    '· messages:',
    db.messages.length,
    '· data:',
    remoteLoaded ? 'upstash' : DATA_DIR
  );
  server.listen(PORT, '0.0.0.0', () => {
    console.log('[aurora] listening on 0.0.0.0:' + PORT);
  });
  setTimeout(retryPendingWelcomeEmails, 20000);
  setInterval(retryPendingWelcomeEmails, 30 * 60 * 1000);
})();
