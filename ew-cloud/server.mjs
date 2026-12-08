#!/usr/bin/env node
/* ============================================================================
 *  ew-cloud 服务端 v1.0.0
 *  局域网内容服务：账户管理 + 作品内容存储 + 加密落盘 + 可选存储目录
 *
 *  设计要点
 *  ─ 零外部依赖，只用 Node 内置模块（node:http / node:crypto / node:fs）
 *  ─ 账号、会话、作品正文全部 AES-256-GCM 加密落盘；密码只存 scrypt 哈希
 *  ─ 主密钥 secret.key 只放在应用目录（0600），与数据目录分离：
 *    换存储位置不会导致旧数据解不开
 *  ─ 监听 0.0.0.0，同一局域网内的手机/电脑用浏览器即可访问
 * ==========================================================================*/
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const scrypt = promisify(crypto.scrypt);
const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(APP_DIR, 'config.json');
const SECRET_PATH = path.join(APP_DIR, 'secret.key');
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const VERSION = '1.0.0';

const DEFAULT_ROOT = '/storage/emulated/0/Download/dsh/ew-cloud-data';
const DEFAULT_PORT = 8730;
/* 目录浏览只允许这几棵子树，避免被拿来扫整个文件系统 */
const BROWSE_ROOTS = ['/storage/emulated/0', os.homedir()];

const MAX_BODY = 16 * 1024 * 1024;      // 单次请求体上限 16MB
const TOKEN_TTL_MS = 30 * 24 * 3600e3;  // 会话 30 天
const SCRYPT_N = 1 << 15;

/* ---------------------------------------------------------------- 基础工具 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const nowISO = () => new Date().toISOString();
const randHex = n => crypto.randomBytes(n).toString('hex');

function log(...a) {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}`;
  console.log(line);
  try { fs.appendFileSync(path.join(APP_DIR, 'server.log'), line + '\n'); } catch {}
}

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); return p; }

function atomicWrite(file, buf) {
  const tmp = file + '.tmp-' + process.pid;
  ensureDir(path.dirname(file));
  fs.writeFileSync(tmp, buf, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/* -------------------------------------------------------------- 配置 */
function loadConfig() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch {}
  return {
    port: Number(cfg.port) || DEFAULT_PORT,
    bind: cfg.bind || '0.0.0.0',
    storageRoot: cfg.storageRoot || DEFAULT_ROOT,
    createdAt: cfg.createdAt || nowISO()
  };
}
let CONFIG = loadConfig();
function saveConfig() { atomicWrite(CONFIG_PATH, Buffer.from(JSON.stringify(CONFIG, null, 2), 'utf8')); }

/* 首次启动就把 config.json 落盘，用户可以直接改端口/存储目录再用 start.sh 重启 */
function ensureConfigFile() {
  if (fs.existsSync(CONFIG_PATH)) return;
  try { saveConfig(); } catch (e) { log('config.json 写入失败', e.message); }
}

/* ------------------------------------------------------ 主密钥 / 加解密 */
function loadSecret() {
  if (fs.existsSync(SECRET_PATH)) {
    const hex = fs.readFileSync(SECRET_PATH, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
  }
  const key = crypto.randomBytes(32);
  ensureDir(APP_DIR);
  fs.writeFileSync(SECRET_PATH, key.toString('hex') + '\n', { mode: 0o600 });
  return key;
}
const MASTER = loadSecret();

/** 加密任意可 JSON 序列化的对象 → 字符串（AES-256-GCM） */
function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', MASTER, iv);
  const data = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), 'utf8')), c.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') });
}
/** 解密 seal() 的产物 */
function open(text) {
  const box = JSON.parse(text);
  if (!box || box.v !== 1) throw new Error('bad cipher box');
  const d = crypto.createDecipheriv('aes-256-gcm', MASTER, Buffer.from(box.iv, 'base64'));
  d.setAuthTag(Buffer.from(box.tag, 'base64'));
  const buf = Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]);
  return JSON.parse(buf.toString('utf8'));
}

/* ------------------------------------------------------------- 存储布局 */
const sysDir = () => path.join(CONFIG.storageRoot, '_system');
const usersDir = () => path.join(CONFIG.storageRoot, 'users');
const accountsFile = () => path.join(sysDir(), 'accounts.enc');
const sessionsFile = () => path.join(sysDir(), 'sessions.enc');
const worksDir = uid => path.join(usersDir(), uid, 'works');

