# -*- coding: utf-8 -*-
"""Offline tests for real-submission channel guard (喜鹊儿 vs 教务 Web)."""
from __future__ import annotations

import inspect
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
for rel in ("", "ncwu", "ops"):
    p = str(REPO_ROOT / rel) if rel else str(REPO_ROOT)
    if p not in sys.path:
        sys.path.insert(0, p)

from contracts.channel_guard import (  # noqa: E402
    CHANNEL_JW_WEB,
    CHANNEL_UNKNOWN,
    CHANNEL_XIQUEER,
    assert_readback_channel_matches,
    assert_real_submit_channel,
    classify_channel,
)
import hs_xk  # noqa: E402
from ops.executor_bridge import _LifecycleMixin  # noqa: E402


class ChannelGuardTests(unittest.TestCase):
    def test_classify_distinguishes_xiqueer_and_jw_web(self) -> None:
        # 喜鹊儿 / WAP 渠道
        self.assertEqual(
            classify_channel("https://api.xiqueer.com/manager//wap/wapController.jsp"),
            CHANNEL_XIQUEER,
        )
        self.assertEqual(
            classify_channel("https://xiqueer.ncwu.edu.cn/"),
            CHANNEL_XIQUEER,
        )
        self.assertEqual(
            classify_channel("https://jwmis.ncwu.edu.cn/hsjw//wap/mycourseschedule.action"),
            CHANNEL_XIQUEER,
        )
        self.assertEqual(
            classify_channel(
                "https://jwmis.ncwu.edu.cn/hsjw/jw/common/saveElectiveCourse.action",
                payload_keys=["xqerSign", "param"],
            ),
            CHANNEL_XIQUEER,
        )

        # 教务 Web 渠道
        self.assertEqual(
            classify_channel("https://jwmis.ncwu.edu.cn/hsjw/jw/common/saveElectiveCourse.action"),
            CHANNEL_JW_WEB,
        )
        self.assertEqual(
            classify_channel("https://jwmis.ncwu.edu.cn/hsjw/STU_PreElectCourseAction.do?hidOption=saveData"),
            CHANNEL_JW_WEB,
        )
        self.assertEqual(
            classify_channel("https://jwmis.ncwu.edu.cn/hsjw/taglib/DataTable.jsp?tableId=2568"),
            CHANNEL_JW_WEB,
        )

        # 未知渠道
        self.assertEqual(
            classify_channel("https://unknown.example.invalid/api/submit"),
            CHANNEL_UNKNOWN,
        )

    def test_real_submit_blocks_xiqueer_and_timetable(self) -> None:
        self.assertEqual(
            assert_real_submit_channel(
                "https://jwmis.ncwu.edu.cn/hsjw/jw/common/saveElectiveCourse.action",
                expected=CHANNEL_JW_WEB,
            ),
            CHANNEL_JW_WEB,
        )
        for bad_url in (
            "https://api.xiqueer.com/manager/wap/wapController.jsp",
            "https://jwmis.ncwu.edu.cn/hsjw//wap/mycourseschedule.action",
            "https://jwmis.ncwu.edu.cn/hsjw/wap/kb_kbdetail_bz.action",
            "https://unknown.example.invalid/submit",
        ):
            with self.assertRaises(ValueError):
                assert_real_submit_channel(bad_url, expected=CHANNEL_JW_WEB)

        with self.assertRaises(ValueError):
            assert_real_submit_channel(
                "https://jwmis.ncwu.edu.cn/hsjw/jw/common/saveElectiveCourse.action",
                expected=CHANNEL_JW_WEB,
                declared_channel="喜鹊儿",
            )
        with self.assertRaises(ValueError):
            assert_real_submit_channel(
                "https://api.xiqueer.com/manager/wap/wapController.jsp",
                expected=CHANNEL_XIQUEER,
            )

    def test_readback_channel_rejects_xiqueer_timetable_for_jw_web(self) -> None:
        self.assertEqual(
            assert_readback_channel_matches(
                CHANNEL_JW_WEB,
                "https://jwmis.ncwu.edu.cn/hsjw/taglib/DataTable.jsp?tableId=2568&fre=1",
            ),
            CHANNEL_JW_WEB,
        )
        with self.assertRaises(ValueError):
            assert_readback_channel_matches(
                CHANNEL_JW_WEB,
                "https://jwmis.ncwu.edu.cn/hsjw//wap/mycourseschedule.action",
            )
        with self.assertRaises(ValueError):
            assert_readback_channel_matches(
                CHANNEL_JW_WEB,
                "https://api.xiqueer.com/manager/wap/wapController.jsp",
            )

    def test_hs_xk_has_no_simulated_dry_run_submit(self) -> None:
        sig = inspect.signature(hs_xk.submit)
        self.assertNotIn("dry_run", sig.parameters)

    def test_executor_bridge_preflight_blocks_xiqueer_channel(self) -> None:
        class DummyExec(_LifecycleMixin):
            name = "dummy"
            def _ensure_ready(self) -> None:
                pass
            def _fire(self, target):
                raise AssertionError("must not fire when channel is xiqueer")

        ex = DummyExec()
        res = ex({"course_id": "1500120002", "class_id": "1500120002-007", "channel": "xiqueer"})
        self.assertFalse(res["ok"])
        self.assertIs(res["write_attempted"], False)
        self.assertIn("喜鹊儿", res["msg"])


if __name__ == "__main__":
    unittest.main()
