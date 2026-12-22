# Spec Delta

## Purpose

让使用者无需复制令牌即可连接受保护的 Streamable HTTP MCP 服务，并能确认当前授权目标、授权进行到了哪一步，以及断开或清除凭据分别产生什么效果。

## ADDED Requirements

### Requirement: 配置级凭据隔离
系统 SHALL 将每个连接配置的 OAuth 客户端、令牌、刷新状态和授权服务器元数据按配置及资源隔离；切换配置时不得将当前配置的凭据注入目标配置。

#### Scenario: 切换 OAuth 配置
- **WHEN** 用户从已授权配置切换到另一个配置
- **THEN** 目标配置只使用自身已保存的授权状态，未授权时重新进入授权流程

#### Scenario: 删除已授权配置
- **WHEN** 用户确认删除带有 OAuth 状态的配置
- **THEN** 删除该配置的本地令牌和客户端状态，并按授权设置尝试撤销；其他配置仍可使用

### Requirement: 401 自动授权
系统 SHALL 在 Streamable HTTP 返回有效 401 挑战且当前请求未提供可用授权时，自动启动 OAuth 2.1 流程；用户无需点击授权按钮或填写 OAuth 参数。

#### Scenario: 自动开始授权
- **WHEN** Streamable HTTP 连接收到包含授权信息的 401 响应
- **THEN** 自动发现授权服务器并进入 PKCE 授权流程，不要求用户填写 resource、issuer、scope、客户端或回调参数

#### Scenario: 无法自动开始
- **WHEN** 401 响应无法提供可验证的授权信息，或授权服务器发现失败
- **THEN** 停止连接并显示脱敏的失败阶段和错误类别，不伪报已连接

### Requirement: 发现与客户端身份
系统 SHALL 从挑战或标准 well-known 路径发现资源元数据，验证资源、授权服务器 issuer 及 S256 支持，并按预注册、CIMD、DCR 顺序自动取得客户端身份。

#### Scenario: 租户路径
- **WHEN** 401 未提供元数据链接且 issuer 含路径
- **THEN** 按规范依次尝试资源及 OAuth/OIDC 元数据地址，不丢弃租户路径

#### Scenario: 自动注册回退
- **WHEN** 未配置客户端且授权服务器支持 CIMD 或动态注册
- **THEN** 自动使用实际回调地址取得该 issuer 的客户端身份，并继续 PKCE 流程；不支持自动取得身份时显示脱敏错误

### Requirement: 自动授权事务
系统 SHALL 使用系统浏览器或浏览器顶层授权页面、一次性 state 和 PKCE S256；将回调与连接、issuer、redirect URI 绑定，在授权与换票请求中标明目标 resource，并在事务创建后自动打开授权页面。

#### Scenario: 正常授权并握手
- **WHEN** 用户在浏览器中批准后返回有效授权码
- **THEN** 系统自动消费一次回调、交换授权码、保存令牌并重新完成目标 MCP 握手，握手完成前不开放业务面板

#### Scenario: 不需要额外授权按钮
- **WHEN** 应用已从目标 Streamable HTTP 收到 401 并成功准备 PKCE 事务
- **THEN** 自动打开授权页面并等待回调，不显示要求用户再次点击的授权启动按钮

#### Scenario: 异常回调
- **WHEN** state 不符、回调超时、已消费、issuer 不符或用户拒绝
- **THEN** 不建立会话，终止对应事务并显示脱敏错误，允许重新开始

### Requirement: 权限与续期
系统 SHALL 优先采用挑战 scope，其次采用资源元数据声明的 scope；支持过期刷新、轮换和有界的追加授权，并在追加授权后自动重新完成 Streamable HTTP 的 MCP 握手。

#### Scenario: 权限不足
- **WHEN** 403 insufficient_scope 指定新的权限
- **THEN** 经用户同意以原 scope 与新增 scope 的并集自动进入授权；同一操作最多自动恢复一次，不自动重发副作用未知的调用

#### Scenario: 刷新失效
- **WHEN** 刷新令牌轮换或返回 invalid_grant
- **THEN** 原子替换已轮换凭据，失效时提示重新登录而非反复刷新

### Requirement: 授权与协议会话绑定
系统 SHALL 将 OAuth 资源、授权客户端、令牌、协商协议版本和 MCP 会话绑定；授权成功或刷新后必须重新完成目标会话的初始化握手，不得把令牌或会话状态跨资源、客户端或协议版本复用。

#### Scenario: 授权后初始化
- **WHEN** OAuth 换票成功且服务器支持 `2026-07-28`
- **THEN** 使用该资源令牌按目标服务协议重新发现或握手并记录协商版本，在当前会话级协议状态就绪前不开放业务面板

#### Scenario: 资源或版本变化
- **WHEN** 用户切换资源 URL、OAuth 客户端或协商协议版本
- **THEN** 关闭旧 MCP 会话并重新授权或按目标版本执行发现/握手，不发送旧会话令牌

### Requirement: 隔离、撤销与诊断
系统 SHALL 按连接身份隔离凭据；显示脱敏的阶段、issuer、scope 与失败原因；清除与断开是不同操作。

#### Scenario: 清除授权
- **WHEN** 用户确认清除且服务器公布撤销端点
- **THEN** 立即断开并删除本地授权，默认尝试撤销；区分远端撤销成功、失败或不支持

#### Scenario: 泄露防护
- **WHEN** 切换资源、跨源重定向或查看日志、连接历史
- **THEN** 不转发原资源令牌，不展示或写入授权码、令牌、密钥、verifier 或请求头值；密钥库不可用时只在内存保留凭据
