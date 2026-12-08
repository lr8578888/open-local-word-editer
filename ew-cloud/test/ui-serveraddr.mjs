#!/usr/bin/env node
/* 界面测试第二套：验证「客户端可以自己填服务端地址」。
   起两个实例 A / B，页面从 A 打开，再在界面里把地址改成 B，
   然后注册并确认数据落在 B 上、A 上什么都没留下。 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let JSDOM;
try { ({ JSDOM } = require('jsdom')); }
catch {
  try { ({ JSDOM } = require(path.join(os.homedir(), 'ew-ui-test', 'node_modules', 'jsdom'))); }
  catch { console.log('缺少 jsdom：先执行  npm i --prefix ~/ew-ui-test jsdom'); process.exit(1); }
}

const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PA = Number(process.env.EW_A_PORT || (8900 + Math.floor(Math.random() * 40)));
const PB = PA + 1;
const DIR_A = path.join(os.homedir(), 'ew-srvA');
const DIR_B = path.join(os.homedir(), 'ew-srvB');
const DATAA = '/storage/emulated/0/Download/dsh/ew-srvA-data';
const DATAB = '/storage/emulated/0/Download/dsh/ew-srvB-data';

let pass = 0, fail = 0;
const ok = (n, c, extra = '') => {
  if (c) { pass++; console.log('  ✓ ' + n); }
  else { fail++; console.log('  ✗ ' + n + (extra ? '  → ' + extra : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function bootInstance(dir, data, port) {
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.rm(data, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  await fsp.copyFile(path.join(APP, 'server.mjs'), path.join(dir, 'server.mjs'));
  await fsp.cp(path.join(APP, 'public'), path.join(dir, 'public'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ port, bind: '127.0.0.1', storageRoot: data }, null, 2));
  const child = spawn(process.argv0, [path.join(dir, 'server.mjs')], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) break; } catch {}
    await sleep(200);
  }
  return child;
}

async function main() {
  const ca = await bootInstance(DIR_A, DATAA, PA);
  const cb = await bootInstance(DIR_B, DATAB, PB);
  const cleanup = () => { try { ca.kill('SIGKILL'); } catch {} try { cb.kill('SIGKILL'); } catch {} };
  process.on('exit', cleanup);
  process.on('uncaughtException', e => { console.error('异常：', e); cleanup(); process.exit(1); });
  process.on('unhandledRejection', e => { console.error('异常：', e); cleanup(); process.exit(1); });

  console.log(`\n=== A(页面来源) :${PA}   B(要切换到的服务端) :${PB} ===\n`);

  const A = `http://127.0.0.1:${PA}`;
  const B = `http://127.0.0.1:${PB}`;
  const html = await fsp.readFile(path.join(APP, 'public', 'index.html'), 'utf8');
  const dom = new JSDOM(html, { url: A + '/', runScripts: 'dangerously', pretendToBeVisual: true });
  const { window } = dom;
  const doc = window.document;
  /* 跟着页面所在的 base 走：jsdom 没有 fetch，这里用 Node 的，相对路径按 A 解析 */
  window.fetch = (u, o) => fetch(new URL(String(u), A + '/').toString(), o);
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const $ = id => doc.getElementById(id);
  const click = el => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await sleep(200);

  /* 1 默认地址 = 页面来源 */
  ok('登录页显示当前服务端地址', $('aBase').textContent === `127.0.0.1:${PA}`, $('aBase').textContent);
  ok('默认地址没有写进 localStorage（跟随页面）', !window.localStorage.getItem('ewcloud.base'));

  /* 2 打开地址弹层，填一个错的地址 */
  click($('aBaseEdit'));
  await sleep(100);
  ok('地址弹层能打开', $('maskSrv').classList.contains('show'));
  ok('弹层里预填了当前地址', $('srvUrl').value === `127.0.0.1:${PA}`, $('srvUrl').value);
  $('srvUrl').value = 'ftp://1.2.3.4';
  click($('srvSave'));
  await sleep(80);
  ok('非 http(s) 地址被拒绝', $('srvErr').textContent.includes('格式不对') && $('maskSrv').classList.contains('show'), $('srvErr').textContent);

  /* 3 测试连接：先连一个没人监听的端口，应当报失败 */
  $('srvUrl').value = '127.0.0.1:1';
  click($('srvTest'));
  await sleep(800);
  ok('连不上时给出失败提示', $('srvErr').textContent.includes('连不上'), $('srvErr').textContent);

  /* 4 改成 B 并测试连接 */
  $('srvUrl').value = `127.0.0.1:${PB}`;
  click($('srvTest'));
  await sleep(800);
  ok('测试连接成功', $('srvErr').textContent.includes('连接成功'), $('srvErr').textContent);
  ok('提示里带了服务端端口', $('srvErr').textContent.includes(String(PB)));

  /* 5 保存 → 地址写进 localStorage，界面上的地址跟着变 */
  click($('srvSave'));
  await sleep(200);
  ok('保存后关闭弹层', !$('maskSrv').classList.contains('show'));
  ok('地址已写入 localStorage', window.localStorage.getItem('ewcloud.base') === B, String(window.localStorage.getItem('ewcloud.base')));
  ok('登录页地址显示为 B', $('aBase').textContent === `127.0.0.1:${PB}`, $('aBase').textContent);

  /* 6 在新地址上注册，数据必须落在 B */
  click($('tabReg'));
  $('aUser').value = '跨机测试'; $('aPass').value = 'pass1234'; $('aPass2').value = 'pass1234';
  click($('aGo'));
  await sleep(1800);
  ok('在 B 上注册并进入主界面', $('app').classList.contains('show'), $('aErr').textContent);

  const tk = window.localStorage.getItem('ewcloud.token');
  ok('拿到 B 的 token', !!tk);
  const bWorks = await (await fetch(B + '/api/works', { headers: { Authorization: 'Bearer ' + tk } })).json();
  ok('token 在 B 上有效', bWorks.ok === true, JSON.stringify(bWorks).slice(0, 60));
  const aWorks = await fetch(A + '/api/works', { headers: { Authorization: 'Bearer ' + tk } });
  ok('token 在 A 上无效（确实连的是 B）', aWorks.status === 401, String(aWorks.status));
  const aHasAccount = fs.existsSync(path.join(DATAA, '_system', 'accounts.enc'));
  const bHasAccount = fs.existsSync(path.join(DATAB, '_system', 'accounts.enc'));
  ok('A 的数据目录里没有账号', !aHasAccount);
  ok('B 的数据目录里有账号', bHasAccount);

  /* 7 建作品，落在 B */
  $('newName').value = '只在 B 上的作品';
  click($('nGo'));
  await sleep(900);
  const bList = await (await fetch(B + '/api/works', { headers: { Authorization: 'Bearer ' + tk } })).json();
  ok('新作品存到了 B', (bList.works || []).some(w => w.title === '只在 B 上的作品'), JSON.stringify(bList).slice(0, 80));

  /* 8 切回「跟随页面」（留空）*/
  click($('btnAside'));
  click($('btnSettings'));
  await sleep(400);
  ok('设置里能看到服务端一行', $('sBase').textContent === `127.0.0.1:${PB}`, $('sBase').textContent);
  click($('rowSrv'));
  await sleep(150);
  ok('从设置也能打开地址弹层', $('maskSrv').classList.contains('show'));
  $('srvUrl').value = '';
  click($('srvSave'));
  await sleep(300);
  ok('留空后回到「跟随页面」', !window.localStorage.getItem('ewcloud.base'));
  ok('清空地址后回到登录页（token 已清）', $('auth').classList.contains('show') && !$('app').classList.contains('show'));
  ok('登录页地址回到 A', $('aBase').textContent === `127.0.0.1:${PA}`, $('aBase').textContent);

  /* 9 A 上还没有账号，用 A 地址注册一个，验证两边数据互不干扰 */
  click($('tabReg'));
  $('aUser').value = 'A机测试'; $('aPass').value = 'pass1234'; $('aPass2').value = 'pass1234';
  click($('aGo'));
  await sleep(1800);
  ok('在 A 上也能注册（两套数据独立）', $('app').classList.contains('show'), $('aErr').textContent);
  const tkA = window.localStorage.getItem('ewcloud.token');
  const aOnly = await (await fetch(A + '/api/works', { headers: { Authorization: 'Bearer ' + tkA } })).json();
  ok('A 上看不到 B 的作品', aOnly.ok === true && !(aOnly.works || []).some(w => w.title === '只在 B 上的作品'));

  dom.window.close();
  cleanup();
  await sleep(300);
  await fsp.rm(DIR_A, { recursive: true, force: true });
  await fsp.rm(DIR_B, { recursive: true, force: true });
  await fsp.rm(DATAA, { recursive: true, force: true });
  await fsp.rm(DATAB, { recursive: true, force: true });
  console.log(`\n=== 服务端地址测试：${pass} 通过 / ${fail} 失败 ===\n`);
  if (fail) process.exitCode = 1;
}

main().catch(e => { console.error('测试异常：', e); process.exit(1); });