function ensureStorage() {
  ensureDir(sysDir());
  ensureDir(usersDir());
}

function readEncFile(file, fallback) {
  try { return open(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (fs.existsSync(file)) log('读加密文件失败', file, e.message); return fallback; }
}
function writeEncFile(file, obj) { atomicWrite(file, Buffer.from(seal(obj), 'utf8')); }

let ACCOUNTS = null;
function accounts() {
  if (!ACCOUNTS) { ensureStorage(); ACCOUNTS = readEncFile(accountsFile(), []); }
  return ACCOUNTS;
}
function saveAccounts() { writeEncFile(accountsFile(), accounts()); }

let SESSIONS = null;
function sessions() {
  if (!SESSIONS) {
    ensureStorage();
    SESSIONS = readEncFile(sessionsFile(), []);
    const t = Date.now();
    SESSIONS = SESSIONS.filter(s => new Date(s.exp).getTime() > t);
  }
  return SESSIONS;
}
function saveSessions() { writeEncFile(sessionsFile(), sessions()); }

/* ------------------------------------------------------------- 密码哈希 */
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const dk = await scrypt(pw, salt, 64, { N: SCRYPT_N, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
  return { salt: salt.toString('base64'), hash: Buffer.from(dk).toString('base64'), algo: 'scrypt-32768-8-1-64' };
}
async function verifyPassword(pw, rec) {
  try {
    const dk = await scrypt(pw, Buffer.from(rec.salt, 'base64'), 64, { N: SCRYPT_N, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
    const a = Buffer.from(dk), b = Buffer.from(rec.hash, 'base64');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

/* --------------------------------------------------------------- 会话 */
function tokenHash(t) { return crypto.createHash('sha256').update(t).digest('hex'); }
function issueSession(uid, ip) {
  const token = randHex(32);
  const s = sessions();
  s.push({ th: tokenHash(token), uid, ip: ip || '', created: nowISO(), exp: new Date(Date.now() + TOKEN_TTL_MS).toISOString() });
  saveSessions();
  return token;
}
function sessionUser(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer\s+([0-9a-f]{64})$/i.exec(h);
  if (!m) return null;
  const th = tokenHash(m[1]);
  const s = sessions().find(x => x.th === th);
  if (!s) return null;
  const acc = accounts().find(a => a.uid === s.uid);
  return acc ? { account: acc, session: s } : null;
}
function revokeSession(token) {
  const th = tokenHash(token);
  const s = sessions();
  const i = s.findIndex(x => x.th === th);
  if (i >= 0) { s.splice(i, 1); saveSessions(); }
}

/* ------------------------------------------------------------- 作品读写 */
const WORK_TYPES = ['world', 'story', 'char'];
function workFile(uid, id) { return path.join(worksDir(uid), id + '.enc'); }
function readWork(uid, id) {
  if (!/^[a-z0-9]{6,40}$/i.test(id || '')) return null;
  const f = workFile(uid, id);
  if (!fs.existsSync(f)) return null;
  return readEncFile(f, null);
}
function writeWork(uid, doc) { writeEncFile(workFile(uid, doc.id), doc); }
function listWorks(uid) {
  const dir = worksDir(uid);
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.enc')); } catch {}
  const out = [];
  for (const n of names) {
    const doc = readEncFile(path.join(dir, n), null);
    if (!doc) continue;
    out.push({
      id: doc.id, type: doc.type, title: doc.title,
      createdAt: doc.createdAt, updatedAt: doc.updatedAt, version: doc.version,
      blocks: countBlocks(doc.state)
    });
  }
  out.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return out;
}
function countBlocks(state) {
  let n = 0;
  try { for (const k of Object.keys(state.blocks || {})) n += (state.blocks[k] || []).length; } catch {}
  return n;
}
function dirSize(dir) {
  let total = 0;
  const walk = d => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { try { total += fs.statSync(p).size; } catch {} }
    }
  };
  walk(dir);
  return total;
}

/* ------------------------------------------------------------ HTTP 工具 */
class HttpError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
/* 客户端可能被放在别的地方（另一台机器、file://、别的端口），这时它是跨源请求。
   鉴权走 Authorization 头而不是 Cookie，所以放开 * 不会带上任何凭证。 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Max-Age': '600'
};

function send(res, code, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...CORS,
    ...headers
  });
  res.end(buf);
}
const okk = (res, obj = {}) => send(res, 200, { ok: true, ...obj });
const errt = (res, code, msg, extra = {}) => send(res, code, { ok: false, error: msg, ...extra });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, '请求体过大（上限 16MB）')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'JSON 解析失败')); }
    });
    req.on('error', reject);
  });
}
function clientIp(req) {
  const ip = (req.socket && req.socket.remoteAddress) || '';
  return ip.replace(/^::ffff:/, '');
}

/* -------------------------------------------------------------- 限流 */
const FAILS = new Map();     // key → {n, until}
function failKey(ip, user) { return ip + '|' + String(user || '').toLowerCase(); }
function tooMany(ip, user) {
  const k = failKey(ip, user), f = FAILS.get(k);
  if (!f) return false;
  if (Date.now() > f.until) { FAILS.delete(k); return false; }
  return f.n >= 8;
}
function noteFail(ip, user) {
  const k = failKey(ip, user);
  const f = FAILS.get(k) || { n: 0, until: Date.now() + 10 * 60e3 };
  f.n += 1; f.until = Date.now() + 10 * 60e3;
  FAILS.set(k, f);
}
function clearFail(ip, user) { FAILS.delete(failKey(ip, user)); }

/* ------------------------------------------------------- 路径安全 / 浏览 */
function isUnder(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function assertBrowsable(p) {
  const abs = path.resolve(p);
  if (!BROWSE_ROOTS.some(r => isUnder(abs, path.resolve(r)))) throw new HttpError(403, '该路径不在允许范围内');
  return abs;
}
function canWrite(p) {
  try { fs.accessSync(p, fs.constants.W_OK); return true; } catch { return false; }
}

/* --------------------------------------------------------------- 路由 */
const routes = [];

function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, auth: opts.auth });
}

async function dispatch(req, res) {
  /* 不能用 new URL(req.url, 带主机的 base)：请求路径是 "//" 时它会被当成
     协议相对地址而抛 ERR_INVALID_URL（表现为整站 500）。改成拼一个假源。 */
  const raw = req.url || '/';
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'http://x' + (raw.startsWith('/') ? raw : '/' + raw));
  } catch {
    url = new URL('http://x/');
  }
  let pathname = url.pathname;
  try { pathname = decodeURIComponent(pathname); } catch {}
  pathname = pathname.replace(/\/{2,}/g, '/');   // 折叠重复斜杠，避免静态服务把目录当文件读

  /* ---- 跨源预检：不鉴权、不回体，只回允许项 ---- */
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }

  /* ---- 静态资源（Web 客户端） ---- */
  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return errt(res, 405, '方法不允许');
    return serveStatic(pathname, res);
  }

  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = r.re.exec(pathname);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => params[k] = m[i + 1]);
    const ctx = { req, res, url, params, ip: clientIp(req) };
    if (r.auth) {
      const su = sessionUser(req);
      if (!su) return errt(res, 401, '未登录或会话已过期');
      ctx.account = su.account; ctx.session = su.session;
    }
    try { return await r.handler(ctx); }
    catch (e) {
      if (e instanceof HttpError) return errt(res, e.code, e.message);
      log('处理异常', pathname, e && e.stack || e);
      return errt(res, 500, '服务端内部错误');
    }
  }
  return errt(res, 404, '接口不存在');
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8'
};
function serveStatic(pathname, res) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!isUnder(file, PUBLIC_DIR)) return errt(res, 403, '禁止访问');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return errt(res, 404, '页面不存在');
  const ext = path.extname(file).toLowerCase();
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    ...CORS,
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    /* 客户端是单文件应用，允许内联脚本/样式，但禁止外部域与内联事件之外的一切 */
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'"
  });
  res.end(body);
}

