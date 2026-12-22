# 课件反馈巡检运行手册

> 每周二 08:00（Asia/Shanghai）由 MCode 定时任务自动执行。任务提示词只指向本文件，本文件是唯一权威流程。

## 0. 为什么要巡检

学生/教师在课件页面底部提交的意见反馈（bug / 内容纠错 / 改进建议）默认只有人看。
巡检的任务是：把每条反馈**核实成结论**、**给出可执行的修法**、**按结论修好并验收**、**回写给学生**，
最后出一份可追溯的报告。

只用"新提交的反馈接口"是不够的：老反馈可能一直没人处理。因此默认巡检范围 = **本次运行新增的反馈** + **所有仍处于 open/in_progress 的存量反馈**。

## 1. 工具清单

| 工具 | 作用 |
| --- | --- |
| `scripts/feedback_inspection.py fetch` | 拉取反馈并生成巡检工单（新提交 + 存量未处理），按课件分组 |
| `scripts/feedback_inspection.py summary` | 课件维度聚合统计（含零反馈课件数） |
| `scripts/feedback_inspection.py reply <id> --status ... --reply "..."` | 回写反馈状态与回复（需 feedback:write 密钥） |
| `scripts/feedback_inspection.py state --advance` | 记录本次巡检时间（下次按此时间拉新提交） |
| `scripts/courseware_patch.py apply/verify` | 对已发布的课件成品做**定点补丁**（锚点校验，命中数不符即拒绝修改） |
| `scripts/deploy_courseware_patch.py --apply` | 服务器发布时把补丁幂等安装到线上课件文件（由部署脚本自动调用） |
| `scripts/courseware_touch_check.mjs` | 触控可用性验收：在真实平板视口下检查控件可见性与角色可移动性，输出 JSON 证据 |

产物目录：`tmp/feedback-inspection/`（工单、验收 JSON、截图）。报告归档：`docs/reviews/课件反馈巡检-<YYYY-MM-DD>.md`。

## 2. 数据源与凭证

- 接口：`http://10.50.159.62:3003/api/agent/feedback`（`/api/agent/feedback/summary`）
- 鉴权头：`X-Agent-Api-Key`
- 密钥读取顺序：环境变量 `EDUSIMU_AGENT_KEY` → `~/.config/edusimu/agent_key`（600 权限，**不得写进仓库、报告或聊天**）
- 专用密钥记录：生产库 `agent_api_keys` 表，name=`课件反馈巡检自动任务`，scope=`feedback:write`，可随时停用

## 3. 六步法

### 步骤 1：拉取

```bash
python3 scripts/feedback_inspection.py fetch
```

读 `tmp/feedback-inspection/worklist.md`：按课件分组、列出每条反馈的正文/分类/设备/时间/提交人。

拉取范围由两部分合并而成（**存量部分不受时间窗口限制**）：

| 部分 | 过滤条件 | 作用 |
| --- | --- | --- |
| 存量 | `status=open,in_progress`，**不带** `created_since` | 上轮遗留、创建时间早于 `last_run_at` 的未处理反馈也必须进来 |
| 新增 | `created_since=last_run_at`，状态不限 | 识别本轮新提交 |

> 2026-12-09 修过的坑：早期实现把 `created_since` 同时套在存量上，导致唯一剩下的 in_progress 反馈（#11，创建于 12-08）
> 在 12-09 的窗口之后**被整条漏掉**，默认 `fetch` 返回 0 条——若不修，下周二巡检会误判"没有待处理反馈"。
> 修好后默认 `fetch` 必须能拉回所有 open/in_progress 条目（哪怕一条新建都没有）。

`worklist.json` 里 `new_feedback_ids` 是本次新增、`backlog_feedback_ids` 是存量未处理，两者都要处理。

### 步骤 2：论证是否属实（必须给证据）

对每条反馈定位到**具体课件文件**，逐条回答"是不是真的"。可选证据类型（按可信度排序）：

1. **实测**：用 `scripts/courseware_touch_check.mjs` 之类脚本在学生设备画像下跑一遍，贴 JSON 结论与截图
2. **源码定位**：给出文件路径 + 行号 + 关键代码片段
3. **数据核对**：查生产库/接口返回的实际数据
4. **同类比对**：与已确认的历史问题比对（如已有同类补丁）

