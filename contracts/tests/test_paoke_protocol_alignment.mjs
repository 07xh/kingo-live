import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRows,
  parseForm,
  capacity, candidates, verifyResult, sessionFromHar, exitCode,
  extractOfficialSelected,
  buildCourseListBody,
  serialize,
  serializeRaw,
  buildElectPlain,
} from '../../kingosoft-node/paoke.mjs';

const SYNTHETIC_TABLE_2568 = `
<table><tbody id="sdTable_tbody">
  <tr id="tr0">
    <td name="kc">[1500120002]体育2</td>
    <td name="xf">1.0</td>
    <td name="skbh">007</td>
    <td name="skbjmc">篮球</td>
    <td name="rkjs">张老师</td>
    <td name="xk_status">选中</td>
    <td name="kcdm">1500120002</td>
    <td name="skbjdm">1500120002-007</td>
  </tr>
  <tr id="tr1">
    <td name="kc">[1500120003]网球</td>
    <td name="xf">1.0</td>
    <td name="skbh"></td>
    <td name="skbjmc"></td>
    <td name="rkjs"></td>
    <td name="xk_status"></td>
    <td name="kcdm">1500120003</td>
    <td name="skbjdm"></td>
  </tr>
</tbody></table>`;

const SYNTHETIC_TABLE_6142 = `
<table><tbody id="sdTable_tbody">
  <tr id="tr0">
    <td name="curent_skbjdm">007</td>
    <td name="skbjmc">篮球</td>
    <td name="rkjs">张老师</td>
    <td name="xkrssx">48</td>
    <td name="xkrs">23/0</td>
    <td name="kxrs">25</td>
    <td name="skbjdm">1500120002-007</td>
  </tr>
  <tr id="tr1">
    <td name="curent_skbjdm">008</td>
    <td name="skbjmc">篮球</td>
    <td name="rkjs">李老师</td>
    <td name="xkrssx">48</td>
    <td name="xkrs">49/0</td>
    <td name="kxrs">2</td>
    <td name="skbjdm">1500120002-008</td>
  </tr>
</tbody></table>`;

test('capacity prefers server-computed kxrs/qdrs even when xkrssx < xkrs', () => {
  const rows = parseRows(SYNTHETIC_TABLE_6142);
  assert.equal(rows.length, 2);
  assert.deepEqual(capacity(rows[0]), { lim: 48, picked: 23, left: 25 });
  // Over-enrolled cap (48 < 49) still has server-reported kxrs=2
  assert.deepEqual(capacity(rows[1]), { lim: 48, picked: 49, left: 2 });
  // Fallback when kxrs/qdrs absent
  assert.deepEqual(capacity({ xkrssx: '40', xkrs: '35/0' }), { lim: 40, picked: 35, left: null });
});

test('extractOfficialSelected returns only exact selected (kcdm, skbjdm) rows', () => {
  const rows = parseRows(SYNTHETIC_TABLE_2568);
  const selected = extractOfficialSelected(rows);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].kcdm, '1500120002');
  assert.equal(selected[0].skbjdm, '1500120002-007');
  assert.equal(selected[0].xk_status, '选中');
});

test('buildCourseListBody matches verified xktype=2 DataTable form fields', () => {
  const body = buildCourseListBody({
    xh: '00001234',
    xn: '2026',
    xq: '1',
    nj: '2026',
    zydm: '0502',
    yxbdm: '05',
    lcid: 'SYNTHETIC_LCID',
  });
  const params = new URLSearchParams(body);
  assert.equal(params.get('xktype'), '2');
  assert.equal(params.get('xh'), '00001234');
  assert.equal(params.get('yxbdm'), '05');
  assert.equal(params.get('_kcfw'), 'zxbnj');
  assert.equal(params.get('njzy'), '2026|0502');
  assert.equal(params.get('xwxmkc'), 'on');
  assert.equal(params.get('menucode_current'), 'S2020202');
});

test('serializeRaw preserves electiveCourseForm prefix while serialize strips it', () => {
  const formHtml = `
    <form id="ActionForm">
      <input type="hidden" name="electiveCourseForm.xktype" value="2" />
      <input type="hidden" name="electiveCourseForm.skbjdm" value="" />
      <input type="hidden" name="electiveCourseForm.is_yxtj" value="" />
    </form>`;
  const fields = parseForm(formHtml);
  const raw = serializeRaw([...fields, ['menucode_current', 'S2020202']]);
  assert.match(raw, /electiveCourseForm\.xktype=2/);
  assert.match(raw, /menucode_current=S2020202/);

  const plain = buildElectPlain(fields, { skbjdm: '1500120002-007', skbzdm: '', outnumber: '0', zfx_m: '0' });
  assert.doesNotMatch(plain, /electiveCourseForm\./);
  assert.match(plain, /skbjdm=1500120002-007/);
  assert.match(plain, /is_yxtj=0/);
  assert.equal(typeof serialize(fields), 'string');
});

