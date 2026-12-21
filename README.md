# MCP Inspector

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Version](https://img.shields.io/badge/version-0.0.9-green.svg)
![Tauri](https://img.shields.io/badge/Tauri-v2-orange.svg)
![Vue](https://img.shields.io/badge/Vue-3-success.svg)

**MCP Inspector** 是基于 **Tauri 2 + Vue 3** 重构的 MCP (Model Context Protocol) 调试工具。前端通过 Vue 3 构建响应式界面，后端利用 Rust (Tauri) 与 `rmcp` 客户端实现高效稳定的协议交互。

---

## ✨ 核心特性

- **🔌 连接管控**
  - 支持自定义服务器 URL（默认 `http://localhost:8080/mcp`）与请求头。
  - **历史记录**：自动保存最近的连接配置，支持一键回填，提升调试效率。
  - **状态实时同步**：顶部状态栏实时反馈连接健康状况。

- **🛠️ 工具调试**
  - **动态表单**：基于 `input_schema` 自动生成校验表单，拒绝手动构造 JSON 的繁琐。
  - **Markdown 渲染**：工具描述与长文本结果支持 Markdown 优美展示。
  - **结果内嵌**：执行结果直接在卡片内展示，无需跳转，反馈链路更短。

- **📦 资源与提示**
  - 提供 **Resources** 与 **Prompts** 的独立视图，支持快速查阅与检索。

- **🎨 视觉体验**
  - **单一亮色主题**：精心调优的清爽亮色界面（Light Mode Only），彻底解决 Windows 下 WebView2 滚动条渲染伪影问题。
  - **侧边栏布局**：左侧统一管理连接与日志，右侧专注内容探索，大屏（1920px）适配更佳。

## 📸 界面预览

<div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px;">
  <img src="./images/ScreenShot_2026-01-04_162901_472.png" alt="Connection & History" style="border-radius: 8px; border: 1px solid #eee;">
  <img src="./images/ScreenShot_2026-01-04_163007_370.png" alt="Tool Inspection" style="border-radius: 8px; border: 1px solid #eee;">
  <img src="./images/ScreenShot_2026-01-04_163040_863.png" alt="Resources & Prompts" style="border-radius: 8px; border: 1px solid #eee;">
</div>


## 📂 目录结构

| 目录 | 说明 |
| :--- | :--- |
| `frontend/` | **Vue 3 + Vite** SPA 前端。负责 UI 渲染，通过 `@tauri-apps/api` 调用后端命令。 |
| `src-tauri/` | **Tauri 2 Rust** 后端。封装 MCP 通信逻辑，桥接前端与 `rmcp` 客户端。 |
| `Cargo.toml` | Rust workspace，包含 `mcp-core` 与 Tauri 应用 crate。 |

## 传输与平台支持

应用仅连接 **Streamable HTTP** MCP 服务器。Tauri 桌面与浏览器均支持该传输；浏览器直连受资源服务器 CORS 与服务器配置限制。Streamable HTTP 的 JSON 响应与 `text/event-stream` 事件流均属于同一传输协议。

## OAuth 授权说明

授权完全由 Streamable HTTP 的 401 响应自动触发：连接受保护服务器时，应用自动完成授权服务器发现、PKCE 事务、打开浏览器、等待回调、换票和 MCP 握手。**连接界面不提供任何 OAuth 参数输入，也没有手动授权启动按钮**；手动 Authorization 请求头与 OAuth 自动授权互斥。

### 桌面 OAuth

桌面授权由系统浏览器完成，回调使用本机 loopback 地址（默认 `http://127.0.0.1:6274/oauth/callback`）。客户端身份按预注册、CIMD、动态客户端注册（DCR）顺序自动取得；授权服务器需支持 Authorization Code + PKCE S256。令牌保存在系统钥匙串，系统存储不可用时仅驻留进程内存并明确提示；密钥材料不进入 Vue 状态、历史、日志或 IPC payload。桌面回调端口被占用或浏览器无法打开时，以脱敏错误类别结束并允许重试。

### 浏览器 OAuth

浏览器模式只支持当前页面顶层跳转、同源 `/oauth/callback` 回调和公开客户端。客户端身份按预注册公开 client ID、CIMD、DCR 顺序自动取得。浏览器事务只保存在当前标签页的 `sessionStorage`，访问令牌仅驻留内存；资源服务器和授权服务器必须允许当前页面所需的 CORS 请求——CORS 被拒绝时连接以脱敏的发现失败类别结束，这是浏览器环境的实际限制而非缺陷。浏览器不接受 client secret 或手动 Authorization header 叠加 OAuth。

### 失败诊断

自动流程任一阶段失败（无有效 401 挑战、发现元数据不安全或不可达、注册不可用、回调超时/state 不符、换票失败、MCP 握手失败）都会以**授权阶段 + 脱敏错误类别**显示，不伪报已连接；授权成功但握手失败时业务面板保持关闭并允许重试。所有错误都不包含授权码、令牌、密钥、verifier 或挑战原文。

切换配置或资源会关闭旧会话并重新授权。清除授权会先删除本地状态并报告远端撤销为成功、失败或不支持；远端撤销失败也不会保留本地令牌。企业托管 OAuth（IdP、ID-JAG、私钥断言）不属于本应用范围，相关旧配置在迁移时清理并忽略。

#### 授权操作与验证清单

1. **Streamable HTTP**：连接配置填写服务器 URL，可选添加普通请求头。浏览器模式受 CORS 策略限制；协议内部的 JSON 与事件流响应均由同一 Streamable HTTP 客户端处理。
2. **OAuth**：服务器返回 401 时按 OAuth 2.1 自动发现授权服务器（含租户路径与 challenge `resource_metadata` 提示）、准备 PKCE、打开浏览器并等待回调；换票成功后自动完成 MCP 握手。OAuth 与手动请求头不能同时使用。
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

### 1. 环境准备

- **Node.js** (推荐 LTS) + npm/yarn/pnpm
- **Rust Toolchain** (Stable)
- **Tauri CLI**: `cargo install tauri-cli`
- **Linux 依赖** (仅 Linux): `sudo apt install libwebkit2gtk-4.1-dev`

### 2. 开发模式

```bash
cd frontend
npm install
npm run tauri
```

> 此命令将启动 Vite 开发服务器 (localhost:5173) 并自动打开 Tauri 桌面窗口，支持热更新。

### 3. 构建发布

```bash
cd frontend
npm run build
cd ../src-tauri
cargo tauri build
```

> 构建产物位于 `src-tauri/target/release/bundle`。

## 📝 更新日志 (v0.0.9)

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

## 📄 License

本项目基于 [MIT License](./LICENSE) 开源。