/* ============================== 接口实现 ============================== */

/* 健康检查 / 服务信息 */
route('GET', '/api/health', ({ res }) => okk(res, {
  version: VERSION,
  service: 'ew-cloud',
  host: os.hostname(),
  port: CONFIG.port,
  time: nowISO(),
  uptime: Math.round(process.uptime())
}));

/* 局域网地址 */
function lanUrls() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const ni of ifs[name] || []) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      out.push({ iface: name, address: ni.address, url: `http://${ni.address}:${CONFIG.port}/` });
    }
  }
  out.sort((a, b) => (a.address.startsWith('192.168.') ? -1 : 1) - (b.address.startsWith('192.168.') ? -1 : 1));
  return out;
}
route('GET', '/api/net', ({ res }) => okk(res, {
  port: CONFIG.port, host: os.hostname(), urls: lanUrls(),
  local: `http://127.0.0.1:${CONFIG.port}/`
}));

/* ---- 注册 ---- */
route('POST', '/api/auth/register', async ({ req, res, ip }) => {
  const { username, password } = await readBody(req);
  const name = String(username || '').trim();
  if (!/^[\u4e00-\u9fa5A-Za-z0-9_.\-]{2,24}$/.test(name)) throw new HttpError(400, '用户名需 2-24 位，可用中英文/数字/下划线/点/短横线');
  if (typeof password !== 'string' || password.length < 6) throw new HttpError(400, '密码至少 6 位');
  if (password.length > 128) throw new HttpError(400, '密码过长');

  const acc = accounts();
  if (acc.some(a => a.username.toLowerCase() === name.toLowerCase())) throw new HttpError(409, '该用户名已被占用');
  if (tooMany(ip, name)) throw new HttpError(429, '尝试过于频繁，请 10 分钟后再试');

  const rec = await hashPassword(password);
  const uid = randHex(8);
  const doc = {
    uid, username: name, ...rec, createdAt: nowISO(),
    profile: { displayName: name, bio: '' }, role: acc.length === 0 ? 'owner' : 'user'
  };
  acc.push(doc); saveAccounts();
  ensureDir(worksDir(uid));
  const token = issueSession(uid, ip);
  log('注册', name, uid, ip);
  return okk(res, { token, user: publicUser(doc) });
});

