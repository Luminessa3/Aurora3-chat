'use strict';

/* Aurora chat: conversations, messages, contacts, groups */

A.chat = {};

A.chat.renderAll = function () {
  A.chat.renderTabs();
  A.chat.renderList();
  A.chat.renderDetail();
};

A.chat.upsertConversation = function (conv) {
  if (!conv) return;
  const list = A.state.conversations;
  const idx = list.findIndex((c) => c.id === conv.id);
  if (idx >= 0) list[idx] = conv;
  else list.unshift(conv);
  list.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title, 'zh'));
};

A.chat.removeConversation = function (id) {
  A.state.conversations = A.state.conversations.filter((c) => c.id !== id);
  if (A.state.activeId === id) A.chat.closeChat();
};

A.chat.renderTabs = function () {
  const tabs = document.getElementById('listTabs');
  if (!tabs || A.state.view !== 'contacts') return;
  const friends = A.state.friends.length;
  const requests = A.state.requests.length;
  tabs.innerHTML = `
    <button data-action="contact-tab" data-tab="friends" class="${A.state.contactTab === 'friends' ? 'active' : ''}">${A.t("好友")}<b>${friends}</b></button>
    <button data-action="contact-tab" data-tab="requests" class="${A.state.contactTab === 'requests' ? 'active' : ''}">${A.t("新朋友")}<b>${requests}</b></button>
    <button data-action="contact-tab" data-tab="blocked" class="${A.state.contactTab === 'blocked' ? 'active' : ''}">${A.t("黑名单")}<b>${(A.state.blocks || []).length}</b></button>`;
};

A.chat.renderList = function () {
  const body = document.getElementById('listBody');
  const view = A.state.view;
  const q = A.state.search.trim().toLowerCase();
  if (view === 'chats') {
    const items = A.state.conversations
      .filter((c) => !q || c.title.toLowerCase().includes(q) || (c.lastMessage && c.lastMessage.text.toLowerCase().includes(q)))
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.updatedAt || 0) - (a.updatedAt || 0));
    const hits = q.length >= 2 ? A.state.searchHits || [] : [];
    const hitSection = q.length >= 2
      ? `<div class="list-section">${A.t("聊天记录")} <span>${hits.length}</span></div>` +
        (hits.length ? hits.map(A.chat.hitHtml).join('') : "<div class=\"search-empty\">" + A.t("没有匹配的聊天记录") + "</div>")
      : '';
    body.innerHTML = items.length || hitSection
      ? items.map(A.chat.convHtml).join('') + hitSection
      : `<div class="list-empty"><svg><use href="#i-chat"/></svg><div>${A.t("还没有对话")}</div><div>${A.t("去通讯录添加好友，开始第一句问候。")}</div></div>`;
  } else if (view === 'contacts') {
    if (A.state.contactTab === 'requests') {
      const reqs = A.state.requests.filter((r) => !q || r.from.nickname.toLowerCase().includes(q) || r.from.username.toLowerCase().includes(q));
      body.innerHTML = reqs.length
        ? reqs.map(A.chat.requestHtml).join('')
        : `<div class="list-empty"><svg><use href="#i-bell"/></svg><div>${A.t("暂无新的好友申请")}</div><div>${A.t("有人向你发出邀请时会出现在这里。")}</div></div>`;
    } else if (A.state.contactTab === 'blocked') {
      const blocked = (A.state.blocks || []).filter((b) => !q || (b.user.nickname || '').toLowerCase().includes(q) || (b.user.username || '').toLowerCase().includes(q));
      body.innerHTML = blocked.length
        ? blocked
            .map(
              (b) => `<div class="friend-row blocked-row">${A.avatarHtml(b.user)}
          <div class="friend-info"><b>${A.esc(b.user.nickname)}</b><span>@${A.esc(b.user.username)}</span></div>
          <button class="mini-btn" data-action="unblock-user" data-id="${b.user.id}">${A.t("解除拉黑")}</button></div>`
            )
            .join('')
        : `<div class="list-empty"><svg><use href="#i-ban"/></svg><div>${A.t("黑名单为空")}</div><div>${A.t("在用户资料页可将骚扰你的人加入黑名单。")}</div></div>`;
    } else {
      const friends = A.state.friends.filter((f) => !q || f.user.nickname.toLowerCase().includes(q) || f.user.username.toLowerCase().includes(q));
      body.innerHTML = friends.length
        ? friends.map(A.chat.friendHtml).join('')
        : `<div class="list-empty"><svg><use href="#i-users"/></svg><div>${A.t("还没有好友")}</div><div style="margin-top:12px"><button class="mini-btn primary" data-action="add-friend">${A.t("添加好友")}</button></div></div>`;
    }
  } else if (view === 'groups') {
    const groups = A.state.conversations.filter((c) => c.type === 'group' && (!q || c.title.toLowerCase().includes(q)));
    body.innerHTML = groups.length
      ? groups.map(A.chat.convHtml).join('')
      : `<div class="list-empty"><svg><use href="#i-hash"/></svg><div>${A.t("还没有加入群组")}</div><div style="margin-top:12px"><button class="mini-btn primary" data-action="create-group">${A.t("创建群组")}</button></div></div>`;
  }
};

A.chat.convHtml = function (c) {
  const active = A.state.activeId === c.id && A.state.view !== 'admin';
  const me = A.state.me;
  let preview = c.type === 'group' ? A.t("暂无消息") : A.t("开始聊天");
  if (c.lastMessage) {
    const lm = c.lastMessage;
    if (lm.deleted || lm.recalled) preview = lm.text;
    else if (c.type === 'group' && lm.senderId !== me.id) preview = (lm.senderNickname || '') + '：' + lm.text;
    else preview = lm.text;
  }
  const time = c.lastMessage ? A.fmtDay(c.lastMessage.createdAt) : '';
  const avatar = c.type === 'group' ? A.groupAvatarHtml(c.title, c.avatar, undefined, c.avatarUrl) : A.avatarHtml({ avatar: c.avatar, nickname: c.title, avatarUrl: c.avatarUrl });
  return `<div class="conv-item ${active ? 'active' : ''}" data-action="open-conv" data-id="${c.id}">
    ${avatar}
    <div class="conv-main">
      <div class="conv-top"><span class="conv-name">${c.muted ? '<svg class="conv-flag"><use href="#i-bell"/></svg>' : ''}${A.esc(c.title)}</span><span class="conv-time">${c.pinned ? '<svg class="conv-flag pin"><use href="#i-pin"/></svg>' : ''}${time}</span></div>
      <div class="conv-bottom">
        <span class="conv-preview ${c.unread && !c.muted ? 'unread' : ''}">${A.esc(preview)}</span>
        ${c.unread ? `<b class="unread-badge ${c.muted ? 'muted' : ''}">${c.unread > 99 ? '99+' : c.unread}</b>` : ''}
      </div>
    </div>
  </div>`;
};

A.chat.hitHtml = function (hit) {
  const avatar = hit.conversationType === 'group'
    ? A.groupAvatarHtml(hit.conversationTitle, hit.avatar, undefined, hit.avatarUrl)
    : A.avatarHtml({ avatar: hit.avatar, nickname: hit.conversationTitle, avatarUrl: hit.avatarUrl });
  return `<div class="conv-item search-hit" data-action="open-hit" data-id="${hit.conversationId}" data-mid="${hit.id}">
    ${avatar}
    <div class="conv-main">
      <div class="conv-top"><span class="conv-name">${A.esc(hit.conversationTitle)}</span><span class="conv-time">${A.fmtDay(hit.createdAt)}</span></div>
      <div class="conv-bottom"><span class="conv-preview">${A.esc(hit.senderNickname)}：${A.esc(hit.text)}</span></div>
    </div>
  </div>`;
};

A.chat.search = async function (q) {
  A.state.searchHits = [];
  if (A.state.view !== 'chats' || q.trim().length < 2) {
    A.chat.renderList();
    return;
  }
  try {
    const data = await A.api('GET', '/api/search?q=' + A.encQ(q.trim()));
    A.state.searchHits = data.messages || [];
  } catch (err) {
    A.state.searchHits = [];
  }
  if (A.state.search === q) A.chat.renderList();
};

A.chat.togglePref = function (convId, key) {
  const conv = A.state.conversations.find((c) => c.id === convId);
  if (!conv || (key !== 'pinned' && key !== 'muted')) return;
  const payload = {};
  payload[key] = !conv[key];
  A.api('POST', `/api/conversations/${encodeURIComponent(convId)}/prefs`, payload)
    .then((data) => {
      conv.pinned = data.pinned;
      conv.muted = data.muted;
      A.chat.renderList();
      A.chat.renderDetail();
      const label = key === 'pinned' ? (data.pinned ? A.t("会话已置顶") : A.t("已取消置顶")) : data.muted ? A.t("已开启免打扰") : A.t("已关闭免打扰");
      A.toast(label, 'ok');
    })
    .catch((err) => A.toast(err.message, 'err'));
};

A.chat.saveDraft = function () {
  const input = document.getElementById('messageInput');
  const id = A.state.activeId;
  if (!input || !id) return;
  A.state.drafts = A.state.drafts || {};
  if (input.value.trim()) A.state.drafts[id] = input.value;
  else delete A.state.drafts[id];
};

A.chat.restoreDraft = function (id) {
  const input = document.getElementById('messageInput');
  if (!input) return;
  input.value = (A.state.drafts || {})[id] || '';
  A.chat.autosize(input);
};

A.chat.friendHtml = function (f) {
  const conv = A.state.conversations.find((c) => c.id === f.conversationId);
  const online = f.user.online;
  return `<div class="friend-row" data-action="open-friend" data-id="${f.user.id}">
    ${A.avatarHtml(f.user)}
    <div class="friend-info"><b>${f.remark ? A.esc(f.remark) : A.esc(f.user.nickname)}</b><span>${f.remark ? A.esc(f.user.nickname) + ' · ' : ''}${online ? A.t("在线") : '@' + A.esc(f.user.username)}</span></div>
    ${conv && conv.unread ? `<b class="unread-badge">${conv.unread}</b>` : ''}
  </div>`;
};

A.chat.requestHtml = function (r) {
  return `<div class="friend-row">
    ${A.avatarHtml(r.from)}
    <div class="friend-info"><b>${A.esc(r.from.nickname)}</b><span>${A.t("{1} 发来好友申请", A.fmtDay(r.createdAt))}</span></div>
    <div class="request-actions">
      <button class="mini-btn primary" data-action="accept-request" data-id="${r.id}">${A.t("接受")}</button>
      <button class="mini-btn" data-action="reject-request" data-id="${r.id}">${A.t("忽略")}</button>
    </div>
  </div>`;
};

A.chat.open = async function (convId) {
  // 通讯录和管理后台里点开发消息：切到消息视图，会话路径固定为 /chats/<ID>
  if (A.state.view === 'admin' || A.state.view === 'contacts') A.setView('chats');
  A.chat.saveDraft();
  A.chat.closeMentionPicker();
  A.state.activeId = convId;
  A.state.replyTo = null;
  A.chat.updateReplyBar();
  A.nav.sync();
  const appEl = document.getElementById('app');
  appEl.classList.remove('detail-open');
  appEl.classList.add('chat-open');
  A.closeModal();
  const conv = A.state.conversations.find((c) => c.id === convId);
  document.getElementById('chatEmpty').classList.add('hidden');
  document.getElementById('adminPanel').classList.add('hidden');
  document.getElementById('chatRoom').classList.remove('hidden');
  A.chat.renderHeader(conv);
  A.chat.restoreDraft(convId);
  A.chat.renderList();
  A.chat.renderDetail();
  const scrollBtn = document.getElementById('scrollBottom');
  if (scrollBtn) scrollBtn.classList.add('hidden');
  const messagesEl = document.getElementById('messages');
  A.state.messages = [];
  A.state.hasMore = false;
  A.state.loadingMessages = true;
  A.state.loadSeq = (A.state.loadSeq || 0) + 1;
  const loadSeq = A.state.loadSeq;
  messagesEl.innerHTML = "<div class=\"load-more\">" + A.t("加载中…") + "</div>";
  try {
    const data = await A.api('GET', `/api/conversations/${encodeURIComponent(convId)}/messages?limit=50`);
    if (A.state.activeId !== convId || A.state.loadSeq !== loadSeq) return;
    A.state.messages = data.messages;
    A.state.hasMore = data.hasMore;
    A.chat.renderMessages();
    A.chat.jumpToBottom();
    A.chat.markRead();
  } catch (err) {
    messagesEl.innerHTML = `<div class="list-empty">${A.esc(A.t(err.message))}</div>`;
    A.toast(err.message, 'err');
  } finally {
    if (A.state.loadSeq === loadSeq) A.state.loadingMessages = false;
  }
};

