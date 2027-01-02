'use strict';

/* Aurora core: state, helpers, api, auth, realtime */
window.A = {};

/* i18n: 中文为源语言；语言包在 core.js 之前注册到 window.__AURORA_LOCALES__ */
A.supportedLocales = ['zh', 'en'];
A.locales = window.__AURORA_LOCALES__ || {};
A.i18n = {};
(function () {
  let saved = null;
  try { saved = localStorage.getItem('aurora.locale'); } catch (e) { /* 隐私模式 */ }
  const nav = String(navigator.language || '').toLowerCase();
  A.locale = A.supportedLocales.indexOf(saved) >= 0 ? saved : nav.indexOf('zh') === 0 ? 'zh' : 'en';
  document.documentElement.lang = A.locale === 'zh' ? 'zh-CN' : 'en';
})();

A.i18n.patterns = {};
A.i18n.match = function (key) {
  const dict = A.locales[A.locale];
  if (!dict || key.length > 200) return null;
  for (const k in dict) {
    if (!/\{\d+\}/.test(k) || !Object.prototype.hasOwnProperty.call(dict, k)) continue;
    let re = A.i18n.patterns[k];
    if (!re) {
      const parts = k.split(/\{\d+\}/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      re = A.i18n.patterns[k] = new RegExp('^' + parts.join('(.*?)') + '$');
    }
    const m = re.exec(key);
    if (m) return { text: dict[k], args: m.slice(1) };
  }
  return null;
};

A.i18n.interpolate = function (text, args) {
  return text.replace(/\{(\d+)\}/g, (m, i) => (args && args[i - 1] != null ? String(args[i - 1]) : ''));
};

A.t = function (key) {
  if (typeof key !== 'string') return key;
  let text = key;
  let args = Array.prototype.slice.call(arguments, 1);
  const dict = A.locales[A.locale];
  if (dict && A.locale !== 'zh') {
    if (Object.prototype.hasOwnProperty.call(dict, key)) text = dict[key];
    else {
      const hit = A.i18n.match(key);
      if (hit) { text = hit.text; args = hit.args; }
    }
  }
  return /\{\d+\}/.test(text) ? A.i18n.interpolate(text, args) : text;
};

A.setLocale = function (locale) {
  if (A.supportedLocales.indexOf(locale) < 0) return;
  try { localStorage.setItem('aurora.locale', locale); } catch (e) { /* 隐私模式 */ }
  const reload = () => location.reload();
  if (A.state.me && A.state.token) A.api('PATCH', '/api/me', { locale }).catch(() => {}).then(reload);
  else reload();
};

// 深色模式：只存浏览器本地，不进用户资料
A.theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
A.applyThemeLabels = function () {
  const btn = document.getElementById('themeBtn');
  if (btn) btn.title = A.theme === 'dark' ? A.t('切换浅色模式') : A.t('切换深色模式');
};
A.setTheme = function (theme) {
  A.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', A.theme);
  try { localStorage.setItem('aurora.theme', A.theme); } catch (e) { /* 隐私模式 */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', A.theme === 'dark' ? '#0e1014' : '#f6f4ee');
  A.applyThemeLabels();
};
A.toggleTheme = function () { A.setTheme(A.theme === 'dark' ? 'light' : 'dark'); };

A.i18n.syncUser = function (user) {
  if (!user) return;
  let saved = null;
  try { saved = localStorage.getItem('aurora.locale'); } catch (e) { /* 隐私模式 */ }
  if (saved == null && user.locale && A.supportedLocales.indexOf(user.locale) >= 0 && user.locale !== A.locale) {
    try { localStorage.setItem('aurora.locale', user.locale); } catch (e) { /* 隐私模式 */ }
    location.reload();
    return;
  }
  if (user.locale !== A.locale) A.api('PATCH', '/api/me', { locale: A.locale }).catch(() => {});
};

A.i18n.applyStatic = function () {
  if (A.locale === 'zh') return;
  const dict = A.locales[A.locale] || {};
  const tr = (s) => (typeof s === 'string' && Object.prototype.hasOwnProperty.call(dict, s) ? dict[s] : null);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (!node.nodeValue || !/[\u3400-\u9fff]/.test(node.nodeValue)) continue;
    const parent = node.parentElement;
    if (!parent || /^(SCRIPT|STYLE|CODE|PRE|TEXTAREA)$/.test(parent.tagName)) continue;
    const raw = node.nodeValue;
    const lead = raw.length - raw.trimStart().length;
    const trail = raw.length - raw.trimEnd().length;
    const hit = tr(raw.slice(lead, raw.length - trail));
    if (hit) node.nodeValue = raw.slice(0, lead) + hit + raw.slice(raw.length - trail);
  }
  document.querySelectorAll('[placeholder],[title],[aria-label],[alt]').forEach((el) => {
    for (const attr of ['placeholder', 'title', 'aria-label', 'alt']) {
      const v = el.getAttribute(attr);
      if (!v || !/[\u3400-\u9fff]/.test(v)) continue;
      const lead = v.length - v.trimStart().length;
      const trail = v.length - v.trimEnd().length;
      const hit = tr(v.slice(lead, v.length - trail));
      if (hit) el.setAttribute(attr, v.slice(0, lead) + hit + v.slice(v.length - trail));
    }
  });
  const title = document.title && tr(document.title.trim());
  if (title) document.title = title;
};

A.state = {
  token: localStorage.getItem('aurora_token') || '',
  me: null,
  view: 'chats',
  conversations: [],
  friends: [],
  requests: [],
  activeId: null,
  messages: [],
  hasMore: false,
  loadingMore: false,
  typing: {},
  typingTimer: null,
  search: '',
  contactTab: 'friends',
  selectedFriendId: null,
  detailGroup: null,
  replyTo: null,
  sse: null,
  sseErrors: 0,
  sseConnected: false,
  sseConnecting: false,
  resyncTimer: null,
  adminTab: 'users',
  adminCache: {},
  settings: null,
  publicSettings: null,
};

A.esc = function (s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};
// 查询参数安全编码：非 ASCII 搜索词转为 base64url，避免代理拒绝中文百分号编码
A.encQ = function (value) {
  const s = String(value == null ? '' : value);
  if (!/[^\x00-\x7F]/.test(s)) return s;
  const b64 = btoa(unescape(encodeURIComponent(s)));
  return 'b64.' + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
A.initial = (name) => (String(name || '?').trim()[0] || '?').toUpperCase();
A.pad = (n) => String(n).padStart(2, '0');
A.fmtTime = (ts) => {
  const d = new Date(ts);
  return A.pad(d.getHours()) + ':' + A.pad(d.getMinutes());
};
A.fmtDate = (ts) => {
  const d = new Date(ts);
  return d.getFullYear() + '/' + A.pad(d.getMonth() + 1) + '/' + A.pad(d.getDate());
};
A.fmtDateTime = (ts) => A.fmtDate(ts) + ' ' + A.fmtTime(ts);
A.weekday = (d) => (A.locale === 'zh' ? '周' + '日一二三四五六'[d.getDay()] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]);
A.fmtDay = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const day = 86400000;
  if (ts >= start.getTime()) return A.fmtTime(ts);
  if (ts >= start.getTime() - day) return A.t("昨天");
  if (ts >= start.getTime() - 6 * day) return A.weekday(d);
  return d.getMonth() + 1 + '/' + d.getDate();
};
A.dateLabel = (ts) => {
  const d = new Date(ts);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const day = 86400000;
  if (ts >= start.getTime()) return A.t("今天");
  if (ts >= start.getTime() - day) return A.t("昨天");
  if (A.locale === 'zh') return d.getMonth() + 1 + '月' + d.getDate() + '日 ' + A.weekday(d);
  return A.weekday(d) + ', ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getDate();
};
A.lastSeenText = (ts) => {
  if (!ts) return A.t("离线");
  const diff = Date.now() - ts;
  if (diff < 60000) return A.t("刚刚在线");
  if (diff < 3600000) return Math.floor(diff / 60000) + A.t(" 分钟前在线");
  if (diff < 86400000) return Math.floor(diff / 3600000) + A.t(" 小时前在线");
  return A.t("最后活跃 ") + A.fmtDay(ts);
};
A.deviceLabel = function (ua) {
  const s = String(ua || '');
  if (/MicroMessenger/i.test(s)) return A.t("微信内置浏览器");
  if (/Edg\//.test(s)) return A.t("Edge 浏览器");
  if (/Chrome\//.test(s)) return A.t("Chrome 浏览器");
  if (/Firefox\//.test(s)) return A.t("Firefox 浏览器");
  if (/Safari\//.test(s)) return A.t("Safari 浏览器");
  if (/iPhone|iPad|iPod/i.test(s)) return A.t("iOS 设备");
  if (/Android/i.test(s)) return A.t("Android 设备");
  if (/Windows/i.test(s)) return A.t("Windows 设备");
  if (/Macintosh|Mac OS X/i.test(s)) return A.t("Mac 设备");
  if (/Linux/i.test(s)) return A.t("Linux 设备");
  return A.t("未知设备");
};

A.avatarHtml = function (user, extraClass) {
  if (!user) return '';
  const online = user.online ? '<i class="dot"></i>' : '';
  const inner = user.avatarUrl ? `<img src="${A.esc(user.avatarUrl)}" alt="">` : A.esc(A.initial(user.nickname));
  return `<span class="avatar av-${(user.avatar || 0) % 8} ${extraClass || ''}" data-initial="${A.esc(A.initial(user.nickname))}">${inner}${online}</span>`;
};
A.groupAvatarHtml = function (name, avatar, extraClass, avatarUrl) {
  const inner = avatarUrl ? `<img src="${A.esc(avatarUrl)}" alt="">` : A.esc(A.initial(name));
  return `<span class="avatar av-${(avatar || 0) % 8} ${extraClass || ''}" data-initial="${A.esc(A.initial(name))}">${inner}</span>`;
};

// 选择本地图片并上传，成功后回调媒体地址
A.uploadImage = function (file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error(A.t("未选择图片")));
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/.test(file.type)) return reject(new Error(A.t("仅支持 PNG/JPG/WebP/GIF 图片")));
    if (file.size > 2 * 1024 * 1024) return reject(new Error(A.t("图片不能超过 2MB")));
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const data = await A.api('POST', '/api/upload', { data: reader.result });
        resolve(data.url);
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = () => reject(new Error(A.t("图片读取失败")));
    reader.readAsDataURL(file);
  });
};
A.pickImage = function (onPicked) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp,image/gif';
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const url = await A.uploadImage(file);
      onPicked(url);
    } catch (err) {
      A.toast(err.message, 'err');
    }
  });
  input.click();
};

