"""Unified protocol capability declarations for KingoLive clients (P1-01).

Prevents silently routing a formal teaching-class selection task into a
pre-selection course-only client, or treating a course list without seat counts
as an authoritative teaching-class capacity table.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import Any, Mapping


VALID_STAGES = frozenset({"PRE", "FORMAL", "SUPPLEMENT"})


@dataclass(frozen=True)
class ProtocolCapabilities:
    client: str
    stage: str
    supports_class_selection: bool
    supports_course_selection: bool
    supports_official_remaining: bool
    supports_official_readback_detail: bool
    supports_adjustment: bool
    notes: str = ""

    def __post_init__(self) -> None:
        if self.stage not in VALID_STAGES:
            raise ValueError(f"Unsupported stage: {self.stage!r}")

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def validate_task_capabilities(
    task: Mapping[str, Any],
    caps: ProtocolCapabilities,
) -> tuple[bool, list[str]]:
    """Validate whether a requested task is compatible with client capabilities."""
    reasons: list[str] = []

    requested_stage = str(task.get("stage") or "").strip().upper()
    if requested_stage and requested_stage != caps.stage:
        reasons.append(
            f"阶段不匹配：任务要求 {requested_stage}，当前客户端仅支持 {caps.stage}"
        )

    require_class = bool(task.get("require_class_selection") or task.get("skbjdm") or task.get("class_id"))
    if require_class and not caps.supports_class_selection:
        reasons.append(
            f"客户端 {caps.client} ({caps.stage}) 不支持指定教学班，禁止按教学班精度执行"
        )

    if bool(task.get("require_official_remaining")) and not caps.supports_official_remaining:
        reasons.append(
            f"客户端 {caps.client} 不提供官方教学班余量字段"
        )

    if bool(task.get("require_official_readback")) and not caps.supports_official_readback_detail:
        reasons.append(
            f"客户端 {caps.client} 不支持官方逐课程/教学班已选明细核验"
        )

    if bool(task.get("allow_adjustment")) and not caps.supports_adjustment:
        reasons.append(
            f"客户端 {caps.client} 不支持上课班调剂选项"
        )

    return (len(reasons) == 0, reasons)
