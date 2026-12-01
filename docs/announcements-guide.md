# 更新公告使用与后端直连发布指南

平台在顶部导航栏提供 **「更新公告」** 入口，用于向全校师生通知系统功能迭代、新上线课件与系统维护信息。

## 1. 管理员后台发布

使用管理员账号登录后，进入 **管理后台 -> 更新公告**（`/admin/announcements`），支持：

- 发布、保存草稿、编辑、置顶/取消置顶、下架和删除公告
- 分类标记：`功能更新`（`feature`）、`课件上新`（`courseware`）、`综合更新`（`mixed`）、`系统维护`（`maintenance`）
- 关联已发布课件：学生点开导航栏公告小窗后，可直接点击关联课件卡片跳转播放页
- **新课件自动记录**：每当管理员直接上传发布新课件，或教师上传的新课件经管理员审核发布时，系统会自动生成一条 `课件上新`（`courseware`）更新记录（注明上传者、上传时间与课件名称）

## 2. 在服务器后端直接添加（CLI）

在生产服务器（如 `10.50.159.62`）上，可直接调用仓库中的 `scripts/manage_announcements.py` 写入数据库，无需打开浏览器后台：

```bash
# 发布一条新功能公告
EDUSIMU_BACKEND_DIR=/var/www/edusimu/backend \
  /var/www/edusimu/backend/venv/bin/python \
  /home/yub/文档/trae_projects/edusimu/scripts/manage_announcements.py add \
  --category feature \
  --version v2.5.0 \
  --title "新增导航栏更新公告与课件意见反馈" \
  --summary "支持在导航栏查看版本更新与最新上新课件。" \
  --content $'1. 顶部导航栏新增「更新公告」入口与未读提醒。\n2. 管理员可通过后台或服务器脚本直接发布公告。' \
  --pinned

# 发布一条新课件上新公告（关联课件 ID）
EDUSIMU_BACKEND_DIR=/var/www/edusimu/backend \
  /var/www/edusimu/backend/venv/bin/python \
  /home/yub/文档/trae_projects/edusimu/scripts/manage_announcements.py add \
  --category courseware \
  --title "新上线 10 个力学实验交互课件" \
  --content "覆盖基础仪器读数、匀变速直线运动、机械能与动量守恒等实验，欢迎进入体验。" \
  --animation-ids 101,102,103

# 查看、更新与删除
EDUSIMU_BACKEND_DIR=/var/www/edusimu/backend \
  /var/www/edusimu/backend/venv/bin/python \
  /home/yub/文档/trae_projects/edusimu/scripts/manage_announcements.py list --all

EDUSIMU_BACKEND_DIR=/var/www/edusimu/backend \
  /var/www/edusimu/backend/venv/bin/python \
  /home/yub/文档/trae_projects/edusimu/scripts/manage_announcements.py update 1 --unpin
```

也支持 `--from-json release.json`（或 `--from-json -` 从标准输入读取 JSON）批量/脚本化发布。

## 3. 通过 HTTP API 直接添加

复用现有 Agent API Key（需 `feedback:write` 权限，在 **管理后台 -> 意见反馈 -> AI Agent 接口与密钥** 创建）或管理员 JWT，即可从任意后端脚本直接调用：

```bash
curl -sS -X POST \
  -H "X-Agent-Api-Key: edusimu_agent_xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "电学与电磁学系列实验课件上线",
    "category": "courseware",
    "summary": "新增欧姆定律、测电源电动势与内阻等实验课件。",
    "content": "电学与电磁学系列实验课件已发布，包含交互测量与随堂练习。",
    "animation_ids": [120, 121],
    "is_pinned": true,
    "is_published": true
  }' \
  "http://10.50.159.62/edusimu/api/agent/announcements"
```

还支持：
- `GET /api/agent/announcements`：查看公告列表
- `PATCH /api/agent/announcements/{id}`：修改公告或上下架
- `DELETE /api/agent/announcements/{id}`：删除公告