A.chat.closeChat = function () {
  A.chat.closeMentionPicker();
  A.state.activeId = null;
  A.state.messages = [];
  A.state.replyTo = null;
  A.chat.updateReplyBar();
  document.getElementById('chatRoom').classList.add('hidden');
  document.getElementById('chatEmpty').classList.remove('hidden');
  const appEl = document.getElementById('app');
  appEl.classList.remove('chat-open');
  appEl.classList.remove('detail-open');
  A.chat.renderList();
  A.chat.renderDetail();
  A.nav.sync();
};

A.chat.renderHeader = function (conv) {
  if (!conv) return;
  const avatarEl = document.getElementById('chatAvatar');
  if (conv.type === 'group') avatarEl.innerHTML = A.groupAvatarHtml(conv.title, conv.avatar, undefined, conv.avatarUrl);
  else avatarEl.innerHTML = A.avatarHtml({ avatar: conv.avatar, nickname: conv.title, avatarUrl: conv.avatarUrl });
  document.getElementById('chatTitle').textContent = conv.title;
  const statusEl = document.getElementById('chatStatus');
  if (conv.type === 'group') {
    statusEl.textContent = `${A.t("{1} 位成员 · {2} 人在线", conv.memberCount, conv.onlineCount)}`;
  } else {
    const friend = A.state.friends.find((f) => f.user.id === conv.peerId);
    const online = friend ? friend.user.online : conv.onlineCount > 0;
    statusEl.innerHTML = online
      ? "<span class=\"online-dot\"></span>" + A.t("在线")
      : A.esc(A.lastSeenText(friend ? friend.user.lastSeen : null));
  }
  const locked = conv.type === 'group' && conv.announcementOnly && A.state.me.role !== 'admin';
  A.chat.setComposerLocked(locked);
  const mentionBtn = document.getElementById('mentionBtn');
  if (mentionBtn) mentionBtn.classList.toggle('hidden', conv.type !== 'group');
  A.chat.closeMentionPicker();
  A.chat.renderNotice(conv);
  A.chat.renderPin(conv);
};

// 群公告横幅：显示最新一条群公告，可收起（按公告 ID 记忆）
A.chat.renderNotice = function (conv) {
  const bar = document.getElementById('noticeBar');
  if (!bar) return;
  const notice = conv && conv.type === 'group' ? conv.announcement : null;
  if (!notice) {
    bar.classList.add('hidden');
    return;
  }
  const key = 'aurora:notice:' + conv.id + ':' + notice.id;
  let dismissed = false;
  try {
    dismissed = localStorage.getItem(key) === '1';
  } catch (err) {
    /* 隐私模式下忽略 */
  }
  if (dismissed) {
    bar.classList.add('hidden');
    return;
  }
  document.getElementById('noticeText').textContent = notice.text;
  bar.dataset.key = key;
  bar.dataset.notice = notice.text;
  bar.classList.remove('hidden');
};

A.chat.dismissNotice = function () {
  const bar = document.getElementById('noticeBar');
  if (!bar) return;
  if (bar.dataset.key) {
    try {
      localStorage.setItem(bar.dataset.key, '1');
    } catch (err) {
      /* ignore */
    }
  }
  bar.classList.add('hidden');
};

