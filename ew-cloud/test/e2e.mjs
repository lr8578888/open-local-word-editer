#!/usr/bin/env node
/* ew-cloud 端到端测试：在临时副本上跑，绝不碰正式数据 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const T = path.join(os.homedir(), 'ew-cloud-test');
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA1 = '/storage/emulated/0/Download/dsh/ew-cloud-test-data';
const DATA2 = '/storage/emulated/0/Download/dsh/ew-cloud-test-data2';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
};
const J = async (p, opt = {}) => {
  const r = await fetch(BASE + p, {
    method: opt.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opt.token ? { Authorization: 'Bearer ' + opt.token } : {}) },
    body: opt.body ? JSON.stringify(opt.body) : undefined
  });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
};

async function main() {
  await fsp.rm(T, { recursive: true, force: true });
  await fsp.rm(DATA1, { recursive: true, force: true });
  await fsp.rm(DATA2, { recursive: true, force: true });
  await fsp.mkdir(T, { recursive: true });
  await fsp.copyFile(path.join(APP, 'server.mjs'), path.join(T, 'server.mjs'));
  await fsp.cp(path.join(APP, 'public'), path.join(T, 'public'), { recursive: true });
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ port: PORT, bind: '0.0.0.0', storageRoot: DATA1 }, null, 2));

  /* 注意：本机 node 是用 Android linker 起来的，process.execPath 指向 linker64，
     所以必须用 process.argv0（真实 node 路径）而不是 process.execPath。 */
  const NODE_BIN = process.env.EW_NODE_BIN || process.argv0;
  const child = spawn(NODE_BIN, [path.join(T, 'server.mjs')], { cwd: T, stdio: ['ignore', 'pipe', 'pipe'] });
  let boot = '';
  child.stdout.on('data', d => boot += d.toString());
  child.stderr.on('data', d => boot += d.toString());

  /* 等健康检查通过 */
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  if (!up) { console.log('启动失败：\n' + boot); child.kill('SIGKILL'); process.exit(1); }
  console.log('\n=== 服务已启动（端口 ' + PORT + '）===\n');

  /* 1 未登录访问 */
  ok('未登录访问作品列表 → 401', (await J('/api/works')).status === 401);

  /* 2 注册 */
  const reg = await J('/api/auth/register', { method: 'POST', body: { username: '测试用户', password: 'hunter2hunter2' } });
  ok('注册成功并拿到 token', reg.status === 200 && !!reg.data.token, JSON.stringify(reg.data));
  const tok = reg.data.token;
  ok('首个账号是主账号', reg.data.user && reg.data.user.role === 'owner');

  /* 3 重复注册 */
  ok('重复用户名 → 409', (await J('/api/auth/register', { method: 'POST', body: { username: '测试用户', password: 'x123456' } })).status === 409);
  ok('弱密码 → 400', (await J('/api/auth/register', { method: 'POST', body: { username: 'bob', password: '123' } })).status === 400);

  /* 4 me */
  const me = await J('/api/auth/me', { token: tok });
  ok('获取当前用户', me.status === 200 && me.data.user.username === '测试用户');

  /* 5 新建作品 */
  const cw = await J('/api/works', { method: 'POST', token: tok, body: { type: 'world', title: '潮汐纪年' } });
  ok('新建世界观', cw.status === 200 && cw.data.work.id, JSON.stringify(cw.data));
  const wid = cw.data.work.id;

  /* 6 读回 */
  const gw = await J('/api/works/' + wid, { token: tok });
  ok('读回作品且初始为 1 版', gw.status === 200 && gw.data.version === 1 && gw.data.title === '潮汐纪年');

  /* 7 保存（带版本号） */
  const state = { name: '潮汐纪年', modules: ['世界概览', '地理'], blocks: { '世界概览': [{ id: 'a1', text: '大海每月上涨十三次，潮声如钟。' }], '地理': [{ id: 'b1', text: '群星礁' }] }, updated: Date.now() };
  const sv = await J('/api/works/' + wid, { method: 'PUT', token: tok, body: { title: '潮汐纪年', state, version: 1 } });
  ok('保存成功并升到 2 版', sv.status === 200 && sv.data.version === 2, JSON.stringify(sv.data));

  /* 8 旧版本再保存 → 409 冲突 */
  ok('用旧版本号保存 → 409', (await J('/api/works/' + wid, { method: 'PUT', token: tok, body: { title: 'x', state, version: 1 } })).status === 409);

  /* 9 列表 */
  const lw = await J('/api/works', { token: tok });
  ok('列表包含该作品且词块计数正确', lw.status === 200 && lw.data.works.length === 1 && lw.data.works[0].blocks === 2, JSON.stringify(lw.data.works));

  /* 10 落盘必须是密文 */
  const sysA = path.join(DATA1, '_system', 'accounts.enc');
  const accRaw = fs.readFileSync(sysA, 'utf8');
  ok('accounts.enc 里看不到用户名明文', !accRaw.includes('测试用户') && !accRaw.includes('hunter2'));
  const workEnc = path.join(DATA1, 'users', gw.data.owner, 'works', wid + '.enc');
  const workRaw = fs.readFileSync(workEnc, 'utf8');
  ok('作品文件里看不到正文明文', !workRaw.includes('潮声如钟') && !workRaw.includes('群星礁'));
  const box = JSON.parse(workRaw);
  ok('密文结构为 AES-256-GCM(iv+tag+data)', box.v === 1 && !!box.iv && !!box.tag && !!box.data);

  /* 11 目录浏览与越权 */
  const ls = await J('/api/fs/ls?path=/storage/emulated/0/Download', { token: tok });
  ok('目录浏览 /Download', ls.status === 200 && Array.isArray(ls.data.dirs));
  const bad = await J('/api/fs/ls?path=/data/data', { token: tok });
  ok('浏览系统私有目录 → 403', bad.status === 403, String(bad.status));
  const trav = await fetch(BASE + '/../server.mjs');
  ok('静态目录穿越被拦', trav.status === 404 || trav.status === 403, String(trav.status));

  /* 12 设置 */
  const st = await J('/api/settings', { token: tok });
  ok('设置里能看到加密算法与用量', st.status === 200 && /AES-256-GCM/.test(JSON.stringify(st.data)) && st.data.usage.works === 1);

  /* 13 换存储目录（迁移） */
  const mig = await J('/api/settings/storage', { method: 'POST', token: tok, body: { path: DATA2 } });
  ok('切换存储目录成功', mig.status === 200 && mig.data.storageRoot === DATA2, JSON.stringify(mig.data));
  const lw2 = await J('/api/works', { token: tok });
  ok('迁移后数据仍可解密读取', lw2.status === 200 && lw2.data.works.length === 1 && lw2.data.works[0].title === '潮汐纪年');
  const gw2 = await J('/api/works/' + wid, { token: tok });
  ok('迁移后正文完整', gw2.status === 200 && JSON.stringify(gw2.data.state).includes('潮声如钟'));
  ok('旧目录保留了一份加密副本', fs.existsSync(path.join(DATA2, '_system', 'accounts.enc')));
  ok('迁移前快照已生成', fs.existsSync(path.join(T, 'migrations')) && fs.readdirSync(path.join(T, 'migrations')).length >= 1);

  /* 14 登录失败/成功 */
  ok('错误密码 → 401', (await J('/api/auth/login', { method: 'POST', body: { username: '测试用户', password: 'nope' } })).status === 401);
  ok('不存在的账号 → 401（不泄露是否存在）', (await J('/api/auth/login', { method: 'POST', body: { username: 'ghost', password: 'x' } })).status === 401);
  const li = await J('/api/auth/login', { method: 'POST', body: { username: '测试用户', password: 'hunter2hunter2' } });
  ok('正确密码登录成功', li.status === 200 && !!li.data.token);

  /* 15 导出 */
  const ex = await fetch(BASE + '/api/export', { headers: { Authorization: 'Bearer ' + tok } });
  const exJson = await ex.json();
  ok('导出含 1 个作品且是明文 JSON', ex.status === 200 && exJson.works.length === 1 && JSON.stringify(exJson).includes('潮声如钟'));

  /* 16 改密码 → 旧会话失效 */
  const pw = await J('/api/auth/password', { method: 'POST', token: tok, body: { oldPassword: 'hunter2hunter2', newPassword: 'newpass123456' } });
  ok('改密码成功', pw.status === 200 && !!pw.data.token);
  ok('改密码后旧 token 失效', (await J('/api/works', { token: tok })).status === 401);
  ok('改密码后新 token 可用', (await J('/api/works', { token: pw.data.token })).status === 200);
  ok('旧密码登录失败', (await J('/api/auth/login', { method: 'POST', body: { username: '测试用户', password: 'hunter2hunter2' } })).status === 401);
  ok('新密码登录成功', (await J('/api/auth/login', { method: 'POST', body: { username: '测试用户', password: 'newpass123456' } })).status === 200);

  /* 17 登出 */
  const tok2 = (await J('/api/auth/login', { method: 'POST', body: { username: '测试用户', password: 'newpass123456' } })).data.token;
  await J('/api/auth/logout', { method: 'POST', token: tok2 });
  ok('登出后 token 失效', (await J('/api/works', { token: tok2 })).status === 401);

  /* 18 静态页面 */
  const idx = await fetch(BASE + '/');
  const html = await idx.text();
  ok('Web 客户端首页可访问', idx.status === 200 && html.includes('EwCloud'));
  ok('首页带 CSP 头', !!idx.headers.get('content-security-policy'));

  /* 19 跨源支持：客户端可能被放到别的地址，必须放行 CORS 与预检 */
  const pre = await fetch(BASE + '/api/works', {
    method: 'OPTIONS',
    headers: { Origin: 'http://192.168.1.50:9000', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,content-type' }
  });
  ok('预检 OPTIONS 返回 204', pre.status === 204, String(pre.status));
  ok('预检允许任意来源', pre.headers.get('access-control-allow-origin') === '*', String(pre.headers.get('access-control-allow-origin')));
  ok('预检允许 Authorization 头', /authorization/i.test(pre.headers.get('access-control-allow-headers') || ''));
  const corsGet = await fetch(BASE + '/api/health', { headers: { Origin: 'http://192.168.1.50:9000' } });
  ok('普通接口也带 CORS 头', corsGet.headers.get('access-control-allow-origin') === '*');
  const hd = await (await fetch(BASE + '/api/health')).json();
  ok('健康检查带服务名与端口', hd.service === 'ew-cloud' && hd.port === PORT, JSON.stringify(hd));

  /* 20 单文件客户端也能取到 */
  const portable = await fetch(BASE + '/client.html');
  const phtml = await portable.text();
  ok('单文件客户端可访问', portable.status === 200 && phtml.includes('EwCloud'));
  ok('单文件客户端不引用外部资源', !/href="\/(manifest|icon)/.test(phtml) && !phtml.includes('href="/icon.svg"'));

  /* 21 删除作品 */
  ok('删除作品', (await J('/api/works/' + wid, { method: 'DELETE', token: pw.data.token })).status === 200);
  ok('删除后列表为空', (await J('/api/works', { token: pw.data.token })).data.works.length === 0);

  child.kill('SIGTERM');
  await new Promise(r => setTimeout(r, 500));
  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===\n`);
  if (fail) process.exitCode = 1;
}

main().catch(e => { console.error('测试异常：', e); process.exit(1); });
