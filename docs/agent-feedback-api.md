# AI Agent 课件意见反馈读取接口文档

本接口供外部 AI Agent 自动巡检、汇总并协助跟进学生在动画课件下方提交的问题反馈与改进建议。

## 1. 基础访问地址

- 校内统一入口（80 端口反代）：`http://10.50.159.62/edusimu/api/agent`
- 直连入口（3003 端口）：`http://10.50.159.62:3003/api/agent`（或 `http://10.50.159.62:3003/edusimu/api/agent`）

## 2. 鉴权方式

支持以下任意一种请求头传递凭证（请勿放在 URL 查询参数中）：

- `X-Agent-Api-Key: <your_key>`
- `Authorization: Bearer <your_key>`

密钥来源：

1. **后台生成（推荐）**：使用管理员账号登录管理后台，进入 **意见反馈 -> AI Agent 接口与密钥**，创建只读（`feedback:read`）或读写（`feedback:write`）密钥。明文密钥仅在创建时显示一次，服务端仅保存 SHA-256 哈希，并会记录最近使用时间。
2. **环境变量兜底**：可在后端 `.env` 中配置 `AGENT_API_KEY=<secret>`（固定为 `feedback:read` 只读权限）。
3. **管理员 JWT**：管理员登录后的 Bearer Token 也可直接调用本组接口（具备 `feedback:write` 权限）。

## 3. 接口列表

### 3.1 读取反馈明细列表

```http
GET /api/agent/feedback
```

**常用查询参数：**

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `animation_id` | int | 按课件 ID 过滤 |
| `subject_id` | int | 按学科 ID 过滤 |
| `subject_name` | string | 按学科标识或名称过滤（如 `physics` 或 `物理`） |
| `creator_id` | int | 按课件上传教师用户 ID 过滤 |
| `status` | string | 按状态过滤，支持逗号分隔多选，如 `open,in_progress`。可选值：`open` / `in_progress` / `resolved` / `closed` |
| `category` | string | 按反馈类型过滤：`bug`（使用问题）/ `content`（内容纠错）/ `suggestion`（改进建议）/ `other`（其他） |
| `since` | datetime | ISO 8601 时间（如 `2026-12-01T00:00:00Z`），返回 `created_at` 或 `updated_at` 不早于该时间的记录 |
| `created_since` | datetime | 只返回提交时间不早于该时间的反馈，适合巡检新提交。建议传带时区的 ISO 8601 时间 |
| `q` | string | 关键词搜索（匹配反馈正文、回复、课件标题、提交人姓名/用户名/班级） |
| `sort` | string | 排序方式：`latest`（默认，最新优先）或 `oldest`（最旧优先） |
| `page` | int | 页码，默认 `1` |
| `page_size` | int | 每页数量，默认 `50`，最大 `200` |

**响应结构要点：**

- `total`、`page`、`page_size`、`has_more`
- `can_manage`：当前密钥是否具备 `feedback:write` 回写权限
- `summary`：`{ total, open, in_progress, resolved, closed }`
- `items[]`：每条反馈包含：
  - `id`、`animation_id`、`category`、`category_label`、`status`、`status_label`
  - `content`、`device_info`
  - `reply`、`replied_by`、`replied_by_name`、`replied_at`、`created_at`、`updated_at`
  - `animation`：`{ id, title, subject_id, subject_name, subject_slug, textbook_path, author, created_by, file_path, file_url, source_type, is_published }`
  - `submitter`：`{ id, role, display_name, username, grade_level, class_name }`

### 3.2 按课件聚合统计反馈

```http
GET /api/agent/feedback/summary
```

**常用查询参数：**

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `animation_id` | int | 检查指定课件是否收到过反馈 |
| `subject_id` | int | 按学科 ID 过滤 |
| `subject_name` | string | 按学科标识或中文名过滤 |
| `creator_id` | int | 按课件上传者过滤 |
| `only_open` | bool | 为 `true` 时仅返回仍有 `open` 待处理反馈的课件 |
| `limit` | int | 返回课件数量上限，默认 `50`，最大 `200` |

结果按 `open_count DESC, latest_feedback_at DESC` 排序，便于 Agent 快速定位最需要修复的课件及对应的 `file_path` / `file_url`。

- `courseware_count` 和 `courseware_without_feedback` 分别是筛选范围内的课件总数和零反馈课件数，包含未发布课件。这两个字段仅受课件、学科和上传者筛选影响。
- `total_animations`、`summary` 和 `latest_feedback_at` 覆盖全部符合条件的有反馈课件，受 `only_open` 影响。`limit` 只限制 `items` 的条数。
- 查询单份课件时，`courseware_count=0` 表示未找到符合条件的课件。`courseware_count=1` 且 `courseware_without_feedback=1` 表示课件存在且没有反馈。

### 3.3 读取单条反馈详情

```http
GET /api/agent/feedback/{feedback_id}
```

返回单条完整的 `AnimationFeedbackItem`（包含关联的 `animation` 与 `submitter` 信息）。

### 3.4 回写反馈处理状态与回复（需 `feedback:write`）

```http
PATCH /api/agent/feedback/{feedback_id}
Content-Type: application/json
```

请求体示例：

```json
{
  "status": "resolved",
  "reply": "已定位并修复课件中的参数越界问题。"
}
```

- 只读密钥（`feedback:read`）调用此接口将返回 `403 Forbidden`。
- 使用数据库密钥回写且无管理员用户绑定时，`replied_by_name` 自动标记为 `AI Agent`。

## 4. curl 调用示例

```bash
# 1. 拉取所有待处理和使用中的问题反馈
curl -sS -H "X-Agent-Api-Key: edusimu_agent_xxx" \
  "http://10.50.159.62/edusimu/api/agent/feedback?status=open,in_progress&page=1&page_size=50"

# 2. 获取有待处理反馈的课件聚合清单（含课件文件路径与章节）
curl -sS -H "X-Agent-Api-Key: edusimu_agent_xxx" \
  "http://10.50.159.62/edusimu/api/agent/feedback/summary?only_open=true"

# 3. 查看某时间起新提交的反馈，默认按提交时间倒序
curl -sS -H "Authorization: Bearer edusimu_agent_xxx" \
  "http://10.50.159.62/edusimu/api/agent/feedback?created_since=2026-12-01T00:00:00Z"

# 4. AI Agent 解决后回写状态（需要 feedback:write 权限）
curl -sS -X PATCH \
  -H "X-Agent-Api-Key: edusimu_agent_xxx" \
  -H "Content-Type: application/json" \
  -d '{"status":"resolved","reply":"已修复物理实验模拟中的边界条件判断"}' \
  "http://10.50.159.62/edusimu/api/agent/feedback/12"
```
