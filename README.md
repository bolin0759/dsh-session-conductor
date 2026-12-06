# DSH 跨会话指挥台

> **dsh-session-conductor** —— 让一个 DSH 会话，指挥多个真实的 DSH 会话。

把「多开窗口、人肉复制任务、来回搬运结果」变成模型可以直接调用的 9 个工具：
**发现会话 → 创建 worker → 派活 → 等回复 → 读产出 → 纠偏/取消/广播 → 权限预设**。

这是一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的 Cordis 宿主侧插件，MIT 许可。

---

## 为什么需要它

DSH 里每个会话都有**独立的上下文和 token 流**。想让多个会话并行干活时，目前的做法通常是：

1. 人工开几个窗口；
2. 把任务复制进去；
3. 等它跑完，再把结果复制回主会话；
4. 全程靠人做调度和搬运。

并行能提高吞吐，但调度权一直在人手里。这个插件把调度权交给一个 **orchestrator 会话**：它自己开 worker、发任务、等回复、读结果，然后汇总。

```
              ┌────────────────────────────┐
              │  orchestrator 会话（你）    │
              │  session_create / send /   │
              │  wait / read / list        │
              └───────┬─────────┬──────────┘
                      │         │
         ┌────────────▼──┐   ┌──▼─────────────┐
         │ worker 会话 A  │   │ worker 会话 B  │
         │ 独立上下文     │   │ 独立上下文     │
         └───────────────┘   └────────────────┘
```

## 九个工具

| 工具 | 作用 | 典型场景 |
|---|---|---|
| `session_list` | 列出当前 runtime 的活会话（id / cwd / 标题 / 最后回合 / 是否进行中 / 权限预设） | 看看有哪些 worker 在、谁在忙 |
| `session_create` | 在指定工作目录**新建**会话，可设标题、可立即派活、可指定**权限预设**、可等首个回复 | 按任务开一个干净上下文的 worker |
| `session_send` | 向指定会话**投递消息**并唤醒它跑一轮，可选 `wait` | 给 worker 追加指令 / 纠正方向 |
| `session_read` | 读指定会话**最近 N 轮**提问与回复（活会话、冷会话都能读） | 复核 worker 产出、取回结果 |
| `session_wait` | **等**指定会话完成下一个回合并返回该回合 | 长任务分多次收，避免一次调用等太久 |
| `session_cancel` | **取消**目标会话正在跑的回合（保留队列） | worker 卡住 / 明显跑偏时止损 |
| `session_steer` | 把消息**注入目标正在运行的回合**（steer，不是排队） | 任务中途追加约束、纠偏 |
| `session_broadcast` | 一条消息**广播**给多个会话，可选并行等每个回复 | 统一通知 / 并行派发同构任务 |
| `session_permission` | 查看/切换会话的**权限预设**（沙箱 + 审批策略） | 让 worker 与主会话一致，或按任务调权限 |

## 对话内 UI（v1.3）

插件带一个 Web Client 半侧，9 个工具的调用在对话里渲染成卡片而不是原始 JSON：

- `session_list` → 会话表（标题 / cwd / 权限预设 / 最后回合 / 运行状态点）
- `session_send` / `session_read` / `session_wait` / `session_steer` → 回复卡片（目标、消息头、提问与回复、`resultFile` 摘要）
- `session_create` → 新会话卡片（id / 标题 / 权限预设 / 首个回复）
- `session_broadcast` → 每个目标的发送与回复结果
- `session_permission` → 预设徽章（当前 / 默认 / 可选）

插件页与市场条目也有门面：`icon.svg` 图标、中英 `locale` 元信息、`docs/DETAIL*` 详情文档与插图。

另外，跨会话消息头会跟随目标会话的语言：中文会话用「【跨会话消息 · 来自会话 …】」，英文会话用 `[cross-session message · from session …]`。

v1.4 起，输入框下方的 dock 里多一个「指挥台」pill：显示会话总数与运行中数量，点开后是实时会话列表（标题 / cwd / 运行状态点），可以一键打开会话或手动刷新。

## 典型工作流

