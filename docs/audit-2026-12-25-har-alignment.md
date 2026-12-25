# 正选（`xktype=2`）离线 HAR 协议审查与对齐记录 · 2026-12-25

> **合规声明**：本文档仅记录脱敏后的协议结构、端点行为与延迟特征，不包含任何真实学号、`JSESSIONID`、轮次 ID 或个人课程记录。所有新增单测均使用完全虚构的合成样本离线运行，不向任何真实教务系统发包。

## 1. 实测协议闭环摘要（脱敏）

离线分析一次完整正选会话（退选 → 查班 → 正选提交 → 官方回查 → 再次退选），经 `qiangke/qk/kingo_des.py` 解密全部 `params` 并验证 `token = md5(md5(plain) + md5(timestamp))` 100% 匹配：

1. **前置校验**：点击选课弹窗前先发 `POST /hsjw/jw/common/isSelectableSkbjdm.action`（`xn, xq_m, xh, kcdm`）。
2. **弹窗与教学班列表**：
   - `GET /hsjw/student/report/wsxk.zx_promt.jsp?params=...&token=...&timestamp=...` 返回含 38 个字段的 `ActionForm` 与班级表 `tableId=6142`。
   - 班级表请求实际为 **`POST`** `/hsjw/taglib/DataTable.jsp?tableId=6142&fre=1&...`，请求体携带保留 `electiveCourseForm.*` 前缀的表单字段；响应 HTML 直接提供服务端计算的 **`kxrs`**（可选人数）与完整 `skbjdm`。
3. **提交正选**：`POST /hsjw/jw/common/saveElectiveCourse.action`（DES 加密信封 `params/token/timestamp`），明文携带精确 `skbjdm`；实测响应耗时约 **3.7s**（显著高于退选的 ~150-200ms 与查表的 ~80-180ms），再次验证了仓库「发送前持久化 `pending`、慢响应绝不重发 POST」的设计边界。
4. **官方逐课程回查**：`POST /hsjw/taglib/DataTable.jsp?tableId=2568&fre=1` 在提交返回后立即在对应课程行呈现精确 `(kcdm, skbjdm, xk_status=选中)`，可直接作为 `contracts/enrollment_evidence.py` 的官方逐课程证据来源（而不依赖 `getSelectLessonScoreKcsInfo.action` 的总门数变化）。
5. **正选页内退选**：`POST /hsjw/jw/common/cancelElectiveCourse.action` 在正选页内直接退选时 `xktype=2`（而非退选页的 `xktype=5`）。
6. **密钥与加密观测**：`getTempDeskey` 在短时间窗口内可返回相同密钥（非严格单次消耗）；`SetKingoEncypt.jsp` 已存在带盐函数 `getEncParams_salt`（当前正选仍走无盐 `getEncParams`）。

## 2. 本轮代码对齐清单

| 模块 | 修改内容 | 离线验证 |
| :--- | :--- | :--- |
| `kingosoft-node/paoke.mjs` | ① `fetchSkbList` 改为 `POST` 并携带 `ActionForm` 序列化体；② 新增 `checkSelectable`（`isSelectableSkbjdm.action`）；③ `capacity()` 优先读服务端 `kxrs`/`qdrs`；④ `fetchCourseList` 对齐 `tableId=2568` 正选表单字段并新增 `extractOfficialSelected`；⑤ `cmdDrop` 支持 `--xktype=`（默认 `2`）；⑥ 导出纯函数并守卫 CLI 入口以便离线单测 | `contracts/tests/test_paoke_protocol_alignment.mjs` |
| `kingo-live/har_to_schema.py` | ① `html_columns` 兼容青果 `<td id='head_*'>` 表头与 `<tr id='trN'>` 行；② `COLUMN_HINTS` 补充 `skbjdm`/`rkjs`/`kxrs`/`qdrs`；③ 修正 `keys_blob` 计算顺序（置于表头提取之后）；④ 对 `saveElectiveCourse` 与 DES 信封加权，对 `get*`/`is*`/`cancel*` 降权，识别 `xk_status=选中` 为官方已选回查 | `har_to_schema.py --self-test` + `contracts/tests/test_kingo_xktype2_alignment.py` |
| `ncwu/hs_sniper.py` | `parse_rows()` 兼容无 `kc` 列的 `tableId=6142` 教学班表，并支持从 `kxrs` 读取剩余名额 | `contracts/tests/test_kingo_xktype2_alignment.py` + `ncwu/tests` |
| `qiangke/qk/kingo_xk.py` | 新增 `remaining_seats()`（优先 `kxrs`/`qdrs`）与 `official_selected_pairs()`（直连 `contracts/enrollment_evidence.py`） | `contracts/tests/test_kingo_xktype2_alignment.py` + `qiangke/tests/test_xk.py` |
| `.github/workflows/node-contract-offline.yml` | 纳入 `test_paoke_protocol_alignment.mjs` 到离线 CI | `node --test` |