A.showMaintenance = function () {
  const screen = document.getElementById('maintenanceScreen');
  if (!screen) return;
  screen.classList.remove('hidden');
  const app = document.getElementById('app');
  if (app) app.classList.add('hidden');
  const auth = document.getElementById('authScreen');
  if (auth) auth.classList.add('hidden');
};

// 嵌入式防护盾：拿通行令牌（没有脚本时返回空，走同源 Cookie）
A.mshieldToken = async function () {
  try {
    if (!window.mshield || typeof window.mshield.ensure !== 'function') return '';
    return (await window.mshield.ensure()) || '';
  } catch (err) {
    return '';
  }
};

A.resetCaptcha = function () {
  try {
    if (window.mshieldCaptcha && typeof window.mshieldCaptcha.reset === 'function') window.mshieldCaptcha.reset();
  } catch (err) {
    /* ignore */
  }
};

A.api = async function (method, path, body, opts) {
  opts = opts || {};
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (A.state.token) headers.Authorization = 'Bearer ' + A.state.token;
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  // 嵌入式防护盾：把通行令牌放进请求头（同源 Cookie 也会自动带上）
  const mshieldToken = await A.mshieldToken();
  if (mshieldToken) headers['x-mshield-token'] = mshieldToken;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: payload,
    });
  } catch (err) {
    throw new Error(A.t("网络连接失败，请检查网络后重试"));
  }
  let data = null;
  try {
    data = await res.json();
  } catch (err) {
    /* non-json response */
  }
  // 通行令牌缺失或过期：完成验证后重试一次
  if (res.status === 403 && data && data.error === 'challenge_required') {
    const retryToken = await A.mshieldToken();
    if (retryToken) {
      headers['x-mshield-token'] = retryToken;
      try {
        res = await fetch(path, {
          method,
          headers,
          body: payload,
        });
        data = null;
        try {
          data = await res.json();
        } catch (err) {
          /* non-json response */
        }
      } catch (err) {
        throw new Error(A.t("网络连接失败，请检查网络后重试"));
      }
    }
  }
  if (!res.ok) {
    if (res.status === 503 && data && data.maintenance) A.showMaintenance();
    if (res.status === 401 && !opts.noLogout) A.forceLogout();
    const error = new Error((data && data.error) || A.t("请求失败，请稍后重试"));
    error.status = res.status;
    throw error;
  }
  return data;
};

A.toast = function (message, type) {
  const root = document.getElementById('toastRoot');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast ' + (type || '');
  el.textContent = A.t(message);
  root.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 260);
  }, 2800);
};

