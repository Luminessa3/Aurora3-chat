'use strict';

/* Aurora admin console: users, groups, conversations, moderation, settings */

A.admin = A.admin || {};

(function () {
  const TABS = [
    { id: 'users', label: A.t("用户管理"), icon: 'i-users' },
    { id: 'invites', label: A.t("邀请码"), icon: 'i-plus' },
    { id: 'groups', label: A.t("群组管理"), icon: 'i-hash' },
    { id: 'conversations', label: A.t("会话监察"), icon: 'i-chat' },
    { id: 'messages', label: A.t("内容审核"), icon: 'i-shield' },
    { id: 'reports', label: A.t("举报处理"), icon: 'i-flag' },
    { id: 'broadcast', label: A.t("系统公告"), icon: 'i-megaphone' },
    { id: 'audit', label: A.t("操作日志"), icon: 'i-clock' },
    { id: 'ops', label: A.t("系统运维"), icon: 'i-activity' },
    { id: 'settings', label: A.t("系统设置"), icon: 'i-edit' },
  ];
  A.admin.TABS = TABS;

  const loading = (text) => `<div class="empty-state"><div class="empty-ico"><svg><use href="#i-clock"/></svg></div><h3>${text || A.t("加载中")}</h3><p>${A.t("正在读取最新数据…")}</p></div>`;
  const errorBox = (message, retry) => `<div class="empty-state"><div class="empty-ico"><svg><use href="#i-bell"/></svg></div><h3>${A.t("请求失败")}</h3><p>${A.esc(A.t(message))}</p><button class="btn-accent" data-action="${retry || 'admin-retry'}">${A.t("重试")}</button></div>`;
  const roleBadge = (role) => (role === 'admin' ? "<span class=\"tag admin\">" + A.t("管理员") + "</span>" : "<span class=\"tag\">" + A.t("用户") + "</span>");
  const statusBadge = (banned) => (banned ? "<span class=\"tag danger\">" + A.t("已封禁") + "</span>" : "<span class=\"tag ok\">" + A.t("正常") + "</span>");
  const cellUser = (u) => `<div class="cell-user">${A.avatarHtml(u)}<div><b>${A.esc(u.nickname)}</b><small>@${A.esc(u.username)}</small></div></div>`;

  A.admin.render = async function () {
    if (!A.state.me || A.state.me.role !== 'admin') {
      document.getElementById('adminPanel').innerHTML = "<div class=\"admin-panel\"><div class=\"empty-state\"><h3>" + A.t("无权访问") + "</h3><p>" + A.t("当前账号不是管理员。") + "</p></div></div>";
      return;
    }
    document.getElementById('app').classList.add('admin-mode');
    const panel = document.getElementById('adminPanel');
    panel.innerHTML = `
      <div class="admin-panel" id="adminScroll">
        <div class="admin-head">
          <div>
            <h1>${A.t("管理控制台")}</h1>
            <p>${A.t("掌握社区脉动，守护每一次对话的秩序。")}</p>
          </div>
          <div class="admin-head-actions">
            <span class="admin-live"><i></i>${A.t("实时同步")}</span>
            <button class="btn-ghost btn-sm" data-action="admin-refresh">${A.t("刷新数据")}</button>
          </div>
        </div>
        <div id="adminStats">${loading(A.t("统计数据"))}</div>
        <div class="admin-tabs" id="adminTabs"></div>
        <div class="admin-content" id="adminContent">${loading(A.t("管理面板"))}</div>
      </div>`;
    A.admin.renderTabs();
    await A.admin.loadStats();
    A.admin.setTab(A.state.adminTab || 'users');
  };

  A.admin.renderTabs = function () {
    const el = document.getElementById('adminTabs');
    if (!el) return;
    el.innerHTML = TABS.map(
      (t) => `<button class="${A.state.adminTab === t.id ? 'active' : ''}" data-action="admin-tab" data-tab="${t.id}"><svg><use href="#${t.icon}"/></svg>${t.label}</button>`
    ).join('');
  };

  A.admin.setTab = async function (tab, force) {
    if (!TABS.some((t) => t.id === tab)) tab = 'users';
    // 离开「会话监察」标签时清掉正在查看的会话；停留在该标签刷新时保留
    if (tab !== 'conversations' || A.state.adminTab !== 'conversations') A.state.adminConvId = '';
    A.state.adminTab = tab;
    A.admin.renderTabs();
    A.nav.sync();
    const content = document.getElementById('adminContent');
    if (!content) return;
    content.innerHTML = loading(A.t("加载中"));
    try {
      if (tab === 'users') await A.admin.loadUsers(A.state.adminUserQ || '');
      else if (tab === 'invites') await A.admin.loadInvites();
      else if (tab === 'groups') await A.admin.loadGroups(A.state.adminGroupQ || '');
      else if (tab === 'conversations') {
        await A.admin.loadConversations(A.state.adminConvQ || '');
        if (A.state.adminConvId) A.admin.loadConversationMessages(A.state.adminConvId);
      } else if (tab === 'messages') await A.admin.loadMessages(A.state.adminMsgQ || '', A.state.adminMsgConv || '', A.state.adminMsgStatus || '', A.state.adminMsgFrom || '', A.state.adminMsgTo || '');
      else if (tab === 'broadcast') await A.admin.loadBroadcast();
      else if (tab === 'reports') await A.admin.loadReports(A.state.adminReportStatus || 'pending');
      else if (tab === 'audit') await A.admin.loadAudit();
      else if (tab === 'ops') await A.admin.loadOps();
      else if (tab === 'settings') await A.admin.loadSettings();
    } catch (err) {
      content.innerHTML = errorBox(err.message, 'admin-retry');
    }
  };

  A.admin.loadStats = async function () {
    const box = document.getElementById('adminStats');
    if (!box) return;
    try {
      const data = await A.api('GET', '/api/admin/stats');
      const s = data.stats;
      const cards = [
        [A.t("用户总数"), s.users, `${A.t("近 7 日 +{1}", s.newUsers7)}`, 'i-users'],
        [A.t("当前在线"), s.online, `${A.t("管理员 {1} 人", s.adminUsers)}`, 'i-chat'],
        [A.t("消息总量"), s.messages, `${A.t("公告 {1} 条", s.announcements)}`, 'i-send'],
        [A.t("群组总数"), s.groups, `${A.t("待处理申请 {1}", s.pendingRequests)}`, 'i-hash'],
        [A.t("封禁用户数"), s.bannedUsers, `${A.t("待处理举报 {1} 条 · 黑名单 {2} 对", s.pendingReports || 0, s.blockedPairs || 0)}`, 'i-ban'],
        [A.t("好友关系"), s.friendships, `${A.t("成员上限 {1}", A.state.settings ? A.state.settings.maxGroupSize : 200)}`, 'i-user-plus'],
      ];
      const perDay = Array.isArray(s.messagesPerDay) ? s.messagesPerDay : [];
      const userPerDay = Array.isArray(s.usersPerDay) ? s.usersPerDay : [];
      const topGroups = Array.isArray(s.topGroups) ? s.topGroups : [];
      const max = Math.max(1, ...perDay.map((d) => d.count));
      const bars = perDay
        .map(
          (d) => `<div class="chart-bar" title="${A.esc(A.t("{1} · {2} 条", d.date, d.count))}"><em>${d.count}</em><i style="height:${Math.max(4, Math.round((d.count / max) * 90))}px"></i><span>${d.date}</span></div>`
        )
        .join('');
      const userMax = Math.max(1, ...userPerDay.map((d) => d.count));
      const userBars = userPerDay
        .map(
          (d) => `<div class="chart-bar" title="${A.esc(A.t("{1} · {2} 人", d.date, d.count))}"><em>${d.count}</em><i style="height:${Math.max(4, Math.round((d.count / userMax) * 90))}px"></i><span>${d.date}</span></div>`
        )
        .join('');
      const groups = topGroups.length
        ? topGroups
            .map(
              (g) =>
                `<div class="top-group">${A.groupAvatarHtml(g.name, g.avatar, undefined, g.avatarUrl)}<b>${A.esc(g.name)}</b><span>${A.t("{1} 条 · {2} 人", g.messageCount, g.memberCount)}</span></div>`
            )
            .join('')
        : "<p class=\"muted\">" + A.t("还没有群组数据。") + "</p>";
      box.innerHTML = `
        <div class="stat-grid">
          ${cards.map(([label, value, sub, icon]) => `<div class="stat-card"><span class="stat-ico"><svg><use href="#${icon}"/></svg></span><div><div class="stat-label">${label}</div><div class="stat-value">${value}</div><div class="stat-sub">${sub}</div></div></div>`).join('')}
        </div>
        <div class="admin-grid stats-grid">
          <div class="admin-card"><h3>${A.t("近 7 日消息趋势")}</h3><div class="chart">${bars}</div></div>
          <div class="admin-card"><h3>${A.t("近 7 日新增用户")}</h3><div class="chart">${userBars}</div></div>
          <div class="admin-card"><h3>${A.t("活跃群组")}</h3>${groups}</div>
        </div>`;
    } catch (err) {
      box.innerHTML = errorBox(err.message, 'admin-refresh');
    }
  };

  /* ---------------- invites ---------------- */
  A.admin.loadInvites = async function () {
    const content = document.getElementById('adminContent');
    if (!content) return;
    const data = await A.api('GET', '/api/admin/invites');
    const invites = data.invites || [];
    const rows = invites.length
      ? invites
          .map((i) => {
            const stateMap = {
              valid: "<span class=\"tag ok\">" + A.t("可用") + "</span>",
              disabled: "<span class=\"tag danger\">" + A.t("已停用") + "</span>",
              expired: "<span class=\"tag warn\">" + A.t("已过期") + "</span>",
              exhausted: "<span class=\"tag\">" + A.t("已用完") + "</span>",
            };
            const state = stateMap[i.status] || "<span class=\"tag ok\">" + A.t("可用") + "</span>";
            const names = i.usedBy && i.usedBy.length ? i.usedBy.map((u) => A.esc(u.nickname)).join('、') : '';
            return `<tr>
              <td><code class="invite-code">${A.esc(i.code)}</code></td>
              <td>${i.uses} / ${i.maxUses}${i.remaining ? `<small class="invite-used">${A.t("剩余 {1} 次", i.remaining)}</small>` : ''}${names ? `<small class="invite-used">${names}</small>` : ''}</td>
              <td class="muted">${i.expiresAt ? A.fmtDateTime(i.expiresAt) : A.t("永久")}</td>
              <td>${state}</td>
              <td class="muted">${A.esc(i.createdBy || '—')}</td>
              <td><div class="row-actions">
                <button class="table-btn" data-action="admin-invite-copy" data-code="${A.esc(i.code)}">${A.t("复制")}</button>
                <button class="table-btn" data-action="admin-invite-toggle" data-code="${A.esc(i.code)}" data-disabled="${i.disabled ? '1' : '0'}">${i.disabled ? A.t("启用") : A.t("停用")}</button>
                <button class="table-btn danger" data-action="admin-invite-delete" data-code="${A.esc(i.code)}">${A.t("删除")}</button>
              </div></td>
            </tr>`;
          })
          .join('')
      : "<tr><td colspan=\"6\"><div class=\"empty-state\"><div class=\"empty-ico\"><svg><use href=\"#i-plus\"/></svg></div><h3>" + A.t("还没有邀请码") + "</h3><p>" + A.t("在上方生成后发给朋友即可。") + "</p></div></td></tr>";
    content.innerHTML = `
      <div class="admin-card">
        <h3>${A.t("生成邀请码")}</h3>
        <div class="invite-form">
          <label class="field"><span>${A.t("数量")}</span><input id="inviteCount" type="number" min="1" max="20" value="1"></label>
          <label class="field"><span>${A.t("每码可用次数")}</span><input id="inviteMax" type="number" min="1" max="1000" value="1"></label>
          <label class="field"><span>${A.t("有效期（天，0 为永久）")}</span><input id="inviteDays" type="number" min="0" max="365" value="0"></label>
          <button class="btn-accent" data-action="admin-invite-create">${A.t("生成邀请码")}</button>
        </div>
        <p class="muted invite-hint">${A.t("使用邀请码注册无需邮箱验证；填写邮箱仍会收到欢迎邮件。")}</p>
      </div>
      <div class="table-wrap">
        <table class="admin-table">
          <thead><tr><th>${A.t("邀请码")}</th><th>${A.t("使用情况")}</th><th>${A.t("有效期")}</th><th>${A.t("状态")}</th><th>${A.t("创建人")}</th><th>${A.t("操作")}</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  };

  A.admin.createInvites = async function () {
    const count = Number(document.getElementById('inviteCount').value) || 1;
    const maxUses = Number(document.getElementById('inviteMax').value) || 1;
    const expiresInDays = Number(document.getElementById('inviteDays').value) || 0;
    try {
      const data = await A.api('POST', '/api/admin/invites', { count, maxUses, expiresInDays });
      A.toast(A.t("已生成 ") + data.invites.length + A.t(" 个邀请码"), 'ok');
      await A.admin.loadInvites();
      A.admin.loadStats();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.copyInvite = function (code) {
    const text = String(code || '');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => A.toast(A.t("邀请码已复制"), 'ok'),
        () => A.toast(text, 'ok')
      );
    } else {
      A.toast(text, 'ok');
    }
  };

  A.admin.toggleInvite = async function (code, disabled) {
    try {
      await A.api('PATCH', '/api/admin/invites/' + encodeURIComponent(code), { disabled });
      await A.admin.loadInvites();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.deleteInvite = function (code) {
    A.confirm({
      title: A.t("删除邀请码"),
      text: A.t("删除后该邀请码将立即失效，已注册的账号不受影响。"),
      okText: A.t("删除"),
      danger: true,
      onOk: async () => {
        try {
          await A.api('DELETE', '/api/admin/invites/' + encodeURIComponent(code));
          await A.admin.loadInvites();
          A.admin.loadStats();
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };

  /* ---------------- users ---------------- */
  A.admin.loadUsers = async function (q) {
    const content = document.getElementById('adminContent');
    if (!content) return;
    A.state.adminUserQ = q || '';
    const active = document.activeElement && document.activeElement.id === 'adminUserSearch' ? document.activeElement : null;
    const pos = active ? active.selectionStart : null;
    try {
      const data = await A.api('GET', '/api/admin/users' + (q ? '?q=' + A.encQ(q) : ''));
      const role = A.state.adminUserRole || '';
      const status = A.state.adminUserStatus || 'all';
      const users = data.users.filter((u) => {
        if (role && u.role !== role) return false;
        if (status === 'banned') return !!u.banned;
        if (status === 'online') return !!u.online;
        if (status === 'unverified') return !!u.email && !u.emailVerified;
        if (status === 'noemail') return !u.email;
        return true;
      });
      const sel = A.state.adminUserSel || (A.state.adminUserSel = new Set());
      content.innerHTML = `
        <div class="admin-toolbar">
          <div class="search-box"><svg><use href="#i-search"/></svg><input id="adminUserSearch" value="${A.esc(q)}" placeholder="${A.esc(A.t("搜索昵称、用户名或邮箱"))}"></div>
          <select id="adminUserRole">
            <option value="">${A.t("全部角色")}</option>
            <option value="admin"${role === 'admin' ? ' selected' : ''}>${A.t("管理员")}</option>
            <option value="user"${role === 'user' ? ' selected' : ''}>${A.t("普通用户")}</option>
          </select>
          <select id="adminUserStatus">
            <option value="all"${status === 'all' ? ' selected' : ''}>${A.t("全部状态")}</option>
            <option value="online"${status === 'online' ? ' selected' : ''}>${A.t("当前在线")}</option>
            <option value="banned"${status === 'banned' ? ' selected' : ''}>${A.t("已封禁")}</option>
            <option value="unverified"${status === 'unverified' ? ' selected' : ''}>${A.t("未验证邮箱")}</option>
            <option value="noemail"${status === 'noemail' ? ' selected' : ''}>${A.t("未绑定邮箱")}</option>
          </select>
          <button class="btn-accent btn-sm" data-action="admin-create-user">${A.t("新建用户")}</button>
          <button class="btn-ghost btn-sm" data-action="admin-export-data" data-type="users">${A.t("导出 CSV")}</button>
          <span class="table-count">${A.t("{1} 位用户", users.length)}</span>
        </div>
        <div class="batch-bar hidden" id="adminBatchBar">
          <b id="adminBatchCount">${A.t("已选 0 人")}</b>
          <span class="batch-hint">${A.t("仅对普通用户生效，管理员会被跳过")}</span>
          <span class="spacer"></span>
          <button class="btn-ghost btn-sm" data-action="admin-batch" data-mode="ban">${A.t("批量封禁")}</button>
          <button class="btn-ghost btn-sm" data-action="admin-batch" data-mode="unban">${A.t("批量解封")}</button>
          <button class="btn-ghost btn-sm danger-text" data-action="admin-batch" data-mode="delete">${A.t("批量删除")}</button>
        </div>
        <div class="table-wrap">
          <table class="admin-table">
            <thead><tr><th class="check-cell"><input type="checkbox" id="adminUserAll" title="${A.esc(A.t("全选当前列表"))}"></th><th>${A.t("用户")}</th><th>${A.t("邮箱")}</th><th>${A.t("角色")}</th><th>${A.t("状态")}</th><th>${A.t("消息")}</th><th>${A.t("好友")}</th><th>${A.t("群组")}</th><th>${A.t("加入时间")}</th><th>${A.t("操作")}</th></tr></thead>
            <tbody>
              ${users
                .map(
                  (u) => `<tr>
                    <td class="check-cell"><input type="checkbox" class="admin-user-check" value="${u.id}"${sel.has(u.id) ? ' checked' : ''} title="${A.esc(A.t("选择 {1}", A.esc(u.nickname)))}"></td>
                    <td>${cellUser(u)}</td>
                    <td class="muted">${u.email ? A.esc(u.email) + (u.emailVerified ? "  <span class=\"tag ok\">" + A.t("已验证") + "</span>" : "  <span class=\"tag warn\">" + A.t("未验证") + "</span>") : "<span class=\"muted\">" + A.t("未绑定") + "</span>"}</td>
                    <td>${roleBadge(u.role)}</td>
                    <td>${statusBadge(u.banned)}</td>
                    <td>${u.messageCount}</td>
                    <td>${u.friendCount}</td>
                    <td>${u.groupCount}</td>
                    <td class="muted">${A.fmtDate(u.createdAt)}</td>
                    <td>
                      <div class="row-actions">
                        <button class="table-btn" data-action="admin-user-detail" data-id="${u.id}">${A.t("详情")}</button>
                        ${
                          u.id === A.state.me.id
                            ? "<span class=\"table-note\">" + A.t("本人") + "</span>"
                            : `<button class="table-btn" data-action="admin-ban" data-id="${u.id}" data-banned="${u.banned ? '1' : '0'}">${u.banned ? A.t("解封") : A.t("封禁")}</button>
                               <button class="table-btn danger" data-action="admin-delete-user" data-id="${u.id}">${A.t("删除")}</button>`
                        }
                      </div>
                    </td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
          ${users.length ? '' : "<div class=\"empty-state\"><div class=\"empty-ico\"><svg><use href=\"#i-users\"/></svg></div><h3>" + A.t("没有匹配的用户") + "</h3><p>" + A.t("试试调整搜索词或筛选条件。") + "</p></div>"}
        </div>`;
      const boxes = Array.from(content.querySelectorAll('.admin-user-check'));
      const allBox = document.getElementById('adminUserAll');
      const syncAll = () => {
        if (allBox) allBox.checked = users.length > 0 && users.every((u) => sel.has(u.id));
        A.admin.updateBatchBar();
      };
      boxes.forEach((box) =>
        box.addEventListener('change', () => {
          if (box.checked) sel.add(box.value);
          else sel.delete(box.value);
          syncAll();
        })
      );
      if (allBox) {
        allBox.addEventListener('change', () => {
          users.forEach((u) => {
            if (allBox.checked) sel.add(u.id);
            else sel.delete(u.id);
          });
          boxes.forEach((box) => (box.checked = allBox.checked));
          syncAll();
        });
      }
      syncAll();
      const search = document.getElementById('adminUserSearch');
      if (search && active) {
        search.focus();
        if (pos !== null) search.setSelectionRange(pos, pos);
      }
    } catch (err) {
      if (q) return A.toast(err.message, 'err');
      content.innerHTML = errorBox(err.message, 'admin-retry');
    }
  };

  A.admin.updateBatchBar = function () {
    const sel = A.state.adminUserSel || new Set();
    const bar = document.getElementById('adminBatchBar');
    const count = document.getElementById('adminBatchCount');
    if (count) count.textContent = A.t("已选 ") + sel.size + A.t(" 人");
    if (bar) bar.classList.toggle('hidden', sel.size === 0);
  };

  A.admin.runBatch = function (mode) {
    const ids = Array.from(A.state.adminUserSel || []);
    if (!ids.length) return A.toast(A.t("请先选择用户"), 'err');
    const labels = { ban: A.t("封禁"), unban: A.t("解封"), delete: A.t("删除") };
    const run = async () => {
      try {
        const data = await A.api('POST', '/api/admin/users/batch', { action: mode, ids });
        A.state.adminUserSel = new Set();
        A.toast(A.t("{1}完成：{2} 个账号", labels[mode], data.done) + (data.skipped ? A.t("，跳过 {1} 个", data.skipped) : ''), 'ok');
        await A.admin.loadUsers(A.state.adminUserQ || '');
        A.admin.loadStats();
      } catch (err) {
        A.toast(err.message, 'err');
      }
    };
    if (mode === 'delete') {
      A.confirm({
        title: A.t("批量删除用户"),
        text: A.t("将永久删除选中的 ") + ids.length + A.t(" 个账号及其消息与好友关系，操作不可恢复。"),
        okText: A.t("永久删除"),
        danger: true,
        onOk: run,
      });
    } else {
      run();
    }
  };

  A.admin.openCreateUser = function () {
    A.openModal(`
      <div class="modal-head"><div><h3>${A.t("新建用户")}</h3><p>${A.t("直接创建账号，可指定为管理员。")}</p></div><button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button></div>
      <div class="form-grid">
        <label class="field"><span>${A.t("用户名")}</span><input id="adminNewUsername" maxlength="20" placeholder="${A.esc(A.t("3-20 位字母、数字或下划线"))}"></label>
        <label class="field"><span>${A.t("昵称")}</span><input id="adminNewNickname" maxlength="24" placeholder="${A.esc(A.t("展示名称"))}"></label>
        <label class="field"><span>${A.t("初始密码")}</span><input id="adminNewUserPassword" type="password" maxlength="72" placeholder="${A.esc(A.t("至少 6 位"))}"></label>
        <label class="field"><span>${A.t("角色")}</span><select id="adminNewRole"><option value="user">${A.t("普通用户")}</option><option value="admin">${A.t("管理员")}</option></select></label>
      </div>
      <div class="modal-actions"><button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button><button class="btn-primary" data-action="admin-create-user-confirm">${A.t("创建账号")}</button></div>`);
  };

  A.admin.createUser = async function () {
    const username = ((document.getElementById('adminNewUsername') || {}).value || '').trim();
    const nickname = ((document.getElementById('adminNewNickname') || {}).value || '').trim();
    const password = (document.getElementById('adminNewUserPassword') || {}).value || '';
    const role = (document.getElementById('adminNewRole') || {}).value || 'user';
    try {
      await A.api('POST', '/api/admin/users', { username, nickname, password, role });
      A.closeModal();
      A.toast(A.t("账号已创建"), 'ok');
      await A.admin.loadUsers(A.state.adminUserQ || '');
      A.admin.loadStats();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.openUserDetail = async function (id) {
    try {
      const data = await A.api('GET', '/api/admin/users/' + encodeURIComponent(id));
      const u = data.user;
      const roleOptions = '<option value="user"' + (u.role === 'user' ? ' selected' : '') + ">" + A.t("普通用户") + "</option><option value=\"admin\"" + (u.role === 'admin' ? ' selected' : '') + ">" + A.t("管理员") + "</option>";
      const friends = data.friends.length
        ? data.friends.map((f) => `<span class="chip">${A.esc(f.nickname)}</span>`).join('')
        : "<span class=\"muted\">" + A.t("暂无好友") + "</span>";
      const groups = data.groups.length
        ? data.groups.map((g) => `<span class="chip">${A.t("{1} · {2}人", A.esc(g.name), g.memberCount)}</span>`).join('')
        : "<span class=\"muted\">" + A.t("未加入群组") + "</span>";
      const recent = data.recentMessages.length
        ? data.recentMessages
            .slice(0, 6)
            .map(
              (m) =>
                `<div class="audit-item"><div class="audit-text"><b>${A.esc(m.conversationTitle)}</b><span>${A.esc(m.deleted ? A.t("消息已删除") : m.text.slice(0, 60))}</span></div><time>${A.fmtDateTime(m.createdAt)}</time></div>`
            )
            .join('')
        : "<p class=\"muted\">" + A.t("还没有发言记录。") + "</p>";
      A.openModal(
        `
        <div class="modal-head">
          <div><h3>${A.t("用户详情")}</h3><p>${A.t("{1} · {2} 加入", A.esc(u.username), A.fmtDateTime(u.createdAt))}</p></div>
          <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
        </div>
        <div class="admin-user-hero">
          ${A.avatarHtml(u, 'profile-avatar')}
          <div><h3>${A.esc(u.nickname)}</h3><div class="username">@${A.esc(u.username)}</div>
            <div class="chip-row">${roleBadge(u.role)}${statusBadge(u.banned)}${u.online ? "<span class=\"tag ok\">" + A.t("在线") + "</span>" : "<span class=\"tag\">" + A.t("离线") + "</span>"}</div>
          </div>
        </div>
        <div class="admin-card" style="margin-bottom:16px"><h3>${A.t("账号信息")}</h3>
          <div class="mini-stats">
            <span><b>${u.email ? A.esc(u.email) : A.t("未绑定")}</b>${A.t("注册邮箱")}</span>
            <span><b>${u.email ? (u.emailVerified ? A.t("已验证") : A.t("未验证")) : '—'}</b>${A.t("邮箱状态")}</span>
            <span><b>${u.inviteCode ? A.t("邀请码") : u.email ? A.t("邮箱注册") : A.t("后台创建")}</b>${A.t("注册方式")}</span>
            <span><b>${A.fmtDateTime(u.lastSeen || u.createdAt)}</b>${A.t("最后活跃")}</span>
            <span><b>${u.lastLoginAt ? A.fmtDateTime(u.lastLoginAt) : A.t("从未登录")}</b>${A.t("最后登录")}</span>
            <span><b>${u.lastLoginIp ? A.esc(u.lastLoginIp) : '—'}</b>${A.t("登录 IP")}</span>
            <span><b>${A.t("{1} 个", u.sessionCount || 0)}</b>${A.t("活跃会话")}</span>
          </div>
        </div>
        <div class="admin-card" style="margin-bottom:16px">
          <h3>${A.t("登录会话")}<span class="muted" style="font-weight:400;font-size:11px">${A.t("可单独下线某个设备")}</span></h3>
          <div class="session-list" id="adminSessionList"><div class="session-empty">${A.t("正在加载会话…")}</div></div>
        </div>
        <div class="admin-detail-grid">
          <div class="admin-card"><h3>${A.t("数据概览")}</h3><div class="mini-stats"><span><b>${u.messageCount}</b>${A.t("累计消息")}</span><span><b>${u.friendCount}</b>${A.t("好友")}</span><span><b>${u.groupCount}</b>${A.t("群组")}</span></div></div>
          <div class="admin-card"><h3>${A.t("关联关系")}</h3><div class="chip-row">${friends}</div><div class="chip-row" style="margin-top:10px">${groups}</div></div>
        </div>
        <div class="admin-card" style="margin-bottom:16px"><h3>${A.t("近期发言")}</h3>${recent}</div>
        <div class="form-grid">
          <label class="field"><span>${A.t("昵称")}</span><input id="adminEditNickname" maxlength="24" value="${A.esc(u.nickname)}"></label>
          <label class="field"><span>${A.t("邮箱")}</span><input id="adminEditEmail" type="email" maxlength="120" value="${A.esc(u.email || '')}" placeholder="${A.esc(A.t("未绑定邮箱"))}"></label>
          <label class="field"><span>${A.t("角色")}</span><select id="adminEditRole">${roleOptions}</select></label>
          <label class="field"><span>${A.t("头像")}</span><select id="adminEditAvatar">${Array.from({ length: 8 }, (_, i) => `<option value="${i}"${u.avatar === i ? ' selected' : ''}>${A.t("头像 {1}", i + 1)}</option>`).join('')}</select></label>
          <label class="field"><span>${A.t("个性签名")}</span><input id="adminEditBio" maxlength="120" value="${A.esc(u.bio || '')}"></label>
        </div>
        <div class="modal-actions">
          <button class="btn-ghost" data-action="close-modal">${A.t("关闭")}</button>
          <button class="btn-primary" data-action="admin-save-user" data-id="${u.id}">${A.t("保存资料")}</button>
        </div>
        <div class="admin-divider"></div>
        <div class="admin-action-grid">
          <button class="btn-ghost" data-action="admin-view-user-messages" data-name="${A.esc(u.nickname)}">${A.t("消息记录")}</button>
          ${
            u.id !== A.state.me.id
              ? `<button class="btn-ghost" data-action="admin-reset-password" data-id="${u.id}">${A.t("重置密码")}</button>
                 <button class="btn-ghost" data-action="admin-recovery-code" data-id="${u.id}">${A.t("生成恢复码")}</button>
                 ${u.email ? `<button class="btn-ghost" data-action="admin-resend-welcome" data-id="${u.id}">${A.t("重发欢迎邮件")}</button>` : ''}
                 <button class="btn-ghost" data-action="admin-force-logout" data-id="${u.id}">${A.t("强制下线")}</button>
                 <button class="btn-ghost" data-action="admin-ban" data-id="${u.id}" data-banned="${u.banned ? '1' : '0'}">${u.banned ? A.t("解封账号") : A.t("封禁账号")}</button>
                 <button class="btn-ghost danger-text" data-action="admin-delete-user" data-id="${u.id}">${A.t("删除账号")}</button>`
              : "<p class=\"muted\">" + A.t("不能对自己执行封禁、删除、下线等操作。") + "</p>"
          }
        </div>
        <div class="admin-divider"></div>
        <label class="field"><span>${A.t("以管理员身份发送私信")}</span><div class="inline-form"><input id="adminDmText" maxlength="1000" placeholder="${A.esc(A.t("输入私信内容…"))}"><button class="btn-accent" data-action="admin-send-dm" data-id="${u.id}">${A.t("发送")}</button></div></label>`,
        'modal-lg'
      );
      const loadUserSessions = async () => {
        const box = document.getElementById('adminSessionList');
        if (!box) return;
        try {
          const sd = await A.api('GET', '/api/admin/users/' + encodeURIComponent(u.id) + '/sessions');
          const sessions = sd.sessions || [];
          if (!document.getElementById('adminSessionList')) return;
          box.innerHTML = sessions.length
            ? sessions
                .map(
                  (s) => `<div class="session-row ${s.current ? 'current' : ''}">
                    <div class="session-main"><b>${A.esc(A.deviceLabel(s.ua))}</b><small>${A.esc(s.ip || A.t("IP 未知"))} · ${A.esc(A.fmtDateTime(s.createdAt))}</small></div>
                    <button class="btn-ghost btn-sm" data-admin-session="${A.esc(s.id)}">${A.t("下线")}</button>
                  </div>`
                )
                .join('')
            : "<div class=\"session-empty\">" + A.t("没有活跃会话") + "</div>";
          box.querySelectorAll('[data-admin-session]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              btn.disabled = true;
              try {
                await A.api('DELETE', '/api/admin/users/' + encodeURIComponent(u.id) + '/sessions/' + encodeURIComponent(btn.dataset.adminSession));
                A.toast(A.t("该会话已下线"), 'ok');
                loadUserSessions();
              } catch (err) {
                A.toast(err.message, 'err');
                btn.disabled = false;
              }
            });
          });
        } catch (err) {
          box.innerHTML = "<div class=\"session-empty\">" + A.t("会话加载失败") + "</div>";
        }
      };
      loadUserSessions();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.viewUserMessages = function (name) {
    A.closeModal();
    A.state.adminMsgQ = String(name || '').trim();
    A.state.adminMsgConv = '';
    A.state.adminMsgStatus = '';
    A.admin.setTab('messages', true);
  };

  A.admin.saveUserProfile = async function (id) {
    const nickname = (document.getElementById('adminEditNickname') || {}).value || '';
    const bio = (document.getElementById('adminEditBio') || {}).value || '';
    const avatar = Number((document.getElementById('adminEditAvatar') || {}).value || 0);
    const role = (document.getElementById('adminEditRole') || {}).value || 'user';
    const email = ((document.getElementById('adminEditEmail') || {}).value || '').trim();
    try {
      await A.api('PATCH', '/api/admin/users/' + encodeURIComponent(id), { nickname, bio, avatar, role, email });
      A.toast(A.t("用户资料已更新"), 'ok');
      A.closeModal();
      await A.admin.loadUsers(A.state.adminUserQ || '');
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.resendWelcome = async function (id) {
    try {
      await A.api('POST', '/api/admin/users/' + encodeURIComponent(id) + '/welcome-email', {});
      A.toast(A.t("欢迎邮件已开始发送"), 'ok');
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.generateRecoveryCode = async function (id) {
    try {
      const data = await A.api('POST', '/api/admin/users/' + encodeURIComponent(id) + '/recovery-code', {});
      A.openModal(`
        <div class="modal-head"><div><h3>${A.t("账号恢复码")}</h3><p>${A.t("请通过安全渠道告知用户，24 小时内有效，可用于重置密码。")}</p></div><button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button></div>
        <div class="recovery-code-box">
          <code id="recoveryCodeText">${A.esc(data.code)}</code>
          <button class="btn-accent btn-sm" data-action="admin-copy-recovery">${A.t("复制")}</button>
        </div>
        <p class="muted">${A.t("用户在登录页点击「忘记密码？」并输入用户名后，会看到联系管理员的提示；把恢复码通过安全渠道发给用户，用户填写后即可设置新密码。")}</p>`);
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.copyRecoveryCode = function () {
    const el = document.getElementById('recoveryCodeText');
    const code = el ? el.textContent : '';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(() => A.toast(A.t("恢复码已复制"), 'ok'), () => A.toast(code, 'ok'));
    } else {
      A.toast(code, 'ok');
    }
  };

  A.admin.resetPassword = function (id) {
    A.openModal(`
      <div class="modal-head"><div><h3>${A.t("重置密码")}</h3><p>${A.t("重置后该用户的所有登录状态会立即失效。")}</p></div><button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button></div>
      <label class="field"><span>${A.t("新密码")}</span><input id="adminNewPassword" type="password" maxlength="72" placeholder="${A.esc(A.t("至少 6 位"))}"></label>
      <div class="modal-actions"><button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button><button class="btn-primary" data-action="admin-reset-password-confirm" data-id="${id}">${A.t("重置密码")}</button></div>`);
  };

  A.admin.resetPasswordConfirm = async function (id) {
    const password = (document.getElementById('adminNewPassword') || {}).value || '';
    if (password.length < 6) return A.toast(A.t("密码至少 6 位"), 'err');
    try {
      await A.api('POST', '/api/admin/users/' + encodeURIComponent(id) + '/reset-password', { password });
      A.closeModal();
      A.toast(A.t("密码已重置，该用户已被强制下线"), 'ok');
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.forceLogout = function (id) {
    A.confirm({
      title: A.t("强制下线"),
      text: A.t("该用户的所有登录状态将被清除，需要重新登录。"),
      okText: A.t("强制下线"),
      onOk: async () => {
        try {
          await A.api('POST', '/api/admin/users/' + encodeURIComponent(id) + '/logout');
          A.toast(A.t("用户已强制下线"), 'ok');
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };

  A.admin.sendDM = async function (id) {
    const input = document.getElementById('adminDmText');
    const text = input ? input.value.trim() : '';
    if (!text) return A.toast(A.t("请输入私信内容"), 'err');
    try {
      await A.api('POST', '/api/admin/users/' + encodeURIComponent(id) + '/message', { text });
      input.value = '';
      A.toast(A.t("私信已发送"), 'ok');
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.banUser = async function (userId, banned) {
    try {
      await A.api('POST', '/api/admin/users/' + encodeURIComponent(userId) + '/ban', { banned: !banned });
      A.toast(banned ? A.t("用户已解封") : A.t("用户已封禁"), 'ok');
      A.closeModal();
      await A.admin.loadUsers(A.state.adminUserQ || '');
      A.admin.loadStats();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.deleteUser = function (userId) {
    A.confirm({
      title: A.t("删除用户"),
      text: A.t("好友关系、群组成员身份与全部消息都会被移除，此操作不可恢复。"),
      okText: A.t("永久删除"),
      danger: true,
      onOk: async () => {
        try {
          await A.api('DELETE', '/api/admin/users/' + encodeURIComponent(userId));
          A.closeModal();
          A.toast(A.t("用户已删除"), 'ok');
          await A.admin.loadUsers(A.state.adminUserQ || '');
          A.admin.loadStats();
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };

  /* ---------------- groups ---------------- */
  A.admin.loadGroups = async function (q) {
    const content = document.getElementById('adminContent');
    if (!content) return;
    A.state.adminGroupQ = q || '';
    const active = document.activeElement && document.activeElement.id === 'adminGroupSearch' ? document.activeElement : null;
    const pos = active ? active.selectionStart : null;
    try {
      const data = await A.api('GET', '/api/admin/groups' + (q ? '?q=' + A.encQ(q) : ''));
      const groups = data.groups;
      content.innerHTML = `
        <div class="admin-toolbar">
          <div class="search-box"><svg><use href="#i-search"/></svg><input id="adminGroupSearch" value="${A.esc(q)}" placeholder="${A.esc(A.t("搜索群名称"))}"></div>
          <button class="btn-accent" data-action="admin-create-group">${A.t("创建官方群组")}</button>
          <span class="table-count">${A.t("{1} 个群组", groups.length)}</span>
        </div>
        <div class="table-wrap">
          <table class="admin-table">
            <thead><tr><th>${A.t("群组")}</th><th>${A.t("群主")}</th><th>${A.t("成员")}</th><th>${A.t("消息")}</th><th>${A.t("创建时间")}</th><th>${A.t("操作")}</th></tr></thead>
            <tbody>
              ${groups
                .map(
                  (g) => `<tr>
                    <td><div class="cell-user">${A.groupAvatarHtml(g.name, g.avatar, undefined, g.avatarUrl)}<div><b>${A.esc(g.name)}</b><small>${A.t("{1} 位成员{2}", g.memberCount, g.announcementOnly ? " · <span class=\"tag admin\">" + A.t("仅公告") + "</span>" : '')}</small></div></div></td>
                    <td>${A.esc(g.ownerName || A.t("未知"))}</td>
                    <td>${g.memberCount}</td>
                    <td>${g.messageCount}</td>
                    <td class="muted">${A.fmtDate(g.createdAt)}</td>
                    <td><div class="row-actions">
                      <button class="table-btn" data-action="admin-group-detail" data-id="${g.id}">${A.t("详情")}</button>
                      <button class="table-btn" data-action="admin-group-announcement" data-id="${g.id}">${A.t("公告")}</button>
                      <button class="table-btn danger" data-action="admin-disband" data-id="${g.id}">${A.t("解散")}</button>
                    </div></td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
          ${groups.length ? '' : "<div class=\"empty-state\"><div class=\"empty-ico\"><svg><use href=\"#i-hash\"/></svg></div><h3>" + A.t("没有匹配的群组") + "</h3><p>" + A.t("试试其他搜索词，或创建一个官方群组。") + "</p></div>"}
        </div>`;
      const search = document.getElementById('adminGroupSearch');
      if (search && active) {
        search.focus();
        if (pos !== null) search.setSelectionRange(pos, pos);
      }
    } catch (err) {
      if (q) return A.toast(err.message, 'err');
      content.innerHTML = errorBox(err.message, 'admin-retry');
    }
  };

  A.admin.openCreateGroup = async function () {
    let users = [];
    try {
      const data = await A.api('GET', '/api/admin/users');
      users = data.users || [];
    } catch (err) {
      /* ignore */
    }
    A.openModal(`
      <div class="modal-head"><div><h3>${A.t("创建官方群组")}</h3><p>${A.t("由管理员创建，可邀请任意用户加入。")}</p></div><button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button></div>
      <label class="field"><span>${A.t("群名称")}</span><input id="adminGroupName" maxlength="24" placeholder="${A.esc(A.t("例如：官方公告"))}"></label>
      <label class="field"><span>${A.t("群简介")}</span><input id="adminGroupDesc" maxlength="120" placeholder="${A.esc(A.t("可选"))}"></label>
      <label class="check-row"><input type="checkbox" id="adminGroupAll"><span>${A.t("邀请全部非封禁用户")}</span></label>
      <div class="member-scroll">
        ${users
          .filter((u) => u.id !== A.state.me.id)
          .map((u) => `<label class="check-row"><input type="checkbox" class="admin-member-check" value="${u.id}">${A.avatarHtml(u)}<span>${A.esc(u.nickname)} <small>@${A.esc(u.username)}</small></span></label>`)
          .join('')}
      </div>
      <div class="modal-actions"><button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button><button class="btn-primary" data-action="admin-create-group-confirm">${A.t("创建群组")}</button></div>`, 'modal-lg');
  };

  A.admin.createGroup = async function () {
    const name = (document.getElementById('adminGroupName') || {}).value || '';
    const description = (document.getElementById('adminGroupDesc') || {}).value || '';
    const addAll = !!(document.getElementById('adminGroupAll') || {}).checked;
    const memberIds = Array.from(document.querySelectorAll('.admin-member-check:checked')).map((el) => el.value);
    if (!name.trim()) return A.toast(A.t("请输入群名称"), 'err');
    try {
      await A.api('POST', '/api/admin/groups', { name, description, addAll, memberIds });
      A.closeModal();
      A.toast(A.t("官方群组已创建"), 'ok');
      await A.admin.loadGroups(A.state.adminGroupQ || '');
      A.admin.loadStats();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.openGroupDetail = async function (id) {
    try {
      const data = await A.api('GET', '/api/admin/groups/' + encodeURIComponent(id));
      const g = data.group;
      const ownerOptions = g.members.map((u) => `<option value="${u.id}"${u.id === g.ownerId ? ' selected' : ''}>${A.esc(u.nickname)}</option>`).join('');
      const members = g.members
        .map(
          (u) => `<div class="member-row">${A.avatarHtml(u)}<b>${A.esc(u.nickname)}</b>${u.id === g.ownerId ? "<span class=\"owner-tag\">" + A.t("群主") + "</span>" : ''}${u.role === 'admin' ? "<span class=\"tag admin\">" + A.t("管理员") + "</span>" : ''}
            ${u.id !== g.ownerId ? `<button class="member-remove" data-action="admin-remove-member" data-group="${g.id}" data-user="${u.id}" title="${A.esc(A.t("移出群聊"))}"><svg><use href="#i-x"/></svg></button>` : ''}</div>`
        )
        .join('');
      const recent = data.recentMessages.length
        ? data.recentMessages
            .slice(-8)
            .map((m) => `<div class="audit-item"><div class="audit-text"><b>${A.esc(m.senderNickname)}</b><span>${A.esc(m.deleted ? A.t("消息已删除") : m.text.slice(0, 60))}</span></div><time>${A.fmtTime(m.createdAt)}</time></div>`)
            .join('')
        : "<p class=\"muted\">" + A.t("暂无消息。") + "</p>";
      A.openModal(`
        <div class="modal-head"><div><h3>${A.t("群组详情")}</h3><p>${A.t("{1} 位成员 · 创建于 {2}", g.members.length, A.fmtDate(g.createdAt))}</p></div><button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button></div>
        <div class="admin-user-hero">${A.groupAvatarHtml(g.name, g.avatar, 'profile-avatar', g.avatarUrl)}<div><h3>${A.esc(g.name)}</h3><div class="username">${A.esc(g.description || A.t("暂无简介"))}</div></div></div>
        <div class="form-grid">
          <label class="field"><span>${A.t("群名称")}</span><input id="adminGroupNameEdit" maxlength="24" value="${A.esc(g.name)}"></label>
          <label class="field"><span>${A.t("群主")}</span><select id="adminGroupOwner">${ownerOptions}</select></label>
          <label class="field" style="grid-column:1/-1"><span>${A.t("群简介")}</span><input id="adminGroupDescEdit" maxlength="120" value="${A.esc(g.description || '')}"></label>
        </div>
        <label class="switch-row" style="margin-bottom:14px"><div><b>${A.t("仅公告模式")}</b><span>${g.system || g.id === 'gnotice' ? A.t("官方群组固定开启，仅管理员可发言") : A.t("开启后只有管理员可以在群内发言")}</span></div><input type="checkbox" id="adminGroupAnnouncementOnly"${g.announcementOnly ? ' checked' : ''}${g.system || g.id === 'gnotice' ? ' disabled' : ''}></label>
        <div class="modal-actions"><button class="btn-ghost" data-action="close-modal">${A.t("关闭")}</button><button class="btn-primary" data-action="admin-save-group" data-id="${g.id}">${A.t("保存群信息")}</button></div>
        <div class="admin-divider"></div>
        <div class="admin-card"><h3>${A.t("成员")}</h3><div class="member-grid">${members}</div></div>
        <div class="admin-card" style="margin-top:14px"><h3>${A.t("发布群公告")}</h3><textarea class="input" id="adminGroupAnnouncement" rows="3" maxlength="500" placeholder="${A.esc(A.t("输入公告内容…"))}"></textarea><div class="modal-actions" style="margin-top:10px"><button class="btn-accent" data-action="admin-group-announcement-confirm" data-id="${g.id}">${A.t("发布群公告")}</button></div></div>
        <div class="admin-card" style="margin-top:14px"><h3>${A.t("近期消息")}</h3>${recent}</div>
        <div class="admin-divider"></div>
        <div class="admin-action-grid"><button class="btn-ghost" data-action="admin-disband" data-id="${g.id}">${A.t("解散群组")}</button></div>`, 'modal-lg');
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.saveGroup = async function (id) {
    const name = (document.getElementById('adminGroupNameEdit') || {}).value || '';
    const description = (document.getElementById('adminGroupDescEdit') || {}).value || '';
    const ownerId = (document.getElementById('adminGroupOwner') || {}).value;
    const announcementOnly = !!(document.getElementById('adminGroupAnnouncementOnly') || {}).checked;
    if (!name.trim()) return A.toast(A.t("请输入群名称"), 'err');
    try {
      await A.api('PATCH', '/api/admin/groups/' + encodeURIComponent(id), { name, description, ownerId, announcementOnly });
      A.toast(A.t("群信息已更新"), 'ok');
      A.closeModal();
      await A.admin.loadGroups(A.state.adminGroupQ || '');
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.removeMember = function (groupId, userId) {
    A.confirm({
      title: A.t("移出群聊"),
      text: A.t("确定将该成员移出群聊吗？"),
      okText: A.t("移出"),
      onOk: async () => {
        try {
          await A.api('DELETE', '/api/groups/' + encodeURIComponent(groupId) + '/members/' + encodeURIComponent(userId));
          A.closeModal();
          A.toast(A.t("成员已移出"), 'ok');
          A.admin.openGroupDetail(groupId);
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };

  A.admin.groupAnnouncement = function (groupId) {
    const el = document.getElementById('adminGroupAnnouncement');
    if (!el) {
      A.admin.openGroupDetail(groupId).then(() => {
        const textarea = document.getElementById('adminGroupAnnouncement');
        if (textarea) {
          textarea.focus();
          textarea.scrollIntoView({ block: 'center' });
        }
      });
      return;
    }
    const text = el.value.trim();
    if (!text) return A.toast(A.t("请输入公告内容"), 'err');
    A.api('POST', '/api/admin/groups/' + encodeURIComponent(groupId) + '/announcement', { text })
      .then(() => {
        A.toast(A.t("群公告已发布"), 'ok');
        el.value = '';
        A.admin.loadStats();
      })
      .catch((err) => A.toast(err.message, 'err'));
  };

  A.admin.disbandGroup = function (groupId) {
    A.confirm({
      title: A.t("解散群组"),
      text: A.t("群组与全部聊天记录将被永久删除。"),
      okText: A.t("永久解散"),
      danger: true,
      onOk: async () => {
        try {
          await A.api('DELETE', '/api/admin/groups/' + encodeURIComponent(groupId));
          A.closeModal();
          A.toast(A.t("群组已解散"), 'ok');
          await A.admin.loadGroups(A.state.adminGroupQ || '');
          A.admin.loadStats();
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };

  /* ---------------- conversations ---------------- */
  A.admin.loadConversations = async function (q) {
    const content = document.getElementById('adminContent');
    if (!content) return;
    A.state.adminConvQ = q || '';
    const active = document.activeElement && document.activeElement.id === 'adminConvSearch' ? document.activeElement : null;
    const pos = active ? active.selectionStart : null;
    try {
      const data = await A.api('GET', '/api/admin/conversations' + (q ? '?q=' + A.encQ(q) : ''));
      const list = data.conversations;
      const current = list.find((c) => c.id === A.state.adminConvId) || list[0];
      if (current) A.state.adminConvId = current.id;
      content.innerHTML = `
        <div class="admin-toolbar">
          <div class="search-box"><svg><use href="#i-search"/></svg><input id="adminConvSearch" value="${A.esc(q)}" placeholder="${A.esc(A.t("搜索会话"))}"></div>
          <span class="table-count">${A.t("{1} 个会话", list.length)}</span>
        </div>
        <div class="admin-split">
          <div class="conv-list-panel">
            ${list
              .map(
                (c) => `<button class="conv-item ${A.state.adminConvId === c.id ? 'active' : ''}" data-action="admin-open-conv" data-id="${c.id}">
                  ${c.type === 'group' ? A.groupAvatarHtml(c.title, c.avatar, undefined, c.avatarUrl) : A.avatarHtml({ avatar: c.avatar, nickname: c.title, avatarUrl: c.avatarUrl })}
                  <div class="conv-item-main"><b>${A.esc(c.title)}</b><span>${A.esc(c.subtitle || (c.type === 'group' ? A.t("群聊") : A.t("私聊")))}</span><em>${A.esc(c.lastMessage ? c.lastMessage.text : A.t("暂无消息"))}</em></div>
                  <span class="conv-count">${c.messageCount}</span>
                </button>`
              )
              .join('') || "<p class=\"muted\" style=\"padding:20px\">" + A.t("暂无会话。") + "</p>"}
          </div>
          <div class="conv-view-panel" id="adminConvView">${loading(A.t("会话"))}</div>
        </div>`;
      const search = document.getElementById('adminConvSearch');
      if (search && active) {
        search.focus();
        if (pos !== null) search.setSelectionRange(pos, pos);
      }
      if (current) await A.admin.loadConversationMessages(current.id);
      else document.getElementById('adminConvView').innerHTML = "<div class=\"empty-state\"><h3>" + A.t("暂无会话") + "</h3><p>" + A.t("还没有任何聊天记录。") + "</p></div>";
    } catch (err) {
      if (q) return A.toast(err.message, 'err');
      content.innerHTML = errorBox(err.message, 'admin-retry');
    }
  };

  A.admin.loadConversationMessages = async function (convId) {
    const box = document.getElementById('adminConvView');
    if (!box) return;
    A.state.adminConvId = convId;
    A.nav.sync();
    box.innerHTML = loading(A.t("会话消息"));
    try {
      const data = await A.api('GET', '/api/admin/conversations/' + encodeURIComponent(convId) + '/messages');
      const c = data.conversation;
      document.querySelectorAll('.conv-item').forEach((el) => el.classList.toggle('active', el.dataset.id === convId));
      const msgs = data.messages.length
        ? data.messages
            .map(
              (m) => `<div class="admin-msg ${m.senderId === A.state.me.id ? 'own' : ''} ${m.deleted ? 'deleted' : ''}">
                ${A.avatarHtml({ avatar: m.senderAvatar, nickname: m.senderNickname, avatarUrl: m.senderAvatarUrl })}
                <div class="admin-msg-body"><div class="admin-msg-head"><b>${A.esc(m.senderNickname)}</b><span>${A.fmtDateTime(m.createdAt)}</span>${m.announcement ? "<span class=\"tag admin\">" + A.t("公告") + "</span>" : ''}</div>
                  <p>${m.deleted ? A.t("消息已删除") : m.imageUrl ? A.t("[图片]") : A.esc(m.text)}</p>
                  <div class="admin-msg-actions"><button class="msg-action" data-action="admin-delete-message" data-id="${m.id}">${A.t("删除")}</button>${m.deleted ? `<button class="msg-action" data-action="admin-restore-message" data-id="${m.id}">${A.t("恢复")}</button>` : ''}</div>
                </div>
              </div>`
            )
            .join('')
        : "<p class=\"muted\">" + A.t("暂无消息。") + "</p>";
      box.innerHTML = `
        <div class="conv-view-head">
          ${c.type === 'group' ? A.groupAvatarHtml(c.title, c.avatar, undefined, c.avatarUrl) : A.avatarHtml({ avatar: c.avatar, nickname: c.title, avatarUrl: c.avatarUrl })}
          <div><h3>${A.esc(c.title)}</h3><p>${A.t("{1} · {2} 条消息", c.type === 'group' ? c.memberCount + A.t(" 位成员") : (c.withAdmin ? A.t("管理员私信会话") : A.t("用户私聊")) + (c.subtitle ? ' · ' + A.esc(c.subtitle) : ''), c.messageCount)}</p></div>
        </div>
        <div class="admin-msg-list">${msgs}</div>
        <div class="admin-conv-composer">
          <textarea id="adminConvText" rows="2" maxlength="1000" placeholder="${A.esc(A.t("以管理员身份发送消息…"))}"></textarea>
          ${c.type === 'group' ? "<label class=\"check-row\"><input type=\"checkbox\" id=\"adminConvAnnouncement\"><span>" + A.t("作为群公告发送") + "</span></label>" : ''}
          <button class="btn-accent" data-action="admin-send-conv" data-id="${c.id}">${A.t("发送")}</button>
        </div>`;
    } catch (err) {
      box.innerHTML = errorBox(err.message, 'admin-retry');
    }
  };

  A.admin.sendConversationMessage = async function (convId) {
    const input = document.getElementById('adminConvText');
    const text = input ? input.value.trim() : '';
    if (!text) return A.toast(A.t("请输入消息内容"), 'err');
    const announcement = !!(document.getElementById('adminConvAnnouncement') || {}).checked;
    try {
      await A.api('POST', '/api/admin/conversations/' + encodeURIComponent(convId) + '/messages', { text, announcement });
      input.value = '';
      A.toast(A.t("消息已发送"), 'ok');
      await A.admin.loadConversationMessages(convId);
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  /* ---------------- message audit ---------------- */
  A.admin.loadMessages = async function (q, convId, status, from, to) {
    const content = document.getElementById('adminContent');
    if (!content) return;
    q = String(q || '').trim();
    convId = convId || '';
    status = status === undefined ? A.state.adminMsgStatus || '' : status;
    from = from === undefined ? A.state.adminMsgFrom || '' : from;
    to = to === undefined ? A.state.adminMsgTo || '' : to;
    A.state.adminMsgQ = q;
    A.state.adminMsgConv = convId;
    A.state.adminMsgStatus = status;
    A.state.adminMsgFrom = from;
    A.state.adminMsgTo = to;
    const active = document.activeElement && document.activeElement.id === 'adminMsgSearch' ? document.activeElement : null;
    const pos = active ? active.selectionStart : null;
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', A.encQ(q));
      if (convId) params.set('conversationId', convId);
      if (status) params.set('status', status);
      if (from) {
        const ts = new Date(from + 'T00:00:00').getTime();
        if (Number.isFinite(ts)) params.set('from', String(ts));
      }
      if (to) {
        const ts = new Date(to + 'T23:59:59').getTime();
        if (Number.isFinite(ts)) params.set('to', String(ts));
      }
      const [msgData, convData] = await Promise.all([
        A.api('GET', '/api/admin/messages' + (params.toString() ? '?' + params.toString() : '')),
        A.api('GET', '/api/admin/conversations'),
      ]);
      const conversations = convData.conversations || [];
      const currentConv = conversations.find((c) => c.id === convId);
      content.innerHTML = `
        <div class="admin-toolbar">
          <div class="search-box"><svg><use href="#i-search"/></svg><input id="adminMsgSearch" value="${A.esc(q)}" placeholder="${A.esc(A.t("搜索消息内容或发送者"))}"></div>
          <select id="adminMsgConv">
            <option value="">${A.t("全部会话")}</option>
            ${conversations
              .map((c) => `<option value="${c.id}"${c.id === convId ? ' selected' : ''}>${A.esc(c.label || c.title)}</option>`)
              .join('')}
          </select>
          <select id="adminMsgStatus">
            <option value=""${!status ? ' selected' : ''}>${A.t("全部状态")}</option>
            <option value="normal"${status === 'normal' ? ' selected' : ''}>${A.t("正常")}</option>
            <option value="deleted"${status === 'deleted' ? ' selected' : ''}>${A.t("已删除")}</option>
            <option value="recalled"${status === 'recalled' ? ' selected' : ''}>${A.t("已撤回")}</option>
          </select>
          <input class="input date-filter" type="date" id="adminMsgFrom" value="${A.esc(from)}" title="${A.esc(A.t("开始日期"))}">
          <span class="muted date-sep">${A.t("至")}</span>
          <input class="input date-filter" type="date" id="adminMsgTo" value="${A.esc(to)}" title="${A.esc(A.t("结束日期"))}">
          ${currentConv ? `<button class="btn-ghost btn-sm" data-action="admin-open-conv" data-id="${currentConv.id}">${A.t("查看会话")}</button>` : ''}
          <span class="table-count">${A.t("{1} 条消息", msgData.messages.length)}</span>
        </div>
        <div class="table-wrap">
          <table class="admin-table">
            <thead><tr><th>${A.t("时间")}</th><th>${A.t("发送者")}</th><th>${A.t("会话")}</th><th>${A.t("内容")}</th><th>${A.t("状态")}</th><th>${A.t("操作")}</th></tr></thead>
            <tbody>
              ${msgData.messages
                .map(
                  (m) => `<tr>
                    <td class="nowrap"><div>${A.fmtDate(m.createdAt)}</div><small class="muted">${A.fmtTime(m.createdAt)}</small></td>
                    <td><div class="cell-user">${A.avatarHtml({ avatar: m.senderAvatar, nickname: m.senderNickname, avatarUrl: m.senderAvatarUrl })}<b>${A.esc(m.senderNickname)}</b></div></td>
                    <td>${A.esc(m.conversationTitle)}${m.conversationType === 'group' ? "  <span class=\"tag\">" + A.t("群") + "</span>" : ''}</td>
                    <td class="msg-cell">${A.esc(m.deleted ? A.t("消息已删除") : m.imageUrl ? A.t("[图片]") : m.text)}</td>
                    <td>${m.deleted ? "<span class=\"tag danger\">" + A.t("已删除") + "</span>" : m.recalled ? "<span class=\"tag\">" + A.t("已撤回") + "</span>" : "<span class=\"tag ok\">" + A.t("正常") + "</span>"}</td>
                    <td><div class="row-actions"><button class="table-btn danger" data-action="admin-delete-message" data-id="${m.id}">${A.t("删除")}</button>${m.deleted ? `<button class="table-btn" data-action="admin-restore-message" data-id="${m.id}">${A.t("恢复")}</button>` : ''}</div></td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
          ${msgData.messages.length ? '' : "<div class=\"empty-state\"><div class=\"empty-ico\"><svg><use href=\"#i-search\"/></svg></div><h3>" + A.t("没有匹配的消息") + "</h3><p>" + A.t("试试调整搜索词或筛选条件。") + "</p></div>"}
        </div>`;
      const search = document.getElementById('adminMsgSearch');
      if (search && active) {
        search.focus();
        if (pos !== null) search.setSelectionRange(pos, pos);
      }
    } catch (err) {
      if (q) return A.toast(err.message, 'err');
      content.innerHTML = errorBox(err.message, 'admin-retry');
    }
  };

  A.admin.deleteMessage = function (id) {
    A.confirm({
      title: A.t("删除消息"),
      text: A.t("删除后所有成员将不再看到这条消息。"),
      okText: A.t("删除"),
      danger: true,
      onOk: async () => {
        try {
          await A.api('DELETE', '/api/admin/messages/' + encodeURIComponent(id));
          A.toast(A.t("消息已删除"), 'ok');
          if (A.state.adminTab === 'messages') A.admin.loadMessages(A.state.adminMsgQ || '', A.state.adminMsgConv || '', A.state.adminMsgStatus || '', A.state.adminMsgFrom || '', A.state.adminMsgTo || '');
          if (A.state.adminTab === 'conversations' && A.state.adminConvId) A.admin.loadConversationMessages(A.state.adminConvId);
          A.admin.loadStats();
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };

  A.admin.restoreMessage = async function (id) {
    try {
      await A.api('POST', '/api/admin/messages/' + encodeURIComponent(id) + '/restore');
      A.toast(A.t("消息已恢复"), 'ok');
      if (A.state.adminTab === 'messages') A.admin.loadMessages(A.state.adminMsgQ || '', A.state.adminMsgConv || '', A.state.adminMsgStatus || '');
      if (A.state.adminTab === 'conversations' && A.state.adminConvId) A.admin.loadConversationMessages(A.state.adminConvId);
      A.admin.loadStats();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  /* ---------------- broadcast ---------------- */
  A.admin.loadBroadcast = async function () {
    const content = document.getElementById('adminContent');
    if (!content) return;
    try {
      const data = await A.api('GET', '/api/admin/announcements');
      content.innerHTML = `
        <div class="admin-grid">
          <div class="admin-card">
            <h3>${A.t("发布全站公告")}</h3>
            <p class="muted" style="margin-bottom:12px">${A.t("公告会发送到官方公告群，所有用户可见；不会改动「系统设置」里的全站横幅。")}</p>
            <textarea class="input" id="broadcastText" rows="5" maxlength="1000" placeholder="${A.esc(A.t("输入公告内容…"))}"></textarea>
            <div class="broadcast-foot"><span>${A.t("最多 1000 字")}</span><button class="btn-accent" data-action="admin-broadcast">${A.t("发布公告")}</button></div>
          </div>
          <div class="admin-card">
            <h3>${A.t("公告历史")}</h3>
            <div class="announcement-history">
              ${
                data.announcements.length
                  ? data.announcements
                      .map(
                        (m) => `<div class="audit-item"><div class="audit-text"><b>${A.esc(m.text.slice(0, 60))}</b><span>${A.esc(m.conversationTitle)} · ${A.esc(m.senderNickname)} · ${A.fmtDateTime(m.createdAt)}${m.deleted ? A.t(" · 已撤回") : ''}</span></div><button class="table-btn danger" data-action="admin-delete-announcement" data-id="${m.id}">${A.t("撤回")}</button></div>`
                      )
                      .join('')
                  : "<p class=\"muted\">" + A.t("还没有发布过公告。") + "</p>"
              }
            </div>
          </div>
        </div>`;
    } catch (err) {
      content.innerHTML = errorBox(err.message, 'admin-retry');
    }
  };

  A.admin.broadcast = async function () {
    const input = document.getElementById('broadcastText');
    const text = input ? input.value.trim() : '';
    if (!text) return A.toast(A.t("请输入公告内容"), 'err');
    try {
      const data = await A.api('POST', '/api/admin/broadcast', { text });
      input.value = '';
      A.toast(A.t("公告已发布到「") + ((data && data.targetName) || A.t("公告群")) + '」', 'ok');
      A.admin.loadBroadcast();
      A.admin.loadStats();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.deleteAnnouncement = function (id) {
    A.confirm({
      title: A.t("撤回公告"),
      text: A.t("撤回后用户将看到公告已撤回。"),
      okText: A.t("撤回"),
      danger: true,
      onOk: async () => {
        try {
          await A.api('DELETE', '/api/admin/announcements/' + encodeURIComponent(id));
          A.toast(A.t("公告已撤回"), 'ok');
          A.admin.loadBroadcast();
          A.admin.loadStats();
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };

  /* ---------------- audit ---------------- */
  A.admin.loadAudit = async function (opts) {
    opts = opts || {};
    if (opts.q !== undefined) {
      A.state.adminAuditQ = opts.q;
      A.state.adminAuditOffset = 0;
    }
    if (opts.page) A.state.adminAuditOffset = Math.max(0, (A.state.adminAuditOffset || 0) + opts.page * 30);
    const content = document.getElementById('adminContent');
    if (!content) return;
    const q = A.state.adminAuditQ || '';
    const action = A.state.adminAuditAction || '';
    const days = A.state.adminAuditDays || '';
    const offset = A.state.adminAuditOffset || 0;
    try {
      const params = new URLSearchParams({ offset: String(offset), limit: '30' });
      if (q) params.set('q', A.encQ(q));
      if (action) params.set('action', A.encQ(action));
      if (days) params.set('days', days);
      const data = await A.api('GET', '/api/admin/audit?' + params.toString());
      const actions = [
        ['', A.t("全部操作")],
        ["封禁用户", A.t("封禁")],
        ["解封用户", A.t("解封")],
        ["批量封禁用户", A.t("批量封禁")],
        ["批量解封用户", A.t("批量解封")],
        ["创建用户", A.t("创建用户")],
        ["删除用户", A.t("删除用户")],
        ["批量删除用户", A.t("批量删除")],
        ["重置密码", A.t("重置密码")],
        ["强制下线", A.t("强制下线")],
        ["管理员私信", A.t("管理员私信")],
        ["管理员发言", A.t("管理员群发言")],
        ["删除消息", A.t("删除消息")],
        ["恢复消息", A.t("恢复消息")],
        ["发布公告", A.t("全站公告")],
        ["撤回公告", A.t("撤回公告")],
        ["发布群公告", A.t("群公告")],
        ["创建官方群组", A.t("创建群组")],
        ["解散群组", A.t("解散群组")],
        ["转移群主", A.t("转移群主")],
        ["更新群组设置", A.t("群组设置")],
        ["更新系统设置", A.t("系统设置")],
        ["生成邀请码", A.t("生成邀请码")],
        ["停用邀请码", A.t("停用邀请码")],
        ["启用邀请码", A.t("启用邀请码")],
        ["删除邀请码", A.t("删除邀请码")],
        ["修改邮箱", A.t("修改邮箱")],
        ["重发欢迎邮件", A.t("欢迎邮件")],
        ["设为管理员", A.t("设为管理员")],
        ["取消管理员", A.t("取消管理员")],
        ["导出数据", A.t("数据导出")],
        ["清理操作日志", A.t("日志清理")],
        ["清空违规记录", A.t("违规记录")],
      ];
      content.innerHTML = `
        <div class="admin-toolbar">
          <div class="search-box"><svg><use href="#i-search"/></svg><input id="adminAuditSearch" value="${A.esc(q)}" placeholder="${A.esc(A.t("搜索操作者、对象或详情"))}"></div>
          <select id="adminAuditAction">${actions.map(([v, l]) => `<option value="${v}"${v === action ? ' selected' : ''}>${l}</option>`).join('')}</select>
          <select id="adminAuditDays">
            <option value=""${!days ? ' selected' : ''}>${A.t("全部时间")}</option>
            <option value="1"${days === '1' ? ' selected' : ''}>${A.t("今天")}</option>
            <option value="7"${days === '7' ? ' selected' : ''}>${A.t("近 7 天")}</option>
            <option value="30"${days === '30' ? ' selected' : ''}>${A.t("近 30 天")}</option>
          </select>
          <button class="btn-ghost btn-sm" data-action="admin-export-audit" data-format="csv">${A.t("导出 CSV")}</button>
          <button class="btn-ghost btn-sm" data-action="admin-export-audit" data-format="json">${A.t("导出 JSON")}</button>
          <span class="table-count">${A.t("共 {1} 条", data.total)}</span>
        </div>
        <div class="table-wrap">
          <table class="admin-table">
            <thead><tr><th>${A.t("时间")}</th><th>${A.t("操作者")}</th><th>${A.t("操作类型")}</th><th>${A.t("对象")}</th><th>${A.t("详情")}</th></tr></thead>
            <tbody>
              ${
                data.audit.length
                  ? data.audit
                      .map(
                        (a) => `<tr><td class="nowrap">${A.fmtDateTime(a.createdAt)}</td><td>${A.esc(a.actorName)}</td><td><span class="tag">${A.esc(a.action)}</span></td><td>${A.esc(a.target)}</td><td class="msg-cell">${A.esc(a.detail || '')}</td></tr>`
                      )
                      .join('')
                  : "<tr><td colspan=\"5\" class=\"muted\" style=\"text-align:center;padding:30px\">" + A.t("暂无操作记录。") + "</td></tr>"
              }
            </tbody>
          </table>
        </div>
        <div class="pager">
          <button class="btn-ghost btn-sm" data-action="admin-audit-prev" ${offset <= 0 ? 'disabled' : ''}>${A.t("上一页")}</button>
          <span>${A.t("第 {1} 页", Math.floor(offset / 30) + 1)}</span>
          <button class="btn-ghost btn-sm" data-action="admin-audit-next" ${offset + 30 >= data.total ? 'disabled' : ''}>${A.t("下一页")}</button>
        </div>`;
    } catch (err) {
      if (q) return A.toast(err.message, 'err');
      content.innerHTML = errorBox(err.message, 'admin-retry');
    }
  };

  A.admin.exportAudit = async function (format) {
    try {
      const params = new URLSearchParams({ limit: '2000' });
      if (A.state.adminAuditQ) params.set('q', A.encQ(A.state.adminAuditQ));
      if (A.state.adminAuditAction) params.set('action', A.encQ(A.state.adminAuditAction));
      if (A.state.adminAuditDays) params.set('days', A.state.adminAuditDays);
      const data = await A.api('GET', '/api/admin/audit?' + params.toString());
      let blob;
      let filename;
      if (format === 'json') {
        blob = new Blob([JSON.stringify(data.audit, null, 2)], { type: 'application/json;charset=utf-8' });
        filename = 'aurora-audit.json';
      } else {
        const rows = [[A.t("时间"), A.t("操作者"), A.t("操作类型"), A.t("对象"), A.t("详情")]]
          .concat(data.audit.map((a) => [A.fmtDateTime(a.createdAt), a.actorName, a.action, a.target, a.detail || '']))
          .map((r) => r.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(','))
          .join('\n');
        blob = new Blob(['\ufeff' + rows], { type: 'text/csv;charset=utf-8' });
        filename = 'aurora-audit.csv';
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  /* ---------------- ops ---------------- */
  const fmtDuration = (seconds) => {
    const s = Math.max(0, Number(seconds) || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d) return d + A.t(" 天 ") + h + A.t(" 小时");
    if (h) return h + A.t(" 小时 ") + m + A.t(" 分");
    return m + A.t(" 分钟");
  };

  const fmtBytes = (bytes) => {
    const b = Math.max(0, Number(bytes) || 0);
    if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + ' MB';
    if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
    return b + ' B';
  };

  const storageHtml = (st) => {
    const media = st.media || {};
    const quota = media.quotaBytes || 1;
    const pct = Math.min(100, Math.round(((media.bytes || 0) / quota) * 100));
    const types = Object.entries(media.byType || {})
      .sort((a, b) => b[1] - a[1])
      .map(([ext, bytes]) => `<span><b>${fmtBytes(bytes)}</b>${A.esc(ext.toUpperCase())}</span>`)
      .join('');
    const remote = st.remote || {};
    const remoteState = remote.enabled
      ? `<span class="tag ok">${A.t("已连接远程存储")}</span>`
      : `<span class="tag">${A.t("仅本地存储")}</span>`;
    return `
      <div class="storage-usage">
        <div class="storage-usage-head"><span>${A.t("媒体用量")}</span><b>${fmtBytes(media.bytes || 0)} / ${fmtBytes(quota)}</b></div>
        <div class="usage-bar"><i style="width:${pct}%"></i></div>
        <small class="muted">${A.t("媒体文件 {1} 个 · 按时间淘汰最旧文件 · 单图上限 {2}", media.count || 0, fmtBytes((st.limits || {}).maxImageBytes || 0))}</small>
      </div>
      <div class="mini-stats storage-stats">
        <span><b>${(st.uploads || {}).count || 0}</b>${A.t("本地文件")}</span>
        <span><b>${fmtBytes((st.uploads || {}).bytes || 0)}</b>${A.t("本地占用")}</span>
        <span><b>${fmtBytes(st.dbBytes || 0)}</b>${A.t("数据快照")}</span>
        <span><b>${fmtBytes(st.backupBytes || 0)}</b>${A.t("备份文件")}</span>
      </div>
      <div class="storage-types">${types || "<span class=\"muted\">" + A.t("暂无媒体文件") + "</span>"}</div>
      <div class="storage-remote">
        ${remoteState}
        <span class="muted">${A.t("同步失败 {1} 次{2}", remote.failures || 0, remote.pending ? A.t(" · 有待同步的更改") : '')}</span>
      </div>
      <div class="ops-maint" style="margin-top:10px">
        <button class="btn-ghost btn-sm" data-action="admin-storage-cleanup">${A.t("清理未引用的媒体")}</button>
      </div>`;
  };

  A.admin.loadStoragePanel = async function () {
    const box = document.getElementById('storagePanel');
    if (!box) return;
    try {
      const data = await A.api('GET', '/api/admin/storage');
      box.innerHTML = storageHtml(data.storage);
    } catch (err) {
      box.innerHTML = `<p class="danger-text">${A.esc(err.message)}</p>`;
    }
  };

  A.admin.cleanupStorage = function () {
    A.confirm({
      title: A.t("清理未引用的媒体文件"),
      text: A.t("将删除不再被任何头像、群头像或有效消息引用的图片（本地与远程），并清理本地孤儿文件。此操作不可恢复。"),
      okText: A.t("开始清理"),
      danger: true,
      onOk: async () => {
        const data = await A.api('POST', '/api/admin/storage/cleanup', {});
        const panel = document.getElementById('storagePanel');
        if (panel && data.storage) panel.innerHTML = storageHtml(data.storage);
        A.toast(`${A.t("已清理 {1} 项媒体、{2} 个文件，释放 {3}", data.removed || 0, data.removedFiles || 0, fmtBytes(data.bytes || 0))}`, 'ok');
      },
    });
  };

  A.admin.loadOps = async function () {
    const content = document.getElementById('adminContent');
    if (!content) return;
    content.innerHTML = loading(A.t("系统状态"));
    let sys;
    let mods;
    let sec;
    let recentFails = [];
    let storage = null;
    try {
      const [sysData, modData, secData, storageData] = await Promise.all([
        A.api('GET', '/api/admin/system'),
        A.api('GET', '/api/admin/moderation?limit=40'),
        A.api('GET', '/api/admin/security'),
        A.api('GET', '/api/admin/storage').catch(() => ({ storage: null })),
      ]);
      sys = sysData.system;
      mods = modData.moderation || [];
      sec = secData.summary || {};
      recentFails = secData.recentFails || [];
      storage = storageData.storage;
    } catch (err) {
      content.innerHTML = errorBox(err.message, 'admin-ops-retry');
      return;
    }
    const counts = sys.counts || {};
    const onlineUsers = Array.isArray(sys.onlineUsers) ? sys.onlineUsers : [];
    const cards = [
      [A.t("运行时长"), fmtDuration(sys.uptime), A.t("部署于 ") + A.fmtDateTime(sys.deployedAt), 'i-clock'],
      [A.t("内存占用"), sys.memoryMB + ' MB', A.t("堆占用 ") + sys.heapUsedMB + ' MB', 'i-activity'],
      [A.t("数据存储"), sys.dataSizeKB >= 1024 ? (sys.dataSizeKB / 1024).toFixed(1) + ' MB' : sys.dataSizeKB + ' KB', (counts.messages || 0) + A.t(" 条消息 · ") + (counts.users || 0) + A.t(" 位用户"), 'i-database'],
      [A.t("实时连接"), A.t("{1} 个连接", sys.connections), A.t("{1} 人在线", onlineUsers.length), 'i-chat'],
    ];
    const onlineRows = onlineUsers.length
      ? onlineUsers
          .map(
            (u) => `<tr>
              <td><div class="cell-user">${A.avatarHtml(u)}<div><b>${A.esc(u.nickname)}</b><small>@${A.esc(u.username)}</small></div></div></td>
              <td>${roleBadge(u.role)}</td>
              <td>${A.t("{1} 条", u.connections)}</td>
              <td class="muted">${A.fmtDateTime(u.lastSeen)}</td>
              <td><div class="row-actions">
                <button class="table-btn" data-action="admin-user-detail" data-id="${u.id}">${A.t("详情")}</button>
                <button class="table-btn" data-action="admin-force-logout" data-id="${u.id}">${A.t("强制下线")}</button>
              </div></td>
            </tr>`
          )
          .join('')
      : "<tr><td colspan=\"5\" class=\"muted\" style=\"text-align:center;padding:26px\">" + A.t("当前没有在线用户。") + "</td></tr>";
    const modRows = mods.length
      ? mods
          .map(
            (m) => `<div class="mod-hit"><div style="flex:1;min-width:0"><b>${A.esc(m.word)}</b><div class="mod-text">${A.t("{1} 在「{2}」尝试发送：{3}", A.esc(m.userNickname), A.esc(m.conversationTitle), A.esc(m.text))}</div></div><time>${A.fmtDateTime(m.createdAt)}</time></div>`
          )
          .join('')
      : "<p class=\"muted\">" + A.t("还没有拦截记录，社区内容很干净。") + "</p>";
    content.innerHTML = `
      <div class="stat-grid stat-grid-4">
        ${cards.map(([label, value, sub, icon]) => `<div class="stat-card"><span class="stat-ico"><svg><use href="#${icon}"/></svg></span><div><div class="stat-label">${label}</div><div class="stat-value">${value}</div><div class="stat-sub">${sub}</div></div></div>`).join('')}
      </div>
      <div class="admin-grid ops-grid">
        <div class="admin-card">
          <h3>${A.t("在线会话")} <button class="btn-ghost btn-sm" data-action="admin-ops-refresh">${A.t("刷新")}</button></h3>
          <div class="table-wrap">
            <table class="admin-table">
              <thead><tr><th>${A.t("用户")}</th><th>${A.t("角色")}</th><th>${A.t("连接")}</th><th>${A.t("最后活跃")}</th><th>${A.t("操作")}</th></tr></thead>
              <tbody>${onlineRows}</tbody>
            </table>
          </div>
        </div>
        <div class="ops-side">
        <div class="admin-card">
          <h3>${A.t("账号安全")} <span class="settings-count">${A.t("近 24 小时")}</span><button class="btn-ghost btn-sm" data-action="admin-security-refresh">${A.t("刷新")}</button></h3>
          <div class="mini-stats security-stats">
            <span><b>${sec.failedLogins24h || 0}</b>${A.t("登录失败")}</span>
            <span><b>${sec.affectedAccounts24h || 0}</b>${A.t("受影响账号")}</span>
            <span><b>${sec.rateLimited24h || 0}</b>${A.t("触发限流")}</span>
            <span><b>${sec.activeSessions || 0}</b>${A.t("有效会话")}</span>
            <span><b>${sec.emailsUnverified || 0}</b>${A.t("邮箱未验证")}</span>
            <span><b>${sec.noEmailUsers || 0}</b>${A.t("未绑定邮箱")}</span>
          </div>
          <div class="sec-fails">${
            recentFails.length
              ? recentFails
                  .map((f) => `<div class="sec-fail-row"><b>@${A.esc(f.username || A.t("未知"))}</b><time>${A.fmtDateTime(f.at)}</time></div>`)
                  .join('')
              : "<p class=\"muted\">" + A.t("近期没有登录失败记录。") + "</p>"
          }</div>
          <p class="muted sec-note">${A.t("密码采用 scrypt 加盐存储；连续失败会被限流；未绑定邮箱的账号需管理员发放恢复码。")}</p>
        </div>
        <div class="admin-card">
          <h3>${A.t("存储用量")} <button class="btn-ghost btn-sm" data-action="admin-storage-refresh">${A.t("刷新")}</button></h3>
          <div id="storagePanel">${storage ? storageHtml(storage) : "<p class=\"muted\">" + A.t("存储信息暂不可用。") + "</p>"}</div>
        </div>
        <div class="admin-card">
          <h3>${A.t("数据导出")}</h3>
          <div class="export-list">
            <div class="export-row"><div><b>${A.t("用户数据")}</b><span>${A.t("账号、角色、状态与活跃统计")}</span></div><button class="btn-ghost btn-sm" data-action="admin-export-data" data-type="users">CSV</button></div>
            <div class="export-row"><div><b>${A.t("群组数据")}</b><span>${A.t("群主、成员数与消息量")}</span></div><button class="btn-ghost btn-sm" data-action="admin-export-data" data-type="groups">CSV</button></div>
            <div class="export-row"><div><b>${A.t("消息记录")}</b><span>${A.t("全部会话消息与状态")}</span></div><button class="btn-ghost btn-sm" data-action="admin-export-data" data-type="messages">CSV</button></div>
            <div class="export-row"><div><b>${A.t("数据备份")}</b><span>${A.t("用户、群组、消息与设置快照")}</span></div><button class="btn-ghost btn-sm" data-action="admin-export-data" data-type="backup">JSON</button></div>
            <div class="export-row"><div><b>${A.t("恢复备份")}</b><span>${A.t("用导出的 JSON 快照覆盖当前数据")}</span></div><button class="btn-ghost btn-sm" data-action="admin-restore-data">${A.t("选择文件")}</button></div>
          </div>
          <h3 style="margin-top:6px">${A.t("维护工具")}</h3>
          <div class="ops-maint">
            <button class="btn-ghost btn-sm" data-action="admin-health-check">${A.t("数据体检")}</button>
            <button class="btn-ghost btn-sm" data-action="admin-purge-audit" data-days="30">${A.t("清理 30 天前日志")}</button>
            <button class="btn-ghost btn-sm danger-text" data-action="admin-purge-audit" data-days="0">${A.t("清空操作日志")}</button>
          </div>
          <div id="healthReport" class="health-report"></div>
        </div>
        <div class="admin-card">
          <h3>${A.t("运行环境")}</h3>
          <div class="mini-stats runtime-stats">
            <span><b>${A.esc(sys.platform || '—')}</b>${A.t("系统平台")}</span>
            <span><b>Node ${A.esc(sys.node || '')}</b>${A.t("运行时")}</span>
            <span><b>PID ${sys.pid || '—'}</b>${A.t("进程编号")}</span>
            <span><b>${A.t("{1} 核", sys.cpuCount || '—')}</b>CPU</span>
            <span><b>${A.t("{1} 个", sys.sessions || 0)}</b>${A.t("有效会话")}</span>
            <span><b>${A.esc(sys.dataDir || '')}</b>${A.t("数据目录")}</span>
          </div>
        </div>
        </div>
      </div>
      <div class="admin-card">
        <h3>${A.t("敏感词拦截记录")} <span style="font-weight:500;font-size:11.5px;color:var(--muted-2)">${A.t("共 {1} 条{2}", counts.moderation, mods.length ? A.t(" · 最近 ") + mods.length + A.t(" 条") : '')}</span>
          ${counts.moderation ? "<button class=\"btn-ghost btn-sm\" data-action=\"admin-clear-moderation\">" + A.t("清空记录") + "</button>" : ''}
        </h3>
        <div class="mod-list">${modRows}</div>
      </div>`;
  };

  A.admin.exportData = async function (type) {
    try {
      let res;
      try {
        res = await fetch('/api/admin/export?type=' + encodeURIComponent(type), {
          headers: A.state.token ? { Authorization: 'Bearer ' + A.state.token } : {},
        });
      } catch (err) {
        throw new Error(A.t("网络异常，导出失败，请稍后重试"));
      }
      if (!res.ok) {
        let message = A.t("导出失败，请稍后重试");
        try {
          const data = await res.json();
          if (data && data.error) message = data.error;
        } catch (err) {
          /* ignore */
        }
        throw new Error(message);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = match ? match[1] : 'aurora-export';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      A.toast(A.t("导出文件已开始下载"), 'ok');
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.purgeAudit = function (days) {
    const d = Number(days) || 0;
    A.confirm({
      title: d ? A.t("清理历史日志") : A.t("清空操作日志"),
      text: d ? A.t("将删除 ") + d + A.t(" 天前的全部操作记录，近期记录会保留。") : A.t("将删除全部操作日志，仅保留本次清理记录。"),
      okText: A.t("确认清理"),
      danger: true,
      onOk: async () => {
        try {
          const data = await A.api('POST', '/api/admin/audit/purge', { beforeDays: d });
          A.toast(A.t("已清理 ") + data.removed + A.t(" 条日志"), 'ok');
          A.admin.loadOps();
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };

  A.admin.clearModeration = function () {
    A.confirm({
      title: A.t("清空违规记录"),
      text: A.t("拦截记录将被全部清除，不影响消息与用户数据。"),
      okText: A.t("清空"),
      danger: true,
      onOk: async () => {
        try {
          await A.api('DELETE', '/api/admin/moderation');
          A.toast(A.t("违规记录已清空"), 'ok');
          A.admin.loadOps();
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };

  A.admin.restoreData = function () {
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = '.json,application/json';
    picker.addEventListener('change', () => {
      const file = picker.files && picker.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        let backup = null;
        try {
          backup = JSON.parse(String(reader.result));
        } catch (err) {
          A.toast(A.t("备份文件不是有效的 JSON"), 'err');
          return;
        }
        A.confirm({
          title: A.t("恢复数据备份"),
          text: A.t("将用该备份覆盖当前全部用户、群组、消息与设置，并清空所有登录状态，此操作不可撤销。"),
          okText: A.t("确认恢复"),
          danger: true,
          onOk: async () => {
            const data = await A.api('POST', '/api/admin/restore', { backup });
            A.toast(A.t("已恢复 ") + data.users + A.t(" 位用户、") + data.messages + A.t(" 条消息，请重新登录"), 'ok');
            setTimeout(() => {
              A.state.token = '';
              localStorage.removeItem('aurora_token');
              location.reload();
            }, 1200);
          },
        });
      };
      reader.readAsText(file);
    });
    picker.click();
  };

  A.admin.healthCheck = async function (apply) {
    const box = document.getElementById('healthReport');
    if (box) box.innerHTML = "<p class=\"muted\">" + A.t("正在扫描数据…") + "</p>";
    try {
      const data = await A.api('POST', '/api/admin/system/health', { apply: !!apply });
      const r = data.report || {};
      const items = [
        [A.t("孤儿好友关系"), r.orphanFriendships],
        [A.t("失效群成员"), r.orphanGroupMembers],
        [A.t("空群组"), r.emptyGroups],
        [A.t("群主已失效"), r.missingGroupOwners],
        [A.t("失效已读记录"), r.orphanReads],
        [A.t("失效用户偏好"), r.orphanPrefs],
        [A.t("孤儿私信"), r.orphanDirectMessages],
        [A.t("失效会话消息"), r.invalidConversations],
        [A.t("过期会话"), r.staleSessions],
      ].filter(([, n]) => n > 0);
      const rows = items.length
        ? items.map(([label, n]) => `<div class="health-row"><span>${label}</span><b>${A.t("{1} 条", n)}</b></div>`).join('')
        : "<p class=\"ok-text\">" + A.t("数据状态健康，未发现异常。") + "</p>";
      let actionHtml = '';
      if (data.fixed) {
        const fixedTotal = Object.values(data.fixed).reduce((a, b) => a + b, 0);
        actionHtml = `<p class="muted">${A.t("已自动修复 {1} 项异常数据。", fixedTotal)}</p>`;
      } else if (items.length) {
        actionHtml = "<button class=\"btn-accent btn-sm\" data-action=\"admin-health-apply\">" + A.t("一键修复") + "</button>";
      }
      if (box) box.innerHTML = `<h4>${A.t("体检结果{1}", data.apply ? A.t("（已修复）") : '')}</h4>${rows}${actionHtml}`;
      A.toast(data.apply ? A.t("数据修复完成") : A.t("检查完成，发现 ") + (data.issueTotal || 0) + A.t(" 项异常"), 'ok');
    } catch (err) {
      if (box) box.innerHTML = `<p class="danger-text">${A.esc(err.message)}</p>`;
      A.toast(err.message, 'err');
    }
  };

  /* ---------------- reports ---------------- */
  const REPORT_REASONS = { spam: A.t("垃圾信息"), abuse: A.t("辱骂攻击"), porn: A.t("色情低俗"), scam: A.t("诈骗引流"), other: A.t("其他") };
  const REPORT_STATUS = [
    ['pending', A.t("待处理")],
    ['resolved', A.t("已处理")],
    ['dismissed', A.t("已忽略")],
    ['all', A.t("全部")],
  ];

  A.admin.loadReports = async function (status) {
    const content = document.getElementById('adminContent');
    if (!content) return;
    status = REPORT_STATUS.some(([s]) => s === status) ? status : 'pending';
    A.state.adminReportStatus = status;
    let data;
    try {
      data = await A.api('GET', '/api/admin/reports?status=' + status);
    } catch (err) {
      content.innerHTML = errorBox(err.message, 'admin-retry');
      return;
    }
    const list = data.reports || [];
    const tabs = REPORT_STATUS.map(([s, label]) => {
      const n = s === 'all' ? data.total || 0 : data[s] || 0;
      return `<button class="${status === s ? 'active' : ''}" data-action="admin-report-status" data-status="${s}">${label}<b>${n}</b></button>`;
    }).join('');
    const rows = list
      .map((r) => {
        const statusTag = r.status === 'pending' ? "<span class=\"tag warn\">" + A.t("待处理") + "</span>" : r.status === 'resolved' ? "<span class=\"tag ok\">" + A.t("已处理") + "</span>" : "<span class=\"tag muted\">" + A.t("已忽略") + "</span>";
        const isMsg = r.targetType === 'message';
        const targetHtml = isMsg
          ? `<div class="report-preview">${A.esc(r.snapshot || A.t("（内容已删除）"))}</div>`
          : `<a class="report-user" data-action="admin-user-detail" data-id="${A.esc(r.targetId)}">${A.esc(r.targetName)}</a>`;
        const actions =
          r.status === 'pending'
            ? `<div class="row-actions">
                ${isMsg && !r.messageDeleted ? `<button class="table-btn danger" data-action="admin-report-act" data-id="${A.esc(r.id)}" data-act="delete_message">${A.t("删除消息")}</button>` : ''}
                ${r.targetUserId ? `<button class="table-btn danger" data-action="admin-report-act" data-id="${A.esc(r.id)}" data-act="ban">${A.t("封禁用户")}</button>` : ''}
                <button class="table-btn" data-action="admin-report-act" data-id="${A.esc(r.id)}" data-act="resolve">${A.t("标记已处理")}</button>
                <button class="table-btn" data-action="admin-report-act" data-id="${A.esc(r.id)}" data-act="dismiss">${A.t("忽略")}</button>
              </div>`
            : `<div class="report-note">${A.esc(r.note || A.t("无处理备注"))}${r.resolvedAt ? ' · ' + A.esc(A.fmtDateTime(r.resolvedAt)) : ''}</div>`;
        return `<div class="report-card ${r.status}">
          <div class="report-head">
            <div><span class="tag ${r.status === 'pending' ? 'warn' : r.status === 'resolved' ? 'ok' : 'muted'}">${A.esc(REPORT_REASONS[r.reason] || A.t("其他"))}</span> ${statusTag}</div>
            <time>${A.esc(A.fmtDateTime(r.createdAt))}</time>
          </div>
          <div class="report-meta"><span>${A.t("举报人")} <b>${A.esc(r.reporterName)}</b></span><span>${A.t("对象")} <b>${A.esc(r.targetName)}</b>${r.targetUsername ? ` <small>@${A.esc(r.targetUsername)}</small>` : ''}</span></div>
          ${targetHtml}
          ${r.detail ? `<p class="report-detail">${A.esc(r.detail)}</p>` : ''}
          <div class="report-foot">${actions}${r.conversationId ? `<button class="table-btn" data-action="admin-view-conv" data-id="${A.esc(r.conversationId)}">${A.t("查看会话")}</button>` : ''}</div>
        </div>`;
      })
      .join('');
    content.innerHTML = `
      <div class="admin-card">
        <h3>${A.t("举报队列")} <span class="settings-count">${A.t("同一用户对同一内容仅可举报一次")}</span></h3>
        <div class="sub-tabs">${tabs}</div>
        ${list.length ? `<div class="report-list">${rows}</div>` : "<div class=\"empty-state\"><div class=\"empty-ico\"><svg><use href=\"#i-flag\"/></svg></div><h3>" + A.t("这里很干净") + "</h3><p>" + A.t("当前分类下没有举报记录。") + "</p></div>"}
      </div>`;
  };

  A.admin.reportAct = function (id, act) {
    if (act === 'resolve') {
      A.openModal(`
        <div class="modal-head">
          <div><h3>${A.t("处理举报")}</h3><p>${A.t("标记为已处理，可填写处理备注（仅管理员可见）。")}</p></div>
          <button class="modal-close" data-action="close-modal"><svg><use href="#i-x"/></svg></button>
        </div>
        <label class="field"><span>${A.t("处理备注")}</span><textarea class="input" id="reportNote" rows="3" maxlength="200" placeholder="${A.esc(A.t("例如：已私下提醒用户，暂不封禁"))}"></textarea></label>
        <div class="modal-actions">
          <button class="btn-ghost" data-action="close-modal">${A.t("取消")}</button>
          <button class="btn-primary" data-action="admin-report-resolve" data-id="${A.esc(id)}">${A.t("标记已处理")}</button>
        </div>`);
      return;
    }
    const copy = {
      dismiss: [A.t("忽略举报"), A.t("该举报将标记为已忽略，不会对内容或用户做任何处理。"), A.t("确认忽略"), { status: 'dismissed' }],
      delete_message: [A.t("删除被举报消息"), A.t("消息将对所有用户显示为「已删除」，此操作会记录到操作日志。"), A.t("删除消息"), { status: 'resolved', action: 'delete_message' }],
      ban: [A.t("封禁被举报用户"), A.t("该用户将立即无法登录，所有会话失效。可在用户管理中解除封禁。"), A.t("封禁用户"), { status: 'resolved', action: 'ban' }],
    }[act];
    if (!copy) return;
    A.confirm({
      title: copy[0],
      text: copy[1],
      okText: copy[2],
      danger: act !== 'dismiss',
      onOk: async () => {
        await A.api('POST', '/api/admin/reports/' + encodeURIComponent(id), copy[3]);
        A.toast(act === 'dismiss' ? A.t("已忽略该举报") : A.t("举报已处理"), 'ok');
        A.admin.loadReports(A.state.adminReportStatus || 'pending');
        A.admin.loadStats();
      },
    });
  };

  A.admin.openConversation = async function (convId) {
    A.state.adminTab = 'conversations';
    A.admin.renderTabs();
    await A.admin.loadConversations(A.state.adminConvQ || '');
    A.admin.loadConversationMessages(convId);
  };

  A.admin.reportResolve = async function (id) {
    const note = (document.getElementById('reportNote') || {}).value || '';
    try {
      await A.api('POST', '/api/admin/reports/' + encodeURIComponent(id), { status: 'resolved', note });
      A.closeModal();
      A.toast(A.t("举报已标记为已处理"), 'ok');
      A.admin.loadReports(A.state.adminReportStatus || 'pending');
      A.admin.loadStats();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  /* ---------------- settings ---------------- */  A.admin.loadSettings = async function () {
    const content = document.getElementById('adminContent');
    if (!content) return;
    try {
      const data = await A.api('GET', '/api/admin/settings');
      const s = data.settings;
      const regMode = ['open', 'invite', 'closed'].includes(s.registrationMode) ? s.registrationMode : s.registrationEnabled === false ? 'closed' : 'open';
      const ipBans = Array.isArray(s.ipBans) ? s.ipBans : [];
      const ipRows = ipBans.length
        ? ipBans
            .map(
              (b) => `<tr>
              <td><code class="invite-code">${A.esc(b.ip)}</code></td>
              <td>${A.esc(b.reason || '—')}</td>
              <td>${A.esc(b.createdBy || '')}</td>
              <td class="muted">${A.fmtDateTime(b.createdAt)}</td>
              <td>${b.hits || 0}</td>
              <td><button class="table-btn danger" data-action="admin-ipban-del" data-ip="${A.esc(b.ip)}">${A.t("解除")}</button></td>
            </tr>`
            )
            .join('')
        : "<tr><td colspan=\"6\" class=\"muted\" style=\"text-align:center;padding:22px\">" + A.t("暂无封禁的 IP。") + "</td></tr>";
      content.innerHTML = `
        <div class="admin-grid settings-grid">
          <div class="admin-card">
            <h3>${A.t("访问控制")}</h3>
            <label class="field"><span>${A.t("注册模式")}</span>
              <select class="input" id="settingRegistrationMode">
                <option value="open" ${regMode === 'open' ? 'selected' : ''}>${A.t("开放注册 — 任何人可自行注册")}</option>
                <option value="invite" ${regMode === 'invite' ? 'selected' : ''}>${A.t("邀请码注册 — 必须填写有效邀请码")}</option>
                <option value="closed" ${regMode === 'closed' ? 'selected' : ''}>${A.t("关闭注册 — 暂停新用户注册")}</option>
              </select>
            </label>
            <label class="switch-row"><div><b>${A.t("维护模式")}</b><span>${A.t("仅管理员可以登录，普通用户会看到维护提示")}</span></div><input type="checkbox" id="settingMaintenance" ${s.maintenance ? 'checked' : ''}></label>
            <label class="field"><span>${A.t("群成员上限")}</span><input id="settingMaxGroupSize" type="number" min="2" max="2000" value="${s.maxGroupSize || 200}"></label>
          </div>
          <div class="admin-card">
            <h3>${A.t("全站横幅公告")}</h3>
            <p class="muted" style="margin-bottom:12px">${A.t("显示在消息列表顶部，最多 200 字；与「系统公告」里发布的群公告互不影响。")}</p>
            <textarea class="input" id="settingAnnouncement" rows="5" maxlength="200" placeholder="${A.esc(A.t("例如：今晚 22:00 进行系统维护…"))}">${A.esc(s.announcement || '')}</textarea>
            <div class="modal-actions" style="margin-top:12px"><button class="btn-ghost" data-action="admin-settings-reset">${A.t("放弃修改")}</button><button class="btn-primary" data-action="admin-save-settings">${A.t("保存设置")}</button></div>
          </div>
          <div class="admin-card" style="grid-column:1/-1">
            <h3>${A.t("敏感词过滤")} <span class="settings-count">${A.t("已配置 {1} 个", (s.sensitiveWords || []).length)}</span></h3>
            <p class="muted" style="margin-bottom:12px">${A.t("每行一个词，也可用逗号分隔。普通用户消息命中后会被直接拦截，并记录到「系统运维」的拦截日志；管理员不受限制。")}</p>
            <textarea class="input" id="settingSensitiveWords" rows="5" placeholder="${A.esc(A.t("例如：&#10;加微信&#10;刷单返利"))}">${A.esc((s.sensitiveWords || []).join('\n'))}</textarea>
            <div class="modal-actions" style="margin-top:12px"><button class="btn-ghost" data-action="admin-settings-reset">${A.t("放弃修改")}</button><button class="btn-primary" data-action="admin-save-settings">${A.t("保存设置")}</button></div>
          </div>
          <div class="admin-card" style="grid-column:1/-1">
            <h3>${A.t("IP 封禁")} <span class="settings-count">${A.t("已封禁 {1} 个", ipBans.length)}</span></h3>
            <p class="muted" style="margin-bottom:12px">${A.t("被封禁的 IP 无法访问站点任何页面与接口（管理员账号不受影响）。支持 IPv4 / IPv6，可用于拦截恶意刷接口或骚扰注册的来源。")}</p>
            <div class="ipban-form">
              <input class="input" id="ipbanAddr" placeholder="${A.esc(A.t("IP 地址，例如 203.0.113.7"))}" maxlength="45" autocomplete="off">
              <input class="input" id="ipbanReason" placeholder="${A.esc(A.t("封禁原因（可选）"))}" maxlength="100" autocomplete="off">
              <button class="btn-primary btn-sm" data-action="admin-ipban-add">${A.t("添加封禁")}</button>
            </div>
            <div class="table-wrap">
              <table class="admin-table">
                <thead><tr><th>IP</th><th>${A.t("原因")}</th><th>${A.t("操作人")}</th><th>${A.t("封禁时间")}</th><th>${A.t("拦截次数")}</th><th>${A.t("操作")}</th></tr>
                <tbody>${ipRows}</tbody>
              </table>
            </div>
          </div>
        </div>`;
    } catch (err) {
      content.innerHTML = errorBox(err.message, 'admin-retry');
    }
  };

  A.admin.saveSettings = async function () {
    const registrationMode = (document.getElementById('settingRegistrationMode') || {}).value || 'open';
    const maintenance = !!(document.getElementById('settingMaintenance') || {}).checked;
    const announcement = (document.getElementById('settingAnnouncement') || {}).value || '';
    const maxGroupSize = Number((document.getElementById('settingMaxGroupSize') || {}).value || 200);
    const sensitiveWords = ((document.getElementById('settingSensitiveWords') || {}).value || '')
      .split(/[\n,，、;；]+/)
      .map((w) => w.trim())
      .filter(Boolean);
    try {
      const data = await A.api('PATCH', '/api/admin/settings', { registrationMode, maintenance, announcement, maxGroupSize, sensitiveWords });
      A.state.settings = data.settings;
      A.applyPublicSettings(data.settings);
      A.renderSiteBanner();
      A.toast(A.t("系统设置已保存"), 'ok');
      A.admin.loadSettings();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.addIpBan = async function () {
    const ip = ((document.getElementById('ipbanAddr') || {}).value || '').trim();
    const reason = ((document.getElementById('ipbanReason') || {}).value || '').trim();
    if (!ip) return A.toast(A.t("请输入要封禁的 IP 地址"), 'err');
    try {
      await A.api('POST', '/api/admin/ipbans', { ip, reason });
      A.toast(A.t("已封禁 ") + ip, 'ok');
      A.admin.loadSettings();
    } catch (err) {
      A.toast(err.message, 'err');
    }
  };

  A.admin.removeIpBan = function (ip) {
    A.confirm({
      title: A.t("解除 IP 封禁"),
      text: A.t("解除后 ") + ip + A.t(" 将可以重新访问站点。"),
      okText: A.t("解除封禁"),
      onOk: async () => {
        try {
          await A.api('DELETE', '/api/admin/ipbans/' + encodeURIComponent(ip));
          A.toast(A.t("已解除封禁"), 'ok');
          A.admin.loadSettings();
        } catch (err) {
          A.toast(err.message, 'err');
        }
      },
    });
  };
})();