A.chat.viewNotice = function () {
  const bar = document.getElementById('noticeBar');
  if (!bar || !bar.dataset.notice) return;
  A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("群公告")}</h3><p>${A.t("由群主或管理员发布")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <p class="notice-full">${A.esc(bar.dataset.notice)}</p>
    <div class="modal-actions"><button class="btn-ghost" data-action="close-modal">${A.t("关闭")}</button></div>`);
};

// 会话置顶消息：展示在聊天头部下方，可跳转、可取消
A.chat.renderPin = function (conv) {
  const bar = document.getElementById('pinBar');
  if (!bar) return;
  const pin = conv ? conv.pinnedMessage : null;
  if (!pin) {
    bar.classList.add('hidden');
    bar.dataset.id = '';
    bar.dataset.ts = '';
    return;
  }
  document.getElementById('pinText').textContent = pin.senderNickname + '：' + pin.text;
  bar.dataset.id = pin.id;
  bar.dataset.ts = String(pin.createdAt || '');
  bar.classList.remove('hidden');
};

A.chat.canPinMessage = function (isGroup) {
  const me = A.state.me;
  if (!me) return false;
  if (me.role === 'admin') return true;
  if (!isGroup) return true;
  const conv = A.state.conversations.find((c) => c.id === A.state.activeId);
  return !!(conv && conv.owner === me.id);
};

A.chat.togglePin = async function (id, pinned) {
  try {
    const data = await A.api('POST', '/api/messages/' + encodeURIComponent(id) + '/pin', { pinned });
    const msg = (A.state.messages || []).find((m) => m.id === id);
    if (msg) msg.pinned = !!data.pinned;
    const conv = A.state.conversations.find((c) => c.id === A.state.activeId);
    if (conv) {
      conv.pinnedMessage = data.pinnedMessage || null;
      A.chat.renderPin(conv);
    }
    A.toast(data.pinned ? A.t("已置顶这条消息") : A.t("已取消置顶"), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.unpinCurrent = function () {
  const bar = document.getElementById('pinBar');
  const id = bar && bar.dataset.id;
  if (id) A.chat.togglePin(id, false);
};

A.chat.jumpToPin = function () {
  const bar = document.getElementById('pinBar');
  if (!bar || !bar.dataset.id) return;
  A.chat.openSearchHit(A.state.activeId, bar.dataset.id, Number(bar.dataset.ts) || 0);
};

A.chat.setComposerLocked = function (locked) {
  const box = document.querySelector('.composer-box');
  const input = document.getElementById('messageInput');
  const hint = document.querySelector('.composer-hint');
  const sendBtn = document.getElementById('sendBtn');
  if (!box || !input) return;
  box.classList.toggle('locked', Boolean(locked));
  input.disabled = Boolean(locked);
  if (sendBtn) sendBtn.disabled = Boolean(locked);
  input.placeholder = locked ? A.t("官方公告群仅用于公告，你暂时无法发言") : A.t("输入消息，Enter 发送");
  if (hint) hint.textContent = locked ? A.t("有问题或 BUG 反馈，请联系 Aurora") : A.t("Enter 发送 · Shift + Enter 换行");
};

A.chat.renderMessages = function () {
  const el = document.getElementById('messages');
  if (!el) return;
  // 重渲染会重置滚动位置：原本贴底则保持贴底，否则保持原位置
  const wasAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  const prevTop = el.scrollTop;
  let html = A.state.hasMore ? "<button class=\"load-more\" data-action=\"load-more\">" + A.t("加载更早的消息") + "</button>" : '';
  let lastKey = '';
  const isGroup = A.state.activeId && A.state.activeId.startsWith('g_');
  for (const m of A.state.messages) {
    const d = new Date(m.createdAt);
    const key = d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
    if (key !== lastKey) {
      html += `<div class="date-chip">${A.dateLabel(m.createdAt)}</div>`;
      lastKey = key;
    }
    html += A.chat.messageHtml(m, isGroup);
  }
  el.innerHTML = html;
  if (wasAtBottom || A.state.messages.length <= 1) el.scrollTop = el.scrollHeight;
  else el.scrollTop = prevTop;
};

A.chat.messageHtml = function (m, isGroup) {
  const me = A.state.me;
  const own = m.senderId === me.id;
  if (m.announcement) {
    return `<div class="msg-row msg-announcement">
      <div class="announcement-card">
        <div class="announcement-head"><svg><use href="#i-megaphone"/></svg>${m.deleted ? A.t("公告已撤回") : A.t("官方公告 · ") + A.esc(m.senderNickname)}
          ${me.role === 'admin' && !m.deleted ? `<button class="msg-action" data-action="delete-message" data-id="${m.id}">${A.t("撤回")}</button>` : ''}
        </div>
        <p>${m.deleted ? A.t("该公告已被管理员撤回") : A.esc(m.text)}</p>
        <div class="announcement-foot">${A.esc(A.dateLabel(m.createdAt))} ${A.fmtTime(m.createdAt)}</div>
      </div>
    </div>`;
  }
  if (m.recalled || m.deleted) return '';
  const reply = m.replyTo
    ? `<span class="reply"><b>${A.esc(m.replyTo.senderNickname)}</b>：${A.esc(m.replyTo.text)}</span>`
    : '';
  const canRecall = own && Date.now() - m.createdAt < 120000;
  const canEdit = own && !m.imageUrl && Date.now() - m.createdAt < 15 * 60 * 1000;
  const canAdminDelete = me.role === 'admin' && !m.deleted && !m.recalled;
  const actions = `<div class="msg-actions">
      ${canRecall ? `<button class="msg-action" data-action="recall" data-id="${m.id}">${A.t("撤回")}</button>` : ''}
      ${canEdit ? `<button class="msg-action" data-action="edit-message" data-id="${m.id}">${A.t("编辑")}</button>` : ''}
      <button class="msg-action" data-action="reply" data-id="${m.id}">${A.t("回复")}</button>
      <button class="msg-action" data-action="copy-message" data-id="${m.id}">${A.t("复制")}</button>
      <button class="msg-action" data-action="forward" data-id="${m.id}">${A.t("转发")}</button>
      ${A.chat.canPinMessage(isGroup) ? `<button class="msg-action" data-action="pin-message" data-id="${m.id}" data-pinned="${m.pinned ? '1' : '0'}">${m.pinned ? A.t("取消置顶") : A.t("置顶")}</button>` : ''}
      ${canAdminDelete ? `<button class="msg-action danger" data-action="delete-message" data-id="${m.id}">${A.t("删除")}</button>` : ''}
      ${!own && !m.announcement ? `<button class="msg-action danger" data-action="report-message" data-id="${m.id}">${A.t("举报")}</button>` : ''}
    </div>`;
  const bubbleBody = m.imageUrl
    ? `<img class="msg-image" src="${A.esc(m.imageUrl)}" alt="${A.esc(A.t("图片"))}" data-action="view-image" data-url="${A.esc(m.imageUrl)}">${m.text ? `<div class="msg-caption">${A.esc(m.text)}</div>` : ''}`
    : A.chat.richText(m);
  const forwarded = m.forwardedFrom ? `<div class="msg-forward-tag"><svg><use href="#i-send"/></svg>${A.t("转发自 {1}", A.esc(m.forwardedFrom))}</div>` : '';
  return `<div class="msg-row ${own ? 'own' : ''}" data-mid="${m.id}">
    ${A.avatarHtml({ avatar: m.senderAvatar, nickname: m.senderNickname, avatarUrl: m.senderAvatarUrl })}
    <div class="msg-body">
      ${!own && isGroup ? `<div class="msg-sender">${A.esc(m.senderNickname)}</div>` : ''}
      <div class="bubble ${m.imageUrl ? 'bubble-image' : ''}">${reply}${forwarded}${bubbleBody}</div>
      <div class="msg-meta"><span>${A.fmtTime(m.createdAt)}</span>${m.editedAt ? "<span class=\"msg-edited\">" + A.t("已编辑") + "</span>" : ''}${m.pinned ? "<span class=\"msg-pinned\"><svg><use href=\"#i-pin\"/></svg>" + A.t("置顶") + "</span>" : ''}${actions}</div>
    </div>
  </div>`;
};

// 富文本：高亮 @提及
A.chat.richText = function (m) {
  const html = A.esc(m.text || '');
  const ids = Array.isArray(m.mentionIds) ? m.mentionIds : [];
  if (!ids.length) return html;
  const members = (A.state.detailGroup && A.state.detailGroup.members) || [];
  let out = html;
  for (const id of ids) {
    const u = members.find((x) => x.id === id);
    if (!u) continue;
    for (const name of [u.nickname, u.username]) {
      if (!name) continue;
      const token = A.esc('@' + name);
      out = out.split(token).join(`<span class="mention" data-action="mention-user" data-id="${u.id}">@${A.esc(name)}</span>`);
    }
  }
  return out;
};

A.chat.copyMessage = function (id) {
  const message = (A.state.messages || []).find((m) => m.id === id);
  if (!message) return;
  const text = message.text || (message.imageUrl ? location.origin + message.imageUrl : '');
  if (!text) return;
  const done = () => A.toast(A.t("已复制"), 'ok');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => A.toast(text.slice(0, 120), ''));
  } else {
    A.toast(text.slice(0, 120), '');
  }
};

A.chat.viewImage = function (url) {
  if (!url) return;
  const modal = A.openModal(
    `<button class="modal-close image-viewer-close" data-action="close-modal" title="${A.esc(A.t("关闭"))}"><svg><use href="#i-x"/></svg></button>
     <div class="image-viewer-stage"><img class="image-viewer-img" src="${A.esc(url)}" alt="${A.esc(A.t("图片"))}" draggable="false"></div>
     <div class="image-viewer-tools">
       <button class="image-viewer-btn" data-zoom="-1" title="${A.esc(A.t("缩小"))}">−</button>
       <span class="image-viewer-scale">100%</span>
       <button class="image-viewer-btn" data-zoom="1" title="${A.esc(A.t("放大"))}">+</button>
       <button class="image-viewer-btn wide" data-zoom="0" title="${A.esc(A.t("还原"))}">1:1</button>
     </div>`,
    'modal-image'
  );
  const stage = modal.querySelector('.image-viewer-stage');
  const img = modal.querySelector('.image-viewer-img');
  const label = modal.querySelector('.image-viewer-scale');
  const MAX_SCALE = 6;
  let scale = 1;
  let tx = 0;
  let ty = 0;

  function render() {
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    label.textContent = Math.round(scale * 100) + '%';
    stage.classList.toggle('zoomed', scale > 1.001);
  }

  function clampPan() {
    const rect = stage.getBoundingClientRect();
    const maxX = (rect.width * (scale - 1)) / 2 + 30;
    const maxY = (rect.height * (scale - 1)) / 2 + 30;
    tx = Math.min(maxX, Math.max(-maxX, tx));
    ty = Math.min(maxY, Math.max(-maxY, ty));
  }

  // 以指定屏幕坐标为中心缩放，保证光标/双指位置下的内容不跑偏
  function zoomTo(next, cx, cy) {
    next = Math.min(MAX_SCALE, Math.max(1, next));
    if (next <= 1.001) {
      scale = 1;
      tx = 0;
      ty = 0;
      render();
      return;
    }
    const rect = stage.getBoundingClientRect();
    if (typeof cx === 'number' && typeof cy === 'number') {
      const ox = cx - (rect.left + rect.width / 2);
      const oy = cy - (rect.top + rect.height / 2);
      const ratio = next / scale;
      tx = tx + (ox - tx) * (1 - ratio);
      ty = ty + (oy - ty) * (1 - ratio);
    }
    scale = next;
    clampPan();
    render();
  }

  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomTo(scale * (e.deltaY < 0 ? 1.18 : 1 / 1.18), e.clientX, e.clientY);
    },
    { passive: false }
  );

  const pointers = new Map();
  let pinchDist = 0;
  let dragFrom = null;
  stage.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      pinchDist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      dragFrom = null;
    } else if (pointers.size === 1 && scale > 1.001) {
      dragFrom = { x: e.clientX, y: e.clientY };
      stage.classList.add('dragging');
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      if (pinchDist > 0 && dist > 0) zoomTo(scale * (dist / pinchDist), (p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
      pinchDist = dist;
      return;
    }
    if (dragFrom && scale > 1.001) {
      tx += e.clientX - dragFrom.x;
      ty += e.clientY - dragFrom.y;
      dragFrom = { x: e.clientX, y: e.clientY };
      clampPan();
      render();
    }
  });
  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (!pointers.size) {
      dragFrom = null;
      stage.classList.remove('dragging');
    }
  };
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  stage.addEventListener('dblclick', (e) => {
    if (scale > 1.001) zoomTo(1);
    else zoomTo(2.5, e.clientX, e.clientY);
  });

  modal.querySelectorAll('[data-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = Number(btn.dataset.zoom);
      if (v === 0) zoomTo(1);
      else zoomTo(scale * (v > 0 ? 1.4 : 1 / 1.4));
    });
  });

  const root = document.getElementById('modalRoot');
  const onKey = (e) => {
    if (!img.isConnected) return cleanup();
    if (e.key === 'Escape') {
      A.closeModal();
      cleanup();
    } else if (e.key === '+' || e.key === '=') {
      zoomTo(scale * 1.25);
    } else if (e.key === '-') {
      zoomTo(scale / 1.25);
    } else if (e.key === '0') {
      zoomTo(1);
    }
  };
  const observer = new MutationObserver(() => {
    if (!img.isConnected) cleanup();
  });
  function cleanup() {
    document.removeEventListener('keydown', onKey);
    observer.disconnect();
  }
  document.addEventListener('keydown', onKey);
  if (root) observer.observe(root, { childList: true });

  render();
};

A.chat.openForward = function (id) {
  const message = (A.state.messages || []).find((m) => m.id === id);
  if (!message) return;
  const options = (A.state.conversations || [])
    .filter((c) => c.id !== message.conversationId && !c.announcementOnly)
    .map(
      (c) => `<button class="fwd-target" data-action="forward-to" data-id="${A.esc(message.id)}" data-conv="${A.esc(c.id)}">
        ${c.type === 'group' ? A.groupAvatarHtml(c.title, c.avatar, undefined, c.avatarUrl) : A.avatarHtml({ avatar: c.avatar, nickname: c.title, avatarUrl: c.avatarUrl })}
        <div><b>${A.esc(c.title)}</b><small>${c.type === 'group' ? (c.memberCount || 0) + A.t(" 位成员") : A.t("私信")}</small></div>
      </button>`
    )
    .join('');
  if (!options) return A.toast(A.t("没有可转发的其他会话"), 'err');
  const preview = message.text || (message.imageUrl ? A.t("[图片消息]") : '');
  A.openModal(
    `<div class="modal-head"><h3>${A.t("转发到")}</h3><button class="modal-close" data-action="close-modal" title="${A.esc(A.t("关闭"))}"><svg><use href="#i-x"/></svg></button></div>
     <p class="fwd-preview">${A.esc(preview.slice(0, 120))}</p>
     <div class="fwd-list">${options}</div>`,
    'modal-forward'
  );
};

A.chat.doForward = async function (id, convId) {
  try {
    await A.api('POST', '/api/messages/' + encodeURIComponent(id) + '/forward', { conversationId: convId });
    A.closeModal();
    A.toast(A.t("已转发"), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.convSearchHtml = function (conv) {
  if (!conv) return '';
  return `<div class="detail-section conv-search">
    <h4>${A.t("搜索聊天记录")}</h4>
    <div class="search-box"><svg><use href="#i-search"/></svg><input id="convSearchInput" data-conv="${A.esc(conv.id)}" placeholder="${A.esc(A.t("搜索本会话消息"))}" autocomplete="off" maxlength="50"></div>
    <div class="conv-search-results" id="convSearchResults"></div>
  </div>`;
};

A.chat.searchSnippet = function (text, keyword) {
  const raw = String(text || '');
  const idx = raw.toLowerCase().indexOf(String(keyword).toLowerCase());
  if (idx < 0) return raw.slice(0, 80);
  const start = Math.max(0, idx - 30);
  const end = Math.min(raw.length, idx + keyword.length + 50);
  return (start > 0 ? '…' : '') + raw.slice(start, end) + (end < raw.length ? '…' : '');
};

A.chat.searchConversation = async function (convId, q) {
  const box = document.getElementById('convSearchResults');
  if (!box) return;
  const keyword = String(q || '').trim();
  if (!keyword) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = "<p class=\"muted search-hint\">" + A.t("正在搜索…") + "</p>";
  try {
    const data = await A.api('GET', '/api/conversations/' + encodeURIComponent(convId) + '/messages/search?q=' + A.encQ(keyword));
    if (!document.getElementById('convSearchResults')) return;
    const input = document.getElementById('convSearchInput');
    if (input && input.value.trim() !== keyword) return;
    const results = data.results || [];
    box.innerHTML = results.length
      ? results
          .map(
            (m) => `<button class="msg-search-hit" data-action="jump-message" data-conv="${A.esc(convId)}" data-id="${A.esc(m.id)}">
              <span class="msg-search-meta">${A.esc(m.senderNickname)} · ${A.fmtTime(m.createdAt)}</span>
              <span class="msg-search-text">${A.esc(A.chat.searchSnippet(m.text, keyword))}</span>
            </button>`
          )
          .join('')
      : "<p class=\"muted search-hint\">" + A.t("没有找到相关消息。") + "</p>";
  } catch (err) {
    box.innerHTML = `<p class="muted search-hint">${A.esc(A.t(err.message))}</p>`;
  }
};

A.chat.locateMessage = async function (messageId) {
  for (let i = 0; i < 6; i++) {
    const el = document.querySelector('#messages [data-mid="' + messageId + '"]');
    if (el) {
      if (A.chat.stopAutoScroll) A.chat.stopAutoScroll();
      el.scrollIntoView({ block: 'center' });
      el.classList.add('msg-flash');
      setTimeout(() => el.classList.remove('msg-flash'), 1600);
      return true;
    }
    if (!A.state.hasMore) break;
    await A.chat.loadMore();
  }
  A.toast(A.t("没有找到该消息，可能已被删除或撤回"), 'err');
  return false;
};

A.chat.jumpToMessage = async function (convId, messageId) {
  await A.chat.open(convId);
  if (A.state.activeId !== convId) return;
  await A.chat.locateMessage(messageId);
};

A.chat.sendImage = function () {
  if (!A.state.activeId) return A.toast(A.t("请先选择一个会话"), 'err');
  const convId = A.state.activeId;
  A.pickImage(async (url) => {
    const payload = { imageUrl: url };
    if (A.state.replyTo) payload.replyTo = A.state.replyTo.id;
    try {
      const data = await A.api('POST', `/api/conversations/${encodeURIComponent(convId)}/messages`, payload);
      A.state.replyTo = null;
      A.chat.updateReplyBar();
      A.chat.upsertConversation(data.conversation);
      A.chat.appendMessage(data.message, true);
      A.chat.markRead();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  });
};

A.chat.appendMessage = function (m, force) {
  const idx = A.state.messages.findIndex((x) => x.id === m.id);
  if (idx >= 0) A.state.messages[idx] = m;
  else A.state.messages.push(m);
  A.chat.renderMessages();
  if (force) A.chat.jumpToBottom();
  else A.chat.scrollToBottom();
};

// 打开会话时立即、下一帧、图片加载后再对齐底部，避免渲染/图片撑高导致停在顶部
A.chat.jumpToBottom = function () {
  const el = document.getElementById('messages');
  if (!el) return;
  // 程序化跳转一律即时完成；用户主动滚动（滚轮/触摸）或跳转到指定消息后停止自动贴底
  if (A.chat.stopAutoScroll) A.chat.stopAutoScroll();
  let pinned = true;
  let t1;
  let t2;
  let ro = null;
  const cleanup = () => {
    if (ro) ro.disconnect();
    el.removeEventListener('wheel', stop);
    el.removeEventListener('touchmove', stop);
    clearTimeout(t1);
    clearTimeout(t2);
    if (A.chat.stopAutoScroll === cleanup) A.chat.stopAutoScroll = null;
  };
  const stop = () => {
    pinned = false;
    cleanup();
  };
  const snap = () => {
    if (!pinned) return;
    el.scrollTop = el.scrollHeight;
  };
  el.addEventListener('wheel', stop, { passive: true });
  el.addEventListener('touchmove', stop, { passive: true });
  if (typeof ResizeObserver !== 'undefined' && el.lastElementChild) {
    ro = new ResizeObserver(snap);
    ro.observe(el.lastElementChild);
  }
  A.chat.stopAutoScroll = cleanup;
  snap();
  requestAnimationFrame(snap);
  requestAnimationFrame(() => requestAnimationFrame(snap));
  t1 = setTimeout(snap, 80);
  t2 = setTimeout(() => {
    snap();
    cleanup();
  }, 1200);
};

A.chat.scrollToBottom = function (force) {
  const el = document.getElementById('messages');
  if (!el) return;
  const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
  if (force || nearBottom) el.scrollTop = el.scrollHeight;
};

A.chat.markRead = function () {
  const conv = A.state.conversations.find((c) => c.id === A.state.activeId);
  if (!conv) return;
  if (conv.unread) {
    conv.unread = 0;
    A.updateBadges();
    A.chat.renderList();
  }
  A.api('POST', `/api/conversations/${encodeURIComponent(conv.id)}/read`).catch(() => {});
};

// 回到页面且当前停在某个会话时，把期间收到的新消息标记为已读
A.chat.syncReadOnFocus = function () {
  if (document.hidden || !A.state.me) return;
  // 回到页面时若实时连接未恢复，立即补拉一次，不等 5 秒轮询
  if (!A.state.sseConnected) A.chat.resync();
  if (A.state.activeId && A.state.view !== 'admin') A.chat.markRead();
};
document.addEventListener('visibilitychange', A.chat.syncReadOnFocus);
window.addEventListener('focus', A.chat.syncReadOnFocus);

// 实时连接状态：断开时顶部提示并每 5 秒补拉一次，恢复后停止轮询并清掉提示
A.chat.setConnState = function (connected) {
  if (A.state.sseConnected === connected) return;
  A.state.sseConnected = connected;
  if (A.state.resyncTimer) {
    clearInterval(A.state.resyncTimer);
    A.state.resyncTimer = null;
  }
  if (!connected && A.state.token) {
    A.state.resyncTimer = setInterval(() => A.chat.resync(), 5000);
  }
  const banner = document.getElementById('connBanner');
  if (banner) banner.classList.toggle('hidden', connected);
};

// 断线/重连后补拉：会话列表、好友申请，以及当前会话最新消息（按 id 合并去重）
A.chat.resync = async function () {
  if (!A.state.me || !A.state.token || A.state.resyncing) return;
  const convId = A.state.activeId && A.state.view !== 'admin' ? A.state.activeId : null;
  A.state.resyncing = true;
  try {
    const data = await A.api('GET', '/api/bootstrap');
    if (!A.state.me || !A.state.token) return;
    A.state.conversations = data.conversations || [];
    A.state.friends = data.friends || [];
    A.state.requests = data.requests || [];
    A.updateBadges();
    A.chat.renderList();
    if (A.state.view === 'contacts') {
      A.chat.renderTabs();
      A.chat.renderDetail();
    }
    const conv = A.state.conversations.find((c) => c.id === A.state.activeId);
    if (conv && A.state.view !== 'admin') A.chat.renderHeader(conv);
    else if (A.state.activeId && !conv && A.state.view !== 'admin') A.chat.closeChat();
    // 服务端已恢复但实时连接还没回来：立即重连，不等退避计时
    if (!A.state.sseConnected && !A.state.sseConnecting) {
      clearTimeout(A.state.sseRetry);
      A.connectSSE();
    }
    // 会话正在首次加载时不合并，加载接口本身会拿到最新消息；peek 不触发服务端已读
    if (!convId || A.state.activeId !== convId || A.state.loadingMessages) return;
    const fresh = await A.api('GET', `/api/conversations/${encodeURIComponent(convId)}/messages?limit=50&peek=1`);
    if (!A.state.me || A.state.activeId !== convId) return;
    if (A.chat.mergeMessages(fresh.messages || [])) {
      if (!document.hidden) A.chat.markRead();
    }
  } catch (err) {
    /* 断线期间补拉失败属正常，等下一轮重试 */
  } finally {
    A.state.resyncing = false;
  }
};

// 把服务端最新 50 条窗口合并进本地列表：已有的以服务端为准、缺失的追加、窗口内已删除/撤回的移除
A.chat.mergeMessages = function (incoming) {
  if (!incoming.length) return false;
  // 本地还没有任何消息（打开时是空会话）时直接采用服务端列表
  if (!A.state.messages.length) {
    A.state.messages = incoming.slice();
    A.chat.renderMessages();
    A.chat.jumpToBottom();
    return true;
  }
  const list = A.state.messages;
  const el = document.getElementById('messages');
  const nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 160;
  const windowStart = incoming[0].createdAt;
  const byId = new Map(incoming.map((m) => [m.id, m]));
  let changed = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (byId.has(m.id)) {
      if (JSON.stringify(byId.get(m.id)) !== JSON.stringify(m)) {
        list[i] = byId.get(m.id);
        changed = true;
      }
      byId.delete(m.id);
    } else if (m.createdAt >= windowStart) {
      list.splice(i, 1);
      changed = true;
    }
  }
  if (byId.size) {
    list.push(...byId.values());
    changed = true;
  }
  if (!changed) return false;
  list.sort((a, b) => a.createdAt - b.createdAt);
  A.chat.renderMessages();
  // 合并前贴底则继续贴底，否则保持位置，交给“回到底部”按钮
  if (nearBottom) A.chat.scrollToBottom(true);
  return true;
};

A.chat.loadMore = async function () {
  const convId = A.state.activeId;
  if (!A.state.hasMore || A.state.loadingMore || A.state.loadingMessages || !A.state.messages.length) return;
  const first = A.state.messages[0];
  if (first.conversationId && first.conversationId !== convId) return;
  A.state.loadingMore = true;
  const el = document.getElementById('messages');
  const prevHeight = el.scrollHeight;
  const btn = el.querySelector('.load-more');
  if (btn) btn.textContent = A.t("加载中…");
  try {
    const data = await A.api('GET', `/api/conversations/${encodeURIComponent(convId)}/messages?before=${first.createdAt}&limit=50`);
    if (A.state.activeId !== convId || !A.state.messages.some((m) => m.id === first.id)) return;
    A.state.messages = [...data.messages, ...A.state.messages];
    A.state.hasMore = data.hasMore;
    A.chat.renderMessages();
    el.scrollTop = el.scrollHeight - prevHeight;
  } catch (err) {
    A.toast(err.message, 'err');
  } finally {
    A.state.loadingMore = false;
  }
};

A.chat.sendMessage = async function () {
  const input = document.getElementById('messageInput');
  const text = input.value.trim();
  if (!text || !A.state.activeId) return;
  const sendBtn = document.getElementById('sendBtn');
  sendBtn.disabled = true;
  input.value = '';
  A.chat.autosize(input);
  A.chat.saveDraft();
  const payload = { text };
  if (A.state.replyTo) payload.replyTo = A.state.replyTo.id;
  try {
    const data = await A.api('POST', `/api/conversations/${encodeURIComponent(A.state.activeId)}/messages`, payload);
    A.state.replyTo = null;
    A.chat.updateReplyBar();
    A.chat.upsertConversation(data.conversation);
    A.chat.appendMessage(data.message, true);
    A.chat.markRead();
    A.chat.renderList();
  } catch (err) {
    input.value = text;
    A.chat.autosize(input);
    A.toast(err.message, 'err');
  } finally {
    sendBtn.disabled = input.disabled;
    if (!input.disabled) input.focus();
  }
};

A.chat.autosize = function (el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 140) + 'px';
};

A.chat.updateReplyBar = function () {
  const bar = document.getElementById('replyBar');
  if (!bar) return;
  if (A.state.replyTo) {
    bar.classList.remove('hidden');
    bar.innerHTML = `<span><b>${A.t("回复 {1}", A.esc(A.state.replyTo.senderNickname))}</b> ${A.esc(A.state.replyTo.text)}</span>
      <button class="reply-cancel" data-action="reply-cancel"><svg><use href="#i-x"/></svg></button>`;
  } else {
    bar.classList.add('hidden');
    bar.innerHTML = '';
  }
};

A.chat.setReply = function (messageId) {
  const m = A.state.messages.find((x) => x.id === messageId);
  if (!m || m.recalled || m.deleted) return;
  A.state.replyTo = { id: m.id, text: m.text.slice(0, 80), senderNickname: m.senderNickname };
  A.chat.updateReplyBar();
  document.getElementById('messageInput').focus();
};

A.chat.recall = function (messageId) {
  A.api('DELETE', '/api/messages/' + encodeURIComponent(messageId))
    .then(() => {
      const m = A.state.messages.find((x) => x.id === messageId);
      if (m) m.recalled = true;
      A.chat.renderMessages();
      A.toast(A.t("消息已撤回"), 'ok');
    })
    .catch((err) => A.toast(err.message, 'err'));
};

A.chat.deleteMessage = function (messageId) {
  A.confirm({
    title: A.t("删除消息"),
    text: A.t("删除后所有成员将不再看到这条消息，此操作不可恢复。"),
    okText: A.t("删除"),
    danger: true,
    onOk: async () => {
      try {
        await A.api('DELETE', '/api/admin/messages/' + encodeURIComponent(messageId));
        const m = A.state.messages.find((x) => x.id === messageId);
        if (m) m.deleted = true;
        A.chat.renderMessages();
        A.toast(A.t("消息已删除"), 'ok');
      } catch (err) {
        A.toast(err.message, 'err');
      }
    },
  });
};

A.chat.removeGroupMember = function (groupId, userId) {
  const member = (A.state.detailGroup && A.state.detailGroup.members || []).find((u) => u.id === userId);
  A.confirm({
    title: A.t("移出成员"),
    text: `${A.t("确定将 {1} 移出群聊吗？", member ? member.nickname : A.t("该成员"))}`,
    okText: A.t("移出"),
    onOk: async () => {
      try {
        await A.api('DELETE', '/api/groups/' + encodeURIComponent(groupId) + '/members/' + encodeURIComponent(userId));
        A.state.detailGroup = null;
        await A.chat.loadGroup(groupId, true);
        A.chat.renderDetail();
        A.chat.renderList();
        A.toast(A.t("已移出群聊"), 'ok');
      } catch (err) {
        A.toast(err.message, 'err');
      }
    },
  });
};

A.chat.transferOwnership = function (groupId) {
  const select = document.getElementById('transferSelect');
  if (!select || !select.value) return;
  const member = (A.state.detailGroup && A.state.detailGroup.members || []).find((u) => u.id === select.value);
  A.confirm({
    title: A.t("转让群主"),
    text: `${A.t("确定将群主转让给 {1} 吗？转让后你将不再是群主。", member ? member.nickname : A.t("该成员"))}`,
    okText: A.t("转让"),
    onOk: async () => {
      try {
        await A.api('PATCH', '/api/groups/' + encodeURIComponent(groupId), { ownerId: select.value });
        A.state.detailGroup = null;
        await A.chat.loadGroup(groupId, true);
        A.chat.renderDetail();
        A.toast(A.t("群主已转让"), 'ok');
      } catch (err) {
        A.toast(err.message, 'err');
      }
    },
  });
};

A.chat.openGroupAnnouncement = function (groupId) {
  A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("发布群公告")}</h3><p>${A.t("公告会出现在群聊中，并以醒目的样式展示。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <textarea class="input" id="groupAnnouncementText" rows="5" maxlength="500" placeholder="${A.esc(A.t("输入公告内容…"))}"></textarea>
    <div class="modal-actions">
      <button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button>
      <button class="btn-primary" data-action="publish-group-announcement" data-id="${groupId}">${A.t("发布公告")}</button>
    </div>`);
  setTimeout(() => {
    const el = document.getElementById('groupAnnouncementText');
    if (el) el.focus();
  }, 50);
};

