<div align="center">

# KingoLive

**面向青果（KINGOSOFT / NCWU）教务选课流程的多实现协议研究、离线延迟仿真与只读核验集成仓库**

[![CI](https://github.com/07xh/kingo-live/actions/workflows/ci.yml/badge.svg)](https://github.com/07xh/kingo-live/actions/workflows/ci.yml)
[![Node Contract Offline](https://github.com/07xh/kingo-live/actions/workflows/node-contract-offline.yml/badge.svg)](https://github.com/07xh/kingo-live/actions/workflows/node-contract-offline.yml)
![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=nodedotjs&logoColor=white)


[项目简介](#项目简介) · [核心模块](#核心模块) · [架构与目录](#技术架构与目录结构) · [快速开始](#快速开始) · [实测与安全边界](#注意事项与合规声明) · [相关文档](#相关文档)

</div>

---

## 当前执行与核验边界

| 客户端 | 行为 |
| --- | --- |
| Node 正选 | 指定完整班号时只接受该班，关闭调剂。提交后回查一次，核对账号上下文、学期、轮次及教学班。保留共享防重记录。 |
| Node 退选 | 需独立授权并确认完整班号，操作前核对已选记录，操作后要求同一班明确退选。行消失仍待核验。同账号、学期、课程和班号的本地标记阻止再次退选。 |
| NCWU 预选 | 只支持课程级计划，教学班由服务端分配。指定班的计划会被整体拒绝。门数变化不能证明选中，发送后需核对官方明细。 |
| Qiangke | 课程列表解析已选组合及余量，列表本身不能独立证明账号与学期。 |
| 通用 Python 客户端 | 默认 JSON。HTML 回查必须满足下方同响应身份校验。 |
| Windows | 计划、核验与恢复能力取决于绑定的执行器。 |

Node、NCWU 与 Qiangke 使用非空的 kxrs 或 qdrs。两者冲突、格式非法或缺失时余量未知，不用容量差代替。已选状态仅接受去掉首尾空白后的“选中”和“已选”。

通用客户端的 enrollment.format 可设为 html。response_account_path 和 response_semester_path 分别填写官方响应中唯一隐藏输入框的 name，值必须匹配 account_scope 和 semester。仅接受完整的单页 DataTable、明确状态及总行数，并继续要求 official_verified。缺字段、空表、错误账号或分页不全都会停止确认。

Node 写操作退出码为 0（已确认）、1（异常）、2（被保护或没有可选目标）、3（结果待核验）。只读命令成功也返回 0。待核验时请检查官方明细，勿删除提交意图或重发。

HAR 仅接受一个教务会话。会话以本地明文 JSON 保存，原子替换时请求 0600 权限。Windows 上请使用个人账户目录并检查访问权限。使用 node kingosoft-node/paoke.mjs clear-session 可清除本地会话，不会清除提交记录或使服务端会话失效。

## 项目简介

`kingo-live` 是一个多客户端技术研究与集成仓库，围绕青果（KINGOSOFT）高校教务选课流程构建，包含共享部分契约的协议客户端原型、离线四阶段延迟仿真器、统一只读课程数据契约（v1）、只读探测与指纹对齐模块，以及整合后的离线 / 只读 Windows 桌面工具。

> **许可与可见性声明**：**本仓库未选择任何开源许可证（No license selected）。** 公开可见不构成复用、修改或再分发授权。仓库内不提交任何真实凭据、Cookie、HAR 抓包或线上生产配置。

---

## 核心模块

| 目录 | 语言 / 运行时 | 职责与边界 |
| :--- | :--- | :--- |
| [`kingo-live/`](kingo-live/README.md) | Python 3.10+ | 通用 `http.client` 传输、请求预算、时钟同步、会话预热、失败分类、HAR 脱敏转 Schema 及本地回环端到端测试 |
| [`qiangke/`](qiangke/README.md) | Python 3.8+ | Python 实现：青果本地登录（DES + 双 MD5）、8 个选课时间窗探测、DataTable 选课链路与规范化只读导出 |
| [`ncwu/`](ncwu/README.md) | Python 3.10+ | 华水教务端点笔记、离线开课计划查询（`hs_kcbcx.py`）、时间窗探测（`hs_xk.py`）与选课编排原型（`hs_sniper.py`） |
| [`kingosoft-node/`](kingosoft-node/README.md) | Node.js 18+ | Node 实现：`strEnc` DES + `md5(md5(params)+md5(ts))` 加密链、七轮次时间窗探测与六步选退课链路 |
| [`authserver-node/`](authserver-node/README.md) | Node.js 18+ | 面向 Wisedu / CAS 统一认证主机的只读探测工具（`probe / cas / ratelimit / enum / login`，无暴力破解） |
| [`contracts/`](docs/architecture/course-offering-contract-v1.md) | Python + Node | 跨客户端统一只读课程数据契约 v1（`offering.py`）、回执/身份/意图日志契约（不联网、不臆测缺失余量） |
| [`ops/`](ops/) | Python 3.10+ | 增量只读探测模块：`recon.py`（5 项 GET 探测）、`seat_events.py`、`p5_probe.py`、`fingerprint.py`、`fingerprint_bridge.py` |
| [`bench/`](bench/) | Python 3.10+ | 离线四阶段延迟仿真器（`academic_latency_sim.py`），用于验证分配规则、锁模式与 P5 敏感度矩阵 |
| [`clients/windows/source/`](clients/windows/source/README.md) | Python (Tk) | 整合自 `07xh/kingo-assistant`（`2ab31adb`）的 Windows 桌面只读客户端：志愿管理、只读监控、离线 HAR 交叉核验、CSV/JSON 快照查看与双快照身份核对（**自动提交已刻意禁用**） |
| [`tools/`](tools/README.md) | Node + Python | `har-dump.mjs`（HAR 脱敏拆包比对）与 `push_ops.py`（增量同步工具） |

---

## 技术架构与目录结构

```mermaid
flowchart TD
    subgraph Clients["多套独立协议研究实现（互不依赖）"]
        KL["kingo-live/ (通用 Python)"]
        QK["qiangke/ (青果 Python)"]
        NC["ncwu/ (华水端点 Python)"]
        KN["kingosoft-node/ (Node 18+)"]
        AS["authserver-node/ (CAS 只读探测)"]
    end
    subgraph Shared["共享契约、离线工具与仿真"]
        CT["contracts/ (只读课程契约 v1 & 意图日志)"]
        OPS["ops/ (只读探测 & 指纹对齐)"]
        BM["bench/ (四阶段延迟仿真)"]
        TL["tools/ (HAR 脱敏拆包)"]
    end
    Win["clients/windows/source/ (Windows Tk 只读桌面端，禁用自动提交)"]

    QK --> CT
    NC --> CT
    KN --> CT
    CT --> Win
    KL -.离线 HAR 证据桥接.-> Win
```

```text
kingo-live/
├── kingo-live/             # 通用 HTTP 客户端、优化模块、HAR 转 Schema 与回环测试
├── qiangke/                # 独立 Python 青果实现与本地 mock E2E
├── ncwu/                   # 华水开课计划查询、时间窗与选课原型
├── kingosoft-node/         # 独立 Node 18+ 青果实现（DES + token 链）
├── authserver-node/        # Wisedu/CAS 统一身份认证只读探测与文档
├── contracts/              # 统一只读课程模型 v1 与跨客户端契约测试
├── ops/                    # 只读探测、余量事件、分配规则推断与指纹对齐
├── bench/                  # 离线延迟仿真器与实测记录 JSON
├── clients/windows/source/ # 整合的 Windows Tk 只读桌面端与单元测试
├── tools/                  # HAR 拆包与辅助脚本
└── docs/                   # 审查报告、架构设计、验收记录与历史归档
```

---

## 快速开始

核心离线测试使用 **Python 3.10+** 与 **Node.js 18+**。Windows GUI 需另装 [requirements.txt](clients/windows/source/requirements.txt) 所列依赖，Node 共享提交记录需要 Python。以下均为**纯本地离线 / 回环验证命令**（不向真实教务系统发包）：

```bash
# 1. Python 语法编译检查
python -m py_compile contracts/*.py kingo-live/*.py bench/*.py ncwu/*.py ops/*.py

# 2. 共享只读课程契约与解析回归
python -m unittest discover -s contracts/tests -q
python -m unittest discover -s ncwu/tests -q

# 3. kingo-live 本地回环 HTTP/1.1 端到端测试
cd kingo-live
python selftest.py
python test_optimizations.py
python cli_smoke.py
python har_to_schema.py --self-test

# 4. 离线延迟仿真自测
cd ../bench
python academic_latency_sim.py --self-test
python academic_latency_sim.py --all

# 5. Node 语法检查与离线契约测试（返回仓库根目录执行）
cd ..
node --check kingosoft-node/paoke.mjs
node --check kingosoft-node/kingo.mjs
node --check kingosoft-node/jkingo.des.js
node --check authserver-node/auth.mjs
node --check tools/har-dump.mjs
node --test contracts/tests/test_node_receipt_contract.mjs contracts/tests/test_cross_client_identity.mjs contracts/tests/test_node_shared_intent.mjs
```

### 启动 Windows 只读桌面端（离线 / 只读）

```bash
cd clients/windows/source
python windows_gui.py
```

内置离线工具包括：
- **Tools → Kingo Live HAR 证据交叉核验（离线）**：仅展示数值计数，不暴露 Cookie、URL 或学号。
- **离线工具 → 查看开课计划 CSV / 规范化课程 JSON（非实时）**：仅读取用户本地选定文件，缺失的 `可选人数` 保持为「未知」，不联网。
- **离线工具 → 核对两份课程 JSON 的身份（非已选核验）**：比对 `ncwu` 与 `qiangke` 快照身份，历史快照一致不代表选课成功。

---

## 注意事项与合规声明

- **核心执行不变量**（详见 [2026-11-13 审查报告](docs/audit-2026-11-13.md)）：
  - **默认只读**：任何非 GET 写操作均需显式授权开关（如 `--confirm` / `allow_write=True`）。
  - **提交回执 ≠ 选课成功**：`HTTP 200` 或提交回执绝不直接判为选中；缺失逐课程官方已选名单回查时，状态保持 `pending`（待核验）并停止重发。
  - **单意图单物理提交**：发送前持久落盘意图日志，重启保留 `pending`，同目标并发/重试策略不复制 POST。
- **实测范围与边界**：
  - 仓库绝大多数测试均运行在**本地回环 HTTP 目标与离线仿真环境**；`catalog` / `submit` / `enrollment` 契约在无真实 HAR 证据前保持占位符状态。
  - 例外记录：`kingosoft-node/` 仅对目标站点执行过**只读**探测（2026-11-14 实测七个轮次全部关闭，服务端返回「当前时间不是有效的选课时间区段」）；**仓库内不存在任何真实选课成功记录**。
  - Windows 桌面端**未引入**线上写提交模块，自动提交开关保持禁用。
- **凭据与传输安全**：
  - 会话 Cookie 仅通过环境变量 `KINGO_COOKIE` 注入，绝不写入仓库；正式站点必须启用 HTTPS 证书校验（`verify_tls: true`）。
  - 请勿提交真实学号、密码、Cookie、HAR 抓包或线上配置。
- **许可声明**：本仓库未授予开源许可（No license selected），公开可见不代表允许复用或再分发。

---

## 相关文档

- [docs/audit-2026-12-25-har-alignment.md](docs/audit-2026-12-25-har-alignment.md) — 正选（`xktype=2`）脱敏 HAR 协议审查与多模块对齐记录
- [docs/audit-2026-11-13.md](docs/audit-2026-11-13.md) — 审查报告与执行语义说明
- [docs/integration-windows-readonly.md](docs/integration-windows-readonly.md) — Windows 只读客户端整合范围与验证
- [docs/legacy-windows-sync-2026-11-13.md](docs/legacy-windows-sync-2026-11-13.md) — 历史 Windows HAR 草案同步说明
- [docs/architecture/course-offering-contract-v1.md](docs/architecture/course-offering-contract-v1.md) — 统一只读课程数据契约 v1
- [docs/legacy-kingo-assistant/README.md](docs/legacy-kingo-assistant/README.md) — 历史 Windows 客户端设计与验收归档（过往证据，非当前验收）
- 各子模块说明：[kingo-live/README.md](kingo-live/README.md) · [qiangke/README.md](qiangke/README.md) · [ncwu/README.md](ncwu/README.md) · [kingosoft-node/README.md](kingosoft-node/README.md) · [authserver-node/README.md](authserver-node/README.md) · [tools/README.md](tools/README.md)
