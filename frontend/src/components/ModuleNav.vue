<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';

const viewport = window.matchMedia?.('(max-width: 1024px)');
const compact = ref(viewport?.matches ?? false);
const manualCollapsed = ref<boolean>();
const collapsed = computed(() => manualCollapsed.value ?? compact.value);
const toggleLabel = computed(() => collapsed.value ? '展开侧栏' : '收起侧栏');
function syncWidth(event: MediaQueryListEvent) { compact.value = event.matches; }
onMounted(() => viewport?.addEventListener?.('change', syncWidth));
onUnmounted(() => viewport?.removeEventListener?.('change', syncWidth));

const props = defineProps<{ section: string; desktop: boolean }>();
defineEmits<{ select: [id: string] }>();

const modules = [
  { id: 'inspector', name: 'MCP', path: 'M3 4h18v7H3z M3 14h18v6H3z M6 7.5h2 M6 17h2' },
  { id: 'chat', name: '对话调试', desktopOnly: true, path: 'M4 4h16v12H9l-5 4z M8 8h8 M8 12h5' },
  { id: 'models', name: '模型管理', desktopOnly: true, path: 'm12 3 9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5' },
  { id: 'about', name: '关于', path: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 11v5 M12 7.5v.1' },
];
</script>

<template>
  <nav class="module-nav" :class="{ collapsed }" aria-label="应用模块">
    <div class="nav-brand">
      <template v-if="!collapsed"><img src="/mcp-inspector-icon.png" alt="" /><span>Inspector</span></template>
      <button class="nav-toggle" type="button" :aria-label="toggleLabel" :title="toggleLabel"
        :aria-expanded="!collapsed" @click="manualCollapsed = !collapsed">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="2.5" y="4" width="19" height="16" rx="2.5" />
          <path d="M9 4v16" />
          <path :d="collapsed ? 'm14 9 3 3-3 3' : 'm17 9-3 3 3 3'" />
        </svg>
      </button>
    </div>
    <button v-for="m in modules.filter(item => !item.desktopOnly || props.desktop)" :key="m.id"
      type="button" :data-module="m.id" :title="m.name" :aria-label="m.name"
      :aria-current="props.section === m.id ? 'page' : undefined"
      :data-testid="m.id === 'chat' ? 'agent-navigation' : undefined" @click="$emit('select', m.id)">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="m.path" /></svg>
      <span v-if="!collapsed">{{ m.name }}</span>
    </button>
  </nav>
</template>

<style scoped>
.module-nav {
  position: sticky; top: 0; align-self: start; height: 100dvh; overflow-y: auto;
  width: 11rem; padding: 0 .65rem .8rem; display: flex; flex-direction: column; gap: .25rem;
  border-right: 1px solid var(--border-subtle); background: var(--bg-card);
}
.nav-brand { min-height: 60px; display: flex; align-items: center; gap: .6rem; padding: 0 .45rem; margin-bottom: 1.4rem; font-size: 1.04rem; font-weight: 650; letter-spacing: -.025em; }
.nav-brand img { width: 30px; height: 30px; }
.module-nav button { display: flex; align-items: center; gap: .65rem; min-height: 40px; padding: .55rem .65rem; border: 0; border-radius: 8px; background: transparent; color: var(--text-secondary); font: inherit; font-size: .875rem; text-align: left; cursor: pointer; }
.module-nav svg { width: 18px; height: 18px; flex: none; }
.module-nav button:hover { background: var(--workspace-chip); }
.module-nav button[aria-current] { color: var(--primary-color); font-weight: 650; background: var(--primary-soft); }
.module-nav button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
.module-nav > button:last-child { margin-top: auto; }
.module-nav .nav-toggle { margin-inline-start:auto; justify-content:center; min-width:28px; min-height:32px; padding:2px; font-size:18px; }
.module-nav.collapsed { width:3.5rem; padding-inline:.4rem; }
.collapsed .nav-brand, .collapsed > button { justify-content:center; padding-inline:0; }
.collapsed .nav-toggle { width:100%; margin:0; }

.module-nav{background:linear-gradient(180deg,color-mix(in srgb,var(--primary-color) 5%,var(--bg-card)),var(--bg-card) 240px)}
.module-nav button{border-radius:10px}
.module-nav button[aria-current]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--primary-color) 25%,transparent)}
.nav-brand img{border-radius:8px;box-shadow:0 3px 10px color-mix(in srgb,var(--primary-color) 28%,transparent)}


