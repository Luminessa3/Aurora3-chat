'use strict';

/* Aurora entry: global event wiring and boot */

(function () {
  A.i18n.applyStatic();

  const debounce = (fn, ms) => {
    let timer = null;
    return function () {
      const args = arguments;
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(null, args), ms);
    };
  };

  const actions = {
    'open-conv': (el) => A.chat.open(el.dataset.id),
    'open-hit': (el) => A.chat.open(el.dataset.id),
    'toggle-pref': (el) => A.chat.togglePref(el.dataset.id, el.dataset.key),
    'maintenance-reload': () => location.reload(),
    'admin-restore-data': () => A.admin.restoreData(),
    'contact-tab': (el) => {
      A.state.selectedFriendId = null;
      A.chat.setContactTab(el.dataset.tab);
    },
    'accept-request': (el) => A.chat.acceptRequest(el.dataset.id),
    'reject-request': (el) => A.chat.rejectRequest(el.dataset.id),
    'open-friend': (el) => A.chat.openFriendProfile(el.dataset.id),
    'send-request': (el) => A.chat.sendRequest(el.dataset.id),
    'add-friend': () => A.chat.openUserSearch(),
    'create-group': () => A.chat.openCreateGroup(),
    'invite-member': (el) => A.chat.openInvite(el.dataset.id),
    'invite-user': (el) => A.chat.inviteUser(el.dataset.id, el.dataset.group),
    'rename-group': (el) => A.chat.renameGroup(el.dataset.id),
    'leave-group': (el) => A.chat.leaveGroup(el.dataset.id),
    'dissolve-group': (el) => A.chat.dissolveGroup(el.dataset.id),
    'delete-friend': (el) => A.chat.removeFriend(el.dataset.id),
    recall: (el) => A.chat.recall(el.dataset.id),
    reply: (el) => A.chat.setReply(el.dataset.id),
    'copy-message': (el) => A.chat.copyMessage(el.dataset.id),
    'forward': (el) => A.chat.openForward(el.dataset.id),
    'forward-to': (el) => A.chat.doForward(el.dataset.id, el.dataset.conv),
    'pin-message': (el) => A.chat.togglePin(el.dataset.id, el.dataset.pinned !== '1'),
    'unpin-message': () => A.chat.unpinCurrent(),
    'pin-jump': () => A.chat.jumpToPin(),
    'global-hit': (el) => A.chat.openSearchHit(el.dataset.conv, el.dataset.id, el.dataset.ts),
    'jump-message': (el) => A.chat.jumpToMessage(el.dataset.conv, el.dataset.id),
    'reply-cancel': () => {
      A.state.replyTo = null;
      A.chat.updateReplyBar();
    },
    'close-modal': () => A.closeModal(),
    'load-more': () => A.chat.loadMore(),
    'delete-message': (el) => A.chat.deleteMessage(el.dataset.id),
    'edit-message': (el) => A.chat.openEditMessage(el.dataset.id),
    'edit-message-save': (el) => A.chat.saveEditMessage(el.dataset.id),
    'report-message': (el) => A.chat.openReport(el.dataset.id),
    'report-submit': (el) => A.chat.submitReport(el.dataset.id),
    'mention-open': () => A.chat.openMentionList(),
    'mention-user': (el) => A.chat.insertMention(el.dataset.id),
    'member-role': (el) => A.chat.setMemberRole(el.dataset.group, el.dataset.user, el.dataset.role),
    'member-mute': (el) => A.chat.openMuteModal(el.dataset.group, el.dataset.user),
    'member-mute-do': (el) => A.chat.muteMember(el.dataset.group, el.dataset.user, Number(el.dataset.minutes)),
    'member-unmute': (el) => A.chat.unmuteMember(el.dataset.group, el.dataset.user),
    'block-user': (el) => A.chat.blockUser(el.dataset.id),
    'unblock-user': (el) => A.chat.unblockUser(el.dataset.id),
    'friend-remark': (el) => A.chat.editRemark(el.dataset.id),
    'remark-save': (el) => A.chat.saveRemark(el.dataset.id),
    'delete-account': () => A.chat.confirmDeleteAccount(),
    'delete-account-confirm': () => A.chat.deleteAccount(),
    'send-image': () => A.chat.sendImage(),
    'view-image': (el) => A.chat.viewImage(el.dataset.url),
    'notice-close': () => A.chat.dismissNotice(),
    'detail-close': () => document.getElementById('app').classList.remove('detail-open'),
    'notice-view': () => A.chat.viewNotice(),

    // 管理后台
    'admin-tab': (el) => A.admin.setTab(el.dataset.tab),
    'admin-refresh': () => {
      A.admin.loadStats();
      A.admin.setTab(A.state.adminTab || 'users', true);
    },
    'admin-retry': () => A.admin.setTab(A.state.adminTab || 'users', true),
    'admin-user-detail': (el) => A.admin.openUserDetail(el.dataset.id),
    'admin-view-user-messages': (el) => A.admin.viewUserMessages(el.dataset.name),
    'admin-save-user': (el) => A.admin.saveUserProfile(el.dataset.id),
    'admin-reset-password': (el) => A.admin.resetPassword(el.dataset.id),
    'admin-resend-welcome': (el) => A.admin.resendWelcome(el.dataset.id),
    'admin-recovery-code': (el) => A.admin.generateRecoveryCode(el.dataset.id),
    'admin-copy-recovery': () => A.admin.copyRecoveryCode(),
    'admin-invite-create': () => A.admin.createInvites(),
    'admin-invite-copy': (el) => A.admin.copyInvite(el.dataset.code),
    'admin-invite-toggle': (el) => A.admin.toggleInvite(el.dataset.code, el.dataset.disabled !== '1'),
    'admin-invite-delete': (el) => A.admin.deleteInvite(el.dataset.code),
    'admin-reset-password-confirm': (el) => A.admin.resetPasswordConfirm(el.dataset.id),
    'admin-force-logout': (el) => A.admin.forceLogout(el.dataset.id),
    'admin-send-dm': (el) => A.admin.sendDM(el.dataset.id),
    'admin-ban': (el) => A.admin.banUser(el.dataset.id, el.dataset.banned === '1'),
    'admin-delete-user': (el) => A.admin.deleteUser(el.dataset.id),
    'admin-create-group': () => A.admin.openCreateGroup(),
    'admin-create-group-confirm': () => A.admin.createGroup(),
    'admin-group-detail': (el) => A.admin.openGroupDetail(el.dataset.id),
    'admin-save-group': (el) => A.admin.saveGroup(el.dataset.id),
    'admin-remove-member': (el) => A.admin.removeMember(el.dataset.group, el.dataset.user),
    'admin-group-announcement': (el) => A.admin.groupAnnouncement(el.dataset.id),
    'admin-group-announcement-confirm': (el) => A.admin.groupAnnouncement(el.dataset.id),
    'admin-disband': (el) => A.admin.disbandGroup(el.dataset.id),
    'admin-open-conv': (el) => A.admin.loadConversationMessages(el.dataset.id),
    'admin-send-conv': (el) => A.admin.sendConversationMessage(el.dataset.id),
    'admin-delete-message': (el) => A.admin.deleteMessage(el.dataset.id),
    'admin-restore-message': (el) => A.admin.restoreMessage(el.dataset.id),
    'admin-broadcast': () => A.admin.broadcast(),
    'admin-delete-announcement': (el) => A.admin.deleteAnnouncement(el.dataset.id),
    'admin-export-audit': (el) => A.admin.exportAudit(el.dataset.format),
    'admin-audit-prev': () => A.admin.loadAudit({ page: -1 }),
    'admin-audit-next': () => A.admin.loadAudit({ page: 1 }),
    'admin-save-settings': () => A.admin.saveSettings(),
    'admin-settings-reset': () => A.admin.loadSettings(true),
    'admin-create-user': () => A.admin.openCreateUser(),
    'admin-create-user-confirm': () => A.admin.createUser(),
    'admin-batch': (el) => A.admin.runBatch(el.dataset.mode),
    'admin-ops-refresh': () => A.admin.loadOps(),
    'admin-export-data': (el) => A.admin.exportData(el.dataset.type),
    'admin-health-check': () => A.admin.healthCheck(false),
    'admin-health-apply': () => A.admin.healthCheck(true),
    'admin-security-refresh': () => A.admin.loadOps(),
    'admin-purge-audit': (el) => A.admin.purgeAudit(el.dataset.days),
    'admin-clear-moderation': () => A.admin.clearModeration(),
    'admin-ops-retry': () => A.admin.setTab('ops', true),
    'admin-storage-refresh': () => A.admin.loadStoragePanel(),
    'admin-storage-cleanup': () => A.admin.cleanupStorage(),
    'admin-report-status': (el) => A.admin.loadReports(el.dataset.status),
    'admin-report-act': (el) => A.admin.reportAct(el.dataset.id, el.dataset.act),
    'admin-report-resolve': (el) => A.admin.reportResolve(el.dataset.id),
    'admin-view-conv': (el) => A.admin.openConversation(el.dataset.id),
    'admin-ipban-add': () => A.admin.addIpBan(),
    'admin-ipban-del': (el) => A.admin.removeIpBan(el.dataset.ip),

    // 群管理（群主 / 管理员）
    'remove-member': (el) => A.chat.removeGroupMember(el.dataset.group, el.dataset.user),
    'transfer-owner': (el) => A.chat.transferOwnership(el.dataset.id),
    'group-announcement': (el) => A.chat.openGroupAnnouncement(el.dataset.id),
    'publish-group-announcement': (el) => A.chat.publishGroupAnnouncement(el.dataset.id),
  };

  document.addEventListener('error', (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    const avatar = img.closest('.avatar');
    if (avatar) {
      // 仅替换图片本身，保留在线状态圆点
      img.replaceWith(document.createTextNode(avatar.dataset.initial || '?'));
      return;
    }
    if (img.classList.contains('msg-image')) {
      const fallback = document.createElement('div');
      fallback.className = 'img-fallback';
      fallback.textContent = A.t("图片已失效");
      img.replaceWith(fallback);
      return;
    }
    if (img.classList.contains('image-viewer-img')) {
      img.replaceWith(Object.assign(document.createElement('div'), { className: 'img-fallback', textContent: A.t("图片已失效") }));
    }
  }, true);

  document.addEventListener('click', (event) => {
    const nav = event.target.closest('.rail-btn[data-view]');
    if (nav) return A.setView(nav.dataset.view);

    const actionEl = event.target.closest('[data-action]');
    if (actionEl) {
      const fn = actions[actionEl.dataset.action];
      if (fn) {
        event.preventDefault();
        fn(actionEl, event);
      }
      return;
    }

    if (event.target.closest('#authTabs button')) {
      return A.setAuthMode(event.target.closest('#authTabs button').dataset.mode);
    }

    const overlay = event.target.closest('.modal-overlay');
    if (overlay && event.target === overlay) A.closeModal();
  });

  document.getElementById('authForm').addEventListener('submit', A.submitAuth);

  const forgotBtn = document.getElementById('authForgot');
  if (forgotBtn) forgotBtn.addEventListener('click', () => A.setAuthMode('forgot'));

  const searchInput = document.getElementById('searchInput');
  searchInput.addEventListener(
    'input',
    debounce(() => {
      if (A.state.view === 'admin') return;
      A.state.search = searchInput.value;
      A.chat.search(searchInput.value);
    }, 160)
  );

  // 快捷键：Ctrl/Cmd + K 聚焦搜索
  document.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
    if (A.state.view === 'admin' || !A.state.me) return;
    event.preventDefault();
    searchInput.focus();
    searchInput.select();
  });

  // 管理后台：搜索与筛选实时生效（重渲染后由各 load 函数恢复焦点与光标）
  const adminSearch = debounce((el) => {
    const q = el.value.trim();
    if (el.id === 'adminUserSearch') A.admin.loadUsers(q);
    else if (el.id === 'adminGroupSearch') A.admin.loadGroups(q);
    else if (el.id === 'adminConvSearch') A.admin.loadConversations(q);
    else if (el.id === 'adminMsgSearch') A.admin.loadMessages(q);
    else if (el.id === 'adminAuditSearch') A.admin.loadAudit({ q });
  }, 260);

  document.addEventListener('input', (event) => {
    const el = event.target;
    if (el && el.id && /^admin(Audit|Conv|Group|Msg|User)Search$/.test(el.id)) adminSearch(el);
  });

  document.addEventListener('change', (event) => {
    const el = event.target;
    if (!el || !el.id) return;
    if (el.id === 'adminUserRole') {
      A.state.adminUserRole = el.value;
      A.admin.loadUsers((document.getElementById('adminUserSearch') || {}).value || '');
    } else if (el.id === 'adminUserStatus') {
      A.state.adminUserStatus = el.value;
      A.admin.loadUsers((document.getElementById('adminUserSearch') || {}).value || '');
    } else if (el.id === 'adminMsgConv') {
      A.admin.loadMessages((document.getElementById('adminMsgSearch') || {}).value || '', el.value, A.state.adminMsgStatus || '', A.state.adminMsgFrom || '', A.state.adminMsgTo || '');
    } else if (el.id === 'adminMsgStatus') {
      A.admin.loadMessages((document.getElementById('adminMsgSearch') || {}).value || '', (document.getElementById('adminMsgConv') || {}).value || '', el.value, A.state.adminMsgFrom || '', A.state.adminMsgTo || '');
    } else if (el.id === 'adminMsgFrom' || el.id === 'adminMsgTo') {
      A.admin.loadMessages(
        (document.getElementById('adminMsgSearch') || {}).value || '',
        (document.getElementById('adminMsgConv') || {}).value || '',
        A.state.adminMsgStatus || '',
        (document.getElementById('adminMsgFrom') || {}).value || '',
        (document.getElementById('adminMsgTo') || {}).value || ''
      );
    } else if (el.id === 'adminAuditAction') {
      A.state.adminAuditAction = el.value;
      A.state.adminAuditOffset = 0;
      A.admin.loadAudit();
    } else if (el.id === 'adminAuditDays') {
      A.state.adminAuditDays = el.value;
      A.state.adminAuditOffset = 0;
      A.admin.loadAudit();
    }
  });

  const messageInput = document.getElementById('messageInput');
  const sendBtn = document.getElementById('sendBtn');
  let composing = false;
  let lastTyping = 0;

  messageInput.addEventListener('compositionstart', () => (composing = true));
  messageInput.addEventListener('compositionend', () => (composing = false));
  messageInput.addEventListener('input', () => {
    A.chat.autosize(messageInput);
    A.chat.saveDraft();
    A.chat.detectMention();
    if (composing || !A.state.activeId || !messageInput.value.trim()) return;
    if (Date.now() - lastTyping > 2500) {
      lastTyping = Date.now();
      A.api('POST', '/api/typing', { conversationId: A.state.activeId }).catch(() => {});
    }
  });
  messageInput.addEventListener('keydown', (event) => {
    if (A.chat.mentionState && A.chat.mentionState.open) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        return A.chat.moveMention(1);
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        return A.chat.moveMention(-1);
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        return A.chat.closeMentionPicker();
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        return A.chat.pickMention();
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !composing) {
      event.preventDefault();
      A.chat.sendMessage();
    }
  });
  // Ctrl+V 粘贴图片：上传后直接发到当前会话（不改变文字内容）
  messageInput.addEventListener('paste', (event) => {
    const items = event.clipboardData && event.clipboardData.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.kind === 'file' && /^image\//.test(item.type)) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (!files.length) return;
    event.preventDefault();
    if (!A.state.activeId) return A.toast(A.t("请先选择一个会话"), 'err');
    if (A.state.pastingImage) return;
    A.state.pastingImage = true;
    (async () => {
      const convId = A.state.activeId;
      try {
        for (const file of files) {
          const url = await A.uploadImage(file);
          const payload = { imageUrl: url };
          if (A.state.replyTo) payload.replyTo = A.state.replyTo.id;
          const data = await A.api('POST', `/api/conversations/${encodeURIComponent(convId)}/messages`, payload);
          A.state.replyTo = null;
          A.chat.updateReplyBar();
          A.chat.upsertConversation(data.conversation);
          A.chat.appendMessage(data.message, true);
          A.chat.markRead();
          A.chat.renderList();
        }
      } catch (err) {
        A.toast(err.message, 'err');
      } finally {
        A.state.pastingImage = false;
      }
    })();
  });
  sendBtn.addEventListener('click', () => A.chat.sendMessage());
  document.addEventListener('click', (event) => {
    if (!A.chat.mentionState || !A.chat.mentionState.open) return;
    if (event.target.closest('#mentionPicker') || event.target.closest('#messageInput') || event.target.closest('[data-action="mention-open"]')) return;
    A.chat.closeMentionPicker();
  });

  const messagesEl = document.getElementById('messages');
  const scrollBottomBtn = document.getElementById('scrollBottom');
  const syncScrollBtn = () => {
    if (!scrollBottomBtn) return;
    const far = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight > 320;
    scrollBottomBtn.classList.toggle('hidden', !far);
  };
  messagesEl.addEventListener('scroll', () => {
    if (messagesEl.scrollTop < 60) A.chat.loadMore();
    syncScrollBtn();
  });
  if (scrollBottomBtn) {
    scrollBottomBtn.addEventListener('click', () => {
      messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: 'smooth' });
      scrollBottomBtn.classList.add('hidden');
    });
  }

  const globalSearchBtn = document.getElementById('globalSearchBtn');
  if (globalSearchBtn) globalSearchBtn.addEventListener('click', () => A.chat.openGlobalSearch());

  document.getElementById('detailPane').addEventListener('input', (event) => {
    if (event.target.id === 'convSearchInput') {
      const input = event.target;
      clearTimeout(input._searchTimer);
      input._searchTimer = setTimeout(() => A.chat.searchConversation(input.dataset.conv, input.value), 250);
      return;
    }
    if (event.target.id !== 'memberSearchInput') return;
    const q = event.target.value.trim().toLowerCase();
    document.querySelectorAll('#detailPane .member-row').forEach((row) => {
      row.classList.toggle('hidden', Boolean(q) && !(row.dataset.name || '').includes(q));
    });
  });

  document.getElementById('backBtn').addEventListener('click', () => A.chat.closeChat());
  document.getElementById('profileBtn').addEventListener('click', () => A.openProfile());
  document.getElementById('logoutBtn').addEventListener('click', () => A.logout());
  const localeBtn = document.getElementById('localeBtn');
  const localeBtnAuth = document.getElementById('localeBtnAuth');
  const nextLocale = () => (A.locale === 'en' ? 'zh' : 'en');
  if (localeBtn) {
    localeBtn.title = A.t('切换语言');
    localeBtn.addEventListener('click', () => A.setLocale(nextLocale()));
  }
  if (localeBtnAuth) {
    localeBtnAuth.textContent = A.locale === 'en' ? '中文' : 'English';
    localeBtnAuth.addEventListener('click', () => A.setLocale(nextLocale()));
  }
  const themeBtn = document.getElementById('themeBtn');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => A.toggleTheme());
    A.applyThemeLabels();
  }
  document.getElementById('infoBtn').addEventListener('click', () => {
    if (!A.state.activeId) return;
    const app = document.getElementById('app');
    if (window.matchMedia('(max-width: 1200px)').matches) {
      app.classList.toggle('detail-open');
      if (app.classList.contains('detail-open')) A.chat.renderDetail();
    } else {
      app.classList.toggle('detail-collapsed');
      if (!app.classList.contains('detail-collapsed')) A.chat.renderDetail();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      A.closeModal();
      const app = document.getElementById('app');
      app.classList.remove('detail-open');
      app.classList.remove('detail-collapsed');
    }
  });

  // 浏览器前进 / 后退：按地址栏回到对应页面
  window.addEventListener('popstate', () => A.nav.restore(location.pathname));

  // Boot：按地址栏决定首屏（首页、刷新或直达链接）
  A.loadPublicSettings();
  if (A.state.token) {
    A.api('GET', '/api/me')
      .then((data) => A.enterApp(data.user))
      .catch(() => {
        A.showAuth('login');
      });
  } else {
    A.nav.restore(location.pathname);
  }
})();