A.openModal = function (html, className) {
  const root = document.getElementById('modalRoot');
  root.innerHTML = `<div class="modal-overlay"><div class="modal ${className || ''}">${html}</div></div>`;
  return root.querySelector('.modal');
};
A.closeModal = function () {
  const root = document.getElementById('modalRoot');
  if (root) root.innerHTML = '';
  // 「我的资料」是独立路径 /profile，关掉后地址回到当前页面
  if (A.state.profileOpen) {
    A.state.profileOpen = false;
    A.nav.replace();
  }
};

A.confirm = function (opts) {
  const modal = A.openModal(`
    <div class="modal-head">
      <div><h3>${A.esc(opts.title || A.t("确认操作"))}</h3><p>${A.esc(opts.subtitle || '')}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <p class="confirm-text">${A.esc(opts.text || '')}</p>
    <div class="modal-actions">
      <button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button>
      <button class="btn-primary ${opts.danger ? 'btn-danger' : ''}" id="confirmOk">${A.esc(opts.okText || A.t("确定"))}</button>
    </div>`);
  modal.querySelector('#confirmOk').addEventListener('click', async () => {
    A.closeModal();
    try {
      await opts.onOk();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  });
};

A.forceLogout = function () {
  A.state.token = '';
  A.state.me = null;
  localStorage.removeItem('aurora_token');
  clearTimeout(A.state.sseRetry);
  clearInterval(A.state.resyncTimer);
  A.state.resyncTimer = null;
  A.state.sseConnected = false;
  A.state.sseConnecting = false;
  const connBanner = document.getElementById('connBanner');
  if (connBanner) connBanner.classList.add('hidden');
  if (A.state.sse) {
    A.state.sse.close();
    A.state.sse = null;
  }
  A.state.conversations = [];
  A.state.friends = [];
  A.state.requests = [];
  A.state.messages = [];
  A.state.activeId = null;
  document.getElementById('modalRoot').innerHTML = '';
  A.showAuth('login');
};

A.showAuth = function (mode) {
  // 从受保护页面被送回登录页：记住目标路径，登录后跳回去
  if (!A.nav.parse(location.pathname).auth) A.state.redirectTo = location.pathname;
  A.state.profileOpen = false;
  document.getElementById('app').classList.add('hidden');
  document.getElementById('authScreen').classList.remove('hidden');
  A.setAuthMode(mode || 'login', { replace: true });
};

// 根据站点公开设置调整登录/注册界面（注册关闭、仅邀请注册）
A.applyPublicSettings = function (settings) {
  A.state.publicSettings = settings || {};
  const mode = A.state.publicSettings.registrationMode || 'open';
  const registerTab = document.querySelector('#authTabs button[data-mode="register"]');
  if (registerTab) {
    registerTab.classList.toggle('hidden', mode === 'closed');
    registerTab.disabled = mode === 'closed';
  }
  const inviteLabel = document.querySelector('#inviteField span');
  const emailLabel = document.querySelector('#emailField span');
  if (inviteLabel) inviteLabel.textContent = mode === 'invite' ? A.t("邀请码（必填）") : A.t("邀请码（可选，填写后免邮箱验证）");
  if (emailLabel) emailLabel.textContent = mode === 'invite' ? A.t("邮箱（可选，用于找回密码）") : A.t("邮箱（无邀请码时必填，用于验证）");
  const inviteInput = document.getElementById('authInvite');
  if (inviteInput) inviteInput.placeholder = mode === 'invite' ? A.t("请输入管理员发放的邀请码") : A.t("如 AUR-8F3K2Q");
  let notice = document.getElementById('registerNotice');
  if (mode === 'closed') {
    if (!notice) {
      notice = document.createElement('p');
      notice.id = 'registerNotice';
      notice.className = 'auth-hint';
      notice.textContent = A.t("站点已暂停新用户注册，如需账号请联系管理员。");
      const form = document.getElementById('authForm');
      if (form) form.parentNode.insertBefore(notice, form);
    }
    notice.classList.remove('hidden');
  } else if (notice) {
    notice.classList.add('hidden');
  }
  if (A.state.authMode === 'register' && mode === 'closed') A.setAuthMode('login', { replace: true });
};

A.loadPublicSettings = async function () {
  try {
    const data = await A.api('GET', '/api/public/settings', undefined, { noLogout: true });
    A.applyPublicSettings(data.settings);
  } catch (err) {
    /* 网络异常时保持默认界面 */
  }
};

A.setAuthMode = function (mode, opts) {
  A.state.authMode = mode;
  const isVerify = mode === 'verify';
  const isForgot = mode === 'forgot';
  const isReset = mode === 'reset';
  const showProfile = mode === 'register';
  const copy = {
    login: [A.t("欢迎回来"), A.t("登录 Aurora，继续你的对话。"), A.t("登录")],
    register: [A.t("创建你的 Aurora"), A.t("一个账号，连接所有在意的人。"), A.t("创建账号")],
    verify: [A.t("验证你的邮箱"), A.t("输入发送到邮箱的 6 位验证码完成注册。"), A.t("完成注册")],
    forgot: [A.t("找回密码"), A.t("输入用户名，验证码将发送到账号绑定的邮箱。"), A.t("获取验证码")],
    reset: [A.t("设置新密码"), A.t("输入验证码，为账号设置一个新密码。"), A.t("重设密码")],
  }[mode] || [A.t("欢迎回来"), A.t("登录 Aurora，继续你的对话。"), A.t("登录")];
  const activeTab = isVerify ? 'register' : isForgot || isReset ? 'login' : mode;
  document.querySelectorAll('#authTabs button').forEach((b) => b.classList.toggle('active', b.dataset.mode === activeTab));
  document.getElementById('nicknameField').classList.toggle('hidden', !showProfile);
  document.getElementById('emailField').classList.toggle('hidden', !showProfile);
  document.getElementById('inviteField').classList.toggle('hidden', !showProfile);
  document.getElementById('authCodeField').classList.toggle('hidden', !isVerify);
  document.getElementById('authCodeHint').classList.toggle('hidden', !isVerify);
  document.getElementById('authCodeActions').classList.toggle('hidden', !isVerify);
  document.getElementById('resetCodeField').classList.toggle('hidden', !isReset);
  document.getElementById('passwordField').classList.toggle('hidden', isForgot);
  document.getElementById('authForgot').classList.toggle('hidden', mode !== 'login');
  const captchaEl = document.getElementById('authCaptcha');
  if (captchaEl) {
    const show = mode === 'login' || mode === 'register';
    const wasHidden = captchaEl.classList.contains('hidden');
    captchaEl.classList.toggle('hidden', !show);
    if (show && wasHidden) A.resetCaptcha();
  }
  document.getElementById('authTitle').textContent = copy[0];
  document.getElementById('authSubtitle').textContent = copy[1];
  document.getElementById('authSubmit').textContent = copy[2];
  const passwordInput = document.getElementById('authPassword');
  passwordInput.autocomplete = isReset || mode === 'register' ? 'new-password' : 'current-password';
  const passwordLabel = document.querySelector('#passwordField span');
  if (passwordLabel) passwordLabel.textContent = isReset ? A.t("新密码") : A.t("密码");
  if (isVerify) {
    const mail = document.getElementById('authCodeEmail');
    if (mail) mail.textContent = A.state.pendingEmail || '';
    const resend = document.getElementById('authResend');
    const back = document.getElementById('authBack');
    if (resend) resend.onclick = A.resendCode;
    if (back) back.onclick = () => A.setAuthMode('register');
  }
  const resetHint = document.getElementById('resetHint');
  if (isReset) {
    const info = A.state.resetInfo || {};
    const userInput = document.getElementById('authUsername');
    if (info.username) userInput.value = info.username;
    document.getElementById('authResetCode').value = '';
    passwordInput.value = '';
    resetHint.textContent =
      info.channel === 'admin'
        ? A.t("该账号未绑定邮箱，请联系管理员获取恢复码（24 小时内有效）。")
        : info.email
          ? `${A.t("验证码已发送至 {1}，30 分钟内有效。", info.email)}`
          : A.t("验证码已发送到账号绑定的邮箱，30 分钟内有效。");
  } else if (!isForgot) {
    A.state.resetInfo = null;
  }
  resetHint.classList.toggle('hidden', !isReset);
  // 注册验证码 / 重置密码：邮件没收到时的联系方式（管理员恢复码渠道不显示）
  const mailHelp = document.getElementById('authMailHelp');
  if (mailHelp) mailHelp.classList.toggle('hidden', !(isVerify || (isReset && (A.state.resetInfo || {}).channel !== 'admin')));
  const err = document.getElementById('authError');
  err.classList.add('hidden');
  setTimeout(() => document.getElementById(isVerify ? 'authCode' : isReset ? 'authResetCode' : 'authUsername').focus(), 50);
  A.nav.sync(opts && opts.replace ? 'replace' : 'push');
};

A.resendCode = async function () {
  if (!A.state.pendingUsername) return A.setAuthMode('register');
  try {
    const data = await A.api('POST', '/api/auth/resend-code', { username: A.state.pendingUsername });
    A.state.pendingEmail = data.email;
    document.getElementById('authCodeEmail').textContent = data.email;
    A.showAuthError(A.t("验证码已重新发送，请查收邮箱"));
  } catch (err) {
    A.showAuthError(err.message);
  }
};

A.submitAuth = async function (event) {
  event.preventDefault();
  const mode = A.state.authMode || 'login';
  const username = document.getElementById('authUsername').value.trim();
  const password = document.getElementById('authPassword').value;
  const nickname = document.getElementById('authNickname').value.trim();
  const email = document.getElementById('authEmail').value.trim();
  const inviteCode = document.getElementById('authInvite').value.trim();
  const errEl = document.getElementById('authError');
  errEl.classList.add('hidden');
  if (mode === 'verify') {
    const code = document.getElementById('authCode').value.trim();
    if (!/^\d{6}$/.test(code)) return A.showAuthError(A.t("请输入 6 位数字验证码"));
    const btn = document.getElementById('authSubmit');
    btn.disabled = true;
    try {
      const data = await A.api('POST', '/api/auth/verify-email', { username: A.state.pendingUsername, code });
      A.state.token = data.token;
      localStorage.setItem('aurora_token', data.token);
      A.state.pendingUsername = '';
      A.state.pendingEmail = '';
      A.enterApp(data.user);
    } catch (err) {
      A.showAuthError(err.message);
    } finally {
      btn.disabled = false;
    }
    return;
  }
  if (mode === 'forgot') {
    if (!username) return A.showAuthError(A.t("请输入用户名"));
    const btn = document.getElementById('authSubmit');
    btn.disabled = true;
    try {
      const data = await A.api('POST', '/api/auth/forgot-password', { username });
      A.state.resetInfo = { username, channel: data.needAdmin ? 'admin' : 'email', email: data.email || '' };
      A.setAuthMode('reset');
    } catch (err) {
      A.showAuthError(err.message);
    } finally {
      btn.disabled = false;
    }
    return;
  }
  if (mode === 'reset') {
    const code = document.getElementById('authResetCode').value.trim();
    if (!username) return A.showAuthError(A.t("请输入用户名"));
    if (!code) return A.showAuthError(A.t("请输入验证码"));
    if (password.length < 6) return A.showAuthError(A.t("新密码至少 6 位"));
    const btn = document.getElementById('authSubmit');
    btn.disabled = true;
    try {
      await A.api('POST', '/api/auth/reset-password', { username, code, newPassword: password });
      document.getElementById('authResetCode').value = '';
      document.getElementById('authPassword').value = '';
      A.state.resetInfo = null;
      A.toast(A.t("密码已重置，请使用新密码登录"), 'ok');
      A.setAuthMode('login');
    } catch (err) {
      A.showAuthError(err.message);
    } finally {
      btn.disabled = false;
    }
    return;
  }
  if (!username || !password) return A.showAuthError(A.t("请输入用户名和密码"));
  if (mode === 'register' && !nickname) return A.showAuthError(A.t("请输入昵称"));
  const regMode = (A.state.publicSettings || {}).registrationMode || 'open';
  if (mode === 'register' && regMode === 'closed') return A.showAuthError(A.t("站点已暂停新用户注册，如需账号请联系管理员"));
  if (mode === 'register' && regMode === 'invite' && !inviteCode) return A.showAuthError(A.t("当前仅限邀请注册，请填写邀请码"));
  if (mode === 'register' && !email && !inviteCode) return A.showAuthError(A.t("请输入邮箱，或填写邀请码免验证注册"));
  const captchaInput = document.querySelector('#authForm [name="mshield-captcha-response"]');
  const captcha = captchaInput ? captchaInput.value.trim() : '';
  if (!captcha) return A.showAuthError(A.t("请先完成人机验证"));
  const btn = document.getElementById('authSubmit');
  btn.disabled = true;
  try {
    const data = await A.api('POST', '/api/auth/' + mode, {
      username,
      password,
      nickname,
      email,
      inviteCode,
      'mshield-captcha-response': captcha,
    });
    if (mode === 'register' && !data.token) {
      A.state.pendingUsername = username;
      A.state.pendingEmail = data.email;
      A.setAuthMode('verify');
      return;
    }
    A.state.token = data.token;
    localStorage.setItem('aurora_token', data.token);
    A.enterApp(data.user);
  } catch (err) {
    A.showAuthError(err.message);
    A.resetCaptcha();
  } finally {
    btn.disabled = false;
  }
};
A.showAuthError = function (message) {
  const errEl = document.getElementById('authError');
  errEl.textContent = A.t(message);
  errEl.classList.remove('hidden');
};

A.enterApp = async function (user) {
  A.state.me = user;
  A.i18n.syncUser(user);
  document.getElementById('authScreen').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  A.renderNav();
  // 先按默认视图渲染，数据到位后再根据地址栏（或登录前想去的页面）恢复到具体页面
  A.nav.locked = true;
  try {
    A.setView('chats');
    try {
      await A.bootstrap();
    } catch (err) {
      if (err.status !== 401) A.toast(err.message, 'err');
    }
  } finally {
    A.nav.locked = false;
  }
  if (!A.state.me) return;
  A.nav.restore(A.state.redirectTo || location.pathname);
  A.state.redirectTo = '';
  A.connectSSE();
};

A.bootstrap = async function () {
  const data = await A.api('GET', '/api/bootstrap');
  A.state.me = data.user;
  A.state.conversations = data.conversations || [];
  A.state.friends = data.friends || [];
  A.state.requests = data.requests || [];
  A.state.settings = data.settings || null;
  A.applyPublicSettings(A.state.settings);
  A.renderNav();
  A.renderSiteBanner();
  A.chat.renderAll();
  A.updateBadges();
};
A.renderSiteBanner = function () {
  const el = document.getElementById('siteBanner');
  if (!el) return;
  const text = (A.state.settings && A.state.settings.announcement) || '';
  el.textContent = text;
  el.classList.toggle('hidden', !text);
};

A.renderNav = function () {
  const me = A.state.me;
  if (!me) return;
  const adminNav = document.getElementById('adminNav');
  adminNav.classList.toggle('hidden', me.role !== 'admin');
  const avatarBtn = document.getElementById('profileBtn');
  avatarBtn.className = 'rail-avatar av-' + (me.avatar % 8);
  // 与其它位置的头像保持一致：上传了图片就显示图片
  avatarBtn.innerHTML = me.avatarUrl
    ? `<img src="${A.esc(me.avatarUrl)}" alt="">`
    : A.esc(A.initial(me.nickname));
  avatarBtn.title = me.nickname + A.t(" · 我的资料");
};

/* 新消息提醒：提示音 + 桌面通知（开关保存在本地） */
A.notify = {
  prefs: (() => {
    try {
      return Object.assign({ sound: true, desktop: false }, JSON.parse(localStorage.getItem('aurora_notify') || '{}'));
    } catch (err) {
      return { sound: true, desktop: false };
    }
  })(),
  ctx: null,
  save() {
    try {
      localStorage.setItem('aurora_notify', JSON.stringify(this.prefs));
    } catch (err) {
      /* 隐私模式下忽略 */
    }
  },
  ensureContext() {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!this.ctx) this.ctx = new Ctor();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  },
  beep() {
    if (!this.prefs.sound) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime;
      const play = (freq, start, dur, volume) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0, t0 + start);
        gain.gain.linearRampToValueAtTime(volume, t0 + start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      play(880, 0, 0.16, 0.09);
      play(1174.7, 0.13, 0.22, 0.07);
    } catch (err) {
      /* 浏览器限制自动播放时忽略 */
    }
  },
  canDesktop() {
    return typeof window.Notification !== 'undefined' && Notification.permission === 'granted';
  },
  desktop(title, body, convId) {
    if (!this.prefs.desktop || !this.canDesktop()) return;
    try {
      const n = new Notification(title, {
        body,
        tag: 'aurora-' + (convId || 'msg'),
        icon: '/favicon.ico',
        silent: true,
      });
      n.onclick = () => {
        window.focus();
        if (convId && A.chat && A.chat.open) {
          A.setView('chats');
          A.chat.open(convId);
        }
        n.close();
      };
    } catch (err) {
      /* 通知创建失败不影响聊天 */
    }
  },
};