.module-nav{padding-inline:.75rem;gap:.375rem}
.module-nav button{position:relative;min-height:44px;border-radius:12px;transition:background .15s,color .15s,transform .15s}
.module-nav button svg{width:20px;height:20px;padding:5px;border-radius:9px;background:var(--workspace-chip);color:var(--text-secondary);transition:background .15s,color .15s}
.module-nav button:hover{transform:translateX(2px)}
.module-nav button:hover svg{color:var(--text-primary)}
.module-nav button[aria-current]{background:linear-gradient(90deg,var(--primary-soft),transparent)}
.module-nav button[aria-current]::before{content:"";position:absolute;left:-.75rem;top:10px;bottom:10px;width:4px;border-radius:0 4px 4px 0;background:var(--primary-color)}
.module-nav button[aria-current] svg{background:var(--primary-color);color:var(--on-primary);box-shadow:0 4px 10px color-mix(in srgb,var(--primary-color) 30%,transparent)}
.module-nav.collapsed button:hover{transform:none}
.module-nav.collapsed button[aria-current]::before{left:-.4rem}
.module-nav .nav-toggle{min-width:36px;min-height:36px;border-radius:10px}
.module-nav .nav-toggle svg{width:24px;height:24px;padding:0;border-radius:0;background:transparent;color:var(--text-secondary)}
.module-nav .nav-toggle:hover svg{color:var(--primary-color)}

/* 左侧菜单统一尺寸：品牌/菜单行高与图标对齐 */
.module-nav{width:11.5rem;padding-inline:.75rem;gap:.375rem}
.nav-brand{min-height:56px;margin-bottom:.9rem;padding:0 .375rem;gap:.625rem}
.nav-brand img{width:32px;height:32px;border-radius:10px}
.module-nav>button{min-height:46px;padding:.5rem .625rem;gap:.75rem;font-size:.9375rem;border-radius:12px}
.module-nav>button svg{width:30px;height:30px;padding:6px;border-radius:10px;box-sizing:border-box}
.module-nav .nav-toggle{min-width:36px;min-height:36px}
.module-nav .nav-toggle svg{width:24px;height:24px;padding:0}
.module-nav.collapsed{width:4.25rem;padding-inline:.625rem}
.module-nav.collapsed>button{justify-content:center;padding-inline:0}

/* 左侧菜单收紧 */
.module-nav{width:10rem;padding-inline:.625rem}
.nav-brand{min-height:52px;margin-bottom:.75rem}
.nav-brand img{width:28px;height:28px;border-radius:9px}
.module-nav>button{min-height:42px;padding:.4375rem .5625rem;gap:.625rem;font-size:.875rem}
.module-nav>button svg{width:26px;height:26px;padding:5px;border-radius:8px}
.module-nav .nav-toggle{min-width:32px;min-height:32px}
.module-nav .nav-toggle svg{width:21px;height:21px}
.module-nav.collapsed{width:3.75rem;padding-inline:.5rem}

/* 品牌行防溢出：收起图标完整显示 */
.nav-brand{gap:.5rem;padding:0 .25rem;font-size:.95rem}
.nav-brand img{flex:none}
.nav-brand span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.module-nav .nav-toggle{flex:none;margin-inline-start:auto}

/* 品牌文字完整显示 */
.module-nav{width:10.75rem}
.nav-brand img{width:26px;height:26px}
.nav-brand{font-size:.9rem;gap:.4375rem}
</style>
