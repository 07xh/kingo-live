#!/usr/bin/env node
/**
 * paoke.mjs — 华北水利水电大学 强智教务 选课辅助工具 v3
 *
 * 接口全部来自真实流量（浏览器 HAR），无一处猜测。
 *
 * 完整链：
 *   ① 初始化   POST /jw/common/getWsxkTimeRange.action?xktype=2
 *                → xh / xn / xqM / lcid / qssj / jssj（选课窗口起止）
 *   ② 课程表   GET  /student/wsxk.zx.html?menucode=S2020202  → 取 tableId
 *              POST /taglib/DataTable.jsp?tableId=<tid>       → 课程行（不含教学班余量）
 *   ③ 选课弹窗 GET  /student/report/wsxk.zx_promt.jsp?params=enc(...)&token&timestamp
 *                → ActionForm 全量真实值 + 上课班级 tableId
 *   ④ 班级表   /taglib/DataTable.jsp?tableId=<tid2>&fre=1&xn&xq_m&xh&kcdm&...
 *                → 教学班行（含 skbjdm、限选/已选/官方可选余量）
 *   ⑤ 提交     POST /jw/common/saveElectiveCourse.action
 *                body = params=base64(DES(serializedForm)) & token & timestamp
 *   ⑥ 核验/退选 GET/POST /student/wsxk.tx.nopre.html + DataTable.jsp / cancelElectiveCourse.action
 *
 * 用法:
 *   node paoke.mjs import <xxx.har>        从浏览器 HAR 导入 cookie，免密码
 *   node paoke.mjs init                    拉取学号/学年/学期/lcid/选课窗口
 *   node paoke.mjs windows                 七个轮次的开放状态与起止时间
 *   node paoke.mjs time                    当前轮次窗口 + 倒计时 + 时钟偏差
 *   node paoke.mjs calib                   只算时钟偏差（毫秒）
 *   node paoke.mjs list [类别码]            列可选课程
 *   node paoke.mjs skb <kcdm>              列该课程全部上课班级 + 余量
 *   node paoke.mjs grab <kcdm|skbjdm>      抢课（--skb= 指定班，--dry 只打印，自动核验明细）
 *   node paoke.mjs watch <kcdm|skbjdm> [秒] 轮询教学班余量，见空位立刻抢（保留指定教学班约束）
 *   node paoke.mjs my                      已选课程
 *   node paoke.mjs drop <kcdm> <skbjdm> <skbzdm>   退选
 *   node paoke.mjs raw <path> <明文参数>    只读诊断接口
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import vm from 'vm';
import { fileURLToPath } from 'url';
import { nodeScopeFromWindow, reserveNodeSharedIntent } from '../contracts/node_shared_intent.mjs';
import { defineProtocolCapabilities, validateTaskCapabilities } from '../contracts/protocol_capabilities.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = 'https://jwmis.ncwu.edu.cn/hsjw';
const SESS_FILE = path.join(__dirname, 'session.json');
const OUT_DIR = path.join(__dirname, 'paoke_out');

const GBK_SUBMIT = '%CC%E1%BD%BB'; // "提交"
const MENUCODE = 'S2020202';
const SUBMIT_PATH = '/jw/common/saveElectiveCourse.action';
const SUBMIT_AUTHORITY = Symbol('durable-intent-reserved');       // 网上选课 → 正选
const DEFAULT_TIMEOUT_MS = Number(process.env.KINGO_HTTP_TIMEOUT_MS) || 15000;

export const PROTOCOL_CAPABILITIES = defineProtocolCapabilities({
  client: 'kingosoft-node/paoke.mjs',
  stage: 'FORMAL',
  supportsClassSelection: true,
  supportsCourseSelection: true,
  supportsOfficialRemaining: true,
  supportsOfficialReadbackDetail: true,
  supportsAdjustment: true,
  notes: '网页版正选协议：课程列表不含教学班余量，余量与选班必须经弹窗与教学班表确认',
});

export const EXIT_CODES = Object.freeze({
  OK: 0,
  ERROR: 1,
  CONFIG_ERROR: 2,
  AUTH_EXPIRED: 3,
  RESULT_UNKNOWN: 4,
  NETWORK_ERROR: 5,
  BUSINESS_REJECTED: 6,
});

export const TABLE_STATES = Object.freeze({
  VALID: 'VALID',
  EMPTY: 'EMPTY',
  AUTH_EXPIRED: 'AUTH_EXPIRED',
  SCHEMA_CHANGED: 'SCHEMA_CHANGED',
  NETWORK_ERROR: 'NETWORK_ERROR',
  PARTIAL: 'PARTIAL',
});

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();

// ============ DES ============
let strEnc = null;
function desReady() {
  if (strEnc) return strEnc;
  const src = fs.readFileSync(path.join(__dirname, 'jkingo.des.js'), 'utf8');
  const ctx = vm.createContext({});
  vm.runInContext(src + '\n;globalThis.__strEnc = strEnc;', ctx);
  strEnc = ctx.__strEnc;
  return strEnc;
}

// 强智混用编码：.action/.do 多为 UTF-8，.jsp/.html 为 GBK
function decode(buf) {
  const b = Buffer.from(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { /* fallthrough */ }
  try { return new TextDecoder('gbk').decode(b); } catch { return b.toString('utf8'); }
}
const stripTags = (s) =>
  String(s).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
// jQuery.param 语义：encodeURIComponent 后把 %20 换成 +
const jqEnc = (v) => encodeURIComponent(String(v)).replace(/%20/g, '+');

function maskSecret(v) {
  const s = String(v || '');
  if (!s) return '';
  if (s.length <= 10) return `<REDACTED:len=${s.length}>`;
  return `${s.slice(0, 4)}...${s.slice(-4)} (len=${s.length})`;
}

// ============ 会话 ============
function loadSess() {
  if (!fs.existsSync(SESS_FILE)) {
    console.error('没有会话。先跑:  node paoke.mjs import <xxx.har>');
    process.exit(EXIT_CODES.CONFIG_ERROR);
  }
  return JSON.parse(fs.readFileSync(SESS_FILE, 'utf8'));
}
function saveSess(s) {
  fs.writeFileSync(SESS_FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(SESS_FILE, 0o600); } catch { /* ignore chmod on unsupported fs */ }
  }
}

// ============ HTTP（带显式业务超时与取消分类） ============
function hdrs(sess, referer, ajax = true) {
  const h = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 Edg/157.0.0.0',
    Accept: ajax ? '*/*' : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    Cookie: sess.cookie,
    Referer: referer || BASE + '/frame/homes.action',
  };
  if (ajax) h['X-Requested-With'] = 'XMLHttpRequest';
  return h;
}

export class HttpRequestError extends Error {
  constructor(code, message, cause = null) {
    super(message);
    this.name = 'HttpRequestError';
    this.code = code; // 'TIMEOUT' | 'ABORTED' | 'NETWORK_ERROR'
    this.cause = cause;
  }
}

