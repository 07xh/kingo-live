import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHANNEL_JW_WEB,
  CHANNEL_UNKNOWN,
  CHANNEL_XIQUEER,
  assertReadbackChannelMatches,
  assertRealSubmitChannel,
  classifyChannel,
} from '../channel_guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('classifyChannel distinguishes 喜鹊儿 (xiqueer) from 教务 Web (jw_web)', () => {
  assert.equal(classifyChannel('https://api.xiqueer.com/manager//wap/wapController.jsp'), CHANNEL_XIQUEER);
  assert.equal(classifyChannel('https://xiqueer.ncwu.edu.cn/'), CHANNEL_XIQUEER);
  assert.equal(classifyChannel('https://jwmis.ncwu.edu.cn/hsjw//wap/mycourseschedule.action'), CHANNEL_XIQUEER);
  assert.equal(
    classifyChannel('https://jwmis.ncwu.edu.cn/hsjw/jw/common/saveElectiveCourse.action', {
      payloadKeys: ['xqerSign', 'param'],
    }),
    CHANNEL_XIQUEER,
  );

  assert.equal(
    classifyChannel('https://jwmis.ncwu.edu.cn/hsjw/jw/common/saveElectiveCourse.action'),
    CHANNEL_JW_WEB,
  );
  assert.equal(
    classifyChannel('https://jwmis.ncwu.edu.cn/hsjw/taglib/DataTable.jsp?tableId=2568'),
    CHANNEL_JW_WEB,
  );
  assert.equal(classifyChannel('https://unknown.example.invalid/submit'), CHANNEL_UNKNOWN);
});

test('assertRealSubmitChannel rejects 喜鹊儿/WAP and timetable endpoints for 教务 Web submit', () => {
  assert.equal(
    assertRealSubmitChannel('https://jwmis.ncwu.edu.cn/hsjw/jw/common/saveElectiveCourse.action', {
      expected: CHANNEL_JW_WEB,
    }),
    CHANNEL_JW_WEB,
  );
  for (const bad of [
    'https://api.xiqueer.com/manager/wap/wapController.jsp',
    'https://jwmis.ncwu.edu.cn/hsjw//wap/mycourseschedule.action',
    'https://unknown.example.invalid/submit',
  ]) {
    assert.throws(() => assertRealSubmitChannel(bad, { expected: CHANNEL_JW_WEB }));
  }
  assert.throws(() =>
    assertRealSubmitChannel('https://jwmis.ncwu.edu.cn/hsjw/jw/common/saveElectiveCourse.action', {
      expected: CHANNEL_JW_WEB,
      declaredChannel: '喜鹊儿',
    }),
  );
});

test('assertReadbackChannelMatches rejects 喜鹊儿/WAP timetable for 教务 Web readback', () => {
  assert.equal(
    assertReadbackChannelMatches(CHANNEL_JW_WEB, 'https://jwmis.ncwu.edu.cn/hsjw/taglib/DataTable.jsp?tableId=2568'),
    CHANNEL_JW_WEB,
  );
  assert.throws(() =>
    assertReadbackChannelMatches(CHANNEL_JW_WEB, 'https://jwmis.ncwu.edu.cn/hsjw//wap/mycourseschedule.action'),
  );
});

test('paoke.mjs has no simulated [DRY] submission branch', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../kingosoft-node/paoke.mjs'), 'utf8');
  assert.equal(src.includes("code: 'DRY'"), false);
  assert.equal(src.includes('[DRY] POST'), false);
});