// 用户首次点击页面时解锁音频上下文，后续提示音才能正常播放
document.addEventListener('click', () => A.notify.ensureContext(), { once: true });

A.updateBadges = function () {
  const unread = A.state.conversations.reduce((sum, c) => sum + (c.unread || 0), 0);
  const requests = A.state.requests.length;
  const chatBadge = document.getElementById('badgeChats');
  const reqBadge = document.getElementById('badgeRequests');
  chatBadge.textContent = unread > 99 ? '99+' : unread;
  chatBadge.classList.toggle('hidden', unread === 0);
  reqBadge.textContent = requests > 99 ? '99+' : requests;
  reqBadge.classList.toggle('hidden', requests === 0);
  // 新消息时在浏览器标题前显示未读数量，无未读时恢复原始标题
  if (!A.state.baseTitle) A.state.baseTitle = document.title || A.t("Aurora · 让对话有回声");
  document.title = unread > 0 ? `(${unread > 99 ? '99+' : unread}) ${A.state.baseTitle}` : A.state.baseTitle;
};

A.setView = function (view) {
  A.state.view = view;
  A.state.search = '';
  const input = document.getElementById('searchInput');
  input.value = '';
  document.querySelectorAll('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  const app = document.getElementById('app');
  app.classList.remove('chat-open');
  app.classList.remove('detail-open');
  app.classList.toggle('admin-mode', view === 'admin');

  const title = document.getElementById('listTitle');
  const subtitle = document.getElementById('listSubtitle');
  const action = document.getElementById('listAction');
  const tabs = document.getElementById('listTabs');
  if (view === 'chats') {
    title.textContent = A.t("消息");
    subtitle.textContent = A.t("与朋友的最近对话");
    action.classList.remove('hidden');
    action.dataset.action = 'add-friend';
    action.title = A.t("发起聊天");
    action.innerHTML = '<svg><use href="#i-plus"/></svg>';
    input.placeholder = A.t("搜索对话");
    tabs.classList.add('hidden');
  } else if (view === 'contacts') {
    title.textContent = A.t("通讯录");
    subtitle.textContent = A.t("好友与新朋友");
    action.classList.remove('hidden');
    action.dataset.action = 'add-friend';
    action.title = A.t("添加好友");
    action.innerHTML = '<svg><use href="#i-user-plus"/></svg>';
    input.placeholder = A.t("搜索好友");
    tabs.classList.remove('hidden');
    A.chat.renderTabs();
  } else if (view === 'groups') {
    title.textContent = A.t("群组");
    subtitle.textContent = A.t("你加入的群组");
    action.classList.remove('hidden');
    action.dataset.action = 'create-group';
    action.title = A.t("创建群组");
    action.innerHTML = '<svg><use href="#i-plus"/></svg>';
    input.placeholder = A.t("搜索群组");
    tabs.classList.add('hidden');
  } else if (view === 'admin') {
    title.textContent = A.t("管理后台");
    subtitle.textContent = A.t("Aurora 控制台");
    action.classList.add('hidden');
    tabs.classList.add('hidden');
    input.placeholder = A.t("搜索");
  }

  const chatRoom = document.getElementById('chatRoom');
  const chatEmpty = document.getElementById('chatEmpty');
  const adminPanel = document.getElementById('adminPanel');
  if (view === 'admin') {
    chatRoom.classList.add('hidden');
    chatEmpty.classList.add('hidden');
    adminPanel.classList.remove('hidden');
    A.admin.render();
  } else {
    adminPanel.classList.add('hidden');
    if (A.state.activeId && A.state.conversations.some((c) => c.id === A.state.activeId)) {
      chatRoom.classList.remove('hidden');
      chatEmpty.classList.add('hidden');
    } else {
      chatRoom.classList.add('hidden');
      chatEmpty.classList.remove('hidden');
    }
  }
  A.chat.renderList();
  A.chat.renderDetail();
  A.nav.sync();
};

// ---------------------------------------------------------------------------
// 路由：每个页面都有真实路径，支持刷新、直达链接和浏览器前进/后退
//   /login /register /forgot /reset /verify          登录相关的各个页面
//   /chats  /chats/<会话ID>                           消息列表 / 某个会话
//   /groups /groups/<会话ID>                          群组列表 / 某个群聊
//   /contacts /contacts/requests /contacts/blocked    通讯录的三个标签
//   /contacts/<用户ID>                                通讯录里某位好友的资料
//   /profile                                          我的资料
//   /admin/<标签>  /admin/conversations/<会话ID>      管理后台各个页面
// 未登录访问受保护路径 → /login（登录后跳回）；无法识别的路径 → /chats
// ---------------------------------------------------------------------------

A.nav = {
  AUTH: ['login', 'register', 'forgot', 'reset', 'verify'],
  CONTACT_TABS: ['friends', 'requests', 'blocked'],
  locked: false,
  pending: false,
  pendingMode: 'push',
};

A.nav.parse = function (pathname) {
  const seg = String(pathname || '/')
    .replace(/\/+$/, '')
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch (err) {
        return s;
      }
    });
  const [a, b, c] = seg;
  if (!a) return { view: 'chats' };
  if (A.nav.AUTH.includes(a)) return { auth: a };
  if (a === 'chats' || a === 'groups') return { view: a, id: b || '' };
  if (a === 'contacts') {
    const isTab = A.nav.CONTACT_TABS.includes(b);
    return { view: 'contacts', tab: isTab ? b : 'friends', user: isTab ? '' : b || '' };
  }
  if (a === 'profile') return { view: 'profile' };
  if (a === 'admin') {
    const tab = A.admin.TABS.some((t) => t.id === b) ? b : 'users';
    return { view: 'admin', tab, id: tab === 'conversations' ? c || '' : '' };
  }
  return { view: 'chats', unknown: true };
};

