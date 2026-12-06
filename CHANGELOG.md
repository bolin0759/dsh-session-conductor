# Changelog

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
