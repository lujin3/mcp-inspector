# Rig 本地协议门禁

在工作区根目录运行：

    cargo test --locked -p rig-gate --test routing

固定 rig-core 和 rig-agent 0.42.0，已在 Rust 1.92 编译。两个独立的回环 HTTP MCP 协议桩各提供 search；通过 mcp-core 发现工具并按绑定连接执行。模型桩分别使用 Chat Completions 和 Messages 格式，只接受测试密钥和模型名。测试不读取真实模型密钥，不会向外部模型发送请求。

断言涵盖：每台服务器收到一次带有独立参数的请求、结果进入下一次模型请求、同轮单个工具失败不冒充成功、模型 401 时不派发工具。模型选取工具是脚本化的；门禁不验证真实模型质量、流式协议、OAuth 或桌面 UI。首次执行需下载 Cargo 依赖。