// 当前状态对应的路径
A.nav.path = function () {
  const s = A.state;
  if (!s.me) return '/' + (A.nav.AUTH.includes(s.authMode) ? s.authMode : 'login');
  if (s.profileOpen) return '/profile';
  if (s.view === 'admin') {
    const tab = A.admin.TABS.some((t) => t.id === s.adminTab) ? s.adminTab : 'users';
    return '/admin/' + tab + (tab === 'conversations' && s.adminConvId ? '/' + encodeURIComponent(s.adminConvId) : '');
  }
  if (s.view === 'contacts') {
    return (
      '/contacts' +
      (s.contactTab !== 'friends' && A.nav.CONTACT_TABS.includes(s.contactTab) ? '/' + s.contactTab : '') +
      (s.selectedFriendId ? '/' + encodeURIComponent(s.selectedFriendId) : '')
    );
  }
  const view = s.view === 'groups' ? 'groups' : 'chats';
  return '/' + view + (s.activeId ? '/' + encodeURIComponent(s.activeId) : '');
};

A.nav.commit = function (mode) {
  const target = A.nav.path();
  if (location.pathname === target) return;
  history[mode === 'replace' ? 'replaceState' : 'pushState']({ path: target }, '', target);
};

// 同一次操作里先后切换视图和会话时只写一条历史记录
A.nav.sync = function (mode) {
  if (mode === 'replace') A.nav.pendingMode = 'replace';
  if (A.nav.pending) return;
  A.nav.pending = true;
  Promise.resolve().then(() => {
    A.nav.pending = false;
    const pendingMode = A.nav.pendingMode;
    A.nav.pendingMode = 'push';
    if (!A.nav.locked) A.nav.commit(pendingMode);
  });
};

