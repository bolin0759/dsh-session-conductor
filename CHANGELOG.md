# Changelog

## 1.4.1 — 2026-12-07

- **npm 发布**：包名改为 `@bolin001/dsh-session-conductor`（原 `dsh-session-conductor` 已被占用）；支持 `dsh plugin add @bolin001/dsh-session-conductor` 一条命令安装。
- `cordis.patch.yml` 的包名、Client 模块 id 同步为 scoped 名称。
- 插件市场索引改用 `source: {type: "npm"}`（安装走 npm 精确版本），不再固定 Git commit。
- README 增加 npm 安装方式。

## 1.4.0 — 2026-12-06

**Composer 状态条（Client）**

- 新增「指挥台」pill（`conversation.composer.dock`）：显示会话总数与运行中数量；点击展开实时会话列表（标题 / cwd / 运行状态点），可一键打开会话、手动刷新。
- 数据来自客户端 `ctx.sessions` 目录与宿主运行状态，随会话列表 / 状态事件实时更新；主题跟随宿主，无硬编码配色。

**说明**

- 发送方 chip（`conversation.chat.user.before`）暂未实现：当前投递走 Host prompt seam，目标会话里我们的消息来源就是普通 user 消息，UI 侧无法区分「跨会话消息」与真人输入；要做需要改成带自定义 `source` 的 relay 投递，会改变兼容性与行为，留待上游支持。

## 1.3.0 — 2026-12-06

**对话内 UI（Client 插件）**

- 9 个工具在对话中改为专用卡片：`session_list` 会话表、`session_send/read/wait/steer` 回复卡、`session_broadcast` 结果列表、`session_permission` 预设徽章；不再摊原始 JSON。
- 新增 `client.js`（Web Client 模块）与 `dsh.client` 声明，按工具名注册 `tool.call.toolview`。

**插件门面**

- 新增 `icon.svg`、`locale/en.json`、`locale/zh.json`（`meta.title/description/detail`）。
- 新增 `docs/DETAIL.md`、`docs/DETAIL.zh.md`、`docs/preview.svg`：插件详情页有本地化说明与插图。
- `files`/`exports` 补齐 `client.js`、`locale`、`docs`、`icon.svg`。

**消息头国际化**

- 跨会话消息头按目标会话最近一条人类消息自动切换中文 / 英文；新建会话时按调用方语言选择。

## 1.2.1 — 2026-12-06

- `package.json` 增加 `files` 清单（npm/市场扫描的打包面更明确）；版本号随市场索引更新。
- 新增 `plugin-market.json`（官方插件市场索引格式 1），可在 DSH「发现 → 添加索引源」中直接添加安装。
- README 增加「通过插件索引 / 市场安装」说明。

## 1.2.0 — 2026-12-06

**权限预设**

- `session_create` 新增 `permissionPreset`：创建 worker 后立即应用宿主的权限预设（沙箱 + 审批策略捆绑）。
  - `"caller"` / `"inherit"` / `"same-as-caller"`：继承**调用方会话**当前的预设（新会话默认审批策略与主会话一致）。
  - 也可显式指定 `workspace-write`、`danger-full-access` 等目录值，由 orchestrator 按任务风险选择。
- 新增 `session_permission`：查询预设目录、查看某会话当前预设、或给运行中的会话切换预设。
- `session_read` / `session_list` 现在会带出会话的权限预设（来自投影 `permissions`）。
- 说明：DSH 原生 `permission.defaultPreset` 只能设全局默认；本插件把"按会话/按任务决定"交给 orchestrator。

## 1.1.0 — 2026-12-06

**新工具**

- `session_cancel`：取消目标会话正在跑的回合（保留队列）。
- `session_steer`：以 steer 模式把消息注入目标**正在运行**的回合（可 `wait` 等该回合结束）。
- `session_broadcast`：一条消息广播给多个会话，可选并行等待每个目标的回复。

**增强**

- `session_send` / `session_create` 新增 `resultFile`：`wait` 结束后读取 worker 产出的文件并随结果返回（>256KB 只报大小）。
- 消息头统一为「来自会话 &lt;id&gt;」；`session_steer` 也带同样的头。

## 1.0.0 — 2026-12-06

首次发布。

**工具**

- `session_list`：列出当前 runtime 的活会话（id / cwd / 标题 / 最后回合 / 是否进行中）。
- `session_create`：在指定工作区创建新会话，可设标题、可立即派活、可等首个回复。
- `session_send`：向指定会话投递消息（自动加「来自会话 <id>」消息头），可选 `wait`。
- `session_read`：读取指定会话最近 N 轮提问/回复（活会话、冷会话均可）。
- `session_wait`：等待下一个已完成回合并返回（支持 `afterTurn` 指定回合）。

**实现要点**

- 投递走宿主内 `sessionController.prompt(request, signal)`；创建走 `sessionController.create`。
- 读侧优先解压 `$DSH_HOME/sessions/.../session.v4.jsonl.zstd`，回退到投影缓存，保证全文。
- 兼容 DSH `0.2.2-rc.5`（该版本起 `prompt` 的 `AbortSignal` 参数为必填）。
- 工具输出做了 lossless-JSON 净化（DSH 拒绝含 `undefined` 的工具返回值）。
