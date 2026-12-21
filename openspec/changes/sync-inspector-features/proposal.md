# Proposal

## Why

桌面端能列举工具、资源和提示词，也能调用工具，但遇到受保护的远程服务，用户还得自己准备请求头。资源和提示词也缺少实际读取、渲染的验证路径。本变更按官方 Inspector 2.18.0 的用户操作对齐，并以 MCP `2026-07-28` 稳定规范作为协议兼容基线。

## What Changes

- 仅实现 Streamable HTTP 连接；保留无认证、手动请求头和 OAuth 认证模式。
- Streamable HTTP 返回 `401` 后自动启动 OAuth 2.1 流程：发现授权服务器、准备 PKCE 事务、自动打开浏览器等待回调、换票并自动完成 MCP 握手。
- OAuth 授权界面不要求用户填写 resource、issuer、scope、客户端或回调参数；不提供额外的“使用系统浏览器授权”按钮。无法自动完成时显示脱敏失败原因。
- 移除企业托管 OAuth、旧版 SSE 和桌面 stdio 的实现目标及配置入口。
- 按 MCP 生命周期建立会话：支持发现的服务使用 `server/discover` 和请求级 `_meta` 协商版本；不支持发现的旧服务回退到 `initialize/initialized`；完成 `protocolVersion` 与能力协商并绑定到会话，无法协商时明确失败。
- 补齐最新协议要求的工具、资源、提示词和补全分页，结构化工具输出、内容类型、变更通知、任务生命周期、取消、进度、日志和服务器通知；本轮不接入 roots、sampling 或其他需要客户端主动响应的交互能力。
- 提供具名 MCP 连接配置列表，支持新增、编辑、删除和选择；配置持久化，但任一时刻只连接当前选中的一个服务器。切换时断开旧会话后连接目标配置，失败时显示错误且不混用旧服务器数据；应用重启后只恢复配置列表，不自动发起连接。
- 将协议逻辑抽出到不依赖 Tauri 的 `mcp-core` crate，Tauri 命令只负责参数转换、活动会话管理和事件转发；前端按 views/composables/api 分层，保持单活动会话。
- 对 Markdown 内容统一消毒后再渲染，历史记录只保留请求头名称和脱敏状态；请求头 token、OAuth token、client secret 和 verifier 不进入 localStorage、日志或错误摘要。
- 修复 Cargo workspace 重复根目录问题，并移除 Git 已跟踪的 `node_modules` 等生成依赖。
- 保留已有手动请求头和工具调用。不同步官方 CLI、TUI、代理、部署方案、主题或仓库依赖树。Skills、MCP Apps 嵌入式渲染、多服务器并发会话以及官方 `main` 分支中的未稳定草案扩展不属于本轮强制范围。

## Capabilities

### New Capabilities
- `remote-authorization`：Streamable HTTP 远程服务器的自动 OAuth 授权与凭据生命周期。
- `session-transports`：Streamable HTTP 连接、协议版本协商和会话隔离。
- `protocol-inspection`：最新稳定协议下的工具、资源、提示词、任务和服务器发起的交互。

### Modified Capabilities

无；当前没有已发布的本地 OpenSpec 能力规格。

## Impact

涉及 Vue 连接表单、历史与调试面板、浏览器 MCP 适配器、Tauri 命令、Rust 会话、协议适配层和密钥存储。仅在现有依赖缺少 MCP `2026-07-28` 目标能力时调整依赖；不迁移技术栈。旧历史中的请求头值需清理，用户可能需要重新输入。兼容性验收以 Streamable HTTP 和稳定版规范为准，旧版 SSE、stdio、企业托管 OAuth 及官方 `main` 草案不属于本轮强制范围。
