<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import type { ConnectionConfigSummary } from '../types';
import ToolCallCard from './ToolCallCard.vue';
import LogLevelSelect from './LogLevelSelect.vue';
import { renderChatMarkdown } from '../utils/markdown';
import type {Thread} from '../composables/agentHistory';
import { useAgentChat } from '../composables/useAgentChat';

const props=defineProps<{configs:ConnectionConfigSummary[];counts?:Record<string,number>;drawer?:boolean;active?:boolean;thread:Thread;revision?:number}>();
const emit=defineEmits<{manage:[];drawer:[open:boolean];change:[data:Partial<Thread>]}>();
const {availability,checkServer,stop,generation,stopping,toolCount,profiles,profileId,serverIds,turns,started,busy,error,load,send,reset}=useAgentChat();
const selected=computed(()=>profiles.value.find(p=>p.id===profileId.value));
const draft=ref(props.thread.draft), warning=ref(''), collapsed=ref(false);
const initial=props.thread.turns.slice();
turns.value=initial.slice(); profileId.value=props.thread.profile;
const originalEndpoint=props.thread.endpoint;
let endpoint=originalEndpoint;
watch(draft,value=>emit('change',{draft:value}));
watch([turns,busy],()=>{emit('change',{turns:turns.value.slice(),running:busy.value,profile:profileId.value,endpoint})},{deep:true});
watch(()=>props.revision,()=>{if(!started.value)void load()});
const stateText = {ready:'可用', offline:'不可用', skipped:'本场对话未加载', checking:'检查中'};
const serverQuery=ref('');
const visibleConfigs=computed(()=>props.configs.filter(c=>c.name.toLowerCase().includes(serverQuery.value.trim().toLowerCase())));
const selectedToolCount=computed(()=>serverIds.value.reduce((n,id)=>n+(props.counts?.[id]??0),0));
function toggleServer(c:ConnectionConfigSummary){
  if(started.value||busy.value)return;
  serverIds.value=serverIds.value.includes(c.id)?serverIds.value.filter(id=>id!==c.id):[...serverIds.value,c.id];
  void checkServer(c);
}
function selectReady(){
  if(started.value||busy.value)return;
  for(const c of props.configs){if(!serverIds.value.includes(c.id)){serverIds.value=[...serverIds.value,c.id];void checkServer(c)}}
}
function firstPath(url:string) {
  try { return new URL(url).pathname.split('/').find(Boolean) || '/'; } catch { return '/'; }
}
const destinationHost = computed(()=>{
  try { return new URL(selected.value!.endpoint).host; } catch { return selected.value?.endpoint || ''; }
});
function serverName(id:string|null) {
  return props.configs.find(c => c.id === id)?.name ?? id ?? '未绑定';
}
async function submit() {
  const question = draft.value.trim();
  if(!question || !selected.value || busy.value)return;
  if(initial.length && (selected.value.endpoint!==originalEndpoint || selected.value.id!==props.thread.profile)){
    warning.value='历史会话的模型或端点已变更。请新建对话，避免向其他端点发送历史。';return;
  }
  endpoint=selected.value.endpoint;
  followLatest.value = true;
  draft.value='';
  emit('change',{...(turns.value.length?{}:{title:question.slice(0,32)}),profile:profileId.value,endpoint});
  await send(question,props.configs,initial.filter(t=>!t.error&&t.text).map(t=>[t.prompt,t.text] as [string,string]));
}
function enter(e:KeyboardEvent){if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();void submit()}}
const input = ref<HTMLTextAreaElement>();
function resizeInput() {
  if (!input.value?.clientWidth) return;
  input.value.style.height='auto';
  input.value.style.height=input.value.scrollHeight+'px';
}
watch([draft,()=>props.active], async()=>{ await nextTick(); resizeInput(); if(props.active && followLatest.value) latest(); });
onMounted(()=>{resizeInput(); latest(); window.addEventListener('resize',resizeInput)});
onUnmounted(()=>window.removeEventListener('resize',resizeInput));
function latest() { followLatest.value=true; if(transcript.value) transcript.value.scrollTop=transcript.value.scrollHeight; }

