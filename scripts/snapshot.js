#!/usr/bin/env node
'use strict';

// 部署前从线上拉取一份完整数据备份，供新版本启动时导入，避免重新部署丢数据。
// 用法：AURORA_ADMIN_PASS=*** node scripts/snapshot.js
// 可选：AURORA_BASE / AURORA_ADMIN_USER

const fs = require('fs');
const path = require('path');

const base = (process.env.AURORA_BASE || 'https://aurora3.traesite.cn').replace(/\/$/, '');
const username = process.env.AURORA_ADMIN_USER || 'admin';
const password = process.env.AURORA_ADMIN_PASS || '';

(async () => {
  if (!password) throw new Error('缺少 AURORA_ADMIN_PASS 环境变量');
  const login = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const loginData = await login.json().catch(() => ({}));
  if (!login.ok || !loginData.token) throw new Error(loginData.error || '管理员登录失败，未生成快照');
  const res = await fetch(base + '/api/admin/export?type=backup', {
    headers: { Authorization: 'Bearer ' + loginData.token },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || '导出备份失败');
  }
  const text = await res.text();
  const data = JSON.parse(text);
  const outDir = path.join(__dirname, '..', 'backups');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  fs.writeFileSync(path.join(outDir, 'latest.json'), text);
  fs.writeFileSync(path.join(outDir, stamp + '.json'), text);
  console.log('快照已保存: ' + data.users.length + ' 位用户, ' + data.groups.length + ' 个群组, ' + data.messages.length + ' 条消息');
})().catch((err) => {
  console.error('快照失败:', err.message);
  process.exit(1);
});
