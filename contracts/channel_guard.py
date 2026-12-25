"""Real-submission channel guard: strictly distinguish 喜鹊儿 (xiqueer) vs 教务 (jw_web).

Zero third-party dependencies. Fail-closed before any physical enrollment write
or official readback verification.

Channels:
  - ``jw_web``:   Web 教务系统 (e.g. ``jwmis.ncwu.edu.cn/hsjw/...`` non-WAP
                  enrollment/catalog endpoints such as
                  ``/hsjw/jw/common/saveElectiveCourse.action``,
                  ``/hsjw/STU_PreElectCourseAction.do``,
                  ``/hsjw/taglib/DataTable.jsp``).
  - ``xiqueer``:  喜鹊儿移动端 App / WAP 网关 (``api.xiqueer.com``,
                  ``xiqueer.ncwu.edu.cn``, ``/manager/wap/wapController.jsp``,
                  ``/hsjw/wap/*``, ``/hsjw//wap/mycourseschedule.action``, or
                  payloads carrying ``xqerSign`` / ``encrptSecretKey``).
  - ``unknown``:  Unrecognized host/path; never promoted to a verified write.
"""
from __future__ import annotations

import re
from typing import Iterable, Mapping, Optional
from urllib.parse import urlsplit

CHANNEL_JW_WEB = "jw_web"
CHANNEL_XIQUEER = "xiqueer"
CHANNEL_UNKNOWN = "unknown"

_XIQUEER_HOSTS = ("xiqueer.com", "xiqueer.ncwu.edu.cn")
_XIQUEER_PATH_RE = re.compile(
    r"(?:/+manager/+wap/+wapController\.jsp|"
    r"/+hsjw/+wap/|"
    r"/+wap/+mycourseschedule\.action|"
    r"/+wap/+kb_kbdetail_bz\.action|"
    r"/+wap/)",
    re.I,
)
_XIQUEER_FIELDS = frozenset({"xqersign", "encrptsecretkey"})
_TIMETABLE_RE = re.compile(
    r"mycourseschedule|kb_kbdetail_bz|course_schedule|timetable|kebiao",
    re.I,
)
_JW_WEB_PATH_RE = re.compile(
    r"(?:/+hsjw/+jw/+common/+(?:saveElectiveCourse|cancelElectiveCourse|"
    r"getWsxkTimeRange|getSelectLessonScoreKcsInfo|isSelectableSkbjdm)\.action|"
    r"/+hsjw/+STU_PreElectCourseAction\.do|"
    r"/+hsjw/+taglib/+DataTable\.jsp|"
    r"/+hsjw/+student/+wsxk\.|"
    r"/+hsjw/+xsxk/)",
    re.I,
)
_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def _norm_host(url_or_path: str, host: str = "") -> tuple[str, str]:
    raw = str(url_or_path or "").strip()
    parts = urlsplit(raw)
    h = (parts.hostname or host or "").strip().lower()
    p = parts.path or raw
    return h, p


def _has_xiqueer_fields(payload_keys: Iterable[str]) -> bool:
    for k in payload_keys or ():
        if str(k).strip().lower() in _XIQUEER_FIELDS:
            return True
    return False


def classify_channel(
    url_or_path: str,
    *,
    host: str = "",
    payload_keys: Iterable[str] = (),
) -> str:
    """Classify an endpoint into ``xiqueer``, ``jw_web``, or ``unknown``."""
    h, p = _norm_host(url_or_path, host)
    if _has_xiqueer_fields(payload_keys):
        return CHANNEL_XIQUEER
    if h and any(h == dom or h.endswith("." + dom) for dom in _XIQUEER_HOSTS):
        return CHANNEL_XIQUEER
    if _XIQUEER_PATH_RE.search(p):
        return CHANNEL_XIQUEER
    if h == "jwmis.ncwu.edu.cn" or _JW_WEB_PATH_RE.search(p):
        return CHANNEL_JW_WEB
    if h in _LOOPBACK_HOSTS:
        # Local loopback test servers use jw_web contract unless WAP/Xiqueer path.
        return CHANNEL_JW_WEB
    return CHANNEL_UNKNOWN


