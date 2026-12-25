# -*- coding: utf-8 -*-
"""Offline regressions for Kingo xktype=2 HAR protocol alignment.

Uses 100% synthetic fixtures (no real cookies, student IDs, or live traffic).
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
for rel in ("kingo-live", "ncwu", "qiangke"):
    p = str(REPO_ROOT / rel)
    if p not in sys.path:
        sys.path.insert(0, p)

import har_to_schema  # noqa: E402
from hs_sniper import parse_rows as sniper_parse_rows  # noqa: E402
from qk import kingo_xk  # noqa: E402
from contracts.enrollment_evidence import (  # noqa: E402
    VerificationState,
    verify_selection,
)

SYNTHETIC_TABLE_6142 = """<script>parent.showTotalRecord('6142','2');</script>
<table>
<tr class='H'>
  <td id='head_curent_skbjdm'>班号</td><td id='head_skbjmc'>班级名</td>
  <td id='head_rkjs'>任课教师</td><td id='head_xkrssx'>限选</td>
  <td id='head_xkrs'>已选</td><td id='head_kxrs'>可选</td>
  <td id='head_skbjdm'>上课班级代码</td>
</tr>
<tr class='O' id='tr0'>
  <td id='tr0_curent_skbjdm' name='curent_skbjdm'>007</td>
  <td id='tr0_skbjmc' name='skbjmc'>篮球</td>
  <td id='tr0_rkjs' name='rkjs'>张老师</td>
  <td id='tr0_xkrssx' name='xkrssx'>48</td>
  <td id='tr0_xkrs' name='xkrs'>23/0</td>
  <td id='tr0_kxrs' name='kxrs'>25</td>
  <td id='tr0_skbjdm' name='skbjdm'>1500120002-007</td>
</tr>
<tr class='E' id='tr1'>
  <td id='tr1_curent_skbjdm' name='curent_skbjdm'>008</td>
  <td id='tr1_skbjmc' name='skbjmc'>篮球</td>
  <td id='tr1_rkjs' name='rkjs'>李老师</td>
  <td id='tr1_xkrssx' name='xkrssx'>48</td>
  <td id='tr1_xkrs' name='xkrs'>49/0</td>
  <td id='tr1_kxrs' name='kxrs'>2</td>
  <td id='tr1_skbjdm' name='skbjdm'>1500120002-008</td>
</tr>
</table>"""

SYNTHETIC_TABLE_2568_SELECTED = """<script>parent.showTotalRecord('2568','1');</script>
<table>
<tr class='H'>
  <td id='head_kc'>课程</td><td id='head_xf'>学分</td>
  <td id='head_rkjs'>任课教师</td><td id='head_xk_status'>选课状态</td>
  <td id='head_kcdm'>kcdm</td><td id='head_skbjdm'>skbjdm</td>
</tr>
<tr class='O' id='tr0'>
  <td id='tr0_kc' name='kc'>[1500120002]体育2</td>
  <td id='tr0_xf' name='xf'>1.0</td>
  <td id='tr0_rkjs' name='rkjs'>张老师</td>
  <td id='tr0_xk_status' name='xk_status'>选中</td>
  <td id='tr0_kcdm' name='kcdm'>1500120002</td>
  <td id='tr0_skbjdm' name='skbjdm'>1500120002-007</td>
