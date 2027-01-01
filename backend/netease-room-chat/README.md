# 眠龙 · 网易云一起听聊天室（封闭内测）
 
本目录是独立、可选的 Node 22 实时文字桥。原有 `backend/netease-mcp` Worker 不依赖它；未配置桥接时，原一起听控歌功能仍正常，房间聊天返回“消息桥尚未部署”。

## 部署前须知

- Cloudflare Containers 需要 Workers Paid，另外可能产生容器用量费用。未授权不得启用套餐、创建容器或写入付费资源。
- 本目录可作为独立容器项目部署，或在已有可信的 Linux x64 Node 22 主机运行 Dockerfile。需要能访问网易云信；原生 SDK 在目标容器上的实际兼容性仍需验证。
- 本次 MVP 一次只容纳一个 Char 会话；前台轮询，页面后台/关闭后停止，桥内闲置 180 秒清除。不含语音、表情、普通私信、音频下载或后台模型推理。
- `sidecar.mjs` / `ticket.mjs` 源自 Vael-KY/netease-music-mcp（MIT，见 UPSTREAM-LICENSE），使用官方 node-nim SDK。桥接代码独立实现；不要在服务日志里记录凭证或聊天原文。

## 管理员配置（付费部署之前请取得确认）

1. 在有 Docker 的构建环境中，在本目录运行 `npx wrangler deploy`，部署名称 `sleeping-dragon-netease-room-chat` 的独立 Worker/Container。可在配置 GitHub Actions 的手动部署流程后使用；本次不启用自动付费部署。
2. 在该独立 Worker 中设置 Secret `NT_ROOM_BRIDGE_SECRET`（至少 32 字符随机串，勿加入 Git）。
3. 在原有 `sleeping-dragon-netease-mcp` Worker 中，设置同值 Secret `NT_ROOM_BRIDGE_SECRET` 和变量 `NT_ROOM_BRIDGE_URL`（该独立 bridge 的 HTTPS origin，不是音乐接口）。不要修改原在线聊天主 Worker。
4. 用户完成第一阶段 MCP 解锁、角色绑定、使用两个账号进入一起听后，输入独立第二阶段内测码。仅当主动确认开始时才调用桥。

浏览器不会把模型 API Key 发送给桥；桥只接收短期网易云信授权、房间号和必要文本，内存会话不写备份。用户 ID 必须与 SDK 返回的发送者 ID 精确匹配；如网易云在真房间使用不同身份格式，MVP 会拒绝不匹配消息，需通过实际授权测试确认，不能凭昵称或未经校验的扩展信息冒充发送者。