A.nav.replace = function () {
  A.nav.commit('replace');
};

// 按地址栏恢复页面（首次打开、刷新、前进/后退、登录后跳回）；不写入历史
A.nav.restore = function (pathname) {
  const r = A.nav.parse(pathname);
  A.nav.locked = true;
  try {
    A.state.profileOpen = false;
    A.closeModal();
    if (A.state.me) {
      if (r.auth || (r.view === 'admin' && A.state.me.role !== 'admin')) {
        A.setView('chats');
      } else if (r.view === 'admin') {
        A.state.adminTab = r.tab;
        A.state.adminConvId = r.id || '';
        A.setView('admin');
      } else if (r.view === 'profile') {
        A.setView('chats');
        A.openProfile();
      } else if (r.view === 'contacts') {
        A.state.selectedFriendId = r.user && A.state.friends.some((f) => f.user.id === r.user) ? r.user : null;
        A.setView('contacts');
        A.chat.setContactTab(r.tab);
      } else {
        A.setView(r.view);
        if (r.id && A.state.conversations.some((c) => c.id === r.id)) {
          A.chat.open(r.id);
        } else {
          if (r.id) A.toast(A.t("会话不存在或无法打开"));
          if (A.state.activeId) A.chat.closeChat();
        }
      }
    } else if (r.auth) {
      // 验证码 / 重设密码依赖上一步填写的账号信息，直接打开时回到上一步
      if (r.auth === 'verify' && !A.state.pendingUsername) A.showAuth('register');
      else if (r.auth === 'reset' && !A.state.resetInfo) A.showAuth('forgot');
      else A.showAuth(r.auth);
    } else {
      A.state.redirectTo = pathname;
      A.showAuth('login');
    }
  } finally {
    A.nav.locked = false;
  }
  // 规范化地址（如 / → /chats、/admin → /admin/users、不存在的会话 → /chats）
  A.nav.replace();
};