def assert_real_submit_channel(
    url_or_path: str,
    *,
    expected: str = CHANNEL_JW_WEB,
    host: str = "",
    payload_keys: Iterable[str] = (),
    declared_channel: Optional[str] = None,
) -> str:
    """Fail-closed check before any real enrollment submission.

    Distinguishes 喜鹊儿 (``xiqueer``) from 教务 Web (``jw_web``) and rejects
    cross-channel mix-ups, timetable endpoints, and unverified Xiqueer writes.
    """
    h, p = _norm_host(url_or_path, host)
    actual = classify_channel(url_or_path, host=h, payload_keys=payload_keys)

    if declared_channel:
        decl = str(declared_channel).strip().lower()
        if decl in ("xiqueer", "wap", "mobile", "app", "喜鹊儿"):
            raise ValueError(
                "通道冲突：目标声明为喜鹊儿/WAP（xiqueer），喜鹊儿移动端无已验证真实选课提交契约，禁止作为教务真实提交发送"
            )
        if decl not in ("jw_web", "web", "jw", "教务"):
            raise ValueError(f"通道未识别（declared_channel={decl!r}），真实提交必须明确归属教务 Web（jw_web）")

    if _TIMETABLE_RE.search(p):
        raise ValueError(
            "通道拦截：目标为个人课表接口（timetable/mycourseschedule），非教务选课提交接口，禁止真实提交"
        )

    if expected == CHANNEL_JW_WEB:
        if actual == CHANNEL_XIQUEER:
            raise ValueError(
                "通道冲突：目标属于喜鹊儿/WAP 网关（xiqueer），禁止混用教务 Web（jw_web）真实提交链路"
            )
        if actual != CHANNEL_JW_WEB:
            raise ValueError(
                f"通道未确认（{actual}）：真实提交前必须明确校验为教务 Web（jw_web）端点"
            )
        return actual

    if expected == CHANNEL_XIQUEER:
        raise ValueError(
            "喜鹊儿（xiqueer）移动端渠道当前无已验证的真实选课写入契约，禁止执行真实提交"
        )

    raise ValueError(f"不支持的真实提交目标通道：{expected!r}")


def assert_readback_channel_matches(
    submit_channel: str,
    readback_url_or_path: str,
    *,
    host: str = "",
) -> str:
    """Ensure official enrollment readback matches the real submission channel.

    A ``jw_web`` submission cannot be confirmed via a ``xiqueer`` / WAP
    timetable endpoint.
    """
    _, p = _norm_host(readback_url_or_path, host)
    if _TIMETABLE_RE.search(p):
        raise ValueError("回查通道错误：个人课表接口（喜鹊儿/WAP timetable）不能作为教务官方已选核验依据")
    rb = classify_channel(readback_url_or_path, host=host)
    if submit_channel == CHANNEL_JW_WEB and rb == CHANNEL_XIQUEER:
        raise ValueError("回查通道冲突：教务 Web（jw_web）真实提交不能使用喜鹊儿（xiqueer）接口作为官方已选回查")
    if rb != submit_channel:
        raise ValueError(f"回查通道不一致：submit={submit_channel} != readback={rb}")
    return rb


def channel_summary(url_or_path: str, *, host: str = "", payload_keys: Iterable[str] = ()) -> Mapping[str, str]:
    """Return a redacted, privacy-safe channel classification summary."""
    ch = classify_channel(url_or_path, host=host, payload_keys=payload_keys)
    label = {
        CHANNEL_JW_WEB: "教务 Web（jw_web）",
        CHANNEL_XIQUEER: "喜鹊儿 / WAP（xiqueer）",
        CHANNEL_UNKNOWN: "未知通道（unknown）",
    }[ch]
    return {"channel": ch, "label": label}