判定只有四种，写进报告：

- **属实**：证据充分，问题真实存在
- **部分属实**：核心诉求成立，但描述或原因不准确（要写清差在哪）
- **不属实**：证据表明功能正常/已是预期行为（要写清正确用法）
- **待讨论**：需要教师或产品判断（教学口径、内容取舍、是否要改版），**不自动改代码**，回写 in_progress 说明缺什么信息

同一份课件上多条重复反馈要**合并成一个问题**（如"没有摇杆/走不了路/不能移动角色/没有移动键"是同一个问题），报告里按问题分组，反馈编号全部列出。

### 步骤 3：结论与修法

每个问题写清三件事：**结论**（上面四档之一）、**修法**（改哪个文件/加什么补丁规格）、**验收方式**（怎么证明修好了）。

修法只有两条通道：

- **通道 A：仓库内源码**。课件在 `courseware/`、`frontend/public/`、`backend/app/` 等有源码的地方 → 直接改源码
- **通道 B：已发布的成品文件**。第三方构建产物（已压缩、体积大、本地无源码）→ 写**补丁规格** JSON（`courseware-patches/<slug>.patch.json`），
  用 `scripts/courseware_patch.py` 定点替换，每处替换声明期望命中次数，再登记到 `courseware-patches/manifest.json`

`courseware-patches/manifest.json` 有三类条目，服务器部署时自动应用（全部幂等）：

| 段 | 用途 | 关键字段 |
| --- | --- | --- |
| `patches` | 成品文件内的定点替换 | `spec` / `animation_id` / `expected_sha256` |
| `file_replacements` | 整文件换版（例如换成官方中文版），线上 URL 不变 | `source`（仓库内文件）/ `expected_sha256` |
| `lag_tags` | 给课件打/更新"平板可能卡顿"标签 | `animation_id` / `may_lag` / `lag_reason` |

> **发布钩子只能挂在 `scripts/deploy_live_backend.sh`**：校内 Gitee 发布链 `/usr/local/sbin/campus-gitee-deploy`
> 只调用 `deploy_live_backend.sh` 与 `deploy_live_frontend.sh --skip-build`，**不经过** `remote_deploy_bundle.sh`。
> 把钩子挂到 `remote_deploy_bundle.sh` 上会导致补丁永远不被安装（2026-12-09 已踩过一次，修复提交 `25078f0`）。
> 改钩子后必须以"线上 sha 变化"实证，不能只看提交记录。

**整文件换版**的标准做法（以 PhET 换中文版为例）：

1. 从官方元数据找到译本（PhET 的 URL 规律：`/sims/<project>/latest/<sim>_<locale>.html`）
2. `backend/venv/bin/python scripts/build_phet_offline_courseware.py --source-file <下载文件> --title <标题> --subject-id <学科id> --out courseware-patches/<slug>/<文件名>`
   （脚本内部走平台同一条流水线：清洗 → 资源本地化 → 离线校验 → 落盘）
3. 浏览器实测该文件（标题/界面语言/console 错误/外联请求），截图留档
4. 登记 `file_replacements` 条目（写 `expected_sha256`），随发布自动替换线上同名文件

**禁止**：直接改线上 `/var/www/...` 文件、直接改生产库结构、直接改 `backend/uploads/` 里的成品。

### 步骤 4：修复

- 仓库内改动：按现有代码风格改，写清为什么这么改
- 补丁规格：先 `apply --dry-run` 预演（命中数不符会被拒绝），再 `apply` 生成结果并记录 sha256
- 补丁规格必须**幂等**：再打一次要报 `already-applied`，否则每周部署都会重复改

### 步骤 5：验收（不能只靠"看代码"）

- 代码类修复：跑相关测试 / 构建 / 静态检查
- 交互类修复：用 `scripts/courseware_touch_check.mjs` 之类工具在**学生真实设备画像**下实测
  （平板视口 1143×614、触屏画像；**反馈里记录的设备分辨率也要补跑**，如 1098×614），贴 JSON 证据 + 截图
- 修复前/修复后对照：同一画像下 before 必须能复现问题，after 必须消失（`tmp/feedback-inspection/` 留档）
- **必须打线上 URL 复验**：本地/预演通过不算数，修好后的线上文件才是学生拿到的那份
- 验收不通过 = 修复不成立，回步骤 3 换修法，不要硬写"已修复"

