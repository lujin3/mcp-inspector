# MCP Inspector 前端

这是桌面应用与浏览器模式共用的 Vue 3 前端。连接会话状态由 `src/composables/useConnectionSession.ts` 管理；MCP 客户端统一从 `@/api/mcpApi` 导入。

在本目录运行：

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 按锁文件安装依赖 |
| `npm run dev` | 启动浏览器开发模式 |
| `npm run typecheck` | 检查 TypeScript 和 Vue 单文件组件（含模板） |
| `npm test` | 运行前端测试 |
| `npm run build` | 构建到 `dist/` |

桌面开发和打包步骤见[仓库 README](../README.md)。