```jsonc
// 1) 开一个 worker，指定工作区和标题
session_create({
  "cwd": "D:\\work\\repo",
  "title": "worker: docs audit",
  "prompt": "只读 docs/ 目录，审计文档里的失效链接，把结果写入 .tmp/workers/docs-audit.md；不要修改其它文件。"
})

// 2) 一步到位：派活并等回复（适合短任务）
session_send({
  "sessionId": "session-xxxxxxxx",
  "text": "顺便统计每个文档的字数。",
  "wait": true,
  "timeoutMs": 150000
})

// 3) 分多次收长任务
session_wait({ "sessionId": "session-xxxxxxxx", "afterTurn": 4, "timeoutMs": 300000 })
session_read({ "sessionId": "session-xxxxxxxx", "turns": 3 })
```

返回里的 `reply.turn` 就是 worker 该回合的完整提问与回复：

```json
{
  "ok": true,
  "lastTurn": 4,
  "turn": {
    "prompt": "【跨会话消息 · 来自会话 session-be6e1353-…】\n顺便统计每个文档的字数。",
    "response": "已完成：…",
    "reason": "completed"
  }
}
```

## 进阶用法（v1.1）

```jsonc
// 中途纠偏：把一句约束注入正在跑的回合
session_steer({ "sessionId": "session-xxxxxxxx", "text": "只改文档，不要动代码。" })

// 卡住就取消（保留队列）
session_cancel({ "sessionId": "session-xxxxxxxx" })

// 并行派发同构任务，并等所有 worker 回复
session_broadcast({
  "sessionIds": ["session-a", "session-b", "session-c"],
  "text": "只读扫描你负责的目录，把风险清单写到 reports/risk.md，完成后回复 DONE。",
  "wait": true,
  "timeoutMs": 300000
})

// 结果文件契约：worker 写文件，主会话用 resultFile 直接取回
session_send({
  "sessionId": "session-xxxxxxxx",
  "text": "把审计结论写到 reports/audit.md，然后回复 DONE。",
  "wait": true,
  "resultFile": "reports/audit.md"
})
```

`resultFile` 会按目标会话的工作目录解析相对路径；大于 256KB 的文件只返回大小、不返回内容。

## 权限预设：worker 用什么沙箱/审批（v1.2）

DSH 把「沙箱模式 + 审批策略」捆绑成**权限预设**（默认有 `workspace-write` + `ask`、`danger-full-access` + `never`）。
新会话默认用全局默认预设。本插件允许按**每次创建 / 每个会话**决定，而不用改全局设置：

```jsonc
// 1) 与调用方（主会话）完全一致：新 worker 的审批策略跟着主会话走
session_create({ "cwd": "D:\\work\\repo", "prompt": "…", "permissionPreset": "caller" })

// 2) 按任务风险显式选择
session_create({ "cwd": "…", "prompt": "…", "permissionPreset": "workspace-write" })
session_permission({ "preset": "danger-full-access" })                                  // 改当前会话
session_permission({ "sessionId": "session-xxxxxxxx", "preset": "workspace-write" })     // 改某个 worker
session_permission({})                                                                  // 看目录 + 当前预设
```

建议：**默认 `workspace-write`**；只有确实要跑 shell / 装依赖时才提升到 `danger-full-access`，并在任务消息里写清允许操作。
这样"用哪个策略"的决定权在 orchestrator（AI）手里，可以按任务逐个判断。

## 消息语义

- 投递的文本会以**用户消息**身份进入目标会话（`source.kind = "user"`，`rpcId = "dsh-session-conductor-*"`），目标 agent 会把它当任务执行。
- 文本自动加消息头：`【跨会话消息 · 来自会话 <caller-session-id>】`，方便目标区分"这是另一个会话发来的"，而不是它自己的用户输入。
- 建议在正文里写清楚：任务范围、允许写哪些文件、期望产出、是否需要工具调用。
- `session_send` 默认只保证"已受理"；要拿回复用 `wait: true` 或之后调 `session_wait`。

## 安装

要求 **DSH ≥ 0.2.2-rc.5**。

### 方式一：从 npm 安装（推荐）

```bash
dsh plugin add @bolin001/dsh-session-conductor
```

也可以固定版本：`dsh plugin add @bolin001/dsh-session-conductor@1.4.1`。
装好后重启 DSH；或用插件管理把该 bundle 关闭再开启（热重载，无需重启）。

### 方式二：本地目录 / link 安装（开发调试）

