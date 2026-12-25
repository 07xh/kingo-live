#!/usr/bin/env node
/**
 * har-dump.mjs — 从浏览器 HAR 里剥离目标站响应体，默认严格脱敏并跳过认证响应。
 *
 * 用法:
 *   node tools/har-dump.mjs <xxx.har> [outDir] [--host jwmis] [--headers] [--raw]
 *
 *   默认开启严格脱敏（屏蔽 Cookie/Token/DESKey/手机号/身份证，且不落盘登录认证响应）；
 *   仅在本地离线排查且明确需要原始响应时显式传入 --raw。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SECRET_HEADER = /cookie|token|authorization|set-cookie|ticket|password|deskey|ssessionid/i;
const AUTH_PATH_RE = /logon\.action|cas\/login|authserver|caslogin|genValidateCode/i;

export function maskSecret(v) {
  const s = String(v || '');
  if (s.length <= 12) return `<REDACTED:len=${s.length}>`;
  return `${s.slice(0, 4)}...${s.slice(-4)} (len=${s.length})`;
}

export function sanitizeBodyText(text) {
  let out = String(text || '');
  out = out.replace(/(JSESSIONID|CASTGC|token|deskey|ssessionid|password|passwd)=([^&;"'\s<]+)/gi, '$1=<REDACTED>');
  out = out.replace(/("(?:cookie|token|password|passwd|deskey|ssessionid|xh|sfzh|phone|mobile|idcard)"\s*:\s*)"([^"]*)"/gi, '$1"<REDACTED>"');
  out = out.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '<PHONE>');
  out = out.replace(/(?<!\d)\d{17}[\dXx](?!\d)/g, '<IDCARD>');
  return out;
}

export function dumpHar(harPath, { outDir = './dump', host = 'jwmis', showHeaders = false, raw = false } = {}) {
  const har = JSON.parse(fs.readFileSync(harPath, 'utf8'));
  const entries = (har.log?.entries ?? []).filter((e) => e.request?.url?.includes(host));
  if (!entries.length) {
    throw new Error(`no entry matching host keyword "${host}"`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  let written = 0;
  let skippedAuth = 0;
  for (const e of entries) {
    const c = e.response?.content;
    if (!c || (!c.text && !c.encoding)) continue;
    const u = new URL(e.request.url);
    if (!raw && AUTH_PATH_RE.test(u.pathname + u.hostname)) {
      skippedAuth++;
      continue;
    }
    written++;
    const ext = /json/.test(c.mimeType || '') ? '.json' : '.html';
    const name = String(written).padStart(3, '0') + '_' + u.pathname.replace(/\//g, '_').slice(0, 70) + ext;
    const rawBuf = c.encoding === 'base64' ? Buffer.from(c.text, 'base64') : Buffer.from(c.text || '', 'utf8');
    const outContent = raw ? rawBuf : Buffer.from(sanitizeBodyText(rawBuf.toString('utf8')), 'utf8');
    fs.writeFileSync(path.join(outDir, name), outContent);
  }

  console.log(
    `host="${host}" 命中 ${entries.length} 条，落盘 ${written} 个文件 -> ${outDir}/`
    + (raw ? '（原始模式）' : `（严格脱敏模式，已跳过认证响应 ${skippedAuth} 条）`),
  );
  if (showHeaders) {
    console.log('=== 首个命中请求 ===');
    const u = new URL(entries[0].request.url);
    console.log(entries[0].request.method, u.origin + u.pathname);
    for (const h of entries[0].request.headers || []) {
      console.log('  ', h.name + ':', SECRET_HEADER.test(h.name) ? maskSecret(h.value) : String(h.value).slice(0, 150));
    }
  }
  return { matched: entries.length, written, skippedAuth };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const [, , harPath, ...rest] = process.argv;
  if (!harPath) {
    console.error('usage: node tools/har-dump.mjs <xxx.har> [outDir] [--host kw] [--headers] [--raw]');
    process.exit(1);
  }
  let outDir = null;
  let host = 'jwmis';
  let showHeaders = false;
  let raw = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--headers') showHeaders = true;
    else if (a === '--raw') raw = true;
    else if (a === '--host') host = rest[++i] ?? host;
    else if (a.startsWith('--host=')) host = a.slice(7);
    else if (a.startsWith('--')) { console.error(`unknown flag ${a}`); process.exit(1); }
    else if (!outDir) outDir = a;
  }
  try {
    dumpHar(harPath, { outDir: outDir || './dump', host, showHeaders, raw });
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
}