A.connectSSE = async function () {
  if (!A.state.token) return;
  // 先确保防护盾通行令牌可用，避免 SSE 连接被 403 拦下
  await A.mshieldToken();
  if (A.state.sse) {
    A.state.sse.close();
    A.state.sse = null;
  }
  A.state.sseErrors = 0;
  A.state.sseConnecting = true;
  // 先换取一次性票据，避免把长效 token 放进 URL
  let ticket = '';
  try {
    const data = await A.api('POST', '/api/events/ticket', {});
    ticket = data.ticket || '';
  } catch (err) {
    if (err.status === 401) {
      A.forceLogout();
      return;
    }
    /* 取票失败时退回旧方式，保证仍能收到实时消息 */
  }
  A.state.sseConnecting = false;
  if (!A.state.token) return;
  const url = ticket
    ? '/api/events?ticket=' + encodeURIComponent(ticket)
    : '/api/events?token=' + encodeURIComponent(A.state.token);
  const es = new EventSource(url);
  A.state.sse = es;
  const events = [
    'ready', 'message', 'message_updated', 'typing', 'presence', 'friend_request',
    'friend_accepted', 'friend_removed', 'conversation', 'group_removed', 'group_updated', 'banned',
    'settings_updated',
  ];
  events.forEach((type) => {
    es.addEventListener(type, (event) => {
      try {
        A.chat.onEvent(type, JSON.parse(event.data));
      } catch (err) {
        /* ignore malformed event */
      }
    });
  });
  // 服务端到 840 秒会主动发 bye 结束连接；票据是一次性的，这里直接重新取票连接
  es.addEventListener('bye', () => {
    if (A.state.sse === es) A.state.sse = null;
    try {
      es.close();
    } catch (err) {
      /* ignore */
    }
    clearTimeout(A.state.sseRetry);
    A.state.sseRetry = setTimeout(() => {
      if (A.state.token && !A.state.sse) A.connectSSE();
    }, 0);
  });
  es.onopen = () => {
    A.state.sseErrors = 0;
    A.chat.setConnState(true);
    // 连接建立（含断线重连）后补拉一次，补齐断线期间漏掉的消息
    A.chat.resync();
  };
  es.onerror = () => {
    A.state.sseErrors++;
    // 票据是一次性的，不能让浏览器自动重连旧地址，改为重新取票
    if (A.state.sse === es) {
      try {
        es.close();
      } catch (err) {
        /* ignore */
      }
      A.state.sse = null;
      A.chat.setConnState(false);
    }
    if (A.state.sseErrors === 3) {
      A.api('GET', '/api/me').catch((err) => {
        if (err.status === 401) A.forceLogout();
      });
    }
    if (!A.state.token) return;
    const delay = Math.min(15000, 1000 * Math.pow(1.6, Math.min(A.state.sseErrors, 6)));
    clearTimeout(A.state.sseRetry);
    A.state.sseRetry = setTimeout(() => {
      if (A.state.token && !A.state.sse) A.connectSSE();
    }, delay);
  };
};

A.logout = async function () {
  try {
    await A.api('POST', '/api/auth/logout');
  } catch (err) {
    /* ignore */
  }
  A.forceLogout();
  // 主动退出：下次登录从消息页开始，不回到退出前的页面
  A.state.redirectTo = '';
};

