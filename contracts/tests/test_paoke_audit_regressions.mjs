/**
 * Offline regression tests covering KingoLive audit items:
 * P0-01, P0-02, P0-03, P1-01, P1-03, P1-04, P1-05, P1-06, P1-07,
 * P1-11, P1-13, P1-15, P2-01.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PROTOCOL_CAPABILITIES,
  EXIT_CODES,
  TABLE_STATES,
  capacity,
  classifyTableResponse,
  extractCourseCode,
  matchCourseExact,
  matchClassExact,
  resolveTarget,
  selectTeachingClass,
  pollTeachingClassesOnce,
  submitElect,
  verifyOfficialEnrollment,
  parseHarSession,
  fetchWithTimeout,
  HttpRequestError,
  exitCodeForResult,
} from '../../kingosoft-node/paoke.mjs';
import { validateTaskCapabilities } from '../protocol_capabilities.mjs';
import { sanitizeBodyText } from '../../tools/har-dump.mjs';

test('P0-02: official remaining seats override computed lim-picked (including exempt count)', () => {
  // Synthetic case from audit: lim=50, picked=48, exempt=2, official kxrs=0
  const capOfficialFull = capacity({ xkrssx: '50', xkrs: '48/2', kxrs: '0' });
  assert.equal(capOfficialFull.state, 'FULL');
  assert.equal(capOfficialFull.left, 0);
  assert.equal(capOfficialFull.source, 'official:kxrs');

  // Official remaining > 0 even when picked >= lim
  const capOfficialOpen = capacity({ xkrssx: '135', xkrs: '136/0', qdrs: '6' });
  assert.equal(capOfficialOpen.state, 'AVAILABLE');
  assert.equal(capOfficialOpen.left, 6);
  assert.equal(capOfficialOpen.source, 'official:qdrs');

  // Fallback computed subtracts exempt count
  const capComputed = capacity({ xkrssx: '50', xkrs: '48/2' });
  assert.equal(capComputed.state, 'FULL');
  assert.equal(capComputed.left, 0);
  assert.equal(capComputed.exempt, 2);

  // Course-list row without capacity fields is UNKNOWN, never FULL (left=0)
  const capCourseListRow = capacity({ kc: '[040011]中国水利史', xf: '2.0' });
  assert.equal(capCourseListRow.state, 'UNKNOWN');
  assert.equal(capCourseListRow.left, null);
});

test('P0-01 & P0-03: pollTeachingClassesOnce queries teaching-class table and preserves target skbjdm', async () => {
  const html = `
    <table><tbody id="sdTable_tbody">
      <tr id="tr0">
        <td name="skbjdm">0400111101-001</td>
        <td name="rkjs">王老师</td>
        <td name="xkrssx">50</td>
        <td name="xkrs">40/0</td>
        <td name="kxrs">10</td>
      </tr>
      <tr id="tr1">
        <td name="skbjdm">0400111101-002</td>
        <td name="rkjs">张老师</td>
        <td name="xkrssx">50</td>
        <td name="xkrs">50/0</td>
        <td name="kxrs">0</td>
      </tr>
    </tbody></table>
  `;
  const fakePromt = async () => ({ html: 'DataTable.jsp?tableId=9999', fields: [] });
  const fakeSkbList = async () => ({ tid: '9999', ...classifyTableResponse(html) });

  // User pinned class -002 (full), must NOT pick -001 (available)
  const pinned = await pollTeachingClassesOnce({}, '0400111101-002', {
    fetchPromtFn: fakePromt,
    fetchSkbListFn: fakeSkbList,
  });
  assert.equal(pinned.kcdm, '0400111101');
  assert.equal(pinned.targetSkb, '0400111101-002');
  assert.equal(pinned.matched.length, 1);
  assert.equal(pinned.available.length, 0);

  // selectTeachingClass also refuses to substitute another class
  const picked = selectTeachingClass(pinned.matched, '0400111101-002');
  assert.ok(picked.error);
  assert.match(picked.error, /已满/);
});

test('P1-07: exact course and class matching prevents prefix overlap mis-selection', () => {
  const rowShort = { kc: '[1001]高等数学A', skbjdm: '1001-001' };
  const rowLong = { kc: '[10010]高等数学B', skbjdm: '10010-001' };

  assert.equal(extractCourseCode(rowShort), '1001');
  assert.equal(extractCourseCode(rowLong), '10010');
  assert.equal(matchCourseExact(rowShort, '1001'), true);
  assert.equal(matchCourseExact(rowLong, '1001'), false);
  assert.equal(matchClassExact(rowShort, '1001-001'), true);
  assert.equal(matchClassExact(rowLong, '1001-001'), false);
  assert.deepEqual(resolveTarget('1001-001'), { kcdm: '1001', skbjdm: '1001-001' });
});

test('P1-03 & P1-06: classifyTableResponse distinguishes VALID, EMPTY, AUTH_EXPIRED, SCHEMA_CHANGED', () => {
  const validHtml = '<tbody id="sdTable_tbody"><tr><td name="kcdm">1001</td><td name="skbjdm">1001-001</td></tr></tbody>';
  assert.equal(classifyTableResponse(validHtml).state, TABLE_STATES.VALID);

  const emptyHtml = '<tbody id="sdTable_tbody"></tbody><script>showTotalRecord(1, 0)</script>';
  assert.equal(classifyTableResponse(emptyHtml).state, TABLE_STATES.EMPTY);

  const expiredHtml = '<html><body>凭证已失效，请重新登录</body></html>';
  assert.equal(classifyTableResponse(expiredHtml, { status: 200 }).state, TABLE_STATES.AUTH_EXPIRED);

  const brokenHtml = '<html><body><div>Unexpected layout change</div></body></html>';
  assert.equal(classifyTableResponse(brokenHtml, { status: 200 }).state, TABLE_STATES.SCHEMA_CHANGED);

  const mismatchHtml = '<tbody id="sdTable_tbody"></tbody><script>showTotalRecord(1, 3)</script>';
  assert.equal(classifyTableResponse(mismatchHtml, { status: 200 }).state, TABLE_STATES.SCHEMA_CHANGED);
});

test('P1-04 & P1-05: submitElect preserves 3-dim status and verifyOfficialEnrollment checks exact identity', async () => {
  const res = await submitElect(
    { cookie: 'JSESSIONID=test' },
    'kcdm=1001&skbjdm=1001-001',
    { school: 'https://jwmis.ncwu.edu.cn/hsjw', account: '20260001', term: '2026-2027-1', courseId: '1001', classId: '1001-001' },
    {
      seal: async () => 'params=mock&token=mock&timestamp=mock',
      reserve: () => true,
      post: async () => ({ status: 200, text: JSON.stringify({ status: '400', message: '人数已满' }) }),
    },
  );
  assert.equal(res.code, 'PENDING');
  assert.equal(res.transport_status, 'RECEIVED');
  assert.equal(res.business_status, 'FULL');
  assert.equal(res.business_msg, '人数已满');
  assert.equal(res.verification_status, 'UNVERIFIED');

  // Official readback: exact match confirms
  const sess = { xh: '20260001', xn: '2026', xq: '1' };
  const confirmed = await verifyOfficialEnrollment(
    sess,
    { xh: '20260001', xn: '2026', xq: '1', kcdm: '1001', skbjdm: '1001-001' },
    async () => ({
      state: TABLE_STATES.VALID,
      rows: [{ kcdm: '1001', skbjdm: '1001-001', kcmc: '工程制图' }],
    }),
  );
  assert.equal(confirmed.verification_status, 'CONFIRMED');

  // Official readback: same course different class does NOT confirm
  const wrongClass = await verifyOfficialEnrollment(
    sess,
    { xh: '20260001', xn: '2026', xq: '1', kcdm: '1001', skbjdm: '1001-002' },
    async () => ({
      state: TABLE_STATES.VALID,
      rows: [{ kcdm: '1001', skbjdm: '1001-001', kcmc: '工程制图' }],
    }),
  );
  assert.equal(wrongClass.verification_status, 'NOT_FOUND');

  // Official readback: AUTH_EXPIRED never claims NOT_FOUND (0 courses)
  const expired = await verifyOfficialEnrollment(
    sess,
    { xh: '20260001', xn: '2026', xq: '1', kcdm: '1001', skbjdm: '1001-001' },
    async () => ({ state: TABLE_STATES.AUTH_EXPIRED, rows: [], reason: '会话失效' }),
  );
  assert.equal(expired.verification_status, 'UNKNOWN');
});

test('P1-11: parseHarSession rejects mixed sessions or multiple accounts in one HAR', () => {
  const mixedSessionsHar = {
    log: {
      entries: [
        { request: { url: 'https://jwmis.ncwu.edu.cn/hsjw/a?xh=20260001', headers: [{ name: 'Cookie', value: 'JSESSIONID=AAA' }] } },
        { request: { url: 'https://jwmis.ncwu.edu.cn/hsjw/b?xh=20260001', headers: [{ name: 'Cookie', value: 'JSESSIONID=BBB' }] } },
      ],
    },
  };
  assert.throws(() => parseHarSession(mixedSessionsHar), /JSESSIONID/);

  const mixedAccountsHar = {
    log: {
      entries: [
        { request: { url: 'https://jwmis.ncwu.edu.cn/hsjw/a?xh=20260001', headers: [{ name: 'Cookie', value: 'JSESSIONID=AAA' }] } },
        { request: { url: 'https://jwmis.ncwu.edu.cn/hsjw/b?xh=20260002', headers: [{ name: 'Cookie', value: 'JSESSIONID=AAA' }] } },
      ],
    },
  };
  assert.throws(() => parseHarSession(mixedAccountsHar), /学号/);
});

test('P1-15: fetchWithTimeout classifies timeout vs abort cleanly', async () => {
  const slowFetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });

  await assert.rejects(
    () => fetchWithTimeout('https://example.invalid', {}, { timeoutMs: 25, fetchImpl: slowFetch }),
    (err) => err instanceof HttpRequestError && err.code === 'TIMEOUT',
  );
});

test('P1-01, P1-13 & P2-01: protocol capabilities, HAR sanitization, and unified exit codes', () => {
  assert.equal(PROTOCOL_CAPABILITIES.stage, 'FORMAL');
  assert.equal(validateTaskCapabilities({ stage: 'FORMAL', skbjdm: '1001-001' }, PROTOCOL_CAPABILITIES).ok, true);
  assert.equal(validateTaskCapabilities({ stage: 'PRE', skbjdm: '1001-001' }, PROTOCOL_CAPABILITIES).ok, false);

  const sanitized = sanitizeBodyText('JSESSIONID=SECRET123; "xh":"20260001"; call 13800138000');
  assert.ok(!sanitized.includes('SECRET123'));
  assert.ok(!sanitized.includes('20260001'));
  assert.ok(sanitized.includes('<PHONE>'));

  assert.equal(exitCodeForResult({ code: 'CONFIRMED' }), EXIT_CODES.OK);
  assert.equal(exitCodeForResult({ code: 'CONFIG_ERROR' }), EXIT_CODES.CONFIG_ERROR);
  assert.equal(exitCodeForResult({ code: 'AUTH_EXPIRED' }), EXIT_CODES.AUTH_EXPIRED);
  assert.equal(exitCodeForResult({ code: 'PENDING' }), EXIT_CODES.RESULT_UNKNOWN);
  assert.equal(exitCodeForResult({ code: 'TIMEOUT' }), EXIT_CODES.NETWORK_ERROR);
  assert.equal(exitCodeForResult({ code: 'FULL' }), EXIT_CODES.BUSINESS_REJECTED);
});