/* ---- 登录 ---- */
route('POST', '/api/auth/login', async ({ req, res, ip }) => {
  const { username, password } = await readBody(req);
  const name = String(username || '').trim();
  if (tooMany(ip, name)) throw new HttpError(429, '尝试过于频繁，请 10 分钟后再试');
  const acc = accounts().find(a => a.username.toLowerCase() === name.toLowerCase());
  /* 无论账号是否存在都跑一次哈希，避免靠响应时间枚举用户名 */
  const ok = acc ? await verifyPassword(String(password || ''), acc) : (await verifyPassword(String(password || ''), { salt: Buffer.alloc(16).toString('base64'), hash: Buffer.alloc(64).toString('base64') }), false);
  if (!acc || !ok) { noteFail(ip, name); throw new HttpError(401, '用户名或密码不正确'); }
  clearFail(ip, name);
  acc.lastLogin = nowISO();
  saveAccounts();
  const token = issueSession(acc.uid, ip);
  log('登录', acc.username, ip);
  return okk(res, { token, user: publicUser(acc) });
});

function publicUser(a) {
  return { uid: a.uid, username: a.username, role: a.role, createdAt: a.createdAt, displayName: (a.profile && a.profile.displayName) || a.username };
}

route('GET', '/api/auth/me', ({ res, account }) => okk(res, { user: publicUser(account) }), { auth: true });

route('POST', '/api/auth/logout', ({ req, res }) => {
  const m = /^Bearer\s+([0-9a-f]{64})$/i.exec(req.headers.authorization || '');
  if (m) revokeSession(m[1]);
  return okk(res);
});

route('POST', '/api/auth/password', async ({ req, res, account }) => {
  const { oldPassword, newPassword } = await readBody(req);
  if (!(await verifyPassword(String(oldPassword || ''), account))) throw new HttpError(401, '原密码不正确');
  if (typeof newPassword !== 'string' || newPassword.length < 6) throw new HttpError(400, '新密码至少 6 位');
  const rec = await hashPassword(newPassword);
  account.salt = rec.salt; account.hash = rec.hash; account.algo = rec.algo;
  account.pwChangedAt = nowISO();
  saveAccounts();
  /* 改密码后踢掉其它设备上的会话 */
  const ss = sessions();
  for (let i = ss.length - 1; i >= 0; i--) if (ss[i].uid === account.uid) ss.splice(i, 1);
  saveSessions();
  return okk(res, { token: issueSession(account.uid, clientIp(req)) });
}, { auth: true });

/* ---- 作品列表 ---- */
route('GET', '/api/works', ({ res, account }) => okk(res, { works: listWorks(account.uid) }), { auth: true });

