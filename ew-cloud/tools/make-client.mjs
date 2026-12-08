#!/usr/bin/env node
/* 生成「可随身带走」的客户端：把 public/index.html 里的 manifest / 图标
   换成内联 data:，得到一个不依赖任何外部文件、可以直接用 file:// 打开
   或拷到任意设备/任意目录的单文件客户端。 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const PUB = path.join(APP, 'public');
const OUT_LOCAL = path.join(PUB, 'client.html');
const OUT_SHARE = '/storage/emulated/0/Download/dsh/ewcloud-client.html';

let html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');

/* 图标内联成 data: SVG */
const iconSvg = fs.readFileSync(path.join(PUB, 'icon.svg'), 'utf8');
const iconData = 'data:image/svg+xml;base64,' + Buffer.from(iconSvg, 'utf8').toString('base64');

/* manifest 内联（图标也换成 data:） */
const mf = JSON.parse(fs.readFileSync(path.join(PUB, 'manifest.webmanifest'), 'utf8'));
const mfFixed = JSON.parse(JSON.stringify(mf).replaceAll('/icon.svg', iconData));
delete mfFixed.icons;               // 单文件里不带 icons：data: 图标在部分浏览器不认，留着反而报错
const mfData = 'data:application/manifest+json;base64,' +
  Buffer.from(JSON.stringify(mfFixed), 'utf8').toString('base64');

html = html.replace('<link rel="manifest" href="/manifest.webmanifest">', `<link rel="manifest" href="${mfData}">`);
html = html.replace('<link rel="icon" href="/icon.svg" type="image/svg+xml">', `<link rel="icon" href="${iconData}" type="image/svg+xml">`);
html = html.replace('<link rel="apple-touch-icon" href="/icon.svg">', `<link rel="apple-touch-icon" href="${iconData}">`);
/* 单文件版标注一下来源，方便用户分清两个文件 */
html = html.replace('<title>EwCloud · 局域网内容库</title>', '<title>EwCloud · 局域网内容库（单文件客户端）</title>');

fs.writeFileSync(OUT_LOCAL, html);
try {
  fs.mkdirSync(path.dirname(OUT_SHARE), { recursive: true });
  fs.writeFileSync(OUT_SHARE, html);
} catch (e) {
  console.log('未能写到 Download：' + e.message);
}

const kb = (n) => (n / 1024).toFixed(1) + ' KB';
console.log('已生成：');
console.log('  ' + OUT_LOCAL + '  ' + kb(Buffer.byteLength(html)));
try { console.log('  ' + OUT_SHARE + '  ' + kb(fs.statSync(OUT_SHARE).size)); } catch {}
