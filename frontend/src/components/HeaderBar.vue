<template>
  <header class="header" :class="{ 'workspace-topbar': props.context === 'inspector' }">
    <div class="header-inner">
      <div class="brand">
        <div class="logo" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z"/>
            <path d="m4.5 7.8 7.5 4.3 7.5-4.3M12 12.1V21"/>
          </svg>
        </div>
        <div class="brand-text">
          <h1>MCP Inspector</h1>
        </div>
      </div>
      <p class="page-context">{{ context }}</p>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(defineProps<{
  context?: 'home' | 'connection' | 'inspector';
  serverName?: string;
}>(), { context: 'home', serverName: '' });

const context = computed(() => {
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
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--brand-ink);
  background: var(--brand-fill);
  border: 1px solid color-mix(in srgb, var(--primary-color) 45%, transparent);
  border-radius: 9px;
  flex-shrink: 0;
}

.brand-text h1 {
  margin: 0;
  font-size: 1.02rem;
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.page-context {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  font-family: var(--font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 640px) {
  .header-inner { padding: 0 16px; min-height: 54px; }
  .page-context { display: none; }
}
</style>