const transcript = ref<HTMLElement | null>(null);
const followLatest = ref(true);
function trackScroll() {
  const el = transcript.value;
  if (el && el.clientHeight) followLatest.value = el.scrollHeight - el.clientHeight - el.scrollTop < 64;
}
watch(turns, async () => {
  await nextTick();
  const el = transcript.value;
  if (el && el.clientHeight && followLatest.value) el.scrollTop = el.scrollHeight;
}, { deep: true });
onMounted(load);
onUnmounted(() => { void reset(); });
</script>

<template>
  <section class="agent" :class="{collapsed}" aria-label="当前对话">
    <button v-if="drawer" class="scrim" aria-label="关闭设置" @click="emit('drawer',false)"></button>
    <aside class="settings" :class="{open:drawer}" aria-label="对话设置" @keydown.esc="emit('drawer',false)">
      <header><h2 v-if="!collapsed">对话设置</h2><button class="collapse-btn" type="button" :title="collapsed?'展开对话设置':'收起对话设置'" :aria-label="collapsed?'展开对话设置':'收起对话设置'" @click="collapsed=!collapsed">›</button><button class="close" @click="emit('drawer',false)">关闭</button></header>
      <div v-if="!collapsed" class="settings-scroll">
      <div class="model-heading"><h3>模型配置</h3><button class="manage" type="button" :disabled="started || busy" @click="emit('manage')">管理</button></div>
      <LogLevelSelect class="model-select" v-model="profileId" label="模型配置" placeholder="暂无模型配置"
        :disabled="started || busy" :menu-id="'model-'+thread.id" :choices="profiles.map(p=>({value:p.id,label:p.name+' · '+p.model}))"/>
      <h3 class="server-heading">MCP 服务器 <small>已选 {{ serverIds.length }} / {{ configs.length }}</small></h3>
      <div class="server-tools">
        <input v-model="serverQuery" class="server-search" type="search" placeholder="搜索服务器" aria-label="搜索服务器">
        <button class="select-all" type="button" :disabled="started || busy" @click="selectReady">全选可用</button>
      </div>
      <div class="servers" role="group" aria-label="MCP 服务器">
        <p v-if="!configs.length" class="no-servers">暂无服务器配置</p>
        <div v-for="c in visibleConfigs" :key="c.id" class="server-row" :class="{chosen:serverIds.includes(c.id),locked:started || busy}"
          role="checkbox" :aria-checked="serverIds.includes(c.id)" tabindex="0" :title="c.url"
          @click="toggleServer(c)" @keydown.enter.prevent="toggleServer(c)" @keydown.space.prevent="toggleServer(c)">
          <span class="avatar">{{ c.name.slice(0,1).toUpperCase() }}</span>
          <span class="identity">
            <strong>{{ c.name }}</strong>
            <small>{{ c.url }}</small>
            <span class="meta">
              <span class="badge">{{ c.url.startsWith('http') ? 'HTTP' : 'stdio' }}</span>
              <span v-if="counts?.[c.id] != null" class="badge">{{ counts[c.id] }} 个工具</span>
              <span class="badge" :class="{ok:availability[c.id]==='ready',bad:availability[c.id]==='offline'}">{{ stateText[availability[c.id]] || '未加载' }}</span>
              <button v-if="availability[c.id] === 'offline'" type="button" class="retry" @click.stop="checkServer(c)">重试</button>
            </span>
          </span>
          <span class="check" aria-hidden="true"></span>
        </div>
      </div>
      <div class="server-foot"><span>已选工具共 {{ selectedToolCount }} 个</span><span>对话开始后锁定</span></div>
      </div>
    <p v-if="selected && !collapsed" class="destination"><strong>数据发送至</strong><span :title="selected.endpoint">{{ destinationHost }}</span><small>工具可被自动调用</small></p>
    </aside>
    <div class="conversation">
    <p v-if="warning" role="alert">{{warning}}</p>
    <div ref="transcript" class="transcript" tabindex="0" aria-label="聊天记录" @scroll="trackScroll">
    <div v-if="!turns.length" class="thread-empty"><svg aria-hidden="true" viewBox="0 0 32 32" width="46" height="46" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M7 5h18a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H13l-7 5v-5a3 3 0 0 1-2-3V8a3 3 0 0 1 3-3Z"/><path d="M10 12h12m-12 5h8"/></svg><h3>开始对话调试</h3><p>{{ selected ? "直接提问，或选择 MCP 服务器让模型使用工具。" : "先选择模型配置，再发送第一条消息。" }}</p><button v-if="!selected" type="button" @click="profiles.length ? emit('drawer',true) : emit('manage')">{{ profiles.length ? '选择模型' : '添加模型配置' }}</button></div>
    <article v-for="(turn, index) in turns" :key="index">
      <div class="question" aria-label="用户消息"><p class="message">{{ turn.prompt }}</p></div>
      <div class="reply-by"><span aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v5"/></svg></span>{{ turn.modelName || '助手' }}</div>
      <ToolCallCard v-for="(call,n) in turn.calls" :key="call.callId+':'+n"
        :call="call" :server="serverName(call.serverConfigId)" />
      <div v-if="turn.text" class="markdown" v-html="renderChatMarkdown(turn.text)"></div>
      <div v-else-if="busy && index===turns.length-1" class="typing" role="status">
        <span class="typing-text">正在回答…</span><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
      </div>
      <p v-if="turn.error" role="alert">{{ turn.error }}</p>
    </article>
    </div>
    <button v-if="!followLatest" class="latest" @click="latest">回到最新</button>
    <p v-if="toolCount===0" role="status">工具目录为空，本场对话仍可由模型直接回答。</p>
    <form class="composer" @submit.prevent="submit">
      <label><textarea ref="input" aria-label="问题" v-model="draft" @keydown="enter" rows="2" placeholder="输入问题，或继续追问" /></label>
      <div class="composer-tools"><small>Enter 发送 · Shift + Enter 换行</small><button v-if="!busy" type="submit" :disabled="!selected || !draft.trim()">发送</button>
      <button v-else type="button" :disabled="generation === null || stopping" @click="stop">{{ stopping ? '正在停止…' : '停止' }}</button></div>
    </form>
    <p v-if="error && !turns.some(t => t.error === error)" role="alert">{{ error }}</p>
    </div>
  </section>