A.openProfile = function () {
  const me = A.state.me;
  if (!me) return;
  let picked = me.avatar % 8;
  let avatarUrl = me.avatarUrl || '';
  const gradients = Array.from({ length: 8 }, (_, i) => `<button class="av-${i} ${i === picked ? 'sel' : ''}" data-avatar="${i}">${A.esc(A.initial(me.nickname))}</button>`).join('');
  const modal = A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("我的资料")}</h3><p>${A.t("这些信息会展示给你的好友。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <div class="avatar-upload">
      <span class="avatar-upload-preview" id="profileAvatarPreview">${A.avatarHtml({ avatar: picked, nickname: me.nickname, avatarUrl }, 'profile-avatar')}</span>
      <div class="avatar-upload-actions">
        <button class="btn-ghost btn-sm" id="avatarUploadBtn">${A.t("上传自定义头像")}</button>
        <button class="btn-ghost btn-sm ${avatarUrl ? '' : 'hidden'}" id="avatarClearBtn">${A.t("恢复默认")}</button>
        <span class="avatar-upload-hint">${A.t("PNG / JPG / WebP / GIF，2MB 内")}</span>
      </div>
    </div>
    <div class="avatar-picker" id="avatarPicker">${gradients}</div>
    <label class="field"><span>${A.t("昵称")}</span><input id="profileNickname" maxlength="24" value="${A.esc(me.nickname)}"></label>
    <label class="field"><span>${A.t("个性签名")}</span><input id="profileBio" maxlength="120" value="${A.esc(me.bio || '')}" placeholder="${A.esc(A.t("写点什么介绍自己"))}"></label>
    <div class="profile-divider"></div>
    <h4 class="profile-sub">${A.t("修改密码")}</h4>
    <label class="field"><span>${A.t("当前密码")}</span><input id="pwdOld" type="password" autocomplete="current-password" maxlength="72"></label>
    <label class="field"><span>${A.t("新密码")}</span><input id="pwdNew" type="password" autocomplete="new-password" maxlength="72" placeholder="${A.esc(A.t("至少 6 位"))}"></label>
    <label class="field"><span>${A.t("确认新密码")}</span><input id="pwdConfirm" type="password" autocomplete="new-password" maxlength="72"></label>
    <button class="btn-ghost btn-sm" id="pwdSave" type="button">${A.t("更新密码")}</button>
    <div class="profile-divider"></div>
    <h4 class="profile-sub">${A.t("登录设备")}</h4>
    <div class="session-list" id="sessionList"><div class="session-empty">${A.t("正在加载会话…")}</div></div>
    <button class="btn-ghost btn-sm" id="sessionRevokeOthers">${A.t("下线其他所有设备")}</button>
    <div class="profile-divider"></div>
    <h4 class="profile-sub">${A.t("消息提醒")}</h4>
    <label class="notify-row"><span>${A.t("新消息提示音")}</span><input type="checkbox" id="notifySound"></label>
    <label class="notify-row"><span>${A.t("桌面通知（页面在后台时）")}</span><input type="checkbox" id="notifyDesktop"></label>
    <div class="profile-divider"></div>
    <h4 class="profile-sub">${A.t("黑名单")}</h4>
    <div class="blocked-list" id="profileBlocked"><div class="session-empty">${A.t("正在加载…")}</div></div>
    <div class="profile-divider"></div>
    <div class="danger-zone">
      <h4 class="profile-sub">${A.t("注销账号")}</h4>
      <p class="danger-hint">${A.t("注销后资料、好友关系与聊天记录将立即删除且不可恢复。")}</p>
      <button class="btn-danger btn-sm" data-action="delete-account">${A.t("注销我的账号")}</button>
    </div>
    <div class="modal-actions">
      <button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button>
      <button class="btn-primary" id="profileSave">${A.t("保存资料")}</button>
    </div>`);
  A.state.profileOpen = true;
  A.nav.sync();
  const previewEl = modal.querySelector('#profileAvatarPreview');
  const clearBtn = modal.querySelector('#avatarClearBtn');
  const refreshPreview = () => {
    previewEl.innerHTML = A.avatarHtml({ avatar: picked, nickname: me.nickname, avatarUrl }, 'profile-avatar');
    clearBtn.classList.toggle('hidden', !avatarUrl);
  };
  modal.querySelector('#avatarUploadBtn').addEventListener('click', () => {
    A.pickImage((url) => {
      avatarUrl = url;
      refreshPreview();
    });
  });
  clearBtn.addEventListener('click', () => {
    avatarUrl = '';
    refreshPreview();
  });
  modal.querySelector('#avatarPicker').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-avatar]');
    if (!btn) return;
    picked = Number(btn.dataset.avatar);
    avatarUrl = '';
    modal.querySelectorAll('#avatarPicker button').forEach((b) => b.classList.toggle('sel', b === btn));
    refreshPreview();
  });
  const soundToggle = modal.querySelector('#notifySound');
  const desktopToggle = modal.querySelector('#notifyDesktop');
  soundToggle.checked = Boolean(A.notify.prefs.sound);
  desktopToggle.checked = Boolean(A.notify.prefs.desktop) && A.notify.canDesktop();
  soundToggle.addEventListener('change', () => {
    A.notify.prefs.sound = soundToggle.checked;
    A.notify.save();
    if (soundToggle.checked) A.notify.beep();
  });
  desktopToggle.addEventListener('change', async () => {
    if (!desktopToggle.checked) {
      A.notify.prefs.desktop = false;
      A.notify.save();
      return;
    }
    if (typeof window.Notification === 'undefined') {
      desktopToggle.checked = false;
      A.toast(A.t("当前浏览器不支持桌面通知"), 'err');
      return;
    }
    let permission = Notification.permission;
    if (permission === 'default') permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      desktopToggle.checked = false;
      A.toast(A.t("未获得通知权限，请在浏览器设置中允许本站通知"), 'err');
      return;
    }
    A.notify.prefs.desktop = true;
    A.notify.save();
    A.toast(A.t("已开启桌面通知"), 'ok');
  });
  modal.querySelector('#pwdSave').addEventListener('click', async () => {
    const oldPassword = modal.querySelector('#pwdOld').value;
    const newPassword = modal.querySelector('#pwdNew').value;
    const confirm = modal.querySelector('#pwdConfirm').value;
    if (!oldPassword || !newPassword) return A.toast(A.t("请填写当前密码与新密码"), 'err');
    if (newPassword.length < 6) return A.toast(A.t("新密码至少 6 位"), 'err');
    if (newPassword !== confirm) return A.toast(A.t("两次输入的新密码不一致"), 'err');
    try {
      await A.api('POST', '/api/auth/password', { oldPassword, newPassword });
      modal.querySelector('#pwdOld').value = '';
      modal.querySelector('#pwdNew').value = '';
      modal.querySelector('#pwdConfirm').value = '';
      A.toast(A.t("密码已更新，其他设备的登录已失效"), 'ok');
      loadSessions();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  });
  const sessionList = modal.querySelector('#sessionList');
  const renderSessions = (sessions) => {
    if (!sessions.length) {
      sessionList.innerHTML = "<div class=\"session-empty\">" + A.t("没有活跃会话") + "</div>";
      return;
    }
    sessionList.innerHTML = sessions
      .map(
        (s) => `<div class="session-row ${s.current ? 'current' : ''}">
          <div class="session-main">
            <b>${A.esc(A.deviceLabel(s.ua))}${s.current ? "<em>" + A.t("当前设备") + "</em>" : ''}</b>
            <small>${A.esc(s.ip || A.t("IP 未知"))} · ${A.esc(A.fmtDateTime(s.createdAt))}</small>
          </div>
          ${s.current ? '' : `<button class="btn-ghost btn-sm" data-session-revoke="${A.esc(s.id)}">${A.t("下线")}</button>`}
        </div>`
      )
      .join('');
  };
  const loadSessions = async () => {
    try {
      const data = await A.api('GET', '/api/me/sessions');
      if (document.getElementById('sessionList')) renderSessions(data.sessions || []);
    } catch (err) {
      if (sessionList) sessionList.innerHTML = "<div class=\"session-empty\">" + A.t("会话信息加载失败") + "</div>";
    }
  };
  sessionList.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-session-revoke]');
    if (!btn) return;
    btn.disabled = true;
    try {
      await A.api('DELETE', '/api/me/sessions/' + encodeURIComponent(btn.dataset.sessionRevoke));
      A.toast(A.t("该设备已下线"), 'ok');
      loadSessions();
    } catch (err) {
      A.toast(err.message, 'err');
      btn.disabled = false;
    }
  });
  modal.querySelector('#sessionRevokeOthers').addEventListener('click', () => {
    A.confirm({
      title: A.t("下线其他设备"),
      text: A.t("除当前设备外，所有登录状态都会失效，需要重新输入密码登录。"),
      okText: A.t("确认下线"),
      danger: true,
      onOk: async () => {
        const data = await A.api('POST', '/api/me/sessions/revoke-others', {});
        A.toast(A.t("已下线 ") + (data.revoked || 0) + A.t(" 个会话"), 'ok');
      },
    });
  });
  loadSessions();
  A.chat.loadBlocks().then(() => {
    const list = document.getElementById('profileBlocked');
    if (list) A.chat.renderBlockedInto(list);
  });
  modal.querySelector('#profileSave').addEventListener('click', async () => {
    const nickname = modal.querySelector('#profileNickname').value.trim();
    const bio = modal.querySelector('#profileBio').value.trim();
    try {
      const data = await A.api('PATCH', '/api/me', { nickname, bio, avatar: picked, avatarUrl });
      A.state.me = data.user;
      A.renderNav();
      A.closeModal();
      A.toast(A.t("资料已更新"), 'ok');
      A.bootstrap().catch(() => {});
    } catch (err) {
      A.toast(err.message, 'err');
    }
  });
};