1. 把本仓库放到任意目录，例如 `D:/plugins/dsh-session-conductor`。
2. 登记到当前 profile（`~/.dsh/profiles/<profile>/package.json`）：

   ```jsonc
   {
     "dependencies": {
       "@bolin001/dsh-session-conductor": "file:D:/plugins/dsh-session-conductor"
     },
     "dsh": {
       "profile": {
         "bundles": [
           // …
           "@bolin001/dsh-session-conductor"
         ]
       }
     }
   }
   ```

3. 在 profile 的 `node_modules/@bolin001/` 下建一个指向本目录的链接/junction（Windows 用 `mklink /J`，macOS/Linux 用 `ln -s`）。
4. 重启 DSH 桌面端；或者用插件管理把该 bundle 关闭再开启（热重载，无需重启）。

### 方式三：通过插件索引 / 市场安装

- **DSH 原生「发现」页**（实验性自定义插件索引）：在 插件 → 实验性插件 → 更多 里启用「自定义插件索引」，然后到 **发现 → 添加索引源** 填入：

  ```
  https://raw.githubusercontent.com/bolin0759/dsh-session-conductor/main/plugin-market.json
  ```

  搜索 “DSH Session Conductor / DSH 跨会话指挥台” 即可安装（索引按官方 `format: 1` 生成并校验；v1.4.1 起安装来源为 npm 精确版本）。

- **第三方市场 DSH-Store**（dsh.store / dsh-store.cn）：已提交上架申请，审核通过后可在其目录中搜索安装。

## 实现说明

| 能力 | 实现 |
|---|---|
| 投递 | 宿主内 `ctx.sessionController.prompt(request, signal)`，不经过 HTTP / 端口 / cookie |
| 创建 | `ctx.sessionController.create({ cwd, agentPreset })`；标题用 `rename`（失败不影响创建） |
| 冷唤醒 | 完整 session id + `resolveAgent` |
| 读取 | 优先解压 `$DSH_HOME/sessions/<workspace>/<id>/session.v4.jsonl.zstd`（多帧 zstd），回退 `$DSH_HOME/storages/session_projcache/`（缓存会截断 prompt 展示） |
| 等待 | 轮询投影缓存的 `lastTurn` / `openStep`，回合结束再从日志取全文 |
| 输出 | 递归净化成 lossless JSON（DSH 会拒绝含 `undefined` 的工具返回值） |

**兼容性注意**：DSH `0.2.2-rc.5` 起 `SessionController.prompt()` 的第二个参数 `AbortSignal` 为必填；旧版本插件若只传一个参数会报
`Cannot read properties of undefined (reading 'throwIfAborted')`。本插件始终传入（优先用工具调用的取消信号，否则用不会触发的空信号）。

## 限制与注意事项

- `session_list` 只列**活着的**会话；冷会话可用完整 id 直接 `session_read` / `session_wait`。
- 跨会话消息**没有审批环节**：目标会把它当用户任务执行，派活时请写清约束，避免误改文件或执行危险命令。
- 多个 worker 同时写同一个文件会互相覆盖；同一台设备（adb 等）的操作必须串行。
- 等待依赖会话状态落盘节奏，通常回合结束即更新；极端情况下有秒级延迟，超时返回 `code: "timeout"`（消息不会丢，可稍后 `session_read`）。
- 读侧依赖 DSH 当前的存储布局（`session.v4.jsonl.zstd` / 投影缓存），DSH 大版本升级可能需要适配。
- 本插件能读本机所有会话的持久化日志，请只在可信环境使用。

## Roadmap

- [x] `session_cancel`：取消目标会话正在跑的回合（v1.1.0）
- [x] `session_steer`：在目标回合运行中介入（steer），而不是排队（v1.1.0）
- [x] `session_broadcast`：一条消息广播给多个 worker（v1.1.0）
- [x] 结果契约：worker 把结构化结果写到约定文件，主会话直接读文件验收（v1.1.0 的 `resultFile`）
- [x] 权限预设：worker 可继承调用方预设，或由 orchestrator 按任务切换（v1.2.0 的 `permissionPreset` / `session_permission`）
- [x] 对话内 UI：9 个工具的结果卡片 + 插件门面（图标 / 本地化 / 详情图）（v1.3.0）
- [x] 输入框 dock「指挥台」状态条：会话总数 / 运行中 / 实时列表 / 一键打开（v1.4.0）
- [ ] `session_fork`：从某个会话的历史分叉出新的 worker
- [ ] 可配置的消息头 / 发送来源标记（除现有「来自会话 &lt;id&gt;」外）

## 许可

[MIT](LICENSE)