/* ---- 新建作品 ---- */
route('POST', '/api/works', async ({ req, res, account }) => {
  const { type, title } = await readBody(req);
  if (!WORK_TYPES.includes(type)) throw new HttpError(400, '作品类型只能是 world / story / char');
  const name = String(title || '').trim() || '未命名';
  if (name.length > 80) throw new HttpError(400, '标题过长');
  const id = randHex(8);
  const doc = {
    id, type, title: name, owner: account.uid,
    createdAt: nowISO(), updatedAt: nowISO(), version: 1,
    state: { name, modules: ['世界概览'], blocks: { '世界概览': [] }, updated: Date.now() }
  };
  writeWork(account.uid, doc);
  log('新建作品', account.username, id, type, name);
  return okk(res, { work: { id: doc.id, type: doc.type, title: doc.title, updatedAt: doc.updatedAt, version: doc.version, blocks: 0 } });
}, { auth: true });

/* ---- 读单个作品 ---- */
route('GET', '/api/works/:id', ({ res, account, params }) => {
  const doc = readWork(account.uid, params.id);
  if (!doc) throw new HttpError(404, '作品不存在');
  return send(res, 200, doc);
}, { auth: true });

/* ---- 保存作品（带版本号，避免两台设备互相覆盖） ---- */
route('PUT', '/api/works/:id', async ({ req, res, account, params }) => {
  const body = await readBody(req);
  const doc = readWork(account.uid, params.id);
  if (!doc) throw new HttpError(404, '作品不存在');
  const expect = body.version;
  if (typeof expect === 'number' && expect !== doc.version) {
    return send(res, 409, { ok: false, error: '该作品已在别处被修改，请重新打开后再保存', version: doc.version });
  }
  if (typeof body.title === 'string') doc.title = body.title.trim().slice(0, 80) || doc.title;
  if (body.state && typeof body.state === 'object') {
    if (!doc.state) doc.state = {};
    doc.state = body.state;
    if (!doc.state.name) doc.state.name = doc.title;
    doc.state.updated = Date.now();
  }
  doc.updatedAt = nowISO();
  doc.version = (doc.version || 0) + 1;
  writeWork(account.uid, doc);
  return okk(res, { version: doc.version, updatedAt: doc.updatedAt });
}, { auth: true });

route('DELETE', '/api/works/:id', ({ res, account, params }) => {
  const f = workFile(account.uid, params.id);
  if (!fs.existsSync(f)) throw new HttpError(404, '作品不存在');
  fs.unlinkSync(f);
  return okk(res);
}, { auth: true });

/* ---- 设置：概览 ---- */
route('GET', '/api/settings', ({ res, account }) => okk(res, {
  storageRoot: CONFIG.storageRoot,
  port: CONFIG.port,
  bind: CONFIG.bind,
  urls: lanUrls(),
  encryption: { atRest: 'AES-256-GCM', password: 'scrypt(N=32768,r=8,p=1)', keyFile: 'secret.key (0600)' },
  usage: {
    bytes: dirSize(CONFIG.storageRoot),
    works: listWorks(account.uid).length,
    accounts: accounts().length
  }
}), { auth: true });

/* ---- 设置：更换存储目录（把现有数据搬过去） ---- */
route('POST', '/api/settings/storage', async ({ req, res, account }) => {
  const { path: target } = await readBody(req);
  const abs = assertBrowsable(String(target || ''));
  ensureDir(abs);
  if (!canWrite(abs)) throw new HttpError(400, '该目录不可写');
  const from = path.resolve(CONFIG.storageRoot);
  if (from === abs) return okk(res, { storageRoot: abs, moved: false });

  /* 防呆：目标在源目录内部（或反之）时直接拒绝，避免自我复制 */
  if (isUnder(abs, from) || isUnder(from, abs)) throw new HttpError(400, '新旧目录不能互相包含，请换一个目录');

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backups = path.join(APP_DIR, 'migrations');
  ensureDir(backups);
  /* 迁移前先在应用目录留一份加密副本，搬坏了能回滚 */
  const snapshot = path.join(backups, 'storage-' + stamp);
  try { fs.cpSync(from, snapshot, { recursive: true }); } catch (e) { log('迁移前备份失败', e.message); }

  const srcHasData = fs.existsSync(sysDir());
  if (srcHasData) {
    try { fs.cpSync(from, abs, { recursive: true, force: false, errorOnExist: false }); }
    catch (e) { throw new HttpError(500, '复制数据失败：' + e.message); }
  }
  CONFIG.storageRoot = abs;
  saveConfig();
  ACCOUNTS = null; SESSIONS = null;   /* 强制从新位置重新加载 */
  ensureStorage();
  /* 校验新位置能正常解密 */
  try { accounts(); } catch (e) { throw new HttpError(500, '新目录数据校验失败：' + e.message); }
  log('存储目录切换', from, '→', abs, 'by', account.username);
  return okk(res, { storageRoot: abs, moved: srcHasData, snapshot });
}, { auth: true });