</template>

<style scoped>
.agent { flex:1; min-height:0; display:grid; grid-template-columns:minmax(0,1fr) var(--chat-settings); grid-template-rows:minmax(0,1fr); position:relative; }
.settings { grid-column:2; grid-row:1; display:flex; flex-direction:column; width:100%; min-width:0; min-height:0; overflow:hidden; overflow-wrap:anywhere; background:var(--bg-primary);  border-left:1px solid var(--border-subtle); }
.settings header,.composer-tools { display:flex; align-items:center; justify-content:space-between; gap:8px; }
 .settings-scroll { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; padding:var(--chat-pad); }
.settings header { flex:none; min-height:56px; padding:8px var(--chat-pad); border-bottom:var(--chat-hairline); }
.settings h2 { margin:0; font-size:16px; letter-spacing:-.02em; }
.settings h3 { margin:24px 0 8px; font-size:14px; }
.model-heading { display:flex; justify-content:space-between; align-items:baseline; margin:0 0 6px; }
.model-heading h3 { margin:0; }
.model-heading .manage { color:var(--primary-color); background:none; border:0; padding:2px; }
.settings .model-select { width:100%; min-width:0; }
.model-select :deep(.trigger) { height:var(--chat-control); font-size:14px; }
.servers { min-width:0; flex:none; margin:0 0 20px; border:1px solid var(--border-subtle); border-radius:12px; background:var(--bg-card); padding:4px; }