A.chat.publishGroupAnnouncement = function (groupId) {
  const el = document.getElementById('groupAnnouncementText');
  const text = el ? el.value.trim() : '';
  if (!text) return A.toast(A.t("公告内容不能为空"), 'err');
  A.api('POST', '/api/groups/' + encodeURIComponent(groupId) + '/announcement', { text })
    .then(() => {
      A.closeModal();
      A.toast(A.t("群公告已发布"), 'ok');
      if (A.state.activeId === 'g_' + groupId) A.chat.markRead();
    })
    .catch((err) => A.toast(err.message, 'err'));
};

A.chat.renderTyping = function () {
  const bar = document.getElementById('typingBar');
  if (!bar) return;
  const t = A.state.typing[A.state.activeId];
  if (t && t.until > Date.now()) {
    bar.innerHTML = `<span class="typing-dots"><i></i><i></i><i></i></span> ${A.t("{1} 正在输入…", A.esc(t.name))}`;
  } else {
    bar.innerHTML = '';
  }
};

A.chat.renderDetail = function () {
  const pane = document.getElementById('detailPane');
  if (A.state.view === 'admin') {
    pane.innerHTML = '';
    return;
  }
  // 平板/手机上详情是覆盖式抽屉，需要一个常驻的关闭按钮
  const closeButton = `<button class="detail-close" data-action="detail-close" title="${A.t('关闭')}"><svg><use href="#i-x"/></svg></button>`;
  const setPane = (html) => { pane.innerHTML = closeButton + html; };
  if (A.state.view === 'contacts' && A.state.selectedFriendId) {
    const friend = A.state.friends.find((f) => f.user.id === A.state.selectedFriendId);
    if (friend) {
      const c = A.state.conversations.find((x) => x.id === friend.conversationId);
      setPane(A.chat.profileHtml(friend.user, c));
      return;
    }
  }
  const conv = A.state.conversations.find((c) => c.id === A.state.activeId);
  if (conv) {
    if (conv.type === 'group') {
      A.chat.loadGroup(conv.groupId).then((g) => {
        if (A.state.activeId === conv.id) setPane(A.chat.groupDetailHtml(g, conv));
      }).catch(() => {});
      setPane(A.chat.groupDetailHtml(A.state.detailGroup && A.state.detailGroup.id === conv.groupId ? A.state.detailGroup : null, conv));
    } else {
      const friend = A.state.friends.find((f) => f.user.id === conv.peerId);
      const user = friend ? friend.user : {
        id: conv.peerId, nickname: conv.title, username: '', bio: conv.description,
        avatar: conv.avatar, avatarUrl: conv.avatarUrl, online: conv.onlineCount > 0, role: 'user', lastSeen: null,
      };
      setPane(A.chat.profileHtml(user, conv));
    }
    return;
  }
  pane.innerHTML = '';
};