### 步骤 6：回写与报告

**状态判定规则（重要）**

- 修复**已上线并验收通过** → `resolved`
- 修复已完成并验收通过，但**还没上线**（补丁分支未合并 / 部署未跑完） → `in_progress`，并在回复里说明"已修好，随下次发布生效"
- 未修但已定位 → `in_progress` + 说明卡在哪
- 待讨论（需要教师/产品拍板） → `in_progress` + 说明需要谁拍板
- 不属实 / 上游功能边界 → `closed` + 说明正确用法

补丁是否真的上线，用下面这条命令核对（比对线上文件 sha256 与期望值）：

```bash
python3 scripts/feedback_inspection.py patch-status
```

输出里 `live: true` 才算上线，此时才把对应反馈从 `in_progress` 转成 `resolved`。

**终态回写（修复上线后的第二轮回写）**

1. 确认上线：`patch-status` 全部 `live: true`，并**直接打线上 URL** 再验一次
   （触控类用 `node scripts/courseware_touch_check.mjs --url <线上URL> --touch --fine-pointer --out ... --screenshot ...`；
   换版类确认页面语言、console 错误、外联主机与平台既有同类课件一致）
2. 把回写清单复制一份为终态清单（`docs/reviews/课件反馈巡检-<日期>-终态清单.json`），
   把已上线且验收通过的条目改成 `resolved` 并把回复改成"已修复并上线"口径
3. 幂等批量回写：

```bash
python3 scripts/feedback_inspection.py apply-pending --file "docs/reviews/课件反馈巡检-<日期>-终态清单.json"
```

`apply-pending` 的语义：**状态与回复都一致才跳过**，内容变了就更新，所以同一份清单可以先写 `in_progress`、
上线后再写终态，不必手工改数据库。

只有**验收通过**的反馈才回写 `resolved`，并用学生看得懂的话说明修了什么：

```bash
python3 scripts/feedback_inspection.py reply 12 --status resolved --reply "已在平板上补上左下角摇杆，触屏可直接操作角色。"
```

- 未修但已定位：`in_progress` + 说明卡在哪
- 待讨论：`in_progress` + 说明需要谁拍板
- 不属实：`closed` + 说明正确用法

最后输出报告（结构见第 4 节），并执行 `python3 scripts/feedback_inspection.py state --advance`。

## 4. 报告结构

1. **一句话结论**：本次巡检 N 条反馈，涉及 M 份课件，认定属实 X 条，已修复并验收 Y 条
2. **分组清单**：每个课件一组，列出反馈编号、提交人、设备、时间
3. **逐条论证与处置**：结论（属实/部分属实/不属实/待讨论）+ 证据（路径行号/实测 JSON/截图）+ 修法 + 验收结论
4. **改动清单**：改了哪些文件 / 加了哪些补丁规格，commit 与分支名
5. **回写状态**：哪些回了 resolved/in_progress/closed
6. **未解决项与建议**：待讨论的、需要教师定口径的、以及可以批量处理的同类问题
7. **归档**：报告存到 `docs/reviews/课件反馈巡检-<YYYY-MM-DD>.md`

## 5. 安全边界

- 只能通过 agent 接口回写反馈；**不得**直接写生产库表（除本次已授权创建的专用密钥记录）
- **不得**直接改线上 `/var/www` 下的课件文件；线上补丁只经由部署脚本 `scripts/deploy_courseware_patch.py` 幂等安装
- 修复落在**专用分支**并推远端。**默认不推 main、不自行合并**；只有用户明确授权后才合并 main 并推 GitHub+Gitee，
  由服务器 `edusimu-github-deploy.timer`（每 30 分钟）自动发布
- 分支命名：`codex/feedback-inspection-<YYYYMMDD>`，每次运行从最新 main 拉分支
- **仓库工作区常常带着未提交的在制品**：切分支后这些改动会跟着走。提交时**必须逐个文件 `git add <路径>`**，
  禁止 `git add -A` / `git add .` / `git commit -a`，避免把别人的在制品卷进巡检提交
- 修改 `scripts/remote_deploy_bundle.sh` 这类多人同时改动的文件时，只把自己的那几行单独暂存（可用
  `git hash-object -w` + `git update-index --cacheinfo` 只把指定片段写进暂存区），不要整文件覆盖别人的版本
