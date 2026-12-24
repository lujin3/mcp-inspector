# MCP Inspector

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Version](https://img.shields.io/badge/version-1.1.0-blue.svg)
![Tauri](https://img.shields.io/badge/Tauri-v2-orange.svg)
![Vue](https://img.shields.io/badge/Vue-3-success.svg)
![Rust](https://img.shields.io/badge/Rust-2024-dea584.svg)

**MCP Inspector** 是基于 **Tauri 2 + Vue 3 + Rust** 的 MCP（Model Context Protocol）调试工作台：连接 Streamable HTTP MCP 服务器，调试 Tools / Resources / Prompts，并内置基于 [Rig](https://github.com/0xPlaygrounds/rig) 的 **Agent 对话调试**——把多个 MCP 服务器的工具直接绑定到对话里，让模型真实调用验证。


---

## ✨ 核心特性

### 🔌 MCP 调试工作台
- **卡片首页**：管理多个 Streamable HTTP MCP 服务器配置，搜索、新增、编辑、排序、确认删除（最多 10 个）。
- **协议协商**：基于官方 Rust SDK `rmcp`，优先 2026-07-28 / 2025-11-25，可回退 2025-06-18 / 2025-03-26 旧服务器。
- **工具调试**：按 `input_schema` 自动生成校验表单，Markdown 渲染描述与结果，结果卡片内嵌展示。
- **资源与提示**：Resources / Prompts 独立视图，快速查阅检索。
- **OAuth 自动授权**：401 触发自动发现 + PKCE，桌面走系统浏览器 loopback 回调，令牌本地持久化与自动刷新；手动 Authorization 与 OAuth 互斥。
- **活动日志**：按配置保存、级别筛选，重启后继续显示。

### 💬 Agent 对话调试
- **多服务器绑定**：对话设置里卡片勾选多个 MCP 服务器，工具全部动态绑定到 Agent；同名工具按服务器路由，调用卡片标注来源、状态与耗时，参数/结果可展开复制。
- **模型配置管理**：独立页面管理模型端点（OpenAI Chat Completions / Responses / Anthropic Messages 自动识别），自动发现模型列表、连通性测试，密钥安全存储、编辑时可沿用。
- **对话历史**：本地持久化，行内重命名/删除确认；历史会话绑定原模型与端点，防数据串发。
- **流式与停止**：流式文本、工具调用实时状态、停止生成、回到最新。
- **设置栏可收起**，服务器状态徽章（可用/失败/未加载）与已选工具汇总。

### 🖥️ 桌面体验
- **托盘驻留**：关闭窗口最小化到系统托盘，后台保持连接。
- **统一 UI 设计**：左侧模块导航（MCP / 对话调试 / 模型管理 / 关于，可收起）、毛玻璃顶栏、卡片化布局、状态点光晕，亮/暗主题跟随系统。

## 📸 界面预览

| MCP 服务器 | 服务器工作区 |
| :---: | :---: |
| ![MCP 服务器卡片首页](./images/ui-servers.svg) | ![服务器工作区](./images/ui-workspace.svg) |
| 卡片管理多个服务器，状态徽章一目了然 | Tools / Resources / Prompts 调试与活动日志 |
| **Agent 对话调试** | **模型管理** |
| ![Agent 对话调试](./images/ui-chat.svg) | ![模型管理](./images/ui-models.svg) |
| 多服务器绑定、工具调用卡片、设置可收起 | 模型端点配置、发现与连通性测试 |

## 📥 下载安装包

在 [GitHub Releases](https://github.com/lujin3/mcp-inspector/releases) 展开 **Assets**，按系统选择（以 v1.1.0 为例）：

| 系统 / 类型 | 下载文件名 |
| --- | --- |
| Windows x64 · 安装版 | `mcp-inspector-1.1.0-windows-x64.msi` |
| Windows x64 · 免安装版 | `mcp-inspector-1.1.0-windows-x64.exe` |
| Debian / Ubuntu x64 | `mcp-inspector-1.1.0-linux-x64.deb` |

本版本暂不提供 macOS 安装包。Windows 免安装版需系统已有 Microsoft Edge WebView2 Runtime，缺失时改用 MSI。推送版本标签后，Windows 与 Linux 三个发布文件全部构建成功才会公开正式版；手动运行工作流只生成构建产物。

## 🏗️ 架构

```
┌──────────────────────────── Tauri 桌面应用 ────────────────────────────┐
│  Vue 3 前端                                                           │
│  模块导航 ─ MCP 工作台（工具/资源/提示词/日志）                          │
│           ├ 对话调试（历史 / 对话 / 设置三栏）                           │
│           └ 模型管理（端点配置 / 发现 / 测试）                           │
│        │ Tauri Commands + IPC Channel（流式事件）                       │
│  Rust 后端                                                            │
│  ├─ crates/mcp-core       MCP 客户端：协议协商、OAuth、会话与订阅        │
│  ├─ crates/agent-runtime  Rig Agent 运行时：多服务器工具绑定、路由、     │
│  │                        调用记录、流式事件、停止控制                   │
│  ├─ crates/rig-gate       Rig 路由验证测试                              │
│  └─ src-tauri             应用壳：命令桥接、模型配置、托盘驻留           │
└───────────────────────────────────────────────────────────────────────┘
         │ Streamable HTTP（JSON / SSE）        │ OpenAI 兼容 / Anthropic
         ▼                                      ▼
   MCP 服务器（多个）                       模型服务端点
```

- Agent 引擎为 Rig（`rig-agent` / `rig-core` 0.42），自建层负责 MCP 工具动态绑定、多服务器路由信封、调用记录与流式事件映射。
- 传输仅支持 **Streamable HTTP**；浏览器模式受 CORS 限制。

## 📂 目录结构

| 目录 | 说明 |
| :--- | :--- |
| `frontend/` | Vue 3 + Vite 前端，`@tauri-apps/api` 调用后端 |
| `src-tauri/` | Tauri 2 应用壳与命令桥接、模型配置、托盘 |
| `crates/mcp-core/` | MCP 客户端核心（协议协商、OAuth、会话） |
| `crates/agent-runtime/` | Rig Agent 对话运行时 |
| `crates/rig-gate/` | Rig 路由验证 |
| `images/` | 界面截图 |

## 🚀 本地开发

准备 Node.js 22、npm、稳定版 Rust 及 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)：

```bash
npm ci
npm ci --prefix frontend
npm run tauri -- dev      # 桌面开发模式
npm run tauri -- build    # 为当前平台打包，产物在 target/release/bundle/
```

验证命令：

```bash
cargo test --manifest-path src-tauri/Cargo.toml
cargo test -p mcp-core
cargo test -p agent-runtime
npm run typecheck --prefix frontend
npm test --prefix frontend -- --run
npm run build --prefix frontend
```

## 🔐 安全说明

- 自定义请求头随配置保存在本机；地址中的凭据、敏感查询参数、OAuth 令牌不进入配置、日志或导出内容。
- OAuth 令牌明文 JSON 保存在应用数据目录 `credentials/`（Unix 权限 `0600`/`0700`），仅依赖当前用户权限，不加密；密钥不进入 Vue 状态、日志或 IPC payload。
- 模型 API 密钥同理本地保存；对话页明确提示「数据发送至」端点与工具自动调用范围。
- 企业托管 OAuth（IdP、ID-JAG、私钥断言）不在本应用范围。

## 📝 更新日志

### v1.1.0
- 新增 Rig Agent 对话调试：多 MCP 服务器卡片勾选绑定、工具调用卡片、流式与停止、对话历史行内重命名/删除。
- 新增模型管理：端点配置、模型发现与测试、接口格式自动识别。
- 新增桌面托盘驻留；全项目 UI 统一美化（导航、顶栏、卡片、状态徽章）。

### v1.0.1（正式版）
- Windows x64 提供 MSI 安装版与免安装 EXE，Linux x64 提供 DEB，暂停 macOS 构建；文件名标明版本、系统与架构。

### v1.0.0（正式版）
- 编辑服务器可逐行显示/隐藏敏感请求头；更新应用图标与界面截图。

## 🙏 致谢

感谢 MCP 官方 Inspector 为本项目的工具、资源与提示词调试流程提供参考。感谢 MCP Rust SDK（rmcp）、Tauri 和 Vue 的维护者：本项目分别使用这些项目连接 MCP 服务器、构建桌面应用和实现调试界面。

感谢 [LINUX DO](https://linux.do) 社区。

## 致谢

感谢 [MCP 官方 Inspector](https://github.com/modelcontextprotocol/inspector) 为本项目的工具、资源与提示词调试流程提供参考。感谢 [MCP Rust SDK（rmcp）](https://github.com/modelcontextprotocol/rust-sdk)、[Tauri](https://tauri.app/) 和 [Vue](https://vuejs.org/) 的维护者：本项目分别使用这些项目连接 MCP 服务器、构建桌面应用和实现调试界面。

感谢 [LINUX DO](https://linux.do/) 社区。

## 📄 作者与许可证

MCP Inspector 由 lujin 开发，源代码见 [GitHub 仓库](https://github.com/lujin3/mcp-inspector)。

本项目采用 [MIT 许可证](./LICENSE)，允许使用、修改和分发，包括商业用途。分发时须保留原版权声明（Copyright © 2026 lujin）和许可声明。
