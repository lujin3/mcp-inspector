<template>
  <header class="header" :class="{ 'workspace-topbar': props.context === 'inspector' }">
    <div class="header-inner">
      <div class="brand">
        <img class="logo" src="/mcp-inspector-icon.png" alt="" />
        <div class="brand-text">
          <h1>MCP Inspector</h1>
        </div>
      </div>
      <div class="header-actions"><p class="page-context">{{ context }}</p><slot /></div>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(defineProps<{
  context?: 'agent' | 'home' | 'connection' | 'inspector';
  serverName?: string;
}>(), { context: 'home', serverName: '' });

const context = computed(() => {
  if (props.context === 'agent') return '对话调试';
  if (props.context === 'inspector') return props.serverName ? `${props.serverName} · 调试工作区` : '调试工作区';
  if (props.context === 'connection') return '连接中';
  return '服务器配置';
});
</script>

<style scoped>
.header {
  position: sticky;
  top: 0;
  z-index: 100;
  background: var(--bg-card);
  border-bottom: 1px solid var(--border-subtle);
}

/* Let the result pane use the full viewport while scrolling. */
.workspace-topbar { position:static; }

.header-inner {

  margin: 0 auto;
  min-height: 60px;
  padding: 0 32px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 18px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.logo {
  width: 34px;
  height: 34px;
  display: block;
  border-radius: 9px;
  flex-shrink: 0;
}

.brand-text h1 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.header-actions { display: flex; gap: 16px; align-items: center; }
.page-context {
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
  font-family: var(--font-sans);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 640px) {
  .header-inner { padding: 0 16px; min-height: 54px; }
  .page-context { display: none; }
}

.header{background:color-mix(in srgb,var(--bg-card) 86%,transparent);backdrop-filter:blur(12px)}
.logo{border-radius:10px;box-shadow:0 4px 12px color-mix(in srgb,var(--primary-color) 28%,transparent)}

</style>
