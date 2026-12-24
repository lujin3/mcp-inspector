<script setup lang="ts">
import { computed, ref } from 'vue';
import type { CallRecord } from '../api/agentApi';

const props = defineProps<{ call: CallRecord & { durationMs?: number }; server: string }>();
const labels = { proposed:'已提议', dispatched:'执行中', succeeded:'成功', failed:'失败', cancelled:'已取消', outcome_unknown:'结果未知' };
function format(value: unknown, isParams = false): string {
  if (value == null || (isParams && typeof value === 'string' && !value.trim())) return '无';
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return value as string; }
  }
  if (isParams && (value == null || (typeof value === 'object' && !Object.keys(value).length))) return '无';
  return JSON.stringify(value, null, 2);
}
const params = computed(() => format(props.call.arguments, true));
const result = computed(() => format(props.call.result));
const duration = computed(() => {
  const ms = props.call.durationMs;
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms + ' ms' : '';
});
const copyStatus = ref('');
async function copyResult() {
  try { await navigator.clipboard.writeText(result.value); copyStatus.value = '已复制'; }
  catch { copyStatus.value = '复制失败，请手动复制'; }
}
</script>

<template>
  <details class="call" :open="call.status === 'failed'">
    <summary>
      <span class="dot" :class="call.status" aria-hidden="true"></span>
      <code :title="call.tool">{{call.tool}}</code>
      <span class="call-server" :title="server">{{server}}</span>
      <span class="trailing"><span :class="{failure:call.status==='failed'}">{{ labels[call.status] }}</span><small v-if="duration">{{duration}}</small><span class="arrow" aria-hidden="true">›</span></span>
    </summary>
    <div class="body">
      <div><h4>参数</h4><pre tabindex="0" aria-label="调用参数">{{params}}</pre></div>
      <div v-if="call.result != null">
        <div class="result-heading"><h4>结果</h4><small role="status">{{copyStatus}}</small>
          <button type="button" title="复制结果" aria-label="复制结果" @click="copyResult">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h3"/></svg>
          </button>
        </div>
        <pre tabindex="0" aria-label="调用结果">{{result}}</pre>
      </div>
      <div class="id" :title="call.callId"><span>调用 ID：</span><code>{{call.callId.slice(0,-8)}}</code><code>{{call.callId.slice(-8)}}</code></div>
    </div>
  </details>
</template>

<style scoped>
.call { border:var(--chat-hairline); border-radius:var(--radius-md); background:var(--bg-card); box-shadow:var(--shadow-sm); min-width:0; }
.call + .call { margin-top:4px; }
.call:last-of-type { margin-bottom:8px; }
summary { box-sizing:border-box; display:flex; align-items:center; gap:8px; min-height:var(--chat-control); padding:0 12px; cursor:pointer; list-style:none; border-radius:inherit; }
summary::-webkit-details-marker { display:none; }
summary:hover,button:hover { background:var(--bg-primary); box-shadow:inset 0 0 0 1px var(--border-subtle); }
summary code,.call-server,.id code:first-of-type { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
summary code { font:600 13px/1.4 var(--font-mono); }
.call-server,h4,.result-heading small,.trailing { font-size:12px; color:var(--text-secondary); }
.trailing { margin-left:auto; display:flex; align-items:center; gap:6px; flex:none; }
summary:focus-visible { outline:2px solid var(--border-focus); }
.arrow { font-size:16px; }
[open] .arrow { transform:rotate(90deg); }
.dot { width:8px; height:8px; flex:none; border-radius:50%; background:var(--text-muted); color:var(--text-muted); box-shadow:0 0 0 3px color-mix(in srgb,currentColor 18%,transparent); }
.succeeded { background:var(--success); color:var(--success); }
.failed { background:var(--error); color:var(--error); }
.failure { color:var(--error); font-size:12px; flex:none; }
.dispatched { background:transparent; border:2px solid var(--primary-color); border-right-color:transparent; }
@media(prefers-reduced-motion:no-preference) { .dispatched { animation:spin .8s linear infinite; } }
@keyframes spin { to { transform:rotate(360deg); } }

.body { border-top:1px solid var(--border-subtle); display:grid; grid-template-columns:minmax(0,1fr); padding:12px; gap:8px; }
h4 { font-weight:500; margin:0; }
.body > div { min-width:0; }
pre { margin:4px 0 0; white-space:pre; overflow-wrap:normal; max-width:100%; max-height:min(240px,40dvh); overflow:auto; padding:8px; border-radius:8px; font:400 12.5px/1.55 var(--font-mono); background:var(--bg-primary); }
.result-heading,.id { display:flex; align-items:center; }
.result-heading small { margin-left:auto; }
button { display:grid; place-items:center; width:30px; min-height:30px; padding:0; border:0; border-radius:6px; background:transparent; color:var(--text-secondary); cursor:pointer; }
.id { min-width:0; font-size:11px; color:var(--text-secondary); }
.id span,.id code:last-child { flex:none; }
.id code { font-family:var(--font-mono); }
</style>
