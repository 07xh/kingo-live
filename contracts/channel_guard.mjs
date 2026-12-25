/**
 * Real-submission channel guard (Node ESM): strictly distinguish
 * 喜鹊儿 (xiqueer / mobile WAP) vs 教务 Web (jw_web).
 *
 * Fail-closed before any physical enrollment write or official readback.
 */

export const CHANNEL_JW_WEB = 'jw_web';
export const CHANNEL_XIQUEER = 'xiqueer';
export const CHANNEL_UNKNOWN = 'unknown';

const XIQUEER_HOSTS = ['xiqueer.com', 'xiqueer.ncwu.edu.cn'];
const XIQUEER_PATH_RE =
  /(?:\/+manager\/+wap\/+wapController\.jsp|\/+hsjw\/+wap\/|\/+wap\/+mycourseschedule\.action|\/+wap\/+kb_kbdetail_bz\.action|\/+wap\/)/i;
const XIQUEER_FIELDS = new Set(['xqersign', 'encrptsecretkey']);
const TIMETABLE_RE = /mycourseschedule|kb_kbdetail_bz|course_schedule|timetable|kebiao/i;
const JW_WEB_PATH_RE =
  /(?:\/+hsjw\/+jw\/+common\/+(?:saveElectiveCourse|cancelElectiveCourse|getWsxkTimeRange|getSelectLessonScoreKcsInfo|isSelectableSkbjdm)\.action|\/+hsjw\/+STU_PreElectCourseAction\.do|\/+hsjw\/+taglib\/+DataTable\.jsp|\/+hsjw\/+student\/+wsxk\.|\/+hsjw\/+xsxk\/)/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

function parseTarget(urlOrPath, host = '') {
  const raw = String(urlOrPath || '').trim();
  let h = String(host || '').trim().toLowerCase();
  let p = raw;
  try {
    if (/^https?:\/\//i.test(raw)) {
      const u = new URL(raw);
      h = u.hostname.toLowerCase();
      p = u.pathname;
    }
  } catch {
    // keep raw path fallback
  }
  return { host: h, path: p };
}

export function classifyChannel(urlOrPath, { host = '', payloadKeys = [] } = {}) {
  const { host: h, path: p } = parseTarget(urlOrPath, host);
  for (const k of payloadKeys || []) {
    if (XIQUEER_FIELDS.has(String(k).trim().toLowerCase())) {
      return CHANNEL_XIQUEER;
    }
  }
  if (h && XIQUEER_HOSTS.some((dom) => h === dom || h.endsWith('.' + dom))) {
    return CHANNEL_XIQUEER;
  }
  if (XIQUEER_PATH_RE.test(p)) {
    return CHANNEL_XIQUEER;
  }
  if (h === 'jwmis.ncwu.edu.cn' || JW_WEB_PATH_RE.test(p)) {
    return CHANNEL_JW_WEB;
  }
  if (LOOPBACK_HOSTS.has(h)) {
    return CHANNEL_JW_WEB;
  }
  return CHANNEL_UNKNOWN;
}

export function assertRealSubmitChannel(
  urlOrPath,
  { expected = CHANNEL_JW_WEB, host = '', payloadKeys = [], declaredChannel = '' } = {},
) {
  const { host: h, path: p } = parseTarget(urlOrPath, host);
  const actual = classifyChannel(urlOrPath, { host: h, payloadKeys });

  if (declaredChannel) {
    const decl = String(declaredChannel).trim().toLowerCase();
    if (['xiqueer', 'wap', 'mobile', 'app', '喜鹊儿'].includes(decl)) {
      throw new Error(
        '通道冲突：目标声明为喜鹊儿/WAP（xiqueer），喜鹊儿移动端无已验证真实选课提交契约，禁止作为教务真实提交发送',
      );
    }
    if (!['jw_web', 'web', 'jw', '教务'].includes(decl)) {
      throw new Error(`通道未识别（declaredChannel=${decl}），真实提交必须明确归属教务 Web（jw_web）`);
    }
  }

  if (TIMETABLE_RE.test(p)) {
    throw new Error('通道拦截：目标为个人课表接口（timetable/mycourseschedule），非教务选课提交接口，禁止真实提交');
  }

  if (expected === CHANNEL_JW_WEB) {
    if (actual === CHANNEL_XIQUEER) {
      throw new Error('通道冲突：目标属于喜鹊儿/WAP 网关（xiqueer），禁止混用教务 Web（jw_web）真实提交链路');
    }
    if (actual !== CHANNEL_JW_WEB) {
      throw new Error(`通道未确认（${actual}）：真实提交前必须明确校验为教务 Web（jw_web）端点`);
    }
    return actual;
  }

  if (expected === CHANNEL_XIQUEER) {
    throw new Error('喜鹊儿（xiqueer）移动端渠道当前无已验证的真实选课写入契约，禁止执行真实提交');
  }

  throw new Error(`不支持的真实提交目标通道：${expected}`);
}

export function assertReadbackChannelMatches(submitChannel, readbackUrlOrPath, { host = '' } = {}) {
  const { path: p } = parseTarget(readbackUrlOrPath, host);
  if (TIMETABLE_RE.test(p)) {
    throw new Error('回查通道错误：个人课表接口（喜鹊儿/WAP timetable）不能作为教务官方已选核验依据');
  }
  const rb = classifyChannel(readbackUrlOrPath, { host });
  if (submitChannel === CHANNEL_JW_WEB && rb === CHANNEL_XIQUEER) {
    throw new Error('回查通道冲突：教务 Web（jw_web）真实提交不能使用喜鹊儿（xiqueer）接口作为官方已选回查');
  }
  if (rb !== submitChannel) {
    throw new Error(`回查通道不一致：submit=${submitChannel} != readback=${rb}`);
  }
  return rb;
}
