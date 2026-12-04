# EduSimu 校园中台登录

提供给校园中台的回调地址为 `http://10.50.159.62/edusimu/sso`。平台在跳转地址后附加 `?token=…`。网关也支持携带 token 的 `/edusimu/login`。常规登录仍走原统一认证入口。

EduSimu 直接校验中台身份，并通过独立的学生、教师名册核对编号与姓名。首次登录优先复用已确认的 EduSimu 账号。确认无对应账号时，按名册创建学生或教师账号。通过校园中台登录后，点击「于博的工具箱」会提示「当前入口不支持此跳转方式」。

校内服务器将独立名册保存在 `/home/yub/.edusimu-campus-sso/config.json`。配置包含 `token_url`、`school_id`、`project_id`、`roster`。名册按 `student`、`teacher` 和编号索引。每条记录含 `number` 和 `name`。学生记录可带 `grade_level`、`class_name` 及在相同班级内姓名唯一的标记 `unique_name_in_class`。教师缺手机号时用表中 ID，并标记 `uses_staff_id`。配置文件只授权给 EduSimu 后端服务账户读取。

发布时使用 SSO 项目 `nginx/school-platform.conf` 中的 EduSimu 回调规则。该规则关闭回调的访问日志，并在转发到 EduSimu 时移除 URL 查询参数。EduSimu 后端初始化会创建身份关联与短时确认凭据表。