test('negative status or duplicate evidence never confirms', () => {
  const row = { kcdm: '01', skbjdm: '01-003', xk_status: '选中' };
  assert.ok(verifyResult([row], '01', '01-003'));
  assert.ok(!verifyResult([row, row], '01', '01-003'));
  for (const xk_status of ['未选中', '未被选中', '选中失败', '已选满', '']) {
    assert.ok(!verifyResult([{ ...row, xk_status }], '01', '01-003'));
  }
});

test('pin class, require exact course and unambiguous server seats', () => {
  const rows = [{ skbjdm: '01-001', kxrs: '3' }, { skbjdm: '01-003', kxrs: '0' },
    { skbjdm: '010-003', kxrs: '9' }];
  assert.equal(candidates(rows, '01', '01-003').length, 0);
  assert.equal(candidates(rows, '01').length, 1);
  assert.throws(() => candidates([...rows, rows[0]], '01'));
  assert.equal(capacity({ kxrs: '', qdrs: '0', xkrssx: '40', xkrs: '20' }).left, 0);
  for (const kxrs of ['1', '-1', '4/5', '余3', '1000001']) {
    assert.equal(capacity({ kxrs, qdrs: '0' }).left, null);
  }
});

test('reject mixed accounts, sessions, origins and terms', () => {
  const entry = (id, query) => ({ request: {
    url: 'https://jwmis.ncwu.edu.cn/hsjw/test?' + query,
    headers: [{ name: 'Cookie', value: 'JSESSIONID=' + id }] } });
  const a = entry('a', 'xh=u&xq=0');
  assert.equal(sessionFromHar([a]).xq, '0');
  for (const other of [entry('b',''), entry('a','xh=v'), entry('a','xq_m=1')])
    assert.throws(() => sessionFromHar([a, other]));
  a.request.url = 'https://example.invalid/?jwmis.ncwu.edu.cn';
  assert.throws(() => sessionFromHar([a]));
});

test('CLI distinguishes protected, uncertain, failed and confirmed outcomes', () => {
  assert.deepEqual(['BLOCKED','PENDING','ERR','CONFIRMED'].map(exitCode), [2,3,1,0]);
});

test('offline CLI rejects unconfirmed drop and invalid precheck without a write', async t => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const root = fs.mkdtempSync(path.join(tmpdir(), 'kingo-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'kingosoft-node');
  fs.mkdirSync(app);
  fs.mkdirSync(path.join(root, 'contracts'));
  for (const file of ['kingosoft-node/paoke.mjs', 'contracts/node_shared_intent.mjs',
    'contracts/node_receipt_contract.mjs', 'contracts/channel_guard.mjs']) {
    fs.copyFileSync(new URL('../../' + file, import.meta.url), path.join(root, file));
  }
  fs.writeFileSync(path.join(app, 'session.json'), JSON.stringify({
    cookie: 'JSESSIONID=synthetic', xh: 'student', xn: '2026', xq: '0' }));
  const mock = path.join(root, 'mock.cjs');
  fs.writeFileSync(mock, [
    'global.fetch = async (url, options) => {',
    ' if (!options.signal || options.redirect !== "error") process.exit(90);',
    ' if (url.includes("getWsxkTimeRange")) return Response.json({status:200,result:{xh:"student",xn:"2026",xqM:"0",lcid:"r",isValidTimerange:1}});',
    ' if (url.includes("wsxk.zx.html")) return new Response("ActionForm DataTable.jsp?tableId=1");',
    ' if (url.includes("DataTable.jsp")) return new Response(\'<tbody id="sdTable_tbody"><tr><td name="kcdm">01</td><td name="xk_status"></td></tr></tbody>\');',
    ' if (url.includes("isSelectableSkbjdm")) return new Response("login");',
    ' process.exit(91);',
    '};',
  ].join('\n'));
  const run = (...args) => spawnSync(process.execPath, ['--require', mock,
    path.join(app, 'paoke.mjs'), ...args], { encoding: 'utf8', timeout: 5000,
    env: { ...process.env, KINGO_ALLOW_SINGLE_SUBMIT: '1', KINGO_ALLOW_DROP: '1' } });
  for (const r of [run('drop', '01', '01-003'), run('grab', '01-003')]) {
    assert.equal(r.status, 2, r.stderr + r.stdout);
    assert.doesNotMatch(r.stdout + r.stderr, /synthetic|student/);
  }
});
