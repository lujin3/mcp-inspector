# MCP Inspector

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Version](https://img.shields.io/badge/version-1.0.1-blue.svg)
![Tauri](https://img.shields.io/badge/Tauri-v2-orange.svg)
![Vue](https://img.shields.io/badge/Vue-3-success.svg)

**MCP Inspector** 是基于 **Tauri 2 + Vue 3** 重构的 MCP (Model Context Protocol) 调试工具。前端通过 Vue 3 构建响应式界面，后端利用 Rust (Tauri) 与 `rmcp` 客户端实现高效稳定的协议交互。

---

## 下载安装包

在 [GitHub Releases](https://github.com/lujin3/mcp-inspector/releases) 中选择所需版本，展开 **Assets**，按系统和处理器选择文件：

| 系统 / 类型 | 下载文件名（以 v1.0.1 为例） |
| --- | --- |
| Windows x64 · 安装版 | `mcp-inspector-1.0.1-windows-x64.msi` |
| Windows x64 · 免安装版 | `mcp-inspector-1.0.1-windows-x64.exe` |
| Debian / Ubuntu x64 | `mcp-inspector-1.0.1-linux-x64.deb` |

本版本暂不提供 macOS 安装包。

**Windows 免安装版**：下载 `.exe` 后直接双击运行，无需安装应用，但系统须已有 Microsoft Edge WebView2 Runtime。若缺少运行时，可改用 `.msi` 安装版。免安装不代表配置和日志会保存在 EXE 旁边。

如果 Releases 中还没有该版本，请查看 [Build & Release 构建进度](https://github.com/lujin3/mcp-inspector/actions/workflows/build.yml)。推送版本标签后，只有Windows 和 Linux 的三个发布文件全部构建成功并上传，正式版才会公开；手动运行工作流只生成可下载的构建产物，不发布版本。

## ✨ 核心特性

- **🔌 连接管控**
  - **卡片首页**：以卡片列表管理多个 Streamable HTTP MCP 服务器配置，支持搜索、新增、查看、编辑、排序和确认删除。
  - **按需连接**：点击卡片进入连接流程，握手成功后进入对应工作台；返回首页会保留当前活动会话。
  - **状态实时同步**：顶部状态栏和卡片状态文字实时反馈连接健康状况。

- **🛠️ 工具调试**
  - **动态表单**：基于 `input_schema` 自动生成校验表单，拒绝手动构造 JSON 的繁琐。
  - **Markdown 渲染**：工具描述与长文本结果支持 Markdown 优美展示。
  - **结果内嵌**：执行结果直接在卡片内展示，无需跳转，反馈链路更短。

- **📦 资源与提示**
  - 提供 **Resources** 与 **Prompts** 的独立视图，支持快速查阅与检索。

- **🎨 视觉体验**
  - **单一亮色主题**：精心调优的清爽亮色界面（Light Mode Only），彻底解决 Windows 下 WebView2 滚动条渲染伪影问题。
  - **三视图布局**：卡片首页管理服务器，连接视图展示进度与授权，工作台专注工具、资源、提示词和日志调试。

## 📸 界面预览

<div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px;">
  <img src="./images/ScreenShot_2026-12-22_164200_195.png" alt="MCP Inspector 桌面界面截图 1" style="border-radius: 8px; border: 1px solid #eee;">
  <img src="./images/ScreenShot_2026-12-22_164234_029.png" alt="MCP Inspector 桌面界面截图 2" style="border-radius: 8px; border: 1px solid #eee;">
  <img src="./images/ScreenShot_2026-12-22_164347_778.png" alt="MCP Inspector 桌面界面截图 3" style="border-radius: 8px; border: 1px solid #eee;">
</div>


## 📂 目录结构

| 目录 | 说明 |
| :--- | :--- |
| `frontend/` | **Vue 3 + Vite** SPA 前端。负责 UI 渲染，通过 `@tauri-apps/api` 调用后端命令。 |
| `src-tauri/` | **Tauri 2 Rust** 后端。封装 MCP 通信逻辑，桥接前端与 `rmcp` 客户端。 |
| `Cargo.toml` | Rust workspace，包含 `mcp-core` 与 Tauri 应用 crate。 |

## 传输与平台支持

应用仅连接 **Streamable HTTP** MCP 服务器。Tauri 桌面与浏览器均支持该传输；浏览器直连受资源服务器 CORS 与服务器配置限制。Streamable HTTP 的 JSON 响应与 `text/event-stream` 事件流均属于同一传输协议。

## 服务器配置管理

应用启动或普通刷新后停留在服务器卡片首页，只展示已保存的配置，不自动连接上一台服务器。

- **搜索**：在搜索框输入名称或存储的服务器地址片段即可过滤卡片，忽略大小写；清空搜索后恢复保存顺序。搜索只过滤视图，不改变配置顺序或活动会话。
- **新增与编辑**：点击“添加 Server”或卡片菜单中的“编辑”，填写名称、HTTP/HTTPS 地址，并通过“添加请求头”逐行填写自定义 Header 名称和值（可移除行），与原连接面板的请求头填写方式一致。名称留空时使用服务器主机名；地址中的用户信息、凭据和查询参数敏感值会被清理。编辑保留原配置身份并回填已保存的请求头名称和值，取消会丢弃草稿。
- **请求头与敏感值**：自定义请求头的名称和值随配置保存在本机应用存储中，便于再次连接；它们不会写入活动日志、URL 或导出内容。地址中的用户凭据、敏感查询参数、OAuth 令牌和授权事务秘密不进入配置。`Authorization` 填写原始令牌时发送前自动补 `Bearer ` 前缀；已有 Bearer/Basic 等方案不会重复添加。
- **排序**：在卡片菜单中选择“上移”或“下移”，顺序会持久化；搜索筛选期间禁用排序，避免误改原顺序。
- **容量**：最多保存 10 个配置。达到上限后新增会明确提示，不会静默删除已有配置。
- **删除与保护**：删除前会要求确认，并先清理该配置的本地授权；清理失败时保留卡片并提示重试。正在连接或已连接的配置需先在连接视图取消，或在卡片/工作台显式断开后才能编辑或删除；返回首页不等于断开。
- **状态**：卡片状态来自当前应用会话（未连接、连接中、已连接、连接失败），不会通过在线探测推断服务器是否可用。

## 连接与调试流程

1. **直接连接**：在首页点击未连接卡片进入该目标的连接视图。若配置没有请求头，或已保存的请求头都有值，应用使用配置中的请求头立即尝试 Streamable HTTP 握手；重复点击同一卡片只保留一次尝试。只有目标完成 MCP 握手后才会自动打开该目标的工作台，空工具/资源/提示词目录也会进入工作台。
2. **补充或修改请求头**：若配置中有请求头缺少值，连接视图显示已保存的名称和值，并等待补全后点击“连接”；补全前不会发送请求，也不会断开当前已保持的活动会话。连接视图中修改的值只用于本次尝试，不会自动写回卡片配置；需要长期保存请编辑服务器配置。取消并返回后，本次临时修改不会带入下一次连接。
3. **授权等待**：服务器返回 401 时自动开始 OAuth。连接视图展示授权阶段（发现、PKCE、等待回调、换票与握手）。桌面在系统浏览器完成并回到本机 loopback 回调；浏览器顶层跳转到同源 `/oauth/callback`，刷新后按当前标签页的授权事务恢复原配置和资源绑定，不会回退到列表首项。过期、地址变化或取消后的迟到回调会被清理并显示脱敏错误，不会打开工作台。
4. **失败与重试**：连接失败、授权失败或授权成功但 MCP 握手失败时，保留连接视图和脱敏原因，不打开工作台。可点击“重试连接”重新发起，或点击“编辑配置”回到首页编辑目标配置后再次连接。点击“← 返回首页”保留失败卡片状态但丢弃连接视图中的临时修改；返回首页后在卡片上点击可重新尝试。
5. **取消连接**：连接或授权进行中点击“取消并返回”会终止当前尝试、取消对应授权事务并清理临时值，卡片回到未连接；迟到的成功、失败或授权回调不会改变页面或覆盖后续连接。
6. **进入工作台**：握手成功后显示服务器名称、协议版本、Tools / Resources / Prompts 标签、活动日志以及“重连”和“断开连接”。在工作台点击“← 返回首页”只切换视图：已连接卡片显示“进入”，再次点击直接恢复当前标签、工具结果、日志和订阅，不重新连接或重复订阅。活动日志按配置保存在本机，应用重启后连接同一配置会继续显示之前的日志；清空日志或显式断开连接会移除对应日志。
7. **显式断开与切换**：只有工作台或卡片菜单的“断开连接”才结束活动会话并清理调试状态；配置仍保留，再次点击需重新连接。从已连接 A 切换 B 时先关闭并清理 A，再连接 B；关闭 A 失败时不会发起 B 并显示可重试提示，B 连接失败时也不会自动回滚或展示 A 的数据。

## OAuth 授权说明

授权完全由 Streamable HTTP 的 401 响应自动触发：连接受保护服务器时，应用自动完成授权服务器发现、PKCE 事务、打开浏览器、等待回调、换票和 MCP 握手。**连接界面不提供任何 OAuth 参数输入，也没有手动授权启动按钮**；手动 Authorization 请求头与 OAuth 自动授权互斥。

### 桌面 OAuth

桌面授权由系统浏览器完成，回调使用本机 loopback 地址（默认 `http://127.0.0.1:6274/oauth/callback`）。客户端身份按预注册、CIMD、动态客户端注册（DCR）顺序自动取得；授权服务器需支持 Authorization Code + PKCE S256。令牌（含 refresh token）以配置和资源为绑定以明文 JSON 保存在应用数据目录的 `credentials/` 下（Unix 文件权限 `0600`、目录 `0700`），重启桌面应用后点击已授权卡片会自动恢复授权并刷新过期令牌，无需重新登录。该文件仅依赖当前用户权限保护，不会加密；密钥材料不进入 Vue 状态、配置历史、活动日志或 IPC payload。桌面回调端口被占用或浏览器无法打开时，以脱敏错误类别结束并允许重试。

### 浏览器 OAuth

浏览器模式只支持当前页面顶层跳转、同源 `/oauth/callback` 回调和公开客户端。客户端身份按预注册公开 client ID、CIMD、DCR 顺序自动取得。浏览器事务只保存在当前标签页的 `sessionStorage`；访问令牌、refresh token、过期时间和刷新端点按配置保存在当前来源的 `localStorage`，刷新页面或重启浏览器后点击已授权卡片会自动恢复并在过期前刷新，无需重新登录。资源服务器和授权服务器必须允许当前页面所需的 CORS 请求——CORS 被拒绝时连接以脱敏的发现失败类别结束，这是浏览器环境的实际限制而非缺陷。浏览器不接受 client secret 或手动 Authorization header 叠加 OAuth。

### 失败诊断

自动流程任一阶段失败（无有效 401 挑战、发现元数据不安全或不可达、注册不可用、回调超时/state 不符、换票失败、MCP 握手失败）都会以**授权阶段 + 脱敏错误类别**显示，不伪报已连接；授权成功但握手失败时业务面板保持关闭并允许重试。所有错误都不包含授权码、令牌、密钥、verifier 或挑战原文。

切换配置或资源会关闭旧会话；已保存的授权仅用于原配置和原资源，令牌失效且无法刷新时会自动回到重新授权流程。清除授权会删除桌面磁盘或浏览器持久化令牌，并报告远端撤销为成功、失败或不支持；远端撤销失败也不会保留本地令牌。企业托管 OAuth（IdP、ID-JAG、私钥断言）不属于本应用范围，相关旧配置在迁移时清理并忽略。

#### 授权操作与验证清单

1. **Streamable HTTP**：在卡片首页添加或编辑服务器配置，填写服务器 URL，可按行添加自定义请求头名称和值。浏览器模式受 CORS 策略限制；协议内部的 JSON 与事件流响应均由同一 Streamable HTTP 客户端处理。
2. **OAuth**：服务器返回 401 时按 OAuth 2.1 自动发现授权服务器（含租户路径与 challenge `resource_metadata` 提示）、准备 PKCE、打开浏览器并等待回调；换票成功后自动完成 MCP 握手。手动 Authorization 请求头与 OAuth 自动授权互斥，其他自定义请求头可随请求发送。
3. **清除与重试**：删除配置会清理其本地授权。远端撤销状态会显示为成功、失败或不支持；撤销失败也不会保留本地令牌。

本机验证范围：自动化测试与构建用于检查代码路径；真实授权服务器、浏览器跨域策略和桌面系统浏览器回调需要在实际环境中单独验证。可用以下命令复现本地自动化验证：

```bash
cargo test --manifest-path src-tauri/Cargo.toml
cargo test -p mcp-core
npm run typecheck --prefix frontend
npm test --prefix frontend -- --run
npm run build --prefix frontend
```

## 🚀 快速上手

以下命令从仓库根目录执行，仅用于本地开发和打包。直接安装桌面版不需要 Node.js 或 Rust。

### 1. 环境准备

准备 Node.js 22、npm、稳定版 Rust 及对应平台的 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)，然后安装仓库中锁定的依赖（包括 Tauri CLI）：

```bash
npm ci
npm ci --prefix frontend
```

### 2. 启动桌面开发模式

```bash
npm run tauri -- dev
```

### 3. 为当前平台打包

```bash
npm run tauri -- build
```

默认安装包目录为 `target/release/bundle/`；指定 Rust target 时为 `target/<target>/release/bundle/`。

## 📝 更新日志

### v1.0.1（正式版）

- Windows x64 同时提供 MSI 安装版和免安装 EXE；Linux x64 提供 DEB；本版本暂停 macOS 构建。
- 下载文件名统一标明版本、系统和架构。

### v1.0.0（正式版）

- 编辑服务器时可逐行显示或隐藏敏感请求头；保存和删除确认流程保持不变。
- 更新了桌面应用图标和界面截图。

### v1.0.0-beta.1（预发布）

- 工作台可查看后端日志，并按日志级别筛选。
- 发布流程新增 Apple Silicon 和 Intel 两种 macOS 安装包，并在构建前校验应用版本与 Git 标签是否一致。

### 历史版本 (v0.0.9)

本次更新主要集中在**功能增强**与**工具执行稳定性**：

- **✨ 修复**：
    - 修复了“执行工具”按钮在处理整数或数字参数时可能无法响应的问题。
    - 修复了填写非必需 JSON 字段或可选参数时按钮状态异常的 Bug。
- **🏗️ 优化**：
    - 改进了工具执行过程中的错误处理与状态反馈。
    - 增强了前端参数校验逻辑的健壮性。

---

### 历史版本 (v0.0.8)

- **✨ 新增**：连接配置历史记录功能 (History Dropdown)。
- **🏗️ 调整**：默认服务器端口调整为 `8080`。
- **🎨 优化**：移除多主题切换，锁定为**亮色主题**以修复 Windows 渲染问题。
- **🐛 修复**：
    - 工具描述 Markdown 溢出导致窗口撑大。
    - 启动时偶发的白屏问题 (Missing import)。
    - Windows 下 `reqwest` 连接稳定性优化。

## 🔧 后端命令 (Tauri Commands)

Rust 端暴露了以下命令供前端透传调用：

- `connect_mcp(url, headers)`: 建立 MCP 连接。
- `list_tools()`: 获取工具列表。
- `list_resources()`: 获取资源列表。
- `list_prompts()`: 获取提示列表。
- `call_tool(name, args)`: 执行工具调用 (参数需符合 Schema)。


---

> **Note**: 本项目旨在提供一个轻量、现代化的 MCP 协议调试环境。欢迎提交 Issue 或 PR！

## 致谢

感谢 [MCP 官方 Inspector](https://github.com/modelcontextprotocol/inspector) 为本项目的工具、资源与提示词调试流程提供参考。感谢 [MCP Rust SDK（rmcp）](https://github.com/modelcontextprotocol/rust-sdk)、[Tauri](https://tauri.app/) 和 [Vue](https://vuejs.org/) 的维护者：本项目分别使用这些项目连接 MCP 服务器、构建桌面应用和实现调试界面。

感谢 [LINUX DO](https://linux.do/) 社区。

## 📄 作者与许可证

MCP Inspector 由 lujin 开发，源代码见 [GitHub 原仓库](https://github.com/lujin3/mcp-inspector)。

本项目采用 [MIT 许可证](./LICENSE)，允许使用、修改和分发，包括商业用途。分发本软件的副本或其实质性部分时，须保留原版权声明（Copyright © 2026 lujin）和许可声明。
