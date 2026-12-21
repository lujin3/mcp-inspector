<template>
  <header class="header">
    <div class="header-inner">
      <!-- Logo & Brand -->
      <div class="brand">
        <div class="logo">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
            <path d="M12 22V12"/>
            <path d="M3.3 7L12 12l8.7-5"/>
          </svg>
        </div>
        <div class="brand-text">
          <h1>MCP Inspector</h1>
          <div class="brand-meta">
            <span class="version">v0.0.9</span>
            <span class="author">by lujin</span>
          </div>
        </div>
      </div>

    </div>
  </header>
</template>

<script setup lang="ts">
</script>

<style scoped>
.header {
  background: var(--bg-card);
  border-bottom: 1px solid var(--border-subtle);
  backdrop-filter: blur(20px);
  position: sticky;
  top: 0;
  z-index: 100;
  box-shadow: var(--shadow-sm);
}

.header-inner {
  max-width: 1920px;
  margin: 0 auto;
  padding: 16px 24px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.brand {
  display: flex;
  align-items: center;
  gap: 14px;
}

.logo {
  width: 48px;
  height: 48px;
  background: var(--primary-gradient);
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
  color: white;
  box-shadow: 0 4px 16px rgba(139, 92, 246, 0.3);
  transition: transform var(--transition-normal), box-shadow var(--transition-normal);
}

.logo:hover {
  transform: scale(1.05);
  box-shadow: 0 6px 24px rgba(139, 92, 246, 0.4);
}

.brand-text h1 {
  font-size: 1.35rem;
  font-weight: 700;
  margin: 0;
  background: var(--primary-gradient);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
  letter-spacing: -0.02em;
}

.brand-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.version {
  font-size: 0.75rem;
  color: var(--text-muted);
  font-weight: 500;
  background: rgba(139, 92, 246, 0.05);
  padding: 1px 6px;
  border-radius: 4px;
}

/* Light theme overrides removed as they are now default */

.author {
  font-size: 0.7rem;
  color: var(--text-dim);
  font-style: italic;
  opacity: 0.8;
}

@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.5; transform: scale(0.9); }
}
</style>
