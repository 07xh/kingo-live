# -*- coding: utf-8 -*-
"""Offline regression tests for KingoLive audit fixes (Python side):
- P0-04: --dry mode guarantees zero real writes
- P1-01: Unified protocol capability declarations & startup validation
- P1-09: IntentJournal lifecycle fields & record_outcome
- P1-10: session_alive positive confirmation & maintenance page rejection
- P1-14: Engine unified deadline & cancellation stop signal
"""
from __future__ import annotations

import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = ROOT.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(REPO_ROOT))

from contracts.protocol_capabilities import ProtocolCapabilities, validate_task_capabilities
from qk.adapters.kingo import KingoAdapter, session_alive
from qk.engine import Engine
from qk.intent_journal import IntentJournal


class _Log:
    def __init__(self):
        self.messages = []

    def info(self, m): self.messages.append(("info", m))
    def ok(self, m): self.messages.append(("ok", m))
    def warning(self, m): self.messages.append(("warning", m))
    def error(self, m): self.messages.append(("error", m))


class AuditRegressionTests(unittest.TestCase):
    def test_p0_04_dry_run_guarantees_zero_real_writes(self):
        log = _Log()
        cfg = {
            "system": {"type": "kingo", "base_url": "https://example.invalid", "xnxq": "2026-2027/1"},
            "policy": {"dry_run": True, "max_seconds": 30},
            "accounts": [{"name": "A", "user": "20260001", "courses": [{"name": "高数", "xkid": "CLASS-01"}]}],
        }
        eng = Engine(cfg, log)
        ad = KingoAdapter(cfg["accounts"][0], cfg["system"], log)
        ad.logged_in = True

        with tempfile.TemporaryDirectory() as td:
            with patch.dict(os.environ, {"KINGO_INTENT_DB": os.path.join(td, "intents.sqlite3")}), \
                 patch.object(ad, "grab") as grab_mock:
                eng._worker(ad, cfg["accounts"][0]["courses"][0])
                grab_mock.assert_not_called()

        self.assertEqual(len(eng.results), 1)
        self.assertEqual(eng.results[0]["code"], "dry_run")
        self.assertIs(eng.results[0]["write_attempted"], False)
        self.assertEqual(eng.results[0]["attempts"], 0)

    def test_p1_01_protocol_capability_validation(self):
        pre_caps = ProtocolCapabilities(
            client="ncwu/hs_xk.py",
            stage="PRE",
            supports_class_selection=False,
            supports_course_selection=True,
            supports_official_remaining=True,
            supports_official_readback_detail=False,
            supports_adjustment=True,
        )
        ok, reasons = validate_task_capabilities({"stage": "PRE", "kcdm": "1001"}, pre_caps)
        self.assertTrue(ok)
        self.assertEqual(reasons, [])

        ok_cls, reasons_cls = validate_task_capabilities(
            {"stage": "FORMAL", "skbjdm": "1001-001"}, pre_caps
        )
        self.assertFalse(ok_cls)
        self.assertGreaterEqual(len(reasons_cls), 2)

    def test_p1_09_intent_journal_lifecycle_metadata(self):
        with tempfile.TemporaryDirectory() as td:
            j = IntentJournal(os.path.join(td, "intents.sqlite3"))
            scope = {
                "school": "https://jwmis.ncwu.edu.cn",
                "account": "20260001",
                "term": "2026-2027/1",
                "course": {"kcdm": "1001", "xkid": "1001-001"},
            }
            self.assertTrue(j.reserve(**scope))
            updated = j.record_outcome(
                **scope,
                write_attempted=True,
                transport_status="RECEIVED",
                business_status="FULL",
                verification_status="rejected",
                reason="人数已满",
            )
            self.assertTrue(updated)
            rec = j.get_record(**scope)
            self.assertIsNotNone(rec)
            self.assertEqual(rec["write_attempted"], 1)
            self.assertEqual(rec["transport_status"], "RECEIVED")
            self.assertEqual(rec["business_status"], "FULL")
            self.assertEqual(rec["verification_status"], "rejected")
            self.assertEqual(rec["reason"], "人数已满")
            self.assertTrue(bool(rec["created_at"]))
            self.assertTrue(bool(rec["verified_at"]))

    def test_p1_10_session_alive_rejects_maintenance_and_unstructured_pages(self):
        home = "https://jwmis.ncwu.edu.cn/hsjw/frame/homes.action"
        valid_body = "<html><frame>menu</frame>" + ("学生选课系统 20260001 " * 60) + "</html>"
        maintenance_body = "<html><body><h1>系统维护中</h1>" + ("请稍后再试 " * 120) + "</body></html>"
        generic_200 = "<html><body><div>" + ("hello world " * 100) + "</div></body></html>"

        self.assertTrue(session_alive(valid_body, home, 200))
        self.assertTrue(session_alive(valid_body, home, 200, expected_account="20260001"))
        self.assertFalse(session_alive(valid_body, home, 200, expected_account="20269999"))
        self.assertFalse(session_alive(maintenance_body, home, 200))
        self.assertFalse(session_alive(generic_200, home, 200))

    def test_p1_14_engine_sets_stop_signal_when_deadline_exceeded(self):
        log = _Log()
        with tempfile.TemporaryDirectory() as td:
            cfg = {
                "system": {"type": "kingo", "base_url": "https://example.invalid", "xnxq": "2026-2027/1"},
                "policy": {"max_seconds": -59.95},  # budget ~ 0.05s
                "log_dir": td,
                "accounts": [{"name": "A", "user": "20260001", "courses": [{"name": "C1", "xkid": "X1"}]}],
            }
            eng = Engine(cfg, log)
            released = threading.Event()

            def fake_boot(ad):
                ad.logged_in = True

            def slow_worker(ad, course):
                # Wait until stop signal is set by Engine deadline
                released.wait(timeout=0.3)

            with patch.object(eng, "_boot", side_effect=fake_boot), \
                 patch.object(eng, "_worker", side_effect=slow_worker):
                eng.run()
                self.assertTrue(eng.stop.is_set())
                released.set()


if __name__ == "__main__":
    unittest.main()
