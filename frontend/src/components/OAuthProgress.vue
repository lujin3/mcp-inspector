<template>
  <dialog ref="panel" tabindex="-1" aria-labelledby="oauth-title" @cancel.prevent="$emit('background')">
    <h2 id="oauth-title">连接 {{ name }}</h2>
    <ol><li v-for="(label, i) in labels" :key="label" :class="phase(i)">
      <span class="step-icon" aria-hidden="true">{{ icons[phase(i)] }}</span><span class="sr">{{ meanings[phase(i)] }}：</span>{{ label }}
      <small v-if="i === 2 && step === 2 && !failure">已等待 {{ elapsed }}</small>
    </li></ol>
    <section v-if="step === 2 && !failure && url" class="help" aria-labelledby="oauth-help-title">
      <h3 id="oauth-help-title">没有看到授权页面？</h3>
      <div class="help-actions">
        <button type="button" @click="$emit('reopen')"><span aria-hidden="true">↗</span>重新打开授权页</button>
        <button type="button" @click="copy"><span aria-hidden="true">⧉</span>{{ copied ? '已复制' : '复制链接' }}</button>
      </div>
      <span role="status" :class="{ sr: !notice }">{{ notice || (copied ? '链接已复制' : '') }}</span>
    </section>
    <section v-if="failure"><p role="alert">{{ failure }}</p><button @click="details?.show(name, failure)">查看错误详情</button></section>
    <footer><template v-if="failure"><button @click="$emit('retry')">重试</button><button @click="$emit('reauthorize')">重新授权</button></template>
      <button type="button" @click="$emit('cancel')">取消</button>
      <button type="button" class="primary" @click="$emit('background')">后台运行</button></footer>
  </dialog>
  <ConnectionErrorDialog ref="details" />
</template>
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import ConnectionErrorDialog from './ConnectionErrorDialog.vue';
const props = defineProps<{ name:string; step:number; failure:string; url:string; since:number }>();
defineEmits(['retry','reauthorize','cancel','background','reopen']);
const labels = ['访问服务器，确认需要授权','获取授权配置','等待浏览器授权','换取访问令牌','建立 MCP 连接'];
const meanings = { done:'成功', current:'进行中', failed:'失败', pending:'等待' };
const icons = { done:'✓', current:'◌', failed:'×', pending:'○' };
const phase = (i:number) => i < props.step ? 'done' : i > props.step ? 'pending' : props.failure ? 'failed' : 'current';
const panel = ref<HTMLDialogElement|null>(null);
const details = ref<InstanceType<typeof ConnectionErrorDialog>|null>(null);
const notice = ref('');
const now = ref(Date.now());
const elapsed = computed(() => {const n=Math.max(0,Math.floor((now.value-props.since)/1000));return [Math.floor(n/60),n%60].map(x=>String(x).padStart(2,'0')).join(':');});
let clock:ReturnType<typeof setInterval>;
const copied = ref(false);
let resetCopy: ReturnType<typeof setTimeout>;
let disposed = false;
onMounted(() => {
  if (panel.value?.showModal) panel.value.showModal();
  else panel.value?.setAttribute('open', '');
  panel.value?.focus({ preventScroll: true });
  clock = setInterval(() => now.value = Date.now(), 1000);
});
onUnmounted(() => {
  disposed = true;
  clearInterval(clock);
  clearTimeout(resetCopy);
});
async function copy(event: MouseEvent) {
  const trigger = event.currentTarget as HTMLButtonElement;
  let success = false;
  try {
    await navigator.clipboard.writeText(props.url);
    success = true;
  } catch {
    if (disposed) return;
    const el = document.createElement('textarea');
    el.value = props.url;
    panel.value?.append(el);
    try {
      el.select();
      success = document.execCommand('copy');
    } catch { /* Show the same feedback when fallback copying is unavailable. */ }
    finally { el.remove(); trigger.focus({ preventScroll: true }); }
  }
  if (disposed) return;
  clearTimeout(resetCopy);
  copied.value = success;
  notice.value = success ? '' : '无法复制链接';
  if (success) resetCopy = setTimeout(() => { copied.value = false; }, 2000);
}
</script>
<style scoped>
dialog {
  box-sizing: border-box; width: min(480px, calc(100% - 32px)); max-width: none;
  max-height: calc(100dvh - 32px); overflow: auto; margin: auto; padding: 24px;
  border: 1px solid var(--border-subtle); border-radius: 16px;
  background: var(--bg-card); color: var(--text-primary); box-shadow: var(--shadow-md);
}
dialog:focus { outline: none; }
dialog::backdrop { background: color-mix(in srgb, var(--text-primary) 35%, transparent); }
h2 { font-size: 18px; overflow-wrap: anywhere; }
ol { display: grid; gap: 14px; list-style: none; margin: 20px 0; }
li { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; }
.step-icon { display: inline-grid; place-items: center; width: 1em; height: 1em; flex: none; }
.current .step-icon { -webkit-text-fill-color: transparent; width: 14px; height: 14px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; }
@media (prefers-reduced-motion: no-preference) {
  .current .step-icon { animation: spin 1s linear infinite; }
}
@keyframes spin { to { transform: rotate(360deg); } }
.done { color: var(--success); }
.failed { color: var(--error); }
.current { color: var(--primary-color); }
.pending, small { color: var(--text-secondary); }
small { margin-left: auto; font-variant-numeric: tabular-nums; }
button { cursor: pointer; border: 1px solid var(--border-subtle); border-radius: 7px; padding: 7px 12px; background: var(--bg-card); color: var(--text-primary); }
.help { padding: 12px 16px; background: var(--bg-primary); border: 1px solid var(--border-subtle); border-radius: 10px; }
.help h3 { color: var(--text-secondary); font-size: 18px; font-weight: 600; }
.help-actions { display: flex; flex-wrap: wrap; gap: 4px 20px; margin-top: 6px; }
.help-actions button { display: inline-flex; align-items: center; gap: 5px; background: transparent; border: 0; padding: 2px 0; color: var(--primary-color); }
.help-actions button:hover { text-decoration: underline; text-underline-offset: 3px; }
footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--border-subtle); }
.primary { color: var(--on-primary); background: var(--primary-color); border-color: var(--primary-color); }
.primary:hover { background: var(--primary-hover); }
.sr { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
</style>
