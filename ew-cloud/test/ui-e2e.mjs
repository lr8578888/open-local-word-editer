#!/usr/bin/env node
/* Web 客户端 UI 端到端测试：用 jsdom 真跑一遍 index.html 的界面逻辑，
   后端用临时实例（端口 8797 + 独立数据目录），不碰正式数据。 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
/* jsdom 不是服务端的依赖，只是测试用；先找本目录，再找 ~/ew-ui-test 里的那份 */
let JSDOM;
try { ({ JSDOM } = require('jsdom')); }
catch {
  try { ({ JSDOM } = require(path.join(os.homedir(), 'ew-ui-test', 'node_modules', 'jsdom'))); }
  catch { console.log('缺少 jsdom：先执行  npm i --prefix ~/ew-ui-test jsdom'); process.exit(1); }
}

const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const T = path.join(os.homedir(), 'ew-ui-serve');
const PORT = Number(process.env.EW_UI_PORT || (8800 + Math.floor(Math.random() * 90)));
const BASE = `http://127.0.0.1:${PORT}/`;
const DATA = '/storage/emulated/0/Download/dsh/ew-ui-data';

let pass = 0, fail = 0;
const ok = (n, c, extra = '') => {
  if (c) { pass++; console.log('  ✓ ' + n); }
  else { fail++; console.log('  ✗ ' + n + (extra ? '  → ' + extra : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  await fsp.rm(T, { recursive: true, force: true });
  await fsp.rm(DATA, { recursive: true, force: true });
  await fsp.mkdir(T, { recursive: true });
  await fsp.copyFile(path.join(APP, 'server.mjs'), path.join(T, 'server.mjs'));
  await fsp.cp(path.join(APP, 'public'), path.join(T, 'public'), { recursive: true });
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ port: PORT, bind: '127.0.0.1', storageRoot: DATA }, null, 2));

  const child = spawn(process.argv0, [path.join(T, 'server.mjs')], { cwd: T, stdio: ['ignore', 'pipe', 'pipe'] });
  const cleanup = () => { try { child.kill('SIGKILL'); } catch {} };
  process.on('exit', cleanup);
  process.on('uncaughtException', e => { console.error('异常：', e); cleanup(); process.exit(1); });
  process.on('unhandledRejection', e => { console.error('异常：', e); cleanup(); process.exit(1); });

  let up = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + 'api/health'); if (r.ok) { up = true; break; } } catch {}
    await sleep(200);
  }
  if (!up) { console.log('服务端没起来'); cleanup(); process.exit(1); }
  console.log('\n=== 临时服务端已就绪（端口 ' + PORT + '），开始跑界面 ===\n');

  /* ---- 装载页面 ---- */
  const html = await fsp.readFile(path.join(APP, 'public', 'index.html'), 'utf8');
  const dom = new JSDOM(html, { url: BASE, runScripts: 'dangerously', pretendToBeVisual: true });
  const { window } = dom;
  const doc = window.document;
  /* jsdom 没有 fetch，用 Node 的，并把相对路径补成绝对地址 */
  window.fetch = (u, o) => fetch(new URL(String(u), BASE).toString(), o);
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const $ = id => doc.getElementById(id);
  const fire = (el, type, opts = {}) => el.dispatchEvent(new window.Event(type, { bubbles: true, ...opts }));
  const click = el => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  await sleep(120);

  /* ---- 1 首屏是登录页 ---- */
  ok('首屏显示登录/注册页', $('auth').classList.contains('show') && !$('app').classList.contains('show'));
  ok('默认是登录模式（不显示确认密码）', $('regPass2Wrap').style.display === 'none');

  /* ---- 2 切到注册 ---- */
  click($('tabReg'));
  ok('切到注册模式显示确认密码框', $('regPass2Wrap').style.display !== 'none' && $('aGo').textContent.includes('注册'));

  /* ---- 3 空值校验 ---- */
  click($('aGo'));
  await sleep(50);
  ok('空用户名/密码时给出提示', $('aErr').textContent.includes('请填写'));

  /* ---- 4 两次密码不一致 ---- */
  $('aUser').value = '界面测试'; $('aPass').value = 'pass1234'; $('aPass2').value = 'pass9999';
  click($('aGo')); await sleep(60);
  ok('两次密码不一致时拦住', $('aErr').textContent.includes('不一样'));

  /* ---- 5 正确注册 ---- */
  $('aPass2').value = 'pass1234';
  click($('aGo'));
  await sleep(1500);
  ok('注册成功进入主界面', $('app').classList.contains('show') && !$('auth').classList.contains('show'), 'aErr=' + $('aErr').textContent);
  ok('拿到 token 并写进 localStorage', !!window.localStorage.getItem('ewcloud.token'), String(window.localStorage.getItem('ewcloud.token')).slice(0, 8));

  /* ---- 6 没作品时自动弹出新建 ---- */
  await sleep(300);
  ok('首次进入自动弹出「新建作品」', $('maskNew').classList.contains('show'));

  /* ---- 7 新建世界观 ---- */
  $('newName').value = '潮汐纪年';
  click($('nGo'));
  await sleep(700);
  ok('新建后关闭弹层', !$('maskNew').classList.contains('show'));
  ok('标题栏显示作品名', $('workTitle').value === '潮汐纪年');
  ok('右侧列表出现该作品', $('wlist').textContent.includes('潮汐纪年'));
  ok('默认板块是「世界概览」', $('mods').textContent.includes('世界概览'));
  ok('空作品给出占位提示', $('blocks').textContent.includes('还没有词块'));

  /* ---- 8 添加词块并自动保存 ---- */
  click($('fabAdd'));
  await sleep(80);
  const ta = doc.querySelector('#blocks textarea');
  ok('点 ＋ 出现一个输入框', !!ta);
  ta.value = '大海每月上涨十三次，潮声如钟。';
  fire(ta, 'input');
  await sleep(120);
  ok('输入后状态变成「未保存」', $('saveState').textContent.includes('未保存'));
  await sleep(1000);
  ok('0.7 秒防抖后自动保存成功', $('saveState').textContent.includes('已保存'), $('saveState').textContent);

  /* ---- 9 服务端确认真的存下去了 ---- */
  const tok = window.localStorage.getItem('ewcloud.token');
  const list = await (await fetch(BASE + 'api/works', { headers: { Authorization: 'Bearer ' + tok } })).json();
  ok('服务端列表里有 1 个作品', list.works.length === 1);
  const wdoc = await (await fetch(BASE + 'api/works/' + list.works[0].id, { headers: { Authorization: 'Bearer ' + tok } })).json();
  ok('正文字节完整写入了作品', JSON.stringify(wdoc.state).includes('潮声如钟'));

  /* ---- 10 加板块 ---- */
  window.prompt = () => '地理';
  click(doc.getElementById('modAdd'));
  await sleep(150);
  ok('新板块出现在板块条上', $('mods').textContent.includes('地理'));
  ok('切到新板块后是空的', $('blocks').textContent.includes('还没有词块'));
  await sleep(900);
  ok('板块结构已保存', (await (await fetch(BASE + 'api/works/' + list.works[0].id, { headers: { Authorization: 'Bearer ' + tok } })).json()).state.modules.includes('地理'));

  /* ---- 11 类型筛选 ---- */
  const filterBtns = [...$('filters').children];
  const storyBtn = filterBtns.find(b => b.dataset.t === 'story');
  click(storyBtn); await sleep(80);
  ok('筛到「故事」时列表为空', $('wlist').textContent.includes('还没有作品'));
  click(filterBtns.find(b => b.dataset.t === 'all')); await sleep(80);
  ok('筛回「全部」又有作品', $('wlist').textContent.includes('潮汐纪年'));

  /* ---- 12 设置抽屉 ---- */
  click($('btnSettings'));
  await sleep(500);
  ok('设置抽屉打开', $('maskSet').classList.contains('show'));
  ok('显示账号名', $('sUser').textContent === '界面测试');
  ok('显示加密算法', $('sEnc').textContent.includes('AES-256-GCM'));
  ok('显示存储目录', $('sRoot').textContent.includes('ew-ui-data'));
  ok('显示局域网地址', $('sUrls').textContent.includes('http'));
  ok('显示用量', $('sUse').textContent.includes('1 个作品'));

  /* ---- 13 目录浏览弹层 ---- */
  click($('rowStore'));
  await sleep(500);
  ok('目录浏览弹层打开', $('maskFs').classList.contains('show'));
  ok('目录列表有内容', $('fsList').children.length > 0, String($('fsList').children.length));
  ok('当前路径已显示', $('fsPath').textContent.includes('/storage'));
  click($('fsUp')); await sleep(400);
  ok('「上一级」能回退', $('fsPath').textContent.trim().length > 0);
  click(doc.querySelector('#maskFs [data-close]'));
  await sleep(100);
  ok('关闭目录弹层', !$('maskFs').classList.contains('show'));

  /* ---- 14 改密码 ---- */
  click($('rowPw'));
  await sleep(100);
  ok('改密码弹层打开', $('maskPw').classList.contains('show'));
  $('pOld').value = 'pass1234'; $('pNew').value = 'newpass1234';
  click($('pGo'));
  await sleep(1600);
  ok('改密码成功并关闭弹层', !$('maskPw').classList.contains('show'), $('pErr').textContent);
  const newTok = window.localStorage.getItem('ewcloud.token');
  ok('新 token 与旧的不同', newTok !== tok);
  ok('旧 token 已失效', (await fetch(BASE + 'api/works', { headers: { Authorization: 'Bearer ' + tok } })).status === 401);
  ok('新 token 可用', (await fetch(BASE + 'api/works', { headers: { Authorization: 'Bearer ' + newTok } })).status === 200);

  /* ---- 15 退出 ---- */
  click($('btnSettings')); await sleep(300);
  click($('rowLogout'));
  await sleep(400);
  ok('退出后回到登录页', $('auth').classList.contains('show') && !$('app').classList.contains('show'));
  ok('退出后本地 token 已清空', !window.localStorage.getItem('ewcloud.token'));

  /* ---- 16 用新密码重新登录 ---- */
  click($('tabLogin'));
  $('aUser').value = '界面测试'; $('aPass').value = 'newpass1234';
  click($('aGo'));
  await sleep(1600);
  ok('新密码能重新登录', $('app').classList.contains('show'));
  ok('登录后旧作品还在列表里', $('wlist').textContent.includes('潮汐纪年'));

  /* ---- 17 打开作品，正文回填 ---- */
  click(doc.querySelector('.wcard'));
  await sleep(500);
  const ta2 = doc.querySelector('#blocks textarea');
  ok('打开作品后正文回填正确', !!ta2 && ta2.value.includes('潮声如钟'), ta2 ? ta2.value : '(无输入框)');

  /* ---- 18 删除最后一条词块 ---- */
  window.confirm = () => true;
  const del = doc.querySelector('#blocks [data-del]');
  click(del);
  await sleep(200);
  ok('删除词块后回到空态', $('blocks').textContent.includes('还没有词块'));
  await sleep(900);
  /* 退出再登录会换 token，检查保存结果得用当前 token */
  const liveTok = window.localStorage.getItem('ewcloud.token');
  const after = await (await fetch(BASE + 'api/works/' + list.works[0].id, { headers: { Authorization: 'Bearer ' + liveTok } })).json();
  ok('删除已保存到服务端', (after.state.blocks['世界概览'] || []).length === 0, JSON.stringify(after.state.blocks));

  dom.window.close();
  cleanup();
  await sleep(300);
  console.log(`\n=== 界面测试：${pass} 通过 / ${fail} 失败 ===\n`);
  if (fail) process.exitCode = 1;
}

main().catch(e => { console.error('测试异常：', e); process.exit(1); });
