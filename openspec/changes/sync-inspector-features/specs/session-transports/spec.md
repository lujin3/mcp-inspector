# Spec Delta

## Purpose

确保同一套检查界面可以在桌面和浏览器如实反映 Streamable HTTP 服务器连接状态，并在连接失败或断开后安全地重试。

## ADDED Requirements

### Requirement: 连接配置列表
系统 SHALL 支持用户创建、命名、编辑、选择和删除多个 MCP 服务器连接配置；每个配置至少包含稳定 ID、Streamable HTTP 地址、非敏感连接选项和脱敏的状态摘要。

#### Scenario: 配置安全持久化
- **WHEN** 配置被保存到浏览器存储或连接历史
- **THEN** 只保存目标、请求头名称和脱敏状态，不保存请求头值、token、client secret 或 PKCE verifier

#### Scenario: 保存多个配置
- **WHEN** 用户保存两个不同的 MCP 服务器配置
- **THEN** 列表分别显示配置名称和目标信息，编辑一个配置不会修改另一个配置

#### Scenario: 删除配置
- **WHEN** 用户删除未连接的配置
- **THEN** 仅删除该配置及其关联的本地状态，不影响其他配置

#### Scenario: 重启恢复
- **WHEN** 应用重新启动
- **THEN** 恢复已保存的配置列表和上次选中项，但不自动连接任何服务器

### Requirement: 单活动会话切换
系统 SHALL 同时只维持一个活动 MCP 会话；选择其他配置时必须先关闭当前会话，再使用目标配置建立新会话。

#### Scenario: 成功切换
- **WHEN** 当前服务器已连接且用户选择另一个配置
- **THEN** 先清理旧会话的流、订阅、待答请求和面板数据，再连接目标服务器并只展示目标会话数据

#### Scenario: 切换失败
- **WHEN** 目标配置连接或握手失败
- **THEN** 保留目标配置及错误状态，当前会话保持断开，界面不混入旧服务器数据，也不伪报目标已连接

#### Scenario: 连接中切换
- **WHEN** 当前配置正在连接且用户选择另一个配置
- **THEN** 取消当前连接尝试，确保迟到的响应或事件不会更新新选中的配置

### Requirement: Streamable HTTP 远程连接
系统 SHALL 支持 MCP `2026-07-28` 的 Streamable HTTP，区分无认证、手动头和自动 OAuth；仅在协议握手成功后报告已连接。

#### Scenario: 失败可见
- **WHEN** 浏览器遇到 CORS、401 自动授权失败或协议握手失败
- **THEN** 显示失败阶段，禁用会话操作，不伪报成功

#### Scenario: 兼容已有服务
- **WHEN** 选择手动头并连接已有 Streamable HTTP 地址
- **THEN** 可按原方式列举和调用工具，不触发 OAuth

#### Scenario: 自动授权
- **WHEN** Streamable HTTP 返回有效 401 挑战且当前请求没有可用授权
- **THEN** 自动进入 OAuth 发现、PKCE、浏览器回调、换票和 MCP 握手流程，不要求用户填写 OAuth 参数或再次点击授权按钮

#### Scenario: 重复凭据
- **WHEN** OAuth 模式带有手动 Authorization 头
- **THEN** 提示冲突，在发送之前停止

### Requirement: 初始化与版本协商
系统 SHALL 在任何业务请求前按 MCP 生命周期建立会话：对支持 `server/discover` 的服务使用发现并在每个请求的 `_meta` 中发送协商版本、客户端信息和能力；对不支持发现的旧服务回退到 `initialize`/`notifications/initialized`。客户端 SHALL 从服务器声明的版本中选择双方支持的最高版本；协议版本、服务器能力和实现信息必须绑定到当前会话。

#### Scenario: 最新版本握手
- **WHEN** 服务器声明支持 `2026-07-28` 且支持 `server/discover`
- **THEN** 通过 `server/discover` 协商该版本，后续请求携带会话级 `_meta`，并记录服务器能力、实现信息和可用扩展

#### Scenario: 旧版本兼容
- **WHEN** 服务器不支持 `server/discover`，但 `initialize` 响应声明双方可协商的旧版本
- **THEN** 使用该旧版本完成 `initialize`/`notifications/initialized` 并显示降级版本，不使用该版本不存在的请求或字段

#### Scenario: 无法协商
- **WHEN** 没有共同协议版本或初始化响应无效
- **THEN** 连接失败并显示版本原因，不进入工具、资源或提示词面板

### Requirement: Streamable HTTP 事件流
系统 SHALL 按服务器响应协商 JSON 和事件流内容类型，支持 Streamable HTTP 的 GET 事件流、服务器通知和断线后的 `Last-Event-ID` 重连；重连必须仍属于原会话。

#### Scenario: 断线重连
- **WHEN** 已建立的事件流中断且服务器支持恢复
- **THEN** 使用原会话和最后事件 ID 重连，重复事件不重复呈现

#### Scenario: 不支持恢复
- **WHEN** 服务器拒绝事件恢复或会话已失效
- **THEN** 标记会话失效并要求重新初始化，不把新会话的事件混入旧会话