A.chat.profileHtml = function (user, conv) {
  const online = !!user.online;
  const friend = A.state.friends.find((f) => f.user.id === user.id);
  const remark = (friend && friend.remark) || '';
  return `<div class="detail-inner">
    <div class="profile-card">
      ${A.avatarHtml(user, 'profile-avatar')}
      <h3>${A.esc(remark || user.nickname)}</h3>
      <div class="username">${remark ? A.esc(user.nickname) + ' · ' : ''}@${A.esc(user.username || 'aurora')}</div>
      <div class="status-pill ${online ? '' : 'off'}"><i></i>${online ? A.t("在线") : A.esc(A.lastSeenText(user.lastSeen))}</div>
      ${user.role === 'admin' ? "<div class=\"role-badge\"><svg><use href=\"#i-shield\"/></svg>" + A.t("Aurora 管理员") + "</div>" : ''}
      <p class="bio">${A.esc(user.bio || A.t("这个人很安静，还没有写简介。"))}</p>
    </div>
    ${A.chat.convSearchHtml(conv)}
    <div class="detail-actions">
      <button class="detail-btn primary" data-action="open-conv" data-id="${conv ? conv.id : ''}">
        <svg><use href="#i-chat"/></svg>${A.t("发消息")}
      </button>
      ${friend ? `<button class="detail-btn" data-action="friend-remark" data-id="${user.id}">
        <svg><use href="#i-edit"/></svg>${remark ? A.t("修改备注") : A.t("设置备注")}
      </button>` : ''}
      ${conv ? `<button class="detail-btn ${conv.pinned ? 'active' : ''}" data-action="toggle-pref" data-key="pinned" data-id="${conv.id}">
        <svg><use href="#i-pin"/></svg>${conv.pinned ? A.t("取消置顶") : A.t("置顶会话")}
      </button>
      <button class="detail-btn ${conv.muted ? 'active' : ''}" data-action="toggle-pref" data-key="muted" data-id="${conv.id}">
        <svg><use href="#i-bell"/></svg>${conv.muted ? A.t("关闭免打扰") : A.t("消息免打扰")}
      </button>` : ''}
      ${friend ? `<button class="detail-btn danger" data-action="delete-friend" data-id="${user.id}">
        <svg><use href="#i-x"/></svg>${A.t("删除好友")}
      </button>` : ''}
      ${user.role !== 'admin' ? `<button class="detail-btn danger" data-action="block-user" data-id="${user.id}">
        <svg><use href="#i-ban"/></svg>${A.t("拉黑")}
      </button>` : ''}
    </div>
    <p class="detail-note">${friend ? A.t("删除后将同时移除与对方的会话；拉黑后对方无法再向你发送好友申请或私聊。") : A.t("拉黑后对方无法再向你发送好友申请或私聊。")}</p>
  </div>`;
};

A.chat.groupDetailHtml = function (g, conv) {
  if (!g) return `<div class="detail-inner"><div class="profile-card">${A.groupAvatarHtml(conv.title, conv.avatar, 'profile-avatar', conv.avatarUrl)}<h3>${A.esc(conv.title)}</h3><div class="username">${A.t("{1} 位成员", conv.memberCount)}</div></div></div>`;
  const me = A.state.me;
  const isAdmin = me.role === 'admin';
  const isOwner = g.ownerId === me.id || isAdmin;
  const isMember = g.members.some((u) => u.id === me.id);
  const canManage = isOwner && (isMember || isAdmin);
  const maxGroupSize = (A.state.settings && A.state.settings.maxGroupSize) || 200;
  const adminIds = Array.isArray(g.adminIds) ? g.adminIds : [];
  const isGroupMgr = adminIds.includes(me.id) || isAdmin;
  const canModerate = canManage || isGroupMgr;
  const mutes = g.mutes || {};
  const members = g.members
    .map((u) => {
      const isGroupAdmin = adminIds.includes(u.id);
      const mutedUntil = Number(mutes[u.id]) || 0;
      const muted = mutedUntil > Date.now();
      const tools =
        canModerate && u.id !== g.ownerId && u.id !== me.id
          ? `<div class="member-tools">
              ${canManage && u.role !== 'admin' && !g.system ? `<button class="member-tool" data-action="member-role" data-group="${g.id}" data-user="${u.id}" data-role="${isGroupAdmin ? 'member' : 'admin'}">${isGroupAdmin ? A.t("取消管理") : A.t("设为管理")}</button>` : ''}
              ${muted
                ? `<button class="member-tool" data-action="member-unmute" data-group="${g.id}" data-user="${u.id}" title="${A.esc(A.t("解除禁言"))}">${A.t("解除禁言")}</button>`
                : `<button class="member-tool" data-action="member-mute" data-group="${g.id}" data-user="${u.id}">${A.t("禁言")}</button>`}
            </div>`
          : '';
      return `<div class="member-row ${muted ? 'is-muted' : ''}" data-name="${A.esc((u.nickname + ' ' + (u.username || '')).toLowerCase())}">
      ${A.avatarHtml(u)}
      <b>${A.esc(u.nickname)}</b>
      ${u.id === g.ownerId ? "<span class=\"owner-tag\"><svg><use href=\"#i-crown\"/></svg>" + A.t("群主") + "</span>" : ''}
      ${isGroupAdmin ? "<span class=\"tag admin\">" + A.t("群管理员") + "</span>" : ''}
      ${u.role === 'admin' ? "<span class=\"tag\">" + A.t("站点管理员") + "</span>" : ''}
      ${muted ? `<span class="mute-tag" title="${A.esc(A.t("{1} 解除", A.fmtDateTime(mutedUntil)))}">${A.t("禁言中")}</span>` : ''}
      ${canManage && u.id !== g.ownerId ? `<button class="member-remove" data-action="remove-member" data-group="${g.id}" data-user="${u.id}" title="${A.esc(A.t("移出群聊"))}"><svg><use href="#i-x"/></svg></button>` : ''}
      ${tools}
    </div>`;
    })
    .join('');
  const transferOptions = g.members
    .filter((u) => u.id !== g.ownerId)
    .map((u) => `<option value="${u.id}">${A.esc(u.nickname)}</option>`)
    .join('');
  return `<div class="detail-inner">
    <div class="profile-card">
      ${canManage
        ? `<button class="profile-avatar-btn" data-action="rename-group" data-id="${g.id}" title="${A.esc(A.t("更换群头像"))}">
            ${A.groupAvatarHtml(g.name, g.avatar, 'profile-avatar', g.avatarUrl)}
            <span class="avatar-edit-badge"><svg><use href="#i-image"/></svg>${A.t("更换头像")}</span>
          </button>`
        : A.groupAvatarHtml(g.name, g.avatar, 'profile-avatar', g.avatarUrl)}
      <h3>${A.esc(g.name)}</h3>
      <div class="username">${A.t("{1} 位成员 · 创建于 {2}", g.members.length, A.esc(A.fmtDay(g.createdAt)))}</div>
      <p class="bio">${A.esc(g.description || A.t("这个群组还没有简介。"))}</p>
    </div>
    <div class="detail-section">
      <h4>${A.t("成员")} <span>${g.members.length}</span></h4>
      ${g.members.length > 6 ? `<div class="search-box member-search"><svg><use href="#i-search"/></svg><input id="memberSearchInput" placeholder="${A.esc(A.t("搜索群成员"))}" autocomplete="off"></div>` : ''}
      <div class="member-grid">${members}</div>
    </div>
    ${A.chat.convSearchHtml(conv)}
    ${canManage && transferOptions ? `<div class="detail-section">
      <h4>${A.t("转让群主")}</h4>
      <div class="inline-form">
        <select id="transferSelect">${transferOptions}</select>
        <button class="btn btn-ghost" data-action="transfer-owner" data-id="${g.id}">${A.t("转让")}</button>
      </div>
    </div>` : ''}
    <div class="detail-actions">
      <button class="detail-btn primary" data-action="invite-member" data-id="${g.id}">
        <svg><use href="#i-user-plus"/></svg>${A.t("邀请好友")}
      </button>
      ${canManage ? `<button class="detail-btn" data-action="group-announcement" data-id="${g.id}">
        <svg><use href="#i-megaphone"/></svg>${A.t("发布群公告")}
      </button>` : ''}
      ${canManage ? `<button class="detail-btn" data-action="rename-group" data-id="${g.id}">
        <svg><use href="#i-edit"/></svg>${A.t("修改群信息")}
      </button>` : ''}
      <button class="detail-btn ${conv.pinned ? 'active' : ''}" data-action="toggle-pref" data-key="pinned" data-id="${conv.id}">
        <svg><use href="#i-pin"/></svg>${conv.pinned ? A.t("取消置顶") : A.t("置顶会话")}
      </button>
      <button class="detail-btn ${conv.muted ? 'active' : ''}" data-action="toggle-pref" data-key="muted" data-id="${conv.id}">
        <svg><use href="#i-bell"/></svg>${conv.muted ? A.t("关闭免打扰") : A.t("消息免打扰")}
      </button>
      ${isMember ? `<button class="detail-btn" data-action="leave-group" data-id="${g.id}">
        <svg><use href="#i-logout"/></svg>${A.t("退出群聊")}
      </button>` : ''}
      ${canManage ? `<button class="detail-btn danger" data-action="dissolve-group" data-id="${g.id}">
        <svg><use href="#i-trash"/></svg>${A.t("解散群聊")}
      </button>` : ''}
    </div>
    <p class="detail-note">${A.t("邀请仅限好友，群成员上限 {1} 人。", maxGroupSize)}</p>
  </div>`;
};

A.chat.loadGroup = async function (groupId, force) {
  if (!force && A.state.detailGroup && A.state.detailGroup.id === groupId) return A.state.detailGroup;
  const data = await A.api('GET', '/api/groups/' + encodeURIComponent(groupId));
  A.state.detailGroup = data.group;
  return data.group;
};