- 密钥、令牌、内网口令一律不进仓库、不进报告、不进聊天
- 同一问题已在往期巡检中修过并上线 → 直接回写 resolved，不要重复改

## 6. 巡检节奏与状态

- 触发：每周二 08:00（Asia/Shanghai），**Orca 自动化** `88ae8956-51c1-4d5c-85a3-3f0f0397a6e7`「课件反馈巡检（每周二 08:00）」
  （provider `minimax-code`、rrule `0 8 * * 2`、`workspaceMode=new_per_run` → 每次分配独立 worktree），每次运行一个独立对话
- **同一条巡检任务只保留一个调度源**：MCode 本机 cron（`local_runtime_v2_cron_definitions`）已于 2026-12-15 停用
  （调度作业 `b75085b1-523b-4748-aab2-9a56bd82fe2f` 状态 `cancelled`）。
  若再在 MCode 侧建同名 cron，两个触发源会在同一时刻并发，且共用按日期命名的同一分支与同一状态文件 → 必然撞车
  （停用 = 定义行保留 + 调度作业 `cancelled`，runtime 的 `restoreJob()` 对非 `active` 作业直接跳过，重启不会复活）
- 状态文件：`~/.local/state/edusimu/feedback-inspection.json`（记录 `last_run_at` 与历史运行时间）
- 报告归档：`docs/reviews/`
- 已知首轮基线（2026-12-08）：11 条反馈 / 5 份课件；已于 2026-12-09 08:21 随发布上线并完成线上验收，
  终态 **resolved 9 / closed 1 / in_progress 1**（#11 折射定律无法复现，待学生补图），
  报告见 `docs/reviews/课件反馈巡检-2026-12-08.md`、终态清单 `docs/reviews/课件反馈巡检-2026-12-09-终态清单.json`
- **同类反馈会一次性涌出**：一份课件在平板上完全不可用 → 一次提交可能带来 5~7 条同源反馈，
  必须先合并成一个问题再论证，否则重复劳动
- **网络不可达时**（校内服务器 10.50.159.62 掉线）：拉取会直接报错，此时**如实报告"无法拉取，本次巡检未执行"**，不得凭记忆或旧工单编造结论；恢复后重跑即可

## 7. 踩坑清单（2026-12-09 首轮实战总结）

按"症状 → 对应修法"对照排查，不要泛化猜测根因。