/* ---- 目录浏览（选存储位置用） ---- */
route('GET', '/api/fs/ls', ({ res, url }) => {
  const req = url.searchParams.get('path') || BROWSE_ROOTS[0];
  const abs = assertBrowsable(req);
  if (!fs.existsSync(abs)) throw new HttpError(404, '目录不存在');
  if (!fs.statSync(abs).isDirectory()) throw new HttpError(400, '不是目录');
  let ents = [];
  try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { throw new HttpError(403, '无法读取该目录：' + e.message); }
  const dirs = ents
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => ({ name: e.name, path: path.join(abs, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  const parent = path.dirname(abs);
  return okk(res, {
    path: abs,
    parent: BROWSE_ROOTS.some(r => isUnder(parent, path.resolve(r)) && path.resolve(r) !== abs) ? parent : null,
    roots: BROWSE_ROOTS,
    writable: canWrite(abs),
    dirs,
    free: (() => { try { const s = fs.statfsSync(abs); return s.bavail * s.bsize; } catch { return null; } })()
  });
}, { auth: true });

route('POST', '/api/fs/mkdir', async ({ req, res }) => {
  const { parent, name } = await readBody(req);
  const absParent = assertBrowsable(String(parent || ''));
  const nm = String(name || '').trim();
  if (!nm || /[\/\\\0]/.test(nm) || nm === '.' || nm === '..') throw new HttpError(400, '目录名不合法');
  const target = path.join(absParent, nm);
  ensureDir(target);
  return okk(res, { path: target });
}, { auth: true });

/* ---- 导出：把本人全部作品解密后打包成一个 JSON ---- */
route('GET', '/api/export', ({ res, account }) => {
  const works = [];
  for (const meta of listWorks(account.uid)) {
    const doc = readWork(account.uid, meta.id);
    if (doc) works.push(doc);
  }
  const payload = { exportedAt: nowISO(), by: account.username, version: VERSION, works };
  const buf = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
  /* 头字段只允许 ASCII：中文用户名要用 RFC 5987 的 filename*=UTF-8''… 形式 */
  const stamp = new Date().toISOString().slice(0, 10);
  const ascii = `ew-export-${stamp}.json`;
  const utf8 = encodeURIComponent(`ew-export-${account.username}-${stamp}.json`);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`,
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}, { auth: true });

/* ------------------------------------------------------------------ 启动 */
function start() {
  ensureConfigFile();
  ensureStorage();
  accounts(); sessions();           /* 预热 + 校验密钥可解 */
  const server = http.createServer((req, res) => {
    dispatch(req, res).catch(e => {
      log('未捕获异常', e && e.stack || e);
      try { errt(res, 500, '服务端内部错误'); } catch {}
    });
  });
  server.on('error', e => {
    log('监听失败', e.message);
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 50);
  });
  server.listen(CONFIG.port, CONFIG.bind, () => {
    const urls = lanUrls();
    log(`ew-cloud ${VERSION} 已启动  监听 ${CONFIG.bind}:${CONFIG.port}`);
    log('数据目录 ' + CONFIG.storageRoot);
    log('本机 ' + `http://127.0.0.1:${CONFIG.port}/`);
    urls.forEach(u => log(`局域网 ${u.url}  (${u.iface})`));
    if (!urls.length) log('未发现局域网地址：请确认已连上 Wi-Fi');
  });
  const bye = sig => () => { log('收到 ' + sig + '，正在退出'); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1200); };
  process.on('SIGINT', bye('SIGINT'));
  process.on('SIGTERM', bye('SIGTERM'));
}

/* 允许被当作模块引入做测试 */
export { start, CONFIG };
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) start();
