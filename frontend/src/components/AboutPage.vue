<template>
  <main class="about-page">
    <section class="about-hero">
      <img class="about-logo" src="/mcp-inspector-icon.png" alt="" />
      <h1>MCP Inspector</h1>
      <p class="about-tagline">MCP 服务器调试与 Agent 对话工作台</p>
      <span class="about-version">版本 {{ version }}</span>
    </section>

    <section class="about-card">
      <h2>项目链接</h2>
      <a v-for="link in links" :key="link.url" class="about-link" :href="link.url" target="_blank" rel="noopener noreferrer">
        <span class="about-link-text"><strong>{{ link.title }}</strong><small>{{ link.url }}</small></span>
        <span aria-hidden="true">↗</span>
      </a>
    </section>

    <section class="about-card">
      <h2>技术栈</h2>
      <div class="about-tags">
        <span v-for="tech in stack" :key="tech">{{ tech }}</span>
      </div>
      <p class="about-note">协议协商支持 MCP 2026-07-28 / 2025-11-25，可回退旧版本服务器；传输为 Streamable HTTP。</p>
    </section>

    <section class="about-card">
      <h2>致谢</h2>
      <p>感谢 MCP 官方 Inspector 为本项目的工具、资源与提示词调试流程提供参考。感谢 MCP Rust SDK（rmcp）、Tauri 和 Vue 的维护者：本项目分别使用这些项目连接 MCP 服务器、构建桌面应用和实现调试界面。</p>
      <p>感谢 <a href="https://linux.do" target="_blank" rel="noopener noreferrer">LINUX DO</a> 社区。</p>
    </section>

    <footer class="about-footer">MIT License · Copyright © 2026 lujin</footer>
  </main>
</template>

<script setup lang="ts">
import { version } from '../../../src-tauri/tauri.conf.json'

const links = [
  { title: 'GitHub 仓库', url: 'https://github.com/lujin3/mcp-inspector' },
  { title: '下载发布版', url: 'https://github.com/lujin3/mcp-inspector/releases' },
  { title: '反馈问题', url: 'https://github.com/lujin3/mcp-inspector/issues' },
]
const stack = ['Tauri 2', 'Vue 3', 'Rust', 'rmcp', 'Rig']
</script>

<style scoped>
.about-page { max-width: 680px; margin: 0 auto; padding: 40px 24px 56px; display: grid; gap: 18px; }
.about-hero { text-align: center; display: grid; justify-items: center; gap: 8px; padding: 16px 0 6px; }
.about-logo { width: 84px; height: 84px; border-radius: 22px; box-shadow: 0 10px 28px rgba(37, 99, 235, .28); }
.about-hero h1 { margin: 6px 0 0; font-size: 30px; letter-spacing: -.01em; }
.about-tagline { margin: 0; color: var(--muted, #64748b); }
.about-version { margin-top: 6px; padding: 4px 14px; border-radius: 999px; background: var(--chip, #e8effd); color: var(--blue, #2563eb); font-size: 13px; font-weight: 700; }
.about-card { border: 1px solid var(--line, #e2e8f0); border-radius: 18px; background: var(--card, #fff); padding: 20px 22px; box-shadow: 0 1px 4px rgba(15, 23, 42, .05); }
.about-card h2 { margin: 0 0 14px; font-size: 16px; }
.about-card p { margin: 0 0 10px; line-height: 1.7; color: var(--ink, #0f172a); }
.about-card p:last-child { margin-bottom: 0; }
.about-link { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border: 1px solid var(--line, #e2e8f0); border-radius: 12px; color: inherit; text-decoration: none; margin-bottom: 10px; transition: border-color .15s, background .15s; }
.about-link:last-child { margin-bottom: 0; }
.about-link:hover { border-color: var(--blue, #2563eb); background: var(--chip, #e8effd); }
.about-link-text { display: grid; gap: 2px; }
.about-link-text small { color: var(--muted, #64748b); font-family: Consolas, monospace; }
.about-tags { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.about-tags span { padding: 5px 13px; border-radius: 999px; background: var(--chip, #e8effd); color: var(--blue, #2563eb); font-size: 13px; font-weight: 600; }
.about-note { color: var(--muted, #64748b) !important; font-size: 13.5px; }
.about-footer { text-align: center; color: var(--muted, #64748b); font-size: 13px; }
</style>