</tr>
</table>"""


class KingoXktype2AlignmentTests(unittest.TestCase):
    def test_negative_status_and_uncertain_capacity(self):
        for status in ("未选中", "未被选中", "选中失败", "已选满", "", None):
            row = {"kcdm": "01", "skbjdm": "01-003", "xk_status": status}
            self.assertFalse(kingo_xk.official_selected_pairs([row]))
        for value in ("1", "-1", "3/4", "余2", "1000001"):
            self.assertIsNone(kingo_xk.remaining_seats({"kxrs": value, "qdrs": "0"}))
        self.assertEqual(kingo_xk.remaining_seats({"kxrs": " ", "qdrs": "0"}), 0)
        self.assertEqual(kingo_xk.remaining_seats({"kxrs": "4"}), 4)

    def test_har_to_schema_classifies_kingo_endpoints_accurately(self) -> None:
        har = {
            "log": {
                "entries": [
                    {
                        "request": {
                            "method": "POST",
                            "url": "https://synthetic.invalid/hsjw/jw/common/cancelElectiveCourse.action",
                            "headers": [],
                            "postData": {
                                "mimeType": "application/x-www-form-urlencoded",
                                "text": "params=SYNTH&token=0000&timestamp=2026-12-25+10:57:01",
                            },
                        },
                        "response": {
                            "status": 200,
                            "headers": [{"name": "Date", "value": "Fri, 25 Dec 2026 02:57:02 GMT"}],
                            "content": {"mimeType": "application/json", "text": '{"status":"200","message":"操作成功!"}'},
                        },
                    },
                    {
                        "request": {
                            "method": "POST",
                            "url": "https://synthetic.invalid/hsjw/jw/common/getSelectLessonScoreKcsInfo.action",
                            "headers": [],
                            "postData": {
                                "mimeType": "application/x-www-form-urlencoded",
                                "text": "xn=2026&xq_m=1&xh=00001234",
                            },
                        },
                        "response": {
                            "status": 200,
                            "headers": [],
                            "content": {"mimeType": "application/json", "text": '{"status":"200","message":"操作成功!","result":"{\\"yxms\\":10.0}"}'},
                        },
                    },
                    {
                        "request": {
                            "method": "POST",
                            "url": "https://synthetic.invalid/hsjw/jw/common/isSelectableSkbjdm.action",
                            "headers": [],
                            "postData": {
                                "mimeType": "application/x-www-form-urlencoded",
                                "text": "xn=2026&xq_m=1&xh=00001234&kcdm=1500120002",
                            },
                        },
                        "response": {
                            "status": 200,
                            "headers": [],
                            "content": {"mimeType": "application/json", "text": '{"status":"200","message":"操作成功!"}'},
                        },
                    },
                    {
                        "request": {
                            "method": "POST",
                            "url": "https://synthetic.invalid/hsjw/taglib/DataTable.jsp?tableId=6142&fre=1",
                            "headers": [],
                            "postData": {
                                "mimeType": "application/x-www-form-urlencoded",
                                "text": "electiveCourseForm.xktype=2&electiveCourseForm.kcdm=1500120002",
                            },
                        },
                        "response": {
                            "status": 200,
                            "headers": [],
                            "content": {"mimeType": "text/html", "text": SYNTHETIC_TABLE_6142},
                        },
                    },
                    {
                        "request": {
                            "method": "POST",
                            "url": "https://synthetic.invalid/hsjw/jw/common/saveElectiveCourse.action",
                            "headers": [],
                            "postData": {
                                "mimeType": "application/x-www-form-urlencoded",
                                "text": "params=SYNTH&token=1111&timestamp=2026-12-25+10:57:14",
                            },
                        },
                        "response": {
                            "status": 200,
                            "headers": [],
                            "content": {"mimeType": "application/json", "text": '{"status":"200","message":"操作成功!"}'},
                        },
                    },
                    {
                        "request": {
                            "method": "POST",
                            "url": "https://synthetic.invalid/hsjw/taglib/DataTable.jsp?tableId=2568&fre=1",
                            "headers": [],
                            "postData": {
                                "mimeType": "application/x-www-form-urlencoded",
                                "text": "xktype=2&xh=00001234&xn=2026&xq=1",
                            },
                        },
                        "response": {
                            "status": 200,
                            "headers": [],
                            "content": {"mimeType": "text/html", "text": SYNTHETIC_TABLE_2568_SELECTED},
                        },
                    },
                ]
            }
        }
        with tempfile.TemporaryDirectory() as td:
            har_path = Path(td) / "synthetic_kingo.har"
            har_path.write_text(json.dumps(har), encoding="utf-8")
            cands = har_to_schema.load_entries(str(har_path), host_filter="synthetic.invalid")
            har_to_schema.score_all(cands)
            cat = har_to_schema.choose(cands, "catalog", {})
            sub = har_to_schema.choose(cands, "submit", {})
            enr = har_to_schema.choose(cands, "enrollment", {})
            self.assertIsNotNone(cat)
            self.assertIsNotNone(sub)
            self.assertIsNotNone(enr)
            self.assertEqual(cat.idx, 3)  # DataTable 6142 with kxrs
            self.assertEqual(sub.idx, 4)  # saveElectiveCourse.action
            self.assertEqual(enr.idx, 5)  # DataTable 2568 with xk_status=选中

    def test_hs_sniper_parses_table_6142_with_kxrs(self) -> None:
        rows, total = sniper_parse_rows(SYNTHETIC_TABLE_6142, "6142")
        self.assertEqual(total, 2)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["kcdm"], "1500120002")
        self.assertEqual(rows[0]["skbjdm"], "1500120002-007")
        self.assertEqual(rows[0]["left"], 25)
        self.assertEqual(rows[1]["left"], 2)

    def test_qiangke_official_selected_pairs_feeds_enrollment_evidence(self) -> None:
        _, rows_6142 = kingo_xk.parse_table(SYNTHETIC_TABLE_6142)
        self.assertEqual(kingo_xk.remaining_seats(rows_6142[0]), 25)
        self.assertEqual(kingo_xk.remaining_seats(rows_6142[1]), 2)

        _, rows_2568 = kingo_xk.parse_table(SYNTHETIC_TABLE_2568_SELECTED)
        records = kingo_xk.official_selected_pairs(rows_2568)
        self.assertEqual(records, frozenset({("1500120002", "1500120002-007")}))

        ok = verify_selection(
            course_id="1500120002",
            class_id="1500120002-007",
            expected_account="00001234",
            expected_semester="2026-1",
            observed_account="00001234",
            observed_semester="2026-1",
            official_verified=True,
            records=records,
        )
        self.assertEqual(ok.state, VerificationState.CONFIRMED)

        miss = verify_selection(
            course_id="1500120002",
            class_id="1500120002-008",
            expected_account="00001234",
            expected_semester="2026-1",
            observed_account="00001234",
            observed_semester="2026-1",
            official_verified=True,
            records=records,
        )
        self.assertEqual(miss.state, VerificationState.PENDING)


if __name__ == "__main__":
    unittest.main()