.server-row,.server { display:flex; align-items:center; gap:6px; min-width:0; }
.server-row { border-radius:8px; }
.server-row:hover { background:var(--workspace-chip); }
.server-row.chosen { background:var(--primary-soft); }
.server { min-height:var(--chat-control); cursor:pointer; flex:1; padding:8px 10px; }
.identity { flex:1; min-width:0; }
.identity strong,.identity small { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.identity small,.settings h3 small { color:var(--text-secondary); font-weight:400; }

.server:focus-within { outline:2px solid var(--primary-color); border-radius:8px; }
.failure,.retry { font-size:12px; color:var(--error); }
.retry { border:0; background:transparent; margin-right:10px; padding:2px; }
.state-dot,.dots i { width:7px; height:7px; border-radius:50%; background:var(--text-secondary); flex:none; }
.state-dot.ready { background:var(--success); }
.state-dot.offline { background:var(--error); }
.sr-only,.typing-text { position:absolute; width:1px; height:1px; padding:0; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
.destination { flex:none; padding:12px var(--chat-pad); display:grid; gap:4px; border-top:var(--chat-hairline); font-size:12px; color:var(--text-secondary); }
.conversation { grid-row:1; grid-column:1; min-width:0; min-height:0; display:flex; flex-direction:column; align-items:center; background:var(--bg-card); padding:0 var(--chat-gutter) var(--chat-pad); overflow-wrap:anywhere; }
.transcript { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; width:100%; padding:var(--chat-pad) 4px; }
article,.thread-empty { max-width:var(--chat-measure); margin:auto; }
article { min-width:0; padding:var(--chat-pad) 0; }
.thread-empty { text-align:center; min-height:100%; display:grid; align-content:center; justify-items:center; gap:10px; color:var(--text-secondary); }
.thread-empty svg { color:var(--primary-color); }
.question { margin:0 0 16px auto; width:fit-content; max-width:88%; padding:10px 14px; background:var(--primary-soft); color:var(--text-primary); border-radius:16px 16px 4px 16px; line-height:1.6; }
.message,pre,.markdown :deep(pre) { white-space:pre-wrap; overflow-wrap:anywhere; }
.markdown { line-height:1.7; } .markdown :deep(ul),.markdown :deep(ol) { padding-inline-start:1.5em; }
.markdown :deep(table) { width:100%; table-layout:fixed; }
.markdown :deep(p),.markdown :deep(pre) { margin-block:.45em; }
.reply-by { display:flex; align-items:center; gap:8px; margin-bottom:8px; font-weight:600; }
.reply-by > span { display:grid; place-items:center; width:24px; height:24px; border-radius:8px; background:var(--primary-soft); color:var(--primary-color); }
.dots { display:inline-flex; gap:4px; padding:8px 0; }
.dots i { animation:blink 1.2s ease-in-out infinite alternate; }
.dots i:nth-child(2) { animation-delay:.2s; } .dots i:nth-child(3) { animation-delay:.4s; }
@keyframes blink { from {opacity:.3} to {opacity:1} }
@media(prefers-reduced-motion:reduce) { .dots {display:none} .typing-text {position:static; width:auto; height:auto; clip-path:none;} }
pre,.markdown :deep(code) { font-family:var(--font-mono); }
.composer {
  flex:none; width:100%; max-width:var(--chat-measure); margin-inline:auto; padding:12px 14px;
  background:var(--bg-card); border:1px solid var(--border-light); border-radius:18px;
  box-shadow:var(--shadow-sm);
}
.composer:focus-within { border-color:var(--border-focus); box-shadow:var(--shadow-glow); }
.composer textarea {
  display:block; width:100%; border:0; outline:none; box-shadow:none; border-radius:0; background:transparent;
  padding:0; resize:none; line-height:1.5rem; min-height:3rem; max-height:min(12rem,30dvh); overflow-y:auto; color:var(--text-primary);
}
.composer textarea:focus, .composer textarea:focus-visible { border:0; outline:0; box-shadow:none; }
.composer textarea::placeholder { color:var(--text-secondary); }
.composer-tools { flex-wrap:nowrap; justify-content:flex-end; margin-top:8px; }
.composer-tools small { margin-right:auto; font-size:12px; color:var(--text-secondary); }
.composer-tools button { flex:none; }
.composer button[type=submit] { background:var(--button-blue); color:var(--on-primary); border:0; padding-inline:16px; }
.composer button[type=submit]:hover:not(:disabled) { background:var(--button-blue-hover); }
.composer button[type=submit]:disabled { background:var(--workspace-chip); color:var(--text-secondary); opacity:1; cursor:not-allowed; }
.latest { margin:4px; } .close,.scrim { display:none; }

.model-heading .manage,.retry { min-height:28px; }
.model-heading .manage:disabled { color:var(--text-muted); cursor:not-allowed; }
.server-heading { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.server-heading small { background:var(--workspace-chip); border-radius:20px; padding:3px 8px; font-size:12px; }
.server-row + .server-row { margin-top:3px; }
.server input { accent-color:var(--primary-color); }
.identity strong { font-size:13px; font-weight:600; }
.no-servers { padding:12px; color:var(--text-secondary); font-size:13px; }

.destination strong { color:var(--text-secondary); }
.destination span { font:500 13px/1.5 var(--font-mono); color:var(--text-primary); }
.destination small { font-size:12px; }

.thread-empty svg { padding:12px; box-sizing:content-box; border-radius:18px; background:var(--primary-soft); }
.thread-empty h3 { font-size:clamp(20px,2.2vw,28px); color:var(--text-primary); }
.thread-empty p { max-width:32em; line-height:1.65; }
.markdown :deep(pre) { padding:12px 14px; border-radius:10px; background:var(--bg-primary); }
.transcript:focus-visible { outline-offset:-2px; }
@media(max-width:1200px) {
 .agent { grid-template-columns:minmax(0,1fr); }
 .settings { display:none; } .settings.open { grid-area:auto; display:flex; position:absolute; inset:0 0 0 auto; width:min(var(--chat-settings),100%); z-index:4; }
 .close,.scrim { display:block; } .scrim { position:absolute; inset:0; z-index:3; border:0; border-radius:0; background:color-mix(in srgb,var(--text-primary) 18%,transparent); }
}

.server-tools{display:flex;gap:8px;margin-bottom:10px}
.server-search{flex:1;min-width:0;height:34px;border:1px solid var(--border-subtle);border-radius:9px;padding:0 10px;font-size:13px;background:var(--bg-card)}
.server-search:focus{outline:none;border-color:var(--primary-color);box-shadow:0 0 0 3px var(--primary-soft)}
.select-all{border:1px solid var(--border-subtle);background:var(--bg-card);border-radius:9px;padding:0 12px;font-size:13px;cursor:pointer;min-height:34px}
.servers{border:0;background:transparent;padding:0;display:grid;gap:8px}
.server-row{align-items:flex-start;gap:9px;border:1px solid var(--border-subtle);border-radius:12px;background:var(--bg-card);padding:9px 11px;cursor:pointer;transition:border-color .15s,background .15s}
.server-row:hover{border-color:#c7dbfc;background:var(--bg-card)}
.server-row.chosen{border-color:var(--primary-color);background:var(--primary-soft);box-shadow:0 0 0 1px var(--primary-color) inset}
.server-row.locked{cursor:not-allowed;opacity:.75}
.avatar{width:28px;height:28px;border-radius:8px;flex:none;display:grid;place-items:center;font-weight:700;font-size:12px;color:#fff;background:linear-gradient(135deg,var(--primary-color),#60a5fa)}
.meta{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;align-items:center}
.badge{font-size:11px;padding:1px 7px;border-radius:20px;background:var(--workspace-chip);color:var(--text-secondary)}
.badge.ok{background:#dcfce7;color:#15803d}.badge.bad{background:#fee2e2;color:#b91c1c}
.server-row .check{margin-left:auto;flex:none;width:20px;height:20px;border-radius:50%;border:1.5px solid var(--border-subtle);display:grid;place-items:center;font-size:12px;color:#fff;background:var(--bg-card)}
.server-row.chosen .check{background:var(--primary-color);border-color:var(--primary-color)}
.server-row.chosen .check::after{content:"✓"}
.server-foot{margin-top:10px;font-size:12px;color:var(--text-secondary);display:flex;justify-content:space-between}

.agent{transition:grid-template-columns .25s ease}
.agent.collapsed{grid-template-columns:minmax(0,1fr) 44px}
.collapse-btn{margin-left:auto;border:0;background:transparent;cursor:pointer;color:var(--text-secondary);font-size:16px;width:28px;height:28px;min-height:28px;border-radius:7px;display:grid;place-items:center}
.collapse-btn:hover{background:var(--workspace-chip);color:var(--text-primary)}
.agent.collapsed .settings header{justify-content:center;padding:8px 4px}
.agent.collapsed .collapse-btn{margin:0;transform:rotate(180deg)}
@media(max-width:1200px){.agent.collapsed{grid-template-columns:minmax(0,1fr)}.collapse-btn{display:none}}

.badge.ok::before,.badge.bad::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;margin-right:5px;vertical-align:1px;background:currentColor;box-shadow:0 0 0 2.5px color-mix(in srgb,currentColor 20%,transparent)}
</style>