| 症状 | 根因 | 对应修法 |
| --- | --- | --- |
| 补丁提交了、发布也跑了，线上文件却没变 | 钩子挂在 `remote_deploy_bundle.sh`，而 Gitee 发布链 `campus-gitee-deploy` 只调 `deploy_live_backend.sh` / `deploy_live_frontend.sh --skip-build` | 钩子挂 `scripts/deploy_live_backend.sh`；改完以**线上 sha 变化**实证，不看提交记录 |
| 误判"发布还没跑"，一直等 | 服务器时钟比本机慢约 3 分钟 | 一律以服务器时间为准；定时器每 30 分钟一次（约 :21 / :51） |
| 在服务器上 `curl: 未找到命令` | 服务器没装 curl | 在本机跑 curl，或用 `python3 urllib` |
| 查错目录，HEAD 一直停在旧提交 | 发布用的是独立树 `edusimu-gitee-release`，`trae_projects/edusimu` 是旧树且有脏改动 | 只认 `edusimu-gitee-release` |
| 默认 `fetch` 返回 0 条，唯一挂着的反馈不见了 | `created_since` 被同时套在存量上，早于 `last_run_at` 创建的未处理反馈被漏掉 | 存量（open/in_progress）不传 `created_since`；新增路单独识别新提交 |
| 二次发布把部署搞挂（`refused` → 回滚） | 补丁规格锚点命中数与线上现状对不上 | 提交前拉线上文件用 `analyze()` 预演：应全为 `already_applied`、`has_mismatch=false` |
| 触控验收"点了没反应" | 合成 `PointerEvent` 不触发 `setPointerCapture` | 用 CDP `Input.dispatchTouchEvent` 真实派发触摸 |
| 本地验收通过，线上仍然有问题 | 验收跑的是本地副本，不是学生拿到的那份 | 必须打线上 URL 复验，并补跑**反馈里记录的设备分辨率**（首轮为 1098×614） |
| 推送被拒 / 合并后线上回退 | Gitee main 上有本地缺失的已发布提交（静电场课件 v1.3.1、校园发布流程） | 先 `fetch` 确认基底再合并；勿 `reset` 到旧 `origin/main`，勿 force push |
| 回写时机不对 | 用户可能指定回写时点（如"等次日 8 点以后"） | 等到指定时点再执行，不提前 |
| 给学生写了没有跟踪项支撑的"已排进后续计划" | 承诺没有承接 | 只承诺已做到的；需要跟进的写进报告未解决项（负责人 + 触发条件 + 处置顺序） |
| 以为卡顿标签学生看不到 | 以为只在后台可见 | 学生端可见：播放器 `AnimationPlayer.vue:10`、首页 `Home.vue:301,332`、`CollectionDetail`；后端 `serialize_animation`（`animations.py:1715-1716`）下发 `may_lag`/`lag_reason` |
| `fetch` 报"访问 … 超时或网络中断"，但 curl 同一地址 200 | 宿主机设了 `http_proxy`，而 `NO_PROXY` 只写 CIDR（如 `10.50.0.0/16`）；urllib 的 proxy_bypass **不认 CIDR**，内网请求被丢给本地代理后超时（curl 认 CIDR，所以 curl 正常） | 巡检脚本对内网地址显式绕过代理（`scripts/feedback_inspection.py` 的 `_direct_opener()`），不要靠临时改 `no_proxy` 兜 |
| WebGL/three.js 课件 headless 实测只有 5 FPS，判成"卡到不能用" | headless Chromium 的 WebGL 走 **SwiftShader 软件渲染**，与真实 GPU 差一个数量级 | 必须双测：有头模式（`--use-angle=metal --enable-gpu`）对照。实测同一课件软件渲染 5.4 FPS / 真实 GPU 50.1 FPS——只测 headless 会把流畅课件误判为卡死；结论要写明"真实 GPU vs 软件渲染"两组数 |
| 同一天跑出两份巡检结果、推送被非快进拒绝 | 任务同时挂在 **MCode 本机 cron** 和 **Orca 自动化** 两个调度源上，调度时刻完全相同必然并发，且共用按日期命名的同一分支与同一状态文件 | 确认唯一调度源（本项目现为 Orca 自动化 `88ae8956…`，MCode 侧 cron 已停用）；并发产出用 **merge（非 force push）** 合并，两边成果都不丢 |
| 补丁"备份"里存的是补丁后的文件，回滚还原不回原版 | `scripts/deploy_courseware_patch.py` 原来在 `apply_spec()` 就地改写目标**之后**才 `copy2` 备份 | 分析确认需要修改后才备份原件。每批使用独立目录并保存恢复记录。复跑已生效的项目无需复制文件，旧备份继续保留。恢复前比较 `backup.json` 中的 `before_sha256` 与原件备份哈希。 |
| 补丁规格的 `find` 是 `replace` 的前缀 → 二次执行会**重复追加**内容（不 refused，但每次发布都改写线上文件、sha 漂移） | `analyze()` 先判 `find` 命中数：打完补丁后 `find` 仍命中 → 判 `applied` 而不是 `already_applied` → 每次发布都再追加一遍 | **锚点必须跨过插入点**：让 `find` 同时包含插入位置前后的内容，使补丁后 `find` 命中数归 0、`replace` 命中数归 1。自检：对补丁后文件跑 `analyze()`，每处必须是 `already_applied` 且 `needs_patch=false`，再跑一次 `apply` 确认 `status=already-applied` 且文件 sha256 不变 |
| 图动实验室系列课件（电子双缝干涉等）仓库内**没有源码**，`courseware/` 只有传送带模型模拟器 / elec-lab-2027 / mech-lab-2027 | 这些是第三方构建产物，单文件 1.8 MB 左右（`app-version` + `__TPL_QUERY__` + 内联 three.js） | 走**通道 B 定点补丁**；改前先用 `window.__lab` / `sims` / `assembly` 这类全局 API 摸清课件结构，再用 `elementFromPoint` 判断控件是否被遮挡或出屏（`getBoundingClientRect` 只说明位置，不说明能不能点到）