A.chat.onEvent = function (type, data) {
  const me = A.state.me;
  if (!me) return;
  switch (type) {
    case 'message': {
      A.chat.upsertConversation(data.conversation);
      const fromMe = data.message.senderId === me.id;
      const conv = A.state.conversations.find((c) => c.id === data.conversationId);
      const pageVisible = !document.hidden && document.hasFocus();
      const active = A.state.activeId === data.conversationId && A.state.view !== 'admin';
      if (active) A.chat.appendMessage(data.message);
      if (active && pageVisible) {
        A.chat.markRead();
        A.chat.renderHeader(conv);
      } else if (!fromMe) {
        const text = data.message.deleted || data.message.recalled ? A.t("撤回了一条消息") : data.message.imageUrl ? A.t("[图片]") : data.message.text;
        const mentioned = Array.isArray(data.message.mentionIds) && data.message.mentionIds.indexOf(me.id) >= 0;
        A.toast((mentioned ? A.t("@你 · ") : '') + data.message.senderNickname + '：' + String(text).slice(0, 36), mentioned ? 'mention' : '');
        // 免打扰的会话不响铃、不弹桌面通知
        if (!(conv && conv.muted)) {
          A.notify.beep();
          if (!pageVisible) A.notify.desktop(conv ? conv.title : data.message.senderNickname, String(text).slice(0, 120), data.conversationId);
        }
      }
      if (data.message.announcement && !active) A.toast(A.t("收到一条新的官方公告"), 'ok');
      A.chat.renderList();
      A.updateBadges();
      break;
    }
    case 'message_updated': {
      const idx = A.state.messages.findIndex((m) => m.id === data.message.id);
      if (data.message.deleted || data.message.recalled) {
        if (idx >= 0) A.state.messages.splice(idx, 1);
      } else if (idx >= 0) {
        A.state.messages[idx] = data.message;
      }
      A.chat.upsertConversation(data.conversation);
      if (A.state.activeId === data.conversationId) A.chat.renderMessages();
      A.chat.renderList();
      break;
    }
    case 'typing': {
      if (data.conversationId !== A.state.activeId || data.user.id === me.id) return;
      A.state.typing[data.conversationId] = { name: data.user.nickname, until: Date.now() + 3000 };
      A.chat.renderTyping();
      clearTimeout(A.state.typingTimer);
      A.state.typingTimer = setTimeout(A.chat.renderTyping, 3200);
      break;
    }
    case 'presence': {
      const applyPresence = (user) => {
        user.online = data.online;
        user.lastSeen = data.lastSeen;
        if (data.nickname) user.nickname = data.nickname;
        if (data.avatar !== undefined) user.avatar = data.avatar;
        if (data.avatarUrl !== undefined) user.avatarUrl = data.avatarUrl;
      };
      const friend = A.state.friends.find((f) => f.user.id === data.userId);
      if (friend) applyPresence(friend.user);
      /* 群详情面板走的是缓存快照（loadGroup 同 id 不重新拉取），必须同步成员在线状态，头像绿点才会实时刷新 */
      const detailMember = A.state.detailGroup && Array.isArray(A.state.detailGroup.members)
        ? A.state.detailGroup.members.find((u) => u.id === data.userId)
        : null;
      if (detailMember) applyPresence(detailMember);
      for (const c of A.state.conversations) {
        if (c.peerId === data.userId) {
          c.onlineCount = data.online ? 1 : 0;
          if (data.nickname) c.title = data.nickname;
          if (data.avatar !== undefined) c.avatar = data.avatar;
          if (data.avatarUrl !== undefined) c.avatarUrl = data.avatarUrl;
          if (A.state.activeId === c.id) A.chat.renderHeader(c);
        }
        if (c.type === 'group' && c.id === A.state.activeId && A.state.detailGroup && A.state.detailGroup.id === c.groupId) {
          /* 服务端上下线只推 presence 事件，群头部的在线人数需要按成员在线状态重算 */
          c.onlineCount = A.state.detailGroup.members.filter((u) => u.online).length;
          A.chat.renderHeader(c);
        }
      }
      A.chat.renderList();
      A.chat.renderDetail();
      break;
    }
    case 'friend_request': {
      if (!A.state.requests.some((r) => r.id === data.request.id)) A.state.requests.unshift(data.request);
      A.toast(data.request.from.nickname + A.t(" 向你发送了好友申请"), 'ok');
      A.updateBadges();
      A.chat.renderTabs();
      A.chat.renderList();
      break;
    }
    case 'friend_accepted': {
      if (data.friend && !A.state.friends.some((f) => f.user.id === data.friend.id)) {
        A.state.friends.push({ user: data.friend, conversationId: data.conversation ? data.conversation.id : '' });
      }
      if (data.conversation) A.chat.upsertConversation(data.conversation);
      A.toast((data.friend ? data.friend.nickname : A.t("对方")) + A.t(" 接受了你的好友申请"), 'ok');
      A.chat.renderAll();
      A.updateBadges();
      break;
    }
    case 'friend_removed': {
      A.state.friends = A.state.friends.filter((f) => f.user.id !== data.userId);
      const conv = A.state.conversations.find((c) => c.peerId === data.userId);
      if (conv) A.chat.removeConversation(conv.id);
      A.chat.renderAll();
      A.updateBadges();
      break;
    }
    case 'conversation': {
      A.chat.upsertConversation(data.conversation);
      A.chat.renderList();
      if (A.state.activeId === data.conversation.id) A.chat.renderHeader(data.conversation);
      A.chat.renderDetail();
      break;
    }
    case 'group_updated': {
      if (A.state.detailGroup && A.state.detailGroup.id === data.group.id) {
        A.state.detailGroup = data.group;
        A.chat.renderDetail();
      }
      const conv = A.state.conversations.find((c) => c.groupId === data.group.id);
      if (conv) {
        conv.title = data.group.name;
        conv.avatar = data.group.avatar;
        conv.avatarUrl = data.group.avatarUrl || '';
        if (A.state.activeId === conv.id) A.chat.renderHeader(conv);
        A.chat.renderList();
      }
      break;
    }
    case 'group_removed': {
      const conv = A.state.conversations.find((c) => c.groupId === data.groupId);
      if (conv) A.chat.removeConversation(conv.id);
      A.chat.renderAll();
      A.toast(A.t("群聊已解散或你已被移出群聊"), '');
      break;
    }
    case 'mention': {
      A.toast((data.senderNickname || A.t("有人")) + A.t(" 在群聊中 @ 了你"), 'mention');
      if (data.conversationId && data.conversationId !== A.state.activeId) A.updateBadges();
      break;
    }
    case 'group_muted': {
      A.toast(A.t("你已被禁言，") + A.fmtDateTime(data.until) + A.t(" 自动解除"), 'err');
      A.chat.loadGroup(data.groupId, true);
      break;
    }
    case 'settings_updated': {
      A.state.settings = data.settings || A.state.settings;
      A.applyPublicSettings(A.state.settings);
      A.renderSiteBanner();
      if (A.state.settings && A.state.settings.maintenance && (!me || me.role !== 'admin')) A.showMaintenance();
      break;
    }
    case 'banned': {
      A.forceLogout();
      A.showAuth('login');
      A.toast(data.reason || A.t("账号已被封禁"), 'err');
      break;
    }
  }
};

A.chat.openFriendProfile = function (userId) {
  A.state.selectedFriendId = userId;
  if (A.state.view !== 'contacts') {
    A.setView('contacts');
  } else {
    A.chat.renderList();
    A.chat.renderDetail();
  }
  // 手机/平板上资料面板是抽屉，需要显式打开
  if (window.matchMedia('(max-width: 1200px)').matches) {
    document.getElementById('app').classList.add('detail-open');
  }
  A.nav.sync();
};

A.chat.openUserSearch = function () {
  A.closeModal();
  const modal = A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("添加好友")}</h3><p>${A.t("输入用户名或昵称，找到你想认识的人。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <div class="search-box" style="margin:0 0 14px">
      <svg><use href="#i-search"/></svg><input id="userSearchInput" placeholder="${A.esc(A.t("搜索用户"))}" autocomplete="off">
    </div>
    <div id="userSearchResults"><div class="list-empty">${A.t("输入关键词开始搜索")}</div></div>`);
  const input = modal.querySelector('#userSearchInput');
  input.focus();
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => A.chat.searchUsers(input.value), 240);
  });
};

A.chat.searchUsers = async function (query) {
  const box = document.getElementById('userSearchResults');
  if (!box) return;
  const q = query.trim();
  if (!q) {
    box.innerHTML = "<div class=\"list-empty\">" + A.t("输入关键词开始搜索") + "</div>";
    return;
  }
  try {
    const data = await A.api('GET', '/api/users/search?q=' + A.encQ(q));
    if (!box.isConnected) return;
    if (!data.users.length) {
      box.innerHTML = "<div class=\"list-empty\">" + A.t("没有找到匹配的用户") + "</div>";
      return;
    }
    box.innerHTML = data.users
      .map((u) => {
        let action = '';
        if (u.relation === 'none') action = `<button class="mini-btn primary" data-action="send-request" data-id="${u.id}">${A.t("添加")}</button>`;
        else if (u.relation === 'pending_out') action = "<button class=\"mini-btn\" disabled>" + A.t("已发送") + "</button>";
        else if (u.relation === 'pending_in') action = `<button class="mini-btn primary" data-action="accept-request" data-id="${(A.state.requests.find((r) => r.from.id === u.id) || {}).id || ''}">${A.t("同意")}</button>`;
        else if (u.relation === 'friends') action = `<button class="mini-btn" data-action="open-conv" data-id="${A.state.friends.find((f) => f.user.id === u.id) ? A.state.friends.find((f) => f.user.id === u.id).conversationId : ''}">${A.t("发消息")}</button>`;
        return `<div class="user-result">
          ${A.avatarHtml(u)}
          <div class="info"><b>${A.esc(u.nickname)}</b><span>@${A.esc(u.username)}</span></div>
          ${action}
        </div>`;
      })
      .join('');
  } catch (err) {
    box.innerHTML = `<div class="list-empty">${A.esc(A.t(err.message))}</div>`;
  }
};

// 全局聊天记录搜索：跨会话检索，点击结果跳转到对应消息
A.chat.openGlobalSearch = function () {
  A.closeModal();
  const modal = A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("搜索聊天记录")}</h3><p>${A.t("在全部对话中查找消息。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <div class="search-box" style="margin:0 0 14px">
      <svg><use href="#i-search"/></svg><input id="globalMsgSearch" placeholder="${A.esc(A.t("搜索消息内容"))}" autocomplete="off">
    </div>
    <div id="globalMsgResults"><div class="list-empty">${A.t("输入关键词开始搜索")}</div></div>`);
  const input = modal.querySelector('#globalMsgSearch');
  input.focus();
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => A.chat.searchGlobalMessages(input.value), 280);
  });
};

A.chat.searchGlobalMessages = async function (query) {
  const box = document.getElementById('globalMsgResults');
  if (!box) return;
  const q = String(query || '').trim();
  if (!q) {
    box.innerHTML = "<div class=\"list-empty\">" + A.t("输入关键词开始搜索") + "</div>";
    return;
  }
  try {
    const data = await A.api('GET', '/api/messages/search?q=' + A.encQ(q));
    if (!box.isConnected) return;
    if (!data.results.length) {
      box.innerHTML = "<div class=\"list-empty\">" + A.t("没有找到相关聊天记录") + "</div>";
      return;
    }
    box.innerHTML = data.results
      .map((r) => {
        const conv = r.conversation || {};
        const avatar = conv.type === 'group'
          ? A.groupAvatarHtml(conv.title, conv.avatar, undefined, conv.avatarUrl)
          : A.avatarHtml({ avatar: conv.avatar, avatarUrl: conv.avatarUrl, nickname: conv.title });
        const preview = r.imageUrl ? A.t("[图片]") : String(r.text || '').slice(0, 80);
        return `<div class="user-result search-hit" data-action="global-hit" data-conv="${A.esc(conv.id)}" data-id="${A.esc(r.id)}" data-ts="${r.createdAt}">
          ${avatar}
          <div class="info">
            <b>${A.esc(conv.title)}</b>
            <span>${A.esc(r.senderNickname)} · ${A.fmtDateTime(r.createdAt)}</span>
            <p>${A.esc(preview)}</p>
          </div>
        </div>`;
      })
      .join('');
  } catch (err) {
    if (box.isConnected) box.innerHTML = `<div class="list-empty">${A.esc(A.t(err.message))}</div>`;
  }
};

