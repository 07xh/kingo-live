import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRows,
  parseForm,
  capacity,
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
  assert.deepEqual(capacity({ xkrssx: '40', xkrs: '35/0' }), { lim: 40, picked: 35, left: 5 });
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
  assert.match(plain, /is_yxtj=1/);
  assert.equal(typeof serialize(fields), 'string');
});