export async function fetchWithTimeout(url, options = {}, {
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const controller = new AbortController();
  let timedOut = false;
  let externallyAborted = false;

  const onExternalAbort = () => {
    externallyAborted = true;
    controller.abort();
  };
  if (signal) {
    if (signal.aborted) {
      throw new HttpRequestError('ABORTED', '请求已被用户取消');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  try {
    const r = await fetchImpl(url, { ...options, signal: controller.signal });
    const b = Buffer.from(await r.arrayBuffer());
    return { status: r.status, url: r.url || url, text: decode(b), raw: b };
  } catch (err) {
    if (timedOut) {
      throw new HttpRequestError('TIMEOUT', `网络请求超时（>${timeoutMs}ms）`, err);
    }
    if (externallyAborted || err?.name === 'AbortError') {
      throw new HttpRequestError('ABORTED', '网络请求已取消', err);
    }
    throw new HttpRequestError('NETWORK_ERROR', `网络连接失败: ${err?.message || String(err)}`, err);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

async function get(p, sess, referer, reqOpts = {}) {
  return fetchWithTimeout(BASE + p, { headers: hdrs(sess, referer, false) }, reqOpts);
}

/**
 * 强智加密参数。DES 密钥一次性，每次请求都必须重新取。
 *   token  = md5( md5(plain) + md5(timestamp) )
 *   params = base64( strEnc(plain, tempDeskey, null, null) )
 * 返回可直接作为 body 的字符串。
 */
async function seal(plain, sess, reqOpts = {}) {
  const enc = desReady();
  const [dk, ts] = await Promise.all([
    get('/frame/homepage?method=getTempDeskey', sess, undefined, reqOpts).then((r) => r.text.trim()),
    get('/frame/homepage?method=getTempNowtime', sess, undefined, reqOpts).then((r) => r.text.trim()),
  ]);
  if (!dk || dk.length < 8) throw new Error('取 DES key 失败: ' + JSON.stringify(dk.slice(0, 80)));
  const token = md5(md5(plain) + md5(ts));
  const p = Buffer.from(enc(plain, dk, null, null), 'utf8').toString('base64');
  return `params=${encodeURIComponent(p)}&token=${token}&timestamp=${encodeURIComponent(ts)}`;
}

async function post(p, body, sess, referer, permit = null, reqOpts = {}) {
  // Raw diagnostics and probes cannot bypass the shared durable intent fence.
  if (String(p).split('?')[0] === SUBMIT_PATH) {
    if (!permit || permit.authority !== SUBMIT_AUTHORITY || permit.spent !== false) {
      throw new Error('提交被阻止：缺少共享 SQLite 持久化意图');
    }
    permit.spent = true; // consume before the first possible physical send
  }
  return fetchWithTimeout(
    BASE + p,
    {
      method: 'POST',
      headers: { ...hdrs(sess, referer, true), 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body,
    },
    reqOpts,
  );
}

function parseJSON(t) {
  try { return JSON.parse(t); } catch { /* BOM / 空白 */ }
  try { return JSON.parse(t.replace(/^\uFEFF/, '').trim()); } catch { return null; }
}

// ============ 解析与结构化状态分类 ============
const AUTH_EXPIRED_RE = /凭证已失效|请重新登录|登录超时|会话已过期|未登录或登录|login\.action|authserver|caslogin/i;

/** 把 DataTable 的 <tr id='trN'> 解析成 [{单元格 name: 文本}] */
export function parseRows(html) {
  const body = (String(html || '').match(/id=["']sdTable_tbody["'][^>]*>([\s\S]*?)<\/tbody>/) || [, ''])[1];
  const trs = body.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || [];
  const out = [];
  for (const tr of trs) {
    const cells = [...tr.matchAll(/<td[^>]*\bname=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/td>/g)];
    if (!cells.length) continue;
    const row = {};
    for (const c of cells) row[c[1]] = stripTags(c[2]);
    if (Object.values(row).some((v) => v)) out.push(row);
  }
  return out;
}

/**
 * 统一表格响应分类（P1-03 / P1-06）：
 * 明确区分 VALID / EMPTY / AUTH_EXPIRED / SCHEMA_CHANGED / NETWORK_ERROR / PARTIAL
 */
export function classifyTableResponse(html, {
  status = 200,
  url = '',
  requiredFields = [],
} = {}) {
  const text = String(html || '');
  const u = String(url || '');
  if (status === 401 || status === 403 || status === 302) {
    return { state: TABLE_STATES.AUTH_EXPIRED, rows: [], total: null, reason: `HTTP ${status} 会话失效或跳转登录` };
  }
  if (status < 200 || status >= 400) {
    return { state: TABLE_STATES.NETWORK_ERROR, rows: [], total: null, reason: `HTTP ${status} 服务端异常` };
  }
  if (AUTH_EXPIRED_RE.test(u) || AUTH_EXPIRED_RE.test(text)) {
    return { state: TABLE_STATES.AUTH_EXPIRED, rows: [], total: null, reason: '响应包含登录失效或登录页特征' };
  }

  const hasTbody = /id=["']sdTable_tbody["']/i.test(text);
  const totalMatch = text.match(/showTotalRecord\(\s*'?\d+'?\s*,\s*'?(\d+)'?\s*\)/);
  const total = totalMatch ? Number(totalMatch[1]) : null;

  if (!hasTbody) {
    if (total === 0) {
      return { state: TABLE_STATES.EMPTY, rows: [], total: 0, reason: '官方表格返回 0 条记录' };
    }
    return { state: TABLE_STATES.SCHEMA_CHANGED, rows: [], total, reason: '缺少 sdTable_tbody 表格结构，页面可能变更或返回错误页' };
  }

  const rows = parseRows(text);
  if (!rows.length) {
    if (total !== null && total > 0) {
      return { state: TABLE_STATES.SCHEMA_CHANGED, rows: [], total, reason: `页面声明共 ${total} 条但未能解析出有效数据行` };
    }
    return { state: TABLE_STATES.EMPTY, rows: [], total: total ?? 0, reason: '有效表格结构但当前无数据行' };
  }

  if (requiredFields.length) {
    const missingAny = rows.some((row) =>
      requiredFields.some((f) => row[f] === undefined || String(row[f]).trim() === ''));
    if (missingAny) {
      return {
        state: TABLE_STATES.PARTIAL,
        rows,
        total: total ?? rows.length,
        reason: `部分数据行缺少关键字段: ${requiredFields.join(',')}`,
      };
    }
  }

  return { state: TABLE_STATES.VALID, rows, total: total ?? rows.length, reason: '' };
}

/** 解析页面内 ActionForm 的 input，保持 DOM 顺序 */
export function parseForm(html) {
  const i = html.search(/id=["']ActionForm["']/);
  const seg = i >= 0 ? html.slice(i) : html;
  const end = seg.search(/<\/form>/);
  const scope = end > 0 ? seg.slice(0, end) : seg;
  const fields = [];
  for (const m of scope.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0];
    const name = (tag.match(/\bname=["']([^"']*)["']/i) || [, ''])[1];
    const type = ((tag.match(/\btype=["']([^"']*)["']/i) || [, 'text'])[1] || 'text').toLowerCase();
    const value = (tag.match(/\bvalue=["']([^"']*)["']/i) || [, ''])[1];
    const checked = /\bchecked\b/i.test(tag);
    if (!name) continue;
    if (type === 'radio' || type === 'checkbox') { if (checked) fields.push([name, value]); continue; }
    if (type === 'button' || type === 'submit' || type === 'reset') continue;
    fields.push([name, value]);
  }
  return fields;
}

/** 表单序列化：去 FormBean 前缀 → URL 编码 → & 连接（等价 jQuery.serialize） */
function serialize(fields) {
  return fields
    .map(([n, v]) => `${jqEnc(n.replace(/^electiveCourseForm\./, ''))}=${jqEnc(v)}`)
    .join('&');
}
const setField = (fields, name, value, append = false) => {
  const hit = fields.find(([n]) => n === name || n === 'electiveCourseForm.' + name);
  if (hit) hit[1] = String(value);
  else if (append) fields.push([name, String(value)]);
};

// ============ 精确课程 / 教学班匹配（P0-03 / P1-07） ============
export function extractCourseCode(row) {
  if (!row || typeof row !== 'object') return '';
  if (row.kcdm && String(row.kcdm).trim()) return String(row.kcdm).trim();
  const kc = String(row.kc || '').trim();
  const m = kc.match(/^\[([^\]]+)\]/);
  if (m && m[1].trim()) return m[1].trim();
  const skb = String(row.skbjdm || '').trim();
  if (skb.includes('-')) return skb.split('-')[0].trim();
  return '';
}

export function matchCourseExact(row, kcdm) {
  const want = String(kcdm || '').trim();
  if (!want) return false;
  return extractCourseCode(row) === want;
}

export function matchClassExact(row, skbjdm) {
  const want = String(skbjdm || '').trim();
  if (!want) return false;
  return String(row?.skbjdm || '').trim() === want;
}

function parseStrictNonNegInt(raw) {
  if (raw === undefined || raw === null) return { present: false, ok: false, value: null };
  const s = String(raw).trim();
  if (!s) return { present: false, ok: false, value: null };
  if (!/^-?\d+$/.test(s)) return { present: true, ok: false, value: null };
  return { present: true, ok: true, value: Number(s) };
}

const OFFICIAL_REMAIN_KEYS = ['kxrs', 'kexuan', 'qdrs', 'kyl', 'syrs', 'left'];

/**
 * 统一余量判定（P0-02）：
 * 1. 优先采信服务端独立提供的官方可选人数字段（如 kxrs / qdrs / kyl）
 * 2. 若无官方可选字段，再回退到限选 - (已选 + 免听)，避免忽略免听人数造成误差
 * 3. 若字段缺失，明确返回 state='UNKNOWN' / left=null，不误报为 0（已满）
 */
export function capacity(row) {
  if (!row || typeof row !== 'object') {
    return { state: 'UNKNOWN', lim: null, picked: null, exempt: null, left: null, source: 'missing' };
  }

  const limParsed = parseStrictNonNegInt(row.xkrssx);
  const lim = limParsed.ok ? limParsed.value : null;

  let picked = null;
  let exempt = 0;
  let pickedParseError = false;
  if (row.xkrs !== undefined && String(row.xkrs).trim() !== '') {
    const parts = String(row.xkrs).trim().split('/');
    const p0 = parseStrictNonNegInt(parts[0]);
    if (!p0.ok) {
      pickedParseError = true;
    } else {
      picked = p0.value;
      if (parts.length > 1 && String(parts[1]).trim() !== '') {
        const p1 = parseStrictNonNegInt(parts[1]);
        if (!p1.ok) pickedParseError = true;
        else exempt = p1.value;
      }
    }
  }

  // 1. 官方独立可选人数字段优先
  for (const key of OFFICIAL_REMAIN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(row, key) && String(row[key] ?? '').trim() !== '') {
      const parsed = parseStrictNonNegInt(row[key]);
      if (!parsed.ok) {
        return { state: 'PARSE_ERROR', lim, picked, exempt, left: null, source: `official:${key}` };
      }
      const left = parsed.value;
      return {
        state: left > 0 ? 'AVAILABLE' : 'FULL',
        lim,
        picked,
        exempt,
        left,
        source: `official:${key}`,
      };
    }
  }

  // 2. 缺少官方可选字段时，基于限选/已选/免听计算
  if (limParsed.present && !limParsed.ok) {
    return { state: 'PARSE_ERROR', lim: null, picked, exempt, left: null, source: 'computed' };
  }
  if (pickedParseError) {
    return { state: 'PARSE_ERROR', lim, picked: null, exempt: null, left: null, source: 'computed' };
  }
  if (lim === null || picked === null) {
    return { state: 'UNKNOWN', lim, picked, exempt: picked === null ? null : exempt, left: null, source: 'missing' };
  }

  const left = Math.max(0, lim - picked - exempt);
  return {
    state: left > 0 ? 'AVAILABLE' : 'FULL',
    lim,
    picked,
    exempt,
    left,
    source: 'computed',
  };
}

// ============ ① 初始化 ============
async function initSession(sess) {
  const r = await post('/jw/common/getWsxkTimeRange.action?xktype=2', '', sess,
    BASE + '/student/wsxk.zx.html?menucode=' + MENUCODE);
  const j = parseJSON(r.text);
  if (!j) throw new Error('getWsxkTimeRange 返回非 JSON: ' + r.text.slice(0, 200));
  // status=400 表示"当前不在有效选课时间段"，但 result 里照样带 xh/xn/xq/lcid/窗口起止，必须照收
  let res = j.result;
  if (typeof res === 'string') { try { res = JSON.parse(res); } catch { /* 已经是对象 */ } }
  if (!res || typeof res !== 'object') throw new Error('无法解析 result: ' + r.text.slice(0, 300));

  Object.assign(sess, {
    status: String(j.status),
    message: j.message || '',
    xh: res.xh ?? sess.xh,
    xn: res.xn ?? sess.xn,
    xq: res.xqM ?? sess.xq,
    lcid: res.lcid ?? sess.lcid,
    nj: res.nj ?? sess.nj,
    zydm: res.zydm ?? sess.zydm,
    qssj: res.qssj ?? sess.qssj,
    jssj: res.jssj ?? sess.jssj,
    xfsx: res.xfsx ?? sess.xfsx,
    mssx: res.mssx ?? sess.mssx,
    xnxqDesc: res.xnxqDesc ?? sess.xnxqDesc,
  });
  saveSess(sess);
  return res;
}

// ============ ② 课程列表 ============
async function fetchCourseList(sess, kclb1 = '', kclb2 = '') {
  const page = await get('/student/wsxk.zx.html?menucode=' + MENUCODE, sess);
  if (AUTH_EXPIRED_RE.test(page.url || '') || AUTH_EXPIRED_RE.test(page.text || '')) {
    const err = new Error('正选页会话已失效，请重新登录');
    err.code = TABLE_STATES.AUTH_EXPIRED;
    throw err;
  }
  if (!page.text.includes('ActionForm')) {
    const err = new Error('正选页结构异常（缺少 ActionForm）');
    err.code = TABLE_STATES.SCHEMA_CHANGED;
    throw err;
  }
  const tid = (page.text.match(/DataTable\.jsp\?tableId=(\d+)/) || [, ''])[1];
  if (!tid) {
    const err = new Error('未从正选页取到 tableId');
    err.code = TABLE_STATES.SCHEMA_CHANGED;
    throw err;
  }

  const body = [
    'initQry=1', 'xktype=2',
    `xn=${sess.xn}`, `xq=${sess.xq}`, `nj=${sess.nj || ''}`,
    'pycc=05', 'dwh=05', `zydm=${sess.zydm || ''}`,
    `kclb1=${kclb1}`, `kclb2=${kclb2}`, 'isbyk=', 'items=',
    `xnxq=${sess.xn}%2C${sess.xq}`,
    `btnSubmit=${GBK_SUBMIT}`,
    'sel_kclb1=', 'sel_kc=', 'sel_rkjs=',
    'menucode_current=' + MENUCODE,
  ].join('&');

  const r = await post(`/taglib/DataTable.jsp?tableId=${tid}&clientWidth=1210`, body, sess,
    BASE + '/student/wsxk.zx.html?menucode=' + MENUCODE);
  const parsed = classifyTableResponse(r.text, { status: r.status, url: r.url });
  return { tid, html: r.text, ...parsed };
}

// ============ ③ 选课弹窗 ============
async function fetchPromt(sess, kcdm, xf = '') {
  const plain = [
    `kcdm=${kcdm}`, `xh=${sess.xh}`, `xn=${sess.xn}`, `xq=${sess.xq}`,
    'checked=false', 'skbjdm=', `nj=${sess.nj || ''}`, `zydm=${sess.zydm || ''}`,
    'xsbjdm=', 'kclb1=', 'kclb2=', 'khfs=', `xf=${xf || sess.xf || '0'}`,
    'xktype=2', `lcid=${sess.lcid}`, 'xxkckzfs=0', 'yxsjct=0', 'yxkzyfxxk=0',
    'isbuybook=', 'iscx=', 'isyxtj=', 'kcfw=zxbnj', 'kclb3=', 'xfsx=', 'mssx=',
  ].join('&');
  const body = await seal(plain, sess);
  const r = await get(`/student/report/wsxk.zx_promt.jsp?${body}`, sess,
    BASE + '/student/wsxk.zx.html?menucode=' + MENUCODE);
  if (AUTH_EXPIRED_RE.test(r.url || '') || AUTH_EXPIRED_RE.test(r.text || '')) {
    const err = new Error('选课弹窗会话已失效');
    err.code = TABLE_STATES.AUTH_EXPIRED;
    throw err;
  }
  if (!r.text.includes('ActionForm')) {
    const err = new Error('弹窗页异常（缺少 ActionForm）');
    err.code = TABLE_STATES.SCHEMA_CHANGED;
    throw err;
  }
  return { html: r.text, fields: parseForm(r.text) };
}

/** ④ 上课班级列表（唯一权威的教学班余量数据源） */
async function fetchSkbList(sess, kcdm, promtHtml) {
  const tid = (promtHtml.match(/DataTable\.jsp\?tableId=(\d+)/) || [, ''])[1];
  if (!tid) {
    return { tid: '', state: TABLE_STATES.SCHEMA_CHANGED, rows: [], total: null, reason: '弹窗页未包含教学班 tableId' };
  }
  const qs = [
    `xn=${sess.xn}`, `xq_m=${sess.xq}`, `xh=${sess.xh}`, `kcdm=${kcdm}`,
    'skbjdm=', 'xktype=2', 'kcfw=zxbnj', 'isyxkc=false', `lcid=${sess.lcid}`, 'xsbjdm=',
  ].join('&');
  const r = await get(`/taglib/DataTable.jsp?tableId=${tid}&fre=1&${qs}`, sess,
    BASE + '/student/report/wsxk.zx_promt.jsp');
  const parsed = classifyTableResponse(r.text, { status: r.status, url: r.url });
  return { tid, ...parsed };
}

// ============ ⑤ 提交选课 ============
function buildElectPlain(fields, { skbjdm, skbzdm, outnumber, zfx_m, allowAdjustment = false }) {
  setField(fields, 'skbjdm', skbjdm || '');
  setField(fields, 'skbzdm', skbzdm || '');
  setField(fields, 'outnumber', outnumber ?? '0');
  setField(fields, 'zfx_m', zfx_m ?? '0');
  // 与页面 submit 逻辑对齐：指定教学班时默认不开启调剂，避免误选其他班
  setField(fields, 'is_buy_book', '0');
  setField(fields, 'is_cx', '0');
  setField(fields, 'is_yxtj', allowAdjustment ? '1' : '0');
  setField(fields, 'is_checkTime', '1'); // 不许时间冲突，避免选上后与已选课冲突
  setField(fields, 'xk_points', '0');
  return serialize(fields);
}

export function verdict(text) {
  if (/请求太过频繁|访问频繁|稍后再试/.test(text)) return { code: 'THROTTLE', msg: '服务端频控，需退避' };
  const j = parseJSON(text) || {};
  const status = String(j.status || '');
  const msg = String(j.message || '');
  if (status === '200') return { code: 'OK', msg };
  if (/凭证|登录|失效|无效的访问请求/.test(msg) || status === '300') return { code: 'AUTH', msg };
  if (/不是选课学生本人/.test(msg)) return { code: 'NOTSTU', msg };
  if (/时间.*区段|非有效/.test(msg)) return { code: 'CLOSED', msg };
  if (/人数.*(满|上限)|已满|名额/.test(msg)) return { code: 'FULL', msg };
  if (/冲突/.test(msg)) return { code: 'CONFLICT', msg };
  if (/学分|门数|上限/.test(msg)) return { code: 'LIMIT', msg };
  if (/已选|重复/.test(msg)) return { code: 'DUP', msg };
  return { code: 'OTHER', msg, status };
}

export async function submitElect(sess, plain, scope, deps = {}) {
  const sealFn = deps.seal || seal;
  const reserveFn = deps.reserve || reserveNodeSharedIntent;
  const postFn = deps.post || post;

  // Prepare request data before reserving the one physical write.
  const body = await sealFn(plain, sess);
  // Reuse Qiangke's existing SQLite salt, schema and historical fingerprints.
  if (!reserveFn(scope)) {
    return {
      code: 'BLOCKED',
      msg: '该课程已有提交意图，禁止重复发送；请核对官方已选记录',
      transport_status: 'NOT_SENT',
      business_status: 'BLOCKED',
      business_msg: '本地持久化意图已存在',
      verification_status: 'UNVERIFIED',
    };
  }
  const permit = { authority: SUBMIT_AUTHORITY, spent: false };
  try {
    const r = await postFn(SUBMIT_PATH, body, sess,
      BASE + '/student/report/wsxk.zx_promt.jsp', permit);
    const v = verdict(r.text);
    // HTTP acknowledgement and business success text are NOT official proof,
    // but we preserve all three dimensions explicitly (P1-04).
    return {
      code: 'PENDING',
      msg: '请求已收到业务回执，需用官方已选课程明细核对',
      transport: v.code,
      transport_status: 'RECEIVED',
      business_status: v.code,
      business_msg: v.msg || '',
      verification_status: 'UNVERIFIED',
    };
  } catch (err) {
    const tStatus = err instanceof HttpRequestError ? err.code : 'NETWORK_ERROR';
    return {
      code: 'PENDING',
      msg: '请求状态不确定，保留意图，禁止重发',
      transport: 'UNKNOWN',
      transport_status: tStatus,
      business_status: 'UNKNOWN',
      business_msg: err?.message || '',
      verification_status: 'UNKNOWN',
    };
  }
}

// ============ 官方已选明细查询与核验闭环（P1-05 / P1-06） ============
async function fetchMySelected(sess) {
  const page = await get('/student/wsxk.tx.nopre.html?menucode=' + MENUCODE, sess);
  if (AUTH_EXPIRED_RE.test(page.url || '') || AUTH_EXPIRED_RE.test(page.text || '')) {
    return { tid: '', state: TABLE_STATES.AUTH_EXPIRED, rows: [], total: null, reason: '已选课程页会话失效' };
  }
  const tid = (page.text.match(/DataTable\.jsp\?tableId=(\d+)/) || [, ''])[1];
  if (!tid) {
    return { tid: '', state: TABLE_STATES.SCHEMA_CHANGED, rows: [], total: null, reason: '已选课程页缺少 tableId' };
  }
  const plain = [
    `xn=${sess.xn}`, `xq=${sess.xq}`, `xh=${sess.xh}`, 'xktype=5', `lcid=${sess.lcid}`, 'items=',
  ].join('&');
  const body = await seal(plain, sess);
  const r = await get(`/taglib/DataTable.jsp?tableId=${tid}&${body}`, sess,
    BASE + '/student/wsxk.tx.nopre.html?menucode=' + MENUCODE);
  const parsed = classifyTableResponse(r.text, { status: r.status, url: r.url });
  return { tid, ...parsed };
}

export async function verifyOfficialEnrollment(sess, expected, fetchMyFn = fetchMySelected) {
  const { xh, xn, xq, kcdm, skbjdm } = expected || {};
  if (!xh || xn === undefined || xq === undefined || !kcdm || !skbjdm) {
    return {
      verification_status: 'UNKNOWN',
      matchedRow: null,
      tableState: 'INVALID_SCOPE',
      reason: '缺少学号、学年、学期、课程号或教学班号，无法执行精确核验',
    };
  }
  if (String(sess.xh || '') !== String(xh)
      || String(sess.xn || '') !== String(xn)
      || String(sess.xq || '') !== String(xq)) {
    return {
      verification_status: 'UNKNOWN',
      matchedRow: null,
      tableState: 'SCOPE_MISMATCH',
      reason: '当前会话学号或学年学期与提交目标不一致',
    };
  }
  let res;
  try {
    res = await fetchMyFn(sess);
  } catch (err) {
    return {
      verification_status: 'UNKNOWN',
      matchedRow: null,
      tableState: TABLE_STATES.NETWORK_ERROR,
      reason: `官方已选明细查询异常: ${err?.message || String(err)}`,
    };
  }
  if (res.state !== TABLE_STATES.VALID && res.state !== TABLE_STATES.EMPTY) {
    return {
      verification_status: 'UNKNOWN',
      matchedRow: null,
      tableState: res.state,
      reason: res.reason || `已选明细状态异常 (${res.state})`,
    };
  }
  const matched = res.rows.find((row) =>
    matchCourseExact(row, kcdm) && matchClassExact(row, skbjdm));
  if (matched) {
    return {
      verification_status: 'CONFIRMED',
      matchedRow: matched,
      tableState: res.state,
      reason: '已在官方已选明细中精确匹配到目标课程与教学班',
    };
  }
  return {
    verification_status: 'NOT_FOUND',
    matchedRow: null,
    tableState: res.state,
    reason: '官方已选明细中未找到目标课程与教学班',
  };
}

// ============ 命令: import（P1-11 多会话/多账号冲突检测 + P1-12 权限收紧） ============
export function parseHarSession(har) {
  const entries = har?.log?.entries || [];
  const jw = entries.filter((e) => /jwmis\.ncwu\.edu\.cn/.test(e?.request?.url || ''));
  if (!jw.length) throw new Error('HAR 里没有 jwmis.ncwu.edu.cn 的请求');

  const sids = new Set();
  const accounts = new Set();
  const sess = { cookie: '', ts: new Date().toISOString() };

  for (const e of jw) {
    const c = (e.request.headers || []).find((h) => String(h.name || '').toLowerCase() === 'cookie');
    if (c && /JSESSIONID=/i.test(c.value || '')) {
      const m = c.value.match(/JSESSIONID=([^;\s]+)/i);
      if (m) sids.add(m[1]);
    }

    const u = new URL(e.request.url);
    const q = new URLSearchParams(u.search);
    const qXh = q.get('xh');
    if (qXh && qXh.trim()) accounts.add(qXh.trim());

    for (const k of ['xh', 'xn', 'xq', 'xq_m', 'nj', 'zydm', 'lcid']) {
      const v = q.get(k);
      if (v && !sess[k]) sess[k] = v;
    }
    const pd = e.request.postData?.text || '';
    const pq = new URLSearchParams(pd);
    const pXh = pq.get('xh');
    if (pXh && pXh.trim()) accounts.add(pXh.trim());

    for (const k of ['xh', 'xn', 'xq', 'nj', 'zydm', 'pycc', 'dwh']) {
      const v = pq.get(k);
      if (v && !sess[k]) sess[k] = v;
    }
    const lm = pd.match(/lcid=(\d+)/);
    if (lm && !sess.lcid) sess.lcid = lm[1];
    if (!sess.tableId && /tableId=(\d+)/.test(u.search)) {
      sess.tableId = Number(u.search.match(/tableId=(\d+)/)[1]);
    }
  }

  if (sids.size === 0) throw new Error('HAR 里找不到 JSESSIONID');
  if (sids.size > 1) {
    throw new Error(`HAR 包含 ${sids.size} 个不同的 JSESSIONID（存在重新登录或会话切换），拒绝混用`);
  }
  if (accounts.size > 1) {
    throw new Error(`HAR 包含 ${accounts.size} 个不同的学号（xh），拒绝跨账号混用`);
  }

  sess.cookie = `JSESSIONID=${[...sids][0]}`;
  if (sess.xq === undefined && sess.xq_m !== undefined) sess.xq = sess.xq_m;
  if (sess.xq === '0' || sess.xq === undefined) sess.xq = sess.xq ?? '0';
  return sess;
}

function cmdImport(harPath) {
  const har = JSON.parse(fs.readFileSync(harPath, 'utf8'));
  const sess = parseHarSession(har);
  saveSess(sess);
  console.log('会话已导入（已设权限 0600）:', SESS_FILE);
  const redactedView = { ...sess, cookie: maskSecret(sess.cookie) };
  console.table(redactedView);
  console.log('\n下一步: node paoke.mjs init');
  return { code: 'OK' };
}

// ============ 命令: init / time / calib ============
async function cmdInit(sess) {
  const res = await initSession(sess);
  console.log('初始化成功');
  for (const k of ['xh', 'xn', 'xqM', 'nj', 'zydm', 'lcid', 'qssj', 'jssj', 'xnxqDesc', 'xfsx', 'mssx']) {
    if (res[k] !== undefined && res[k] !== '') console.log(' ', k.padEnd(10), res[k]);
  }
  if (res.qssj) console.log('\n选课窗口:', res.qssj, '→', res.jssj);
  return { code: 'OK' };
}

async function clockOffset(sess) {
  const t0 = now();
  const r = await get('/frame/homepage?method=getTempNowtime', sess);
  const t1 = now();
  const srv = new Date(String(r.text).trim().replace(/-/g, '/')).getTime();
  if (!srv) return null;
  return { offset: srv - Math.round((t0 + t1) / 2), rtt: t1 - t0, srvText: String(r.text).trim() };
}

async function cmdCalib(sess) {
  const c = await clockOffset(sess);
  if (!c) {
    console.log('取服务器时间失败');
    return { code: 'NETWORK_ERROR' };
  }
  console.log(`服务器时间: ${c.srvText}`);
  console.log(`往返时延  : ${c.rtt} ms`);
  console.log(`时钟偏差  : ${c.offset > 0 ? '+' : ''}${c.offset} ms  (${c.offset > 0 ? '本机慢，应提前' : '本机快，应延后'} ${Math.abs(c.offset)} ms)`);
  return { code: 'OK' };
}

async function cmdTime(sess) {
  if (!sess.qssj) await initSession(sess);
  const c = await clockOffset(sess);
  const parse = (s) => new Date(String(s).replace(/-/g, '/')).getTime();
  const qs = parse(sess.qssj), js = parse(sess.jssj);
  const srvNow = now() + (c ? c.offset : 0);
  const fmt = (ms) => {
    const d = Math.floor(Math.abs(ms) / 86400000), h = Math.floor((Math.abs(ms) % 86400000) / 3600000);
    const m = Math.floor((Math.abs(ms) % 3600000) / 60000), s = Math.floor((Math.abs(ms) % 60000) / 1000);
    return `${d}天${h}时${m}分${s}秒`;
  };
  console.log('学期     :', sess.xnxqDesc || `${sess.xn}-${sess.xq}`);
  console.log('开始时间 :', sess.qssj);
  console.log('结束时间 :', sess.jssj);
  console.log('时钟偏差 :', (c ? c.offset : 0) + ' ms');
  if (srvNow < qs) console.log('\n状态     : 未开始，距离开始', fmt(qs - srvNow));
  else if (srvNow > js) console.log('\n状态     : 已结束，超过', fmt(srvNow - js));
  else console.log('\n状态     : 进行中，剩余', fmt(js - srvNow));
  return { code: 'OK' };
}

// ============ 命令: list / skb ============
function formatCapacityLeft(cap) {
  if (cap.state === 'AVAILABLE') return String(cap.left);
  if (cap.state === 'FULL') return '满';
  if (cap.state === 'PARSE_ERROR') return '解析异常';
  return '待查教学班';
}

async function cmdList(sess, kclb1 = '') {
  const res = await fetchCourseList(sess, kclb1);
  if (res.state !== TABLE_STATES.VALID) {
    console.log(`课程列表状态 ${res.state}：${res.reason || '无数据'}`);
    return { code: res.state === TABLE_STATES.EMPTY ? 'OK' : res.state };
  }
  console.log(`tableId=${res.tid}  共 ${res.rows.length} 门（注：课程表不含教学班余量，查余量请用 skb <kcdm>）\n`);
  const head = ['课号', '课程名', '学分', '教师', '限选', '已选', '余量', '上课班号(skbjdm)'];
  const body = res.rows.map((r) => {
    const kc = r.kc || '';
    const m = kc.match(/^\[([^\]]+)\](.*)$/);
    const cap = capacity(r);
    return [
      m ? m[1] : extractCourseCode(r),
      m ? m[2] : kc,
      r.xf || '',
      (r.rkjs || '').trim(),
      cap.lim ?? '',
      cap.picked ?? '',
      formatCapacityLeft(cap),
      r.skbjdm || '',
    ];
  });
  const w = head.map((h, i) => Math.max(...[h, ...body.map((r) => String(r[i]))].map((s) => [...String(s)].length * 2)));
  const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - [...String(s)].length * 2));
  console.log(head.map((h, i) => pad(h, w[i])).join(' '));
  console.log(w.map((n) => '─'.repeat(n)).join(' '));
  for (const r of body) console.log(r.map((c, i) => pad(c, w[i])).join(' '));
  return { code: 'OK' };
}

async function cmdSkb(sess, kcdm, xf) {
  const p = await fetchPromt(sess, kcdm, xf);
  const res = await fetchSkbList(sess, kcdm, p.html);
  console.log(`课程 ${kcdm}  弹窗页 ${p.html.length}B  班级表 tableId=${res.tid}  状态=${res.state}  共 ${res.rows.length} 个上课班\n`);
  if (res.state !== TABLE_STATES.VALID) {
    console.log(`无法列出可用上课班（${res.state}：${res.reason}）`);
    return { code: res.state === TABLE_STATES.EMPTY ? 'OK' : res.state };
  }
  for (const r of res.rows) {
    const cap = capacity(r);
    console.log(`  skbjdm=${r.skbjdm || '(空)'}  ${r.skbjzmc || ''}  ${(r.rkjs || '').trim()}`);
    console.log(`    限选 ${cap.lim ?? '-'}  已选 ${cap.picked ?? '-'}  余量 ${formatCapacityLeft(cap)} (${cap.source})   ${r.sksj || ''}  ${r.skdd || ''}`);
  }
  return { code: 'OK' };
}

// ============ 命令: grab ============
export function resolveTarget(arg) {
  // 支持直接给 skbjdm（0400111101-002）或 kcdm
  const s = String(arg || '').trim();
  const m = s.match(/^(\d+)-(\w+)$/);
  return m ? { kcdm: m[1], skbjdm: s } : { kcdm: s, skbjdm: '' };
}

export function selectTeachingClass(rows, targetSkb = '') {
  if (!Array.isArray(rows) || !rows.length) {
    return { error: '该课程当前无可选上课班（0 个班）', terminal: true };
  }
  if (targetSkb) {
    const exact = rows.find((r) => matchClassExact(r, targetSkb));
    if (!exact) {
      return { error: `未找到指定的教学班 ${targetSkb}（禁止自动改选其他班级）`, terminal: true };
    }
    const cap = capacity(exact);
    if (cap.state === 'FULL') {
      return { error: `指定教学班 ${targetSkb} 已满（left=${cap.left}）`, terminal: false, capacity: cap };
    }
    return { row: exact, capacity: cap };
  }
  const available = rows
    .map((r) => ({ row: r, capacity: capacity(r) }))
    .filter((x) => x.capacity.state === 'AVAILABLE')
    .sort((a, b) => (b.capacity.left ?? 0) - (a.capacity.left ?? 0));
  if (!available.length) {
    const hasUnknown = rows.some((r) => capacity(r).state === 'UNKNOWN' || capacity(r).state === 'PARSE_ERROR');
    return {
      error: hasUnknown
        ? `教学班余量状态未知或解析异常（共 ${rows.length} 个班），拒绝盲选`
        : `全部上课班均已满（共 ${rows.length} 个）`,
      terminal: !hasUnknown,
    };
  }
  return available[0];
}

/**
 * 只做一次：拉弹窗页 → 校验教学班表 → 组装明文参数。
 */
async function prepareElect(sess, kcdm, skbjdm, xf, { allowAdjustment = false } = {}) {
  const p = await fetchPromt(sess, kcdm, xf);
  const f = p.fields;
  if (!f.length) return { error: 'ActionForm 解析为空' };

  const skbRes = await fetchSkbList(sess, kcdm, p.html);
  if (skbRes.state === TABLE_STATES.AUTH_EXPIRED) {
    return { error: '教学班查询会话已失效', code: 'AUTH_EXPIRED' };
  }
  if (skbRes.state === TABLE_STATES.SCHEMA_CHANGED || skbRes.state === TABLE_STATES.NETWORK_ERROR) {
    return { error: `教学班表异常 (${skbRes.state}): ${skbRes.reason}`, code: skbRes.state };
  }
  const picked = selectTeachingClass(skbRes.rows, skbjdm);
  if (picked.error) return picked;

  const row = picked.row;
  const skb = row.skbjdm;
  const skbzdm = row.skbzdm || '';
  const outnumber = row.outnumber || '0';
  const zfx = row.zfx_m || '0';
  return {
    plain: buildElectPlain(f, {
      skbjdm: skb,
      skbzdm,
      outnumber,
      zfx_m: zfx,
      allowAdjustment: Boolean(allowAdjustment && !skbjdm),
    }),
    skb,
    capacity: picked.capacity,
  };
}

function redactPlainPreview(plain) {
  return String(plain || '')
    .split('&')
    .map((pair) => {
      const idx = pair.indexOf('=');
      if (idx < 0) return pair;
      const k = pair.slice(0, idx);
      const v = pair.slice(idx + 1);
      if (/^(xh|token|cookie|password|pwd|deskey|session|sid)$/i.test(k)) {
        return `${k}=${maskSecret(v)}`;
      }
      return pair;
    })
    .join('\n  ');
}

async function cmdGrab(sess, arg, { conc = 1, skb = '', dry = false, retry = 1, allowAdjustment = false } = {}) {
  const { kcdm, skbjdm: fromArg } = resolveTarget(arg);
  const target = String(skb || fromArg || '').trim();
  if (!kcdm) {
    return { code: 'CONFIG_ERROR', msg: '缺少课程号 kcdm' };
  }
  const capCheck = validateTaskCapabilities(
    { stage: 'FORMAL', skbjdm: target, allowAdjustment },
    PROTOCOL_CAPABILITIES,
  );
  if (!capCheck.ok) {
    return { code: 'CONFIG_ERROR', msg: capCheck.reasons.join('；') };
  }

  // Backward-compatible flags are accepted but must never cause repeated
  // submissions to an official school endpoint.
  if (conc !== 1 || retry !== 1) {
    console.log('提交保护已忽略旧并发/重试参数：同一课程最多一次物理写入');
  }

  let first = null;
  if (!dry) {
    if (process.env.KINGO_ALLOW_SINGLE_SUBMIT !== '1') {
      return { code: 'BLOCKED', msg: '真实提交默认关闭；需官方验收和明确授权' };
    }
    first = await initSession(sess);
    if (String(sess.status) !== '200' || String(first.isValidTimerange) !== '1'
        || !first.xh || first.xn == null || first.xqM == null) {
      return { code: 'BLOCKED', msg: '官方选课窗口或本人身份未通过校验' };
    }
  }

  let xf = '';
  try {
    const listRes = await fetchCourseList(sess);
    if (listRes.state === TABLE_STATES.AUTH_EXPIRED) {
      return { code: 'AUTH_EXPIRED', msg: listRes.reason };
    }
    if (listRes.state === TABLE_STATES.VALID || listRes.state === TABLE_STATES.PARTIAL) {
      // 精确匹配课程编号，不使用前缀或包含模糊匹配（P1-07）
      const hit = listRes.rows.find((r) => matchCourseExact(r, kcdm));
      if (hit) xf = hit.xf || '';
    } else if (listRes.state !== TABLE_STATES.EMPTY) {
      console.warn(`[WARN] 课程列表预取状态=${listRes.state}：${listRes.reason}`);
    }
  } catch (err) {
    // 消除空 catch（P1-16）：记录结构化错误；认证失效直接终止
    console.warn(`[WARN] 课程列表预取失败 (${err?.code || 'ERR'}): ${err?.message || String(err)}`);
    if (err?.code === TABLE_STATES.AUTH_EXPIRED) {
      return { code: 'AUTH_EXPIRED', msg: err.message };
    }
  }

  console.log(`目标 kcdm=${kcdm}  skbjdm=${target || '(未指定，按教学班余量选择)'}${dry ? '  DRY' : ''}`);
  const prep = await prepareElect(sess, kcdm, target, xf, { allowAdjustment });
  if (prep.error) {
    console.log('终止：' + prep.error);
    return { code: prep.code || (prep.terminal ? 'NOCLASS' : 'ERR'), msg: prep.error };
  }
  console.log(`命中上课班: ${prep.skb}`);
  if (dry) {
    console.log('[DRY] POST /jw/common/saveElectiveCourse.action');
    console.log('[DRY] 明文参数（敏感字段已脱敏）:\n  ' + redactPlainPreview(prep.plain));
    return { code: 'DRY', msg: '模拟演练完成，未发送真实提交' };
  }

  // Before reserving the shared course-level intent, refresh the official
  // response. Reject account/semester changes during preparation.
  const fresh = await initSession(sess);
  if (String(first.xh) !== String(fresh.xh)
      || String(first.xn) !== String(fresh.xn)
      || String(first.xqM) !== String(fresh.xqM)) {
    return { code: 'BLOCKED', msg: '准备阶段账号或学期已变化' };
  }
  const scope = nodeScopeFromWindow({
    school: BASE, response: fresh, status: sess.status,
    expectedAccount: String(first.xh),
    canonicalTerm: process.env.KINGO_CANONICAL_TERM,
    observedTerm: process.env.KINGO_SOURCE_TERM,
    courseId: kcdm, classId: prep.skb,
  });
  const submitRes = await submitElect(sess, prep.plain, scope);
  console.log(
    `提交回执：传输=${submitRes.transport_status}  业务=${submitRes.business_status}`
    + (submitRes.business_msg ? `(${submitRes.business_msg})` : '')
    + `  初始核验=${submitRes.verification_status}`,
  );
  if (submitRes.code === 'BLOCKED') {
    return submitRes;
  }

  // 自动执行官方已选明细核验闭环（P1-05）
  const readback = await verifyOfficialEnrollment(sess, {
    xh: fresh.xh,
    xn: fresh.xn,
    xq: fresh.xqM,
    kcdm,
    skbjdm: prep.skb,
  });
  const finalResult = {
    ...submitRes,
    verification_status: readback.verification_status,
    verification_reason: readback.reason,
    code: readback.verification_status === 'CONFIRMED'
      ? 'CONFIRMED'
      : (['FULL', 'CONFLICT', 'LIMIT', 'CLOSED', 'NOTSTU'].includes(submitRes.business_status)
          && readback.verification_status === 'NOT_FOUND')
        ? submitRes.business_status
        : 'PENDING',
  };
  console.log(
    `核验结论：最终状态=${finalResult.code}  核验=${finalResult.verification_status}（${readback.reason}）`,
  );
  return finalResult;
}

// ============ 命令: watch（P0-01 教学班表 + P0-03 保留教学班约束） ============
export async function pollTeachingClassesOnce(sess, arg, {
  skb = '',
  fetchPromtFn = fetchPromt,
  fetchSkbListFn = fetchSkbList,
} = {}) {
  const { kcdm, skbjdm: fromArg } = resolveTarget(arg);
  const targetSkb = String(skb || fromArg || '').trim();
  const promt = await fetchPromtFn(sess, kcdm, '');
  const skbRes = await fetchSkbListFn(sess, kcdm, promt.html);
  if (skbRes.state !== TABLE_STATES.VALID && skbRes.state !== TABLE_STATES.EMPTY) {
    return {
      kcdm,
      targetSkb,
      tableState: skbRes.state,
      reason: skbRes.reason,
      matched: [],
      available: [],
    };
  }
  const matched = targetSkb
    ? skbRes.rows.filter((r) => matchClassExact(r, targetSkb))
    : skbRes.rows;
  const available = matched
    .map((r) => ({ r, c: capacity(r) }))
    .filter((x) => x.c.state === 'AVAILABLE');
  return {
    kcdm,
    targetSkb,
    tableState: skbRes.state,
    reason: skbRes.reason,
    matched,
    available,
  };
}

async function cmdWatch(sess, arg, interval = 3, { skb = '', dry = false } = {}) {
  const { kcdm, skbjdm: fromArg } = resolveTarget(arg);
  const targetSkb = String(skb || fromArg || '').trim();
  if (!kcdm) return { code: 'CONFIG_ERROR', msg: '缺少课程号 kcdm' };

  console.log(`轮询教学班 kcdm=${kcdm} skbjdm=${targetSkb || '(任意班)'}，间隔 ${interval}s，出现余量立即抢。Ctrl+C 停止。`);
  for (let i = 1; ; i++) {
    try {
      const snap = await pollTeachingClassesOnce(sess, arg, { skb: targetSkb });
      const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      if (snap.tableState === TABLE_STATES.AUTH_EXPIRED) {
        console.log(`[${t}] #${i} 会话已失效：${snap.reason}，终止轮询`);
        return { code: 'AUTH_EXPIRED', msg: snap.reason };
      }
      if (snap.tableState === TABLE_STATES.SCHEMA_CHANGED || snap.tableState === TABLE_STATES.NETWORK_ERROR) {
        console.log(`[${t}] #${i} 教学班表异常 (${snap.tableState})：${snap.reason}，终止轮询`);
        return { code: snap.tableState, msg: snap.reason };
      }
      if (!snap.matched.length) {
        console.log(`[${t}] #${i} 未找到目标教学班${targetSkb ? ` ${targetSkb}` : ''}`);
      } else if (!snap.available.length) {
        const detail = snap.matched.map((r) => {
          const cap = capacity(r);
          return `${r.skbjdm}:${formatCapacityLeft(cap)}`;
        }).join(' ');
        console.log(`[${t}] #${i} 无余量（${detail}）`);
      } else {
        const chosen = snap.available[0];
        console.log(`[${t}] #${i} 出现余量 ${chosen.r.skbjdm}(余${chosen.c.left}) → 立即提交`);
        const r = await cmdGrab(sess, kcdm, {
          conc: 1,
          skb: targetSkb || chosen.r.skbjdm,
          dry,
          retry: 1,
        });
        if (r && (r.code === 'CONFIRMED' || r.code === 'PENDING' || r.code === 'BLOCKED' || r.code === 'DRY' || r.code === 'AUTH_EXPIRED')) {
          return r;
        }
      }
    } catch (e) {
      console.log(`  轮询终止: ${e.message}`);
      return { code: e?.code || 'ERR', msg: e.message };
    }
    await sleep(interval * 1000);
  }
}

// ============ 命令: windows（全部轮次） ============
const XKTYPE = {
  1: '预选', 2: '正选', 3: '补选', 4: '重修选',
  5: '退选', 6: '取消正选', 7: '正选实验',
};

async function cmdWindows(sess) {
  const parse = (s) => new Date(String(s).replace(/-/g, '/')).getTime();
  const c = await clockOffset(sess);
  const srvNow = now() + (c ? c.offset : 0);
  const fmt = (ms) => {
    const d = Math.floor(Math.abs(ms) / 86400000), h = Math.floor((Math.abs(ms) % 86400000) / 3600000);
    const m = Math.floor((Math.abs(ms) % 3600000) / 60000);
    return `${d}天${h}时${m}分`;
  };
  console.log('轮次        状态     开始                 结束                 说明');
  console.log('─'.repeat(88));
  for (const t of Object.keys(XKTYPE)) {
    const r = await post(`/jw/common/getWsxkTimeRange.action?xktype=${t}`, '', sess,
      BASE + '/student/wsxk.zx.html?menucode=' + MENUCODE);
    const j = parseJSON(r.text) || {};
    let res = j.result;
    if (typeof res === 'string') { try { res = JSON.parse(res); } catch { res = null; } }
    const open = String(j.status) === '200';
    let st = open ? '开放中' : '关闭';
    if (!res?.qssj) st = '未定义';
    let note = j.message || '';
    if (open && res?.jssj) note = '剩余 ' + fmt(parse(res.jssj) - srvNow);
    else if (res?.qssj && srvNow < parse(res.qssj)) note = '未开始，还有 ' + fmt(parse(res.qssj) - srvNow);
    console.log(
      `xktype=${t} ${XKTYPE[t]}`.padEnd(14) + st.padEnd(8) +
      String(res?.qssj || '-').padEnd(20) + String(res?.jssj || '-').padEnd(20) + note
    );
    await sleep(250);
  }
  console.log(`\n服务器时间 ${new Date(srvNow).toLocaleString('zh-CN', { hour12: false })}   时钟偏差 ${c ? c.offset : 0} ms`);
  return { code: 'OK' };
}

// ============ 命令: my / drop ============
async function cmdMy(sess) {
  const res = await fetchMySelected(sess);
  if (res.state === TABLE_STATES.AUTH_EXPIRED) {
    console.log(`已选课程查询失败（会话失效）：${res.reason}`);
    return { code: 'AUTH_EXPIRED', msg: res.reason };
  }
  if (res.state === TABLE_STATES.SCHEMA_CHANGED || res.state === TABLE_STATES.NETWORK_ERROR) {
    console.log(`已选课程查询失败（${res.state}）：${res.reason}`);
    return { code: res.state, msg: res.reason };
  }
  if (res.state === TABLE_STATES.EMPTY || !res.rows.length) {
    console.log(`已选课程 0 条（tableId=${res.tid} total=${res.total ?? 0}，已确认有效页面）`);
    return { code: 'OK', rows: [] };
  }
  console.log(`已选 ${res.total ?? res.rows.length} 条：`);
  for (const x of res.rows) {
    console.log(`  ${x.kcdm || x.skbjdm || ''}  ${x.kcmc || ''}  ${x.xf || ''} 学分  ${(x.rkjs || '').trim()}  ${x.sksj || ''}`);
  }
  return { code: 'OK', rows: res.rows };
}

async function cmdDrop(sess, kcdm, skbjdm, skbzdm) {
  const plain = [
    `xn=${sess.xn}`, `xq=${sess.xq}`, `xh=${sess.xh}`, `kcdm=${kcdm}`,
    `skbjdm=${skbjdm}`, `skbzdm=${skbzdm || ''}`, `lcid=${sess.lcid}`, 'xktype=5',
  ].join('&');
  const body = await seal(plain, sess);
  const r = await post('/jw/common/cancelElectiveCourse.action', body, sess,
    BASE + '/student/wsxk.tx.nopre.html?menucode=' + MENUCODE);
  const v = verdict(r.text);
  console.log(v);
  return { code: v.code === 'OK' ? 'OK' : v.code, msg: v.msg };
}

async function cmdRaw(sess, p, plain) {
  // Raw is a read-only diagnostic tool, not an alternate write path.
  const allowed = new Set([
    '/jw/common/getWsxkTimeRange.action',
    '/jw/common/getSelectLessonScoreKcsInfo.action',
    '/taglib/DataTable.jsp',
  ]);
  if (!allowed.has(String(p || '').split('?')[0])) {
    throw new Error('raw 只允许已审核只读查询；提交需经过持久化保护');
  }
  const body = plain.startsWith('params=') ? plain : await seal(plain, sess);
  const r = await post(p, body, sess, BASE + '/student/wsxk.zx.html?menucode=' + MENUCODE);
  console.log('HTTP', r.status, r.text.length + 'B');
  console.log(r.text.slice(0, 1500));
  return { code: 'OK' };
}

// ============ 命令: probe ============
async function cmdProbe(sess) {
  const eps = [
    ['GET', '/frame/homepage?method=getTempDeskey'],
    ['GET', '/frame/homepage?method=getTempNowtime'],
    ['POST', '/jw/common/getWsxkTimeRange.action?xktype=2'],
    ['POST', '/jw/common/getSelectLessonScoreKcsInfo.action'],
    ['GET', '/student/wsxk.zx.html?menucode=' + MENUCODE],
  ];
  for (const [m, p] of eps) {
    try {
      const r = m === 'GET' ? await get(p, sess) : await post(p, '', sess, BASE + '/student/wsxk.zx.html');
      const tag = r.text.includes('凭证已失效') ? 'DENY(拦截)' : r.status === 200 ? 'OPEN' : 'HTTP' + r.status;
      console.log(`  ${tag.padEnd(12)} ${m} ${p}  ${r.text.length}B`);
    } catch (e) {
      console.log(`  ERR          ${m} ${p}  ${e.message}`);
    }
  }
  return { code: 'OK' };
}

// ============ 统一退出码映射（P2-01） ============
export function exitCodeForResult(res) {
  if (!res || typeof res !== 'object') return EXIT_CODES.OK;
  const code = String(res.code || '').toUpperCase();
  if (code === 'OK' || code === 'CONFIRMED' || code === 'DRY') return EXIT_CODES.OK;
  if (code === 'CONFIG_ERROR') return EXIT_CODES.CONFIG_ERROR;
  if (code === 'AUTH_EXPIRED' || code === 'AUTH') return EXIT_CODES.AUTH_EXPIRED;
  if (code === 'PENDING' || code === 'UNKNOWN' || code === 'SCHEMA_CHANGED') return EXIT_CODES.RESULT_UNKNOWN;
  if (code === 'NETWORK_ERROR' || code === 'TIMEOUT' || code === 'ABORTED') return EXIT_CODES.NETWORK_ERROR;
  if (['FULL', 'CONFLICT', 'LIMIT', 'CLOSED', 'DUP', 'NOTSTU', 'NOCLASS', 'BLOCKED'].includes(code)) {
    return EXIT_CODES.BUSINESS_REJECTED;
  }
  return EXIT_CODES.ERROR;
}

// ============ 入口 ============
async function runCli(argv = process.argv.slice(2)) {
  const [cmd, ...args] = argv;
  const opt = (k, d) => {
    const i = args.findIndex((a) => a === '--' + k || a.startsWith('--' + k + '='));
    if (i < 0) return d;
    const a = args[i];
    return a.includes('=') ? a.split('=').slice(1).join('=') : d;
  };
  const has = (k) => args.some((a) => a === '--' + k || a.startsWith('--' + k + '='));

  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

  if (!cmd || cmd === '-h' || cmd === '--help') {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*/, ''));
    return { code: 'OK' };
  }
  if (cmd === 'import') return cmdImport(args[0]);

  const sess = loadSess();
  switch (cmd) {
    case 'probe': return cmdProbe(sess);
    case 'init': return cmdInit(sess);
    case 'calib': return cmdCalib(sess);
    case 'time': return cmdTime(sess);
    case 'windows': return cmdWindows(sess);
    case 'list': return cmdList(sess, args[0] || '');
    case 'skb': return cmdSkb(sess, args[0], opt('xf', ''));
    case 'grab':
      return cmdGrab(sess, args[0], {
        conc: Number(opt('conc', 1)) || 1,
        skb: opt('skb', ''),
        dry: has('dry'),
        retry: Number(opt('retry', 1)) || 1,
        allowAdjustment: has('allow-adjust'),
      });
    case 'watch':
      return cmdWatch(sess, args[0], Number(args[1]) || 3, {
        skb: opt('skb', ''),
        dry: has('dry'),
      });
    case 'my': return cmdMy(sess);
    case 'drop': return cmdDrop(sess, args[0], args[1], args[2]);
    case 'raw': return cmdRaw(sess, args[0], args.slice(1).join(' '));
    default:
      console.error('未知命令: ' + cmd + '（跑 node paoke.mjs 看帮助）');
      return { code: 'CONFIG_ERROR' };
  }
}

const isDirectRun = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runCli().then((res) => {
    const code = exitCodeForResult(res);
    if (code !== 0) process.exit(code);
  }).catch((e) => {
    console.error('失败:', e.message);
    const code = e instanceof HttpRequestError
      ? EXIT_CODES.NETWORK_ERROR
      : (e?.code === TABLE_STATES.AUTH_EXPIRED ? EXIT_CODES.AUTH_EXPIRED : EXIT_CODES.ERROR);
    process.exit(code);
  });
}