A.chat.openSearchHit = async function (convId, messageId, createdAt) {
  A.closeModal();
  await A.chat.open(convId);
  if (A.state.messages.some((m) => m.id === messageId)) {
    A.chat.jumpToMessage(convId, messageId);
    return;
  }
  // 目标消息不在最近 50 条内：加载目标时间点附近的一页再定位
  try {
    const before = Number(createdAt) ? Number(createdAt) + 1 : Date.now();
    const data = await A.api('GET', `/api/conversations/${encodeURIComponent(convId)}/messages?before=${before}&limit=50`);
    if (A.state.activeId !== convId) return;
    A.state.messages = data.messages;
    A.state.hasMore = data.hasMore;
    A.chat.renderMessages();
    await A.chat.locateMessage(messageId);
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.sendRequest = async function (userId) {
  try {
    await A.api('POST', '/api/friends/requests', { userId });
    A.toast(A.t("好友申请已发送"), 'ok');
    const input = document.getElementById('userSearchInput');
    if (input) A.chat.searchUsers(input.value);
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.acceptRequest = async function (requestId) {
  try {
    const data = await A.api('POST', '/api/friends/requests/' + encodeURIComponent(requestId) + '/accept');
    A.state.requests = A.state.requests.filter((r) => r.id !== requestId);
    if (data.friend && !A.state.friends.some((f) => f.user.id === data.friend.id)) {
      A.state.friends.push({ user: data.friend, conversationId: data.conversation ? data.conversation.id : '' });
    }
    if (data.conversation) A.chat.upsertConversation(data.conversation);
    A.toast(A.t("已添加好友"), 'ok');
    A.chat.renderAll();
    A.updateBadges();
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.rejectRequest = async function (requestId) {
  try {
    await A.api('POST', '/api/friends/requests/' + encodeURIComponent(requestId) + '/reject');
    A.state.requests = A.state.requests.filter((r) => r.id !== requestId);
    A.toast(A.t("已忽略该申请"));
    A.chat.renderAll();
    A.updateBadges();
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.removeFriend = function (userId) {
  A.confirm({
    title: A.t("删除好友"),
    text: A.t("删除后将同时移除与对方的会话，确定要继续吗？"),
    okText: A.t("删除"),
    danger: true,
    onOk: async () => {
      await A.api('DELETE', '/api/friends/' + encodeURIComponent(userId));
      A.state.friends = A.state.friends.filter((f) => f.user.id !== userId);
      const conv = A.state.conversations.find((c) => c.peerId === userId);
      if (conv) A.chat.removeConversation(conv.id);
      A.chat.renderAll();
      A.updateBadges();
      A.toast(A.t("好友已删除"), 'ok');
    },
  });
};

A.chat.openCreateGroup = function () {
  const friends = A.state.friends;
  const options = friends.length
    ? friends.map((f) => `<label class="check-row"><input type="checkbox" value="${f.user.id}">${A.avatarHtml(f.user)}<span>${A.esc(f.user.nickname)}</span></label>`).join('')
    : "<p class=\"detail-note\">" + A.t("你还没有好友，创建群组后再邀请朋友加入。") + "</p>";
  const modal = A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("创建群组")}</h3><p>${A.t("把一群聊得来的人放在一起。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <label class="field"><span>${A.t("群名称")}</span><input id="groupName" maxlength="24" placeholder="${A.esc(A.t("给群组起个名字"))}"></label>
    <label class="field"><span>${A.t("群简介")}</span><input id="groupDesc" maxlength="120" placeholder="${A.esc(A.t("这个群聊些什么（选填）"))}"></label>
    <div class="field"><span>${A.t("邀请好友")}</span><div class="member-grid">${options}</div></div>
    <div class="modal-actions">
      <button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button>
      <button class="btn-primary" id="createGroupBtn">${A.t("创建群组")}</button>
    </div>`);
  modal.querySelector('#groupName').focus();
  modal.querySelector('#createGroupBtn').addEventListener('click', async () => {
    const name = modal.querySelector('#groupName').value.trim();
    const description = modal.querySelector('#groupDesc').value.trim();
    if (!name) return A.toast(A.t("请输入群名称"), 'err');
    const ids = [...modal.querySelectorAll('input[type="checkbox"]:checked')].map((i) => i.value);
    const btn = modal.querySelector('#createGroupBtn');
    btn.disabled = true;
    try {
      const data = await A.api('POST', '/api/groups', { name, description });
      A.chat.upsertConversation(data.conversation);
      for (const id of ids) {
        try {
          await A.api('POST', `/api/groups/${encodeURIComponent(data.group.id)}/invite`, { userId: id });
        } catch (err) {
          /* skip members that cannot be invited */
        }
      }
      A.closeModal();
      A.state.detailGroup = data.group;
      A.chat.open(data.conversation.id);
      A.toast(A.t("群组已创建"), 'ok');
    } catch (err) {
      A.toast(err.message, 'err');
      btn.disabled = false;
    }
  });
};

A.chat.openInvite = async function (groupId) {
  try {
    const g = await A.chat.loadGroup(groupId, true);
    const memberIds = new Set(g.members.map((u) => u.id));
    const candidates = A.state.friends.filter((f) => !memberIds.has(f.user.id));
    const list = candidates.length
      ? candidates.map((f) => `<div class="friend-row" data-action="invite-user" data-id="${f.user.id}" data-group="${g.id}">
          ${A.avatarHtml(f.user)}<div class="friend-info"><b>${A.esc(f.user.nickname)}</b><span>@${A.esc(f.user.username)}</span></div>
          <button class="mini-btn primary">${A.t("邀请")}</button>
        </div>`).join('')
      : "<div class=\"list-empty\">" + A.t("好友都已经在群里了") + "</div>";
    A.openModal(`
      <div class="modal-head">
        <div><h3>${A.t("邀请好友入群")}</h3><p>${A.t("{1} · 只能邀请好友", A.esc(g.name))}</p></div>
        <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
      </div>
      <div>${list}</div>`);
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.inviteUser = async function (userId, groupId) {
  try {
    await A.api('POST', `/api/groups/${encodeURIComponent(groupId)}/invite`, { userId });
    A.toast(A.t("邀请已发送"), 'ok');
    A.closeModal();
    A.chat.loadGroup(groupId, true).then(() => A.chat.renderDetail()).catch(() => {});
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.renameGroup = function (groupId) {
  const g = A.state.detailGroup;
  let avatarUrl = (g && g.avatarUrl) || '';
  const modal = A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("修改群信息")}</h3><p>${A.t("群名称、头像与简介会同步给所有成员。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <div class="avatar-upload">
      <span class="avatar-upload-preview" id="groupAvatarPreview">${A.groupAvatarHtml(g ? g.name : A.t("群"), g ? g.avatar : 0, undefined, avatarUrl)}</span>
      <div class="avatar-upload-actions">
        <button class="btn-ghost btn-sm" id="groupAvatarPick">${A.t("上传群头像")}</button>
        <button class="btn-ghost btn-sm ${avatarUrl ? '' : 'hidden'}" id="groupAvatarReset">${A.t("恢复默认")}</button>
        <span class="avatar-upload-hint">${A.t("PNG / JPG / WebP / GIF，2MB 内")}</span>
      </div>
    </div>
    <label class="field"><span>${A.t("群名称")}</span><input id="renameName" maxlength="24" value="${A.esc(g ? g.name : '')}"></label>
    <label class="field"><span>${A.t("群简介")}</span><input id="renameDesc" maxlength="120" value="${A.esc(g ? g.description : '')}"></label>
    <div class="modal-actions">
      <button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button>
      <button class="btn-primary" id="renameSave">${A.t("保存修改")}</button>
    </div>`);
  const preview = modal.querySelector('#groupAvatarPreview');
  const resetBtn = modal.querySelector('#groupAvatarReset');
  modal.querySelector('#groupAvatarPick').addEventListener('click', () => {
    A.pickImage((url) => {
      avatarUrl = url;
      preview.innerHTML = A.groupAvatarHtml(g ? g.name : A.t("群"), g ? g.avatar : 0, undefined, url);
      resetBtn.classList.remove('hidden');
    });
  });
  resetBtn.addEventListener('click', () => {
    avatarUrl = '';
    preview.innerHTML = A.groupAvatarHtml(g ? g.name : A.t("群"), g ? g.avatar : 0);
    resetBtn.classList.add('hidden');
  });
  modal.querySelector('#renameSave').addEventListener('click', async () => {
    const name = modal.querySelector('#renameName').value.trim();
    const description = modal.querySelector('#renameDesc').value.trim();
    try {
      const data = await A.api('PATCH', '/api/groups/' + encodeURIComponent(groupId), { name, description, avatarUrl });
      A.state.detailGroup = data.group;
      const conv = A.state.conversations.find((c) => c.groupId === groupId);
      if (conv) {
        conv.title = data.group.name;
        conv.avatarUrl = data.group.avatarUrl || '';
      }
      A.closeModal();
      A.chat.renderDetail();
      A.chat.renderList();
      if (A.state.activeId === (conv && conv.id)) A.chat.renderHeader(conv);
      A.chat.renderNotice(conv);
      A.toast(A.t("群信息已更新"), 'ok');
    } catch (err) {
      A.toast(err.message, 'err');
    }
  });
};

A.chat.leaveGroup = function (groupId) {
  A.confirm({
    title: A.t("退出群组"),
    text: A.t("退出后将不再接收该群的消息，确定要退出吗？"),
    okText: A.t("退出"),
    danger: true,
    onOk: async () => {
      await A.api('POST', '/api/groups/' + encodeURIComponent(groupId) + '/leave');
      const conv = A.state.conversations.find((c) => c.groupId === groupId);
      if (conv) A.chat.removeConversation(conv.id);
      A.chat.renderAll();
      A.toast(A.t("已退出群组"), 'ok');
    },
  });
};

A.chat.dissolveGroup = function (groupId) {
  A.confirm({
    title: A.t("解散群组"),
    text: A.t("解散后群聊记录将不可恢复，所有成员都会被移出，确定要继续吗？"),
    okText: A.t("解散"),
    danger: true,
    onOk: async () => {
      await A.api('DELETE', '/api/groups/' + encodeURIComponent(groupId));
      const conv = A.state.conversations.find((c) => c.groupId === groupId);
      if (conv) A.chat.removeConversation(conv.id);
      A.chat.renderAll();
      A.toast(A.t("群组已解散"), 'ok');
    },
  });
};

/* ---------------- v1.4：消息编辑 / 举报 / @提及 / 群管理 / 拉黑 / 备注 / 注销 ---------------- */

A.chat.findMessage = function (id) {
  return A.state.messages.find((m) => m.id === id);
};

A.chat.replaceMessage = function (message, conversation) {
  const idx = A.state.messages.findIndex((m) => m.id === message.id);
  if (idx >= 0) A.state.messages[idx] = message;
  if (conversation) A.chat.upsertConversation(conversation);
  if (A.state.activeId === message.conversationId) A.chat.renderMessages();
  A.chat.renderList();
};

// 编辑消息
A.chat.openEditMessage = function (messageId) {
  const m = A.chat.findMessage(messageId);
  if (!m) return;
  A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("编辑消息")}</h3><p>${A.t("发送后 15 分钟内可修改，修改后会标注「已编辑」。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <label class="field"><span>${A.t("消息内容")}</span><textarea class="input" id="editMessageInput" rows="4" maxlength="2000">${A.esc(m.text)}</textarea></label>
    <div class="modal-actions">
      <button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button>
      <button class="btn-primary" data-action="edit-message-save" data-id="${m.id}">${A.t("保存修改")}</button>
    </div>`);
  const input = document.getElementById('editMessageInput');
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
};

A.chat.saveEditMessage = async function (messageId) {
  const input = document.getElementById('editMessageInput');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return A.toast(A.t("消息不能为空"), 'err');
  try {
    const data = await A.api('POST', '/api/messages/' + encodeURIComponent(messageId) + '/edit', { text });
    A.closeModal();
    A.state.replyTo = null;
    A.chat.updateReplyBar();
    A.chat.replaceMessage(data.message, null);
    A.toast(A.t("消息已更新"), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

// 举报
const REPORT_REASONS = [
  ['spam', A.t("垃圾信息 / 广告")],
  ['abuse', A.t("辱骂 / 人身攻击")],
  ['porn', A.t("低俗 / 不良内容")],
  ['scam', A.t("诈骗 / 钓鱼")],
  ['other', A.t("其他")],
];
A.chat.openReport = function (messageId) {
  const m = A.chat.findMessage(messageId);
  if (!m) return;
  A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("举报消息")}</h3><p>${A.t("举报会提交给管理员人工审核，对方不会知道是谁举报的。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <div class="report-preview">${A.esc((m.senderNickname || '') + '：' + (m.text || A.t("[图片]")).slice(0, 120))}</div>
    <label class="field"><span>${A.t("举报类型")}</span><select class="input" id="reportReason">${REPORT_REASONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
    <label class="field"><span>${A.t("补充说明（选填）")}</span><textarea class="input" id="reportDetail" rows="3" maxlength="300" placeholder="${A.esc(A.t("例如：发送刷单广告…"))}"></textarea></label>
    <div class="modal-actions">
      <button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button>
      <button class="btn-primary" data-action="report-submit" data-id="${m.id}">${A.t("提交举报")}</button>
    </div>`);
};
A.chat.submitReport = async function (messageId) {
  const reason = (document.getElementById('reportReason') || {}).value || 'other';
  const detail = (document.getElementById('reportDetail') || {}).value || '';
  try {
    await A.api('POST', '/api/reports', { messageId, reason, detail });
    A.closeModal();
    A.toast(A.t("举报已提交，管理员会尽快处理"), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

// @提及选择器
A.chat.mentionState = { open: false, items: [], index: 0, start: -1 };

A.chat.detectMention = function () {
  const input = document.getElementById('messageInput');
  const picker = document.getElementById('mentionPicker');
  if (!input || !picker) return;
  const conv = A.state.conversations.find((c) => c.id === A.state.activeId);
  const group = A.state.detailGroup && conv && A.state.detailGroup.id === conv.groupId ? A.state.detailGroup : null;
  if (!conv || conv.type !== 'group') return A.chat.closeMentionPicker();
  if (!group) {
    // 群资料尚未加载：先加载再重新识别（仅当用户确实在输入 @）
    if (!/@[^\s@]{0,24}$/.test(input.value.slice(0, input.selectionStart))) return A.chat.closeMentionPicker();
    if (!A.chat.mentionLoading) {
      A.chat.mentionLoading = true;
      A.chat.loadGroup(conv.groupId)
        .then(() => A.chat.detectMention())
        .catch(() => {})
        .finally(() => {
          A.chat.mentionLoading = false;
        });
    }
    return;
  }
  const upTo = input.value.slice(0, input.selectionStart);
  const match = /(^|[^\s@])@([^\s@]{0,24})$/.exec(upTo);
  if (!match) return A.chat.closeMentionPicker();
  const q = match[2].toLowerCase();
  const me = A.state.me;
  const items = group.members
    .filter((u) => u.id !== me.id)
    .filter((u) => !q || (u.nickname || '').toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q))
    .slice(0, 8);
  if (!items.length) return A.chat.closeMentionPicker();
  A.chat.mentionState = { open: true, items, index: 0, start: upTo.length - match[2].length - 1 };
  picker.innerHTML = items
    .map((u, i) => `<button type="button" class="mention-item ${i === 0 ? 'active' : ''}" data-action="mention-user" data-id="${u.id}">${A.avatarHtml(u)}<b>${A.esc(u.nickname)}</b><small>@${A.esc(u.username)}</small></button>`)
    .join('');
  picker.classList.remove('hidden');
};

A.chat.closeMentionPicker = function () {
  const picker = document.getElementById('mentionPicker');
  if (picker) {
    picker.classList.add('hidden');
    picker.innerHTML = '';
  }
  A.chat.mentionState.open = false;
};

A.chat.moveMention = function (delta) {
  const st = A.chat.mentionState;
  if (!st.open) return false;
  st.index = (st.index + delta + st.items.length) % st.items.length;
  const picker = document.getElementById('mentionPicker');
  picker.querySelectorAll('.mention-item').forEach((el, i) => el.classList.toggle('active', i === st.index));
  return true;
};

A.chat.pickMention = function () {
  const st = A.chat.mentionState;
  if (!st.open || !st.items.length) return false;
  A.chat.insertMention(st.items[st.index].id, st.start);
  return true;
};

A.chat.insertMention = function (userId, startAt) {
  const input = document.getElementById('messageInput');
  if (!input) return;
  const group = A.state.detailGroup;
  const user = group && group.members.find((u) => u.id === userId);
  if (!user) return;
  const cursor = input.selectionStart;
  const st = A.chat.mentionState;
  // 点击选择时没有传入起点：沿用识别到的 "@" 位置，避免出现 "@@昵称"
  const start = typeof startAt === 'number' ? startAt : st && st.open ? st.start : cursor;
  const before = input.value.slice(0, start);
  const after = input.value.slice(st && st.open ? Math.max(cursor, start) : cursor);
  const nick = String(user.nickname || '').trim();
  const insert = '@' + (nick && !/\s/.test(nick) ? nick : user.username) + ' ';
  input.value = before + insert + after;
  const pos = (before + insert).length;
  input.focus();
  input.setSelectionRange(pos, pos);
  A.chat.autosize(input);
  A.chat.saveDraft();
  A.chat.closeMentionPicker();
};

A.chat.openMentionList = async function () {
  const input = document.getElementById('messageInput');
  if (!input) return;
  input.focus();
  const conv = A.state.conversations.find((c) => c.id === A.state.activeId);
  if (!conv || conv.type !== 'group') return;
  if (!(A.state.detailGroup && A.state.detailGroup.id === conv.groupId)) {
    try {
      await A.chat.loadGroup(conv.groupId);
    } catch (err) {
      return A.toast(err.message, 'err');
    }
  }
  const pos = input.selectionStart;
  const needsSpace = pos > 0 && !/\s/.test(input.value[pos - 1]);
  input.setRangeText(needsSpace ? ' @' : '@', pos, pos, 'end');
  A.chat.detectMention();
};

// 群管理员 / 禁言
A.chat.setMemberRole = async function (groupId, userId, role) {
  try {
    const data = await A.api('PATCH', `/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}/role`, { role });
    A.state.detailGroup = data.group;
    A.chat.renderDetail();
    A.toast(role === 'admin' ? A.t("已设为群管理员") : A.t("已取消群管理员"), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.muteLabel = function (minutes) {
  const m = Number(minutes) || 0;
  if (m < 60) return m + A.t(" 分钟");
  if (m % 60 === 0) return m / 60 + A.t(" 小时");
  return (m / 60).toFixed(1) + A.t(" 小时");
};

A.chat.openMuteModal = function (groupId, userId) {
  const g = A.state.detailGroup;
  const user = g && g.members.find((u) => u.id === userId);
  if (!user) return;
  A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("禁言 {1}", A.esc(user.nickname))}</h3><p>${A.t("禁言期间对方无法在该群发送消息，到期自动解除。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <div class="mute-options">
      ${[[10, A.t("10 分钟")], [60, A.t("1 小时")], [360, A.t("6 小时")], [1440, A.t("24 小时")]].map(([m, l]) => `<button class="mute-option" data-action="member-mute-do" data-group="${g.id}" data-user="${user.id}" data-minutes="${m}">${l}</button>`).join('')}
    </div>`);
};

A.chat.muteMember = async function (groupId, userId, minutes) {
  try {
    const data = await A.api('POST', `/api/groups/${encodeURIComponent(groupId)}/mute`, { userId, minutes });
    A.closeModal();
    A.state.detailGroup = data.group;
    A.chat.renderDetail();
    A.toast(A.t("已禁言 ") + A.chat.muteLabel(minutes), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.unmuteMember = async function (groupId, userId) {
  try {
    const data = await A.api('POST', `/api/groups/${encodeURIComponent(groupId)}/unmute`, { userId });
    A.state.detailGroup = data.group;
    A.chat.renderDetail();
    A.toast(A.t("已解除禁言"), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

// 拉黑 / 黑名单
A.chat.blockedRowHtml = function (b) {
  const u = b.user || {};
  return `<div class="friend-row blocked-row">${A.avatarHtml(u)}
    <div class="friend-info"><b>${A.esc(u.nickname || A.t("已注销用户"))}</b><span>@${A.esc(u.username || '')}</span></div>
    <button class="mini-btn" data-action="unblock-user" data-id="${u.id}">${A.t("解除拉黑")}</button></div>`;
};

A.chat.renderBlockedInto = function (el) {
  if (!el) return;
  const blocks = A.state.blocks || [];
  el.innerHTML = blocks.length
    ? blocks.map(A.chat.blockedRowHtml).join('')
    : "<div class=\"session-empty\">" + A.t("黑名单为空") + "</div>";
};

A.chat.loadBlocks = async function () {
  try {
    const data = await A.api('GET', '/api/blocks');
    A.state.blocks = data.blocks || [];
  } catch (err) {
    A.state.blocks = A.state.blocks || [];
  }
  return A.state.blocks;
};

A.chat.blockUser = function (userId) {
  const user = (A.state.friends.find((f) => f.user.id === userId) || {}).user || { id: userId, nickname: A.t("该用户") };
  A.confirm({
    title: A.t("拉黑 ") + user.nickname + '？',
    text: A.t("拉黑后将解除好友关系，对方无法再向你发送好友申请或私聊。你可以随时在「通讯录 → 黑名单」中解除。"),
    okText: A.t("拉黑"),
    danger: true,
    onOk: async () => {
      try {
        const data = await A.api('POST', '/api/blocks', { userId });
        A.state.blocks = data.blocks || [];
        A.state.friends = A.state.friends.filter((f) => f.user.id !== userId);
        const conv = A.state.conversations.find((c) => c.peerId === userId);
        if (conv) A.chat.removeConversation(conv.id);
        A.state.selectedFriendId = null;
        A.chat.renderAll();
        A.chat.renderBlockedInto(document.getElementById('profileBlocked'));
        A.updateBadges();
        A.nav.sync();
        A.toast(A.t("已拉黑 ") + user.nickname, 'ok');
      } catch (err) {
        A.toast(err.message, 'err');
      }
    },
  });
};

A.chat.unblockUser = async function (userId) {
  try {
    await A.api('DELETE', '/api/blocks/' + encodeURIComponent(userId));
    A.state.blocks = (A.state.blocks || []).filter((b) => b.user.id !== userId);
    A.chat.renderTabs();
    A.chat.renderList();
    A.chat.renderBlockedInto(document.getElementById('profileBlocked'));
    A.toast(A.t("已解除拉黑"), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

A.chat.setContactTab = async function (tab) {
  A.state.contactTab = tab;
  A.nav.sync();
  if (tab === 'blocked') await A.chat.loadBlocks();
  A.chat.renderTabs();
  A.chat.renderList();
  A.chat.renderDetail();
};

// 好友备注
A.chat.editRemark = function (userId) {
  const friend = A.state.friends.find((f) => f.user.id === userId);
  if (!friend) return;
  A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("好友备注")}</h3><p>${A.t("备注仅自己可见，最多 20 个字符。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <label class="field"><span>${A.t("备注名")}</span><input id="remarkInput" maxlength="20" value="${A.esc(friend.remark || '')}" placeholder="${A.esc(friend.user.nickname)}"></label>
    <div class="modal-actions">
      <button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button>
      <button class="btn-primary" data-action="remark-save" data-id="${userId}">${A.t("保存备注")}</button>
    </div>`);
  const input = document.getElementById('remarkInput');
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
};

A.chat.saveRemark = async function (userId) {
  const remark = (document.getElementById('remarkInput') || {}).value || '';
  try {
    await A.api('PATCH', '/api/friends/' + encodeURIComponent(userId) + '/remark', { remark });
    const friend = A.state.friends.find((f) => f.user.id === userId);
    if (friend) friend.remark = remark.trim();
    A.closeModal();
    A.chat.renderAll();
    A.toast(A.t("备注已保存"), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};

// 注销账号
A.chat.confirmDeleteAccount = function () {
  A.closeModal();
  A.openModal(`
    <div class="modal-head">
      <div><h3>${A.t("注销账号")}</h3><p>${A.t("此操作不可恢复，请输入当前密码确认。")}</p></div>
      <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
    </div>
    <div class="danger-hint">${A.t("账号注销后，你的资料、好友关系与聊天记录将立即删除，已加入的群组中会显示“账号已注销”。发布到官方公告群的内容不受影响。")}</div>
    <label class="field"><span>${A.t("当前密码")}</span><input id="deleteAccountPassword" type="password" autocomplete="current-password" placeholder="${A.esc(A.t("请输入密码"))}"></label>
    <div class="modal-actions">
      <button class="btn-ghost" data-action="close-modal">${A.t("我再想想")}</button>
      <button class="btn-danger" data-action="delete-account-confirm">${A.t("确认注销")}</button>
    </div>`);
  document.getElementById('deleteAccountPassword').focus();
};

A.chat.deleteAccount = async function () {
  const input = document.getElementById('deleteAccountPassword');
  const password = input ? input.value : '';
  if (!password) return A.toast(A.t("请输入密码"), 'err');
  try {
    await A.api('POST', '/api/me/delete', { password });
    A.closeModal();
    if (A.state.sse) {
      A.state.sse.close();
      A.state.sse = null;
    }
    A.forceLogout();
    A.state.me = null;
    A.state.conversations = [];
    A.state.friends = [];
    A.state.requests = [];
    A.state.blocks = [];
    A.state.activeId = null;
    A.state.messages = [];
    A.state.view = 'chats';
    A.showAuth('login');
    A.toast(A.t("账号已注销，感谢你陪伴过 Aurora"), 'ok');
  } catch (err) {
    A.toast(err.message, 'err');
  }
};
