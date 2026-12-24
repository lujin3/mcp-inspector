<template>
  <dialog ref="dialog" class="drawer" aria-label="应用日志" @cancel.prevent="emit('close')">
    <header>
      <div class="title-row"><h2>应用日志</h2><button autofocus aria-label="关闭日志" @click="emit('close')">✕</button></div>
      <template v-if="desktop">
        <div class="file-row">
          <div class="path" :title="path" :aria-label="path"><span>{{ directory }}</span><strong>{{ filename }}</strong></div>
          <button :disabled="!path" aria-label="复制路径" title="复制路径" @click="copyText(path,'路径')"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V4H4v12h4"/></svg></button>
          <button @click="reveal">打开目录</button>
        </div>
        <div class="controls">
          <input v-model="query" type="search" aria-label="搜索已加载日志" placeholder="搜索日志">
          <LogLevelSelect v-model="level" :menu-id="'log-level-' + (serverId || 'app')" />
          <label><input type="checkbox" role="switch" v-model="following" @change="following && latest()"> 实时跟随</label>
        </div>
      </template>
    </header>
    <template v-if="desktop">
      <div class="list-frame">
      <div class="column-head" aria-hidden="true"><span>时间 ↓</span><span>级别</span><span>消息</span></div>
      <div ref="list" class="list" tabindex="0" aria-label="日志记录，最新在前" @scroll="scrolled" @wheel="wheel">
        <p v-if="status" role="status">{{ status }}</p>
        <p v-else-if="!filtered.length">{{ rows.length ? '已加载内容中没有匹配日志' : '暂无日志' }}</p>
        <details v-for="r in filtered" :key="r.key" :class="r.level">
          <summary><time :title="r.time">{{ localTime(r.time) }}</time><b>{{ r.level }}</b><span>{{ preview(r.message) }}</span></summary>
          <div class="expanded"><pre>{{ fullLine(r) }}</pre><button @click="copyText(fullLine(r),'日志')">复制</button></div>
        </details>
        <button v-if="older" class="history" @click="following=false; load('older')">加载更早日志</button>
      </div>
      <button v-if="!following" class="jump" @click="latest">↑ 回到最新</button>
      </div>
      <footer>已加载 {{ rows.length }} 行 · 搜索仅限已加载内容 <span role="status">{{ feedback }}</span></footer>
    </template>
    <p v-else>浏览器版无法读取桌面应用日志。请在桌面版中打开日志。</p>
  </dialog>
</template>
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import LogLevelSelect from './LogLevelSelect.vue';
import { mcpApi } from '@/api/mcpApi';
import type { LogCursor, LogRow } from '@/api/mcpApi';
const props=defineProps<{serverId?:string;desktop:boolean}>();
const emit=defineEmits<{close:[]}>();
const dialog=ref<HTMLDialogElement>(), list=ref<HTMLDivElement>();
const rows=ref<(LogRow & {key:string})[]>([]), older=ref<LogCursor|null>(null);
let newer:LogCursor|null=null, busy=false, closed=false, lastTop=0;
let timer:ReturnType<typeof setInterval>;
const query=ref(''),level=ref(''),following=ref(true),path=ref(''),feedback=ref(''),status=ref('加载中…');
const filename=computed(()=>path.value.split(/[\\/]/).pop() || '');
const directory=computed(()=>path.value.slice(0,path.value.length-filename.value.length));
const filtered=computed(()=>rows.value.filter(r=>(!level.value||r.level===level.value)&&[r.time,r.level,r.message].join(' ').toLowerCase().includes(query.value.toLowerCase())));
function top(){if(list.value)list.value.scrollTop=0;}
function latest(){following.value=true;top();lastTop=0;void load('live');}
async function load(mode:'initial'|'older'|'live'){
  if(closed||busy||!props.desktop||!props.serverId||mode==='older'&&!older.value)return;
  busy=true;
  try{
    const p=await mcpApi.readApplicationLogs(props.serverId,mode==='older'?older.value:null,mode==='live'?newer:null);
    if(closed || (mode==='live' && !following.value))return;
    const batch=p.rows.slice().reverse().map(r=>({...r,key:p.day+':'+r.offset}));
    if(mode==='older'){rows.value.push(...batch);older.value=p.older;}
    else{
      if(mode==='initial'||!newer||p.reset||p.missing){rows.value=batch;older.value=p.older;}
      else rows.value.unshift(...batch);
      newer=p.missing?null:p.newer;path.value=p.path;
    }
    status.value=p.missing?'日志文件不存在':'';
    await nextTick();
    if(mode!=='older' && following.value)top();
    lastTop=list.value?.scrollTop||0;
  }catch(e){if(!closed)status.value=String(e).includes('denied')?'无读取权限':String(e).includes('missing')?'日志文件不存在':'日志读取失败';}
  finally{busy=false;}
}
function nearEnd(el:HTMLDivElement){return el.scrollHeight-el.scrollTop-el.clientHeight<30;}
function scrolled(){
  const el=list.value;
  if(!el)return;
  if(el.scrollTop>lastTop)following.value=false;
  lastTop=el.scrollTop;
  if(!following.value && nearEnd(el))void load('older');
}
function wheel(e:WheelEvent){
  if(e.deltaY<=0)return;
  following.value=false;
  if(list.value && nearEnd(list.value))void load('older');
}
function localTime(raw:string) {
  const d=new Date(raw);
  if (!Number.isFinite(d.getTime())) return raw || '—';
  const clock=[d.getHours(),d.getMinutes(),d.getSeconds()].map(v=>String(v).padStart(2,'0')).join(':');
  return clock+'.'+String(d.getMilliseconds()).padStart(3,'0');
}
function preview(message:string) { return message.replace(/^[a-zA-Z_][\w-]*(?:::[\w-]+)*:\s+/, ''); }
function fullLine(r:LogRow) { return [r.time,r.level,r.message].filter(Boolean).join(' '); }
async function copyText(text:string,label:string){
  try{await navigator.clipboard.writeText(text);feedback.value='已复制'+label;}catch{feedback.value='未能复制'+label;}
}
async function reveal(){try{await mcpApi.openLogDirectory(newer?.day);}catch{feedback.value='无法打开日志文件夹';}}
onMounted(()=>{if(dialog.value?.showModal)dialog.value.showModal();else dialog.value?.setAttribute('open','');if(props.desktop){void load('initial');timer=setInterval(()=>{if(following.value)void load('live');},1500);}});
onUnmounted(()=>{closed=true;clearInterval(timer);});
</script>
<style scoped>
.drawer { position:fixed; inset:0 0 0 auto; margin:0; width:min(720px,100vw); max-width:none; height:100dvh; max-height:none; overflow:hidden; border:0; border-left:1px solid var(--border-subtle); background:var(--bg-card); color:var(--text-primary); padding:0; }
.drawer[open] {display:flex;flex-direction:column}
.drawer::backdrop {background:color-mix(in srgb,var(--text-primary) 26%,transparent)}
header,footer,.drawer > p {padding:16px 20px;flex:none}
header {display:grid;gap:10px;border-bottom:1px solid var(--border-subtle)}
.title-row,.file-row,.controls,footer {display:flex;align-items:center;gap:8px}
.title-row,footer {justify-content:space-between}
h2 {font-size:18px}
button {cursor:pointer;color:var(--text-secondary);background:transparent;border:0;border-radius:6px;padding:4px 8px}
button:hover {background:var(--workspace-chip)}
button svg {width:16px;height:16px;display:block;fill:none;stroke:currentColor;stroke-width:1.6}
.path {flex:1;min-width:0;display:flex;font:400 12.5px/1.5 var(--font-mono);color:var(--text-secondary)}
.path span,summary span,.path strong {overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.path strong {flex-shrink:0;max-width:100%;font-weight:400}
.controls {flex-wrap:wrap}
.controls input[type=search],.controls label {height:34px}
.controls input[type=search] {padding:4px 8px;color:inherit;background:var(--bg-card);border:1px solid var(--border-subtle);border-radius:7px}
.controls input[type=search] {flex:1 1 160px;min-width:0}
.controls label {display:inline-flex;align-items:center;gap:6px;cursor:pointer}
.controls input[type=checkbox] {appearance:none;width:28px;height:16px;border-radius:10px;background:var(--border-light);padding:2px;cursor:pointer}
.controls input[type=checkbox]:checked {background:var(--primary-color)}
.controls input[type=checkbox]::before {content:"";display:block;width:12px;height:12px;border-radius:50%;background:var(--bg-card)}
.controls input[type=checkbox]:checked::before {transform:translateX(12px)}
.list-frame {flex:1;min-height:0;position:relative;display:flex;flex-direction:column}
.column-head,summary {display:grid;grid-template-columns:13ch 48px minmax(0,1fr);gap:8px;align-items:center}
.column-head {flex:none;padding:6px 20px;background:var(--bg-primary);color:var(--text-secondary);font:400 12.5px/1.5 var(--font-mono)}
.history {display:block;margin:10px auto;color:var(--primary-color)}
.list {flex:1;min-height:0;overflow:auto;overflow-anchor:none;overscroll-behavior:contain;padding:8px 20px}
summary,pre {font:400 12.5px/1.5 var(--font-mono)}
summary {min-width:0;height:28px;cursor:pointer;border-radius:4px}
summary:hover {background:var(--workspace-chip)}
summary b,time,footer {color:var(--text-secondary)}
summary b {width:48px;text-align:center;border-radius:4px}
.WARN b {color:var(--log-warn-ink);background:var(--log-warn-bg)}
.ERROR b {color:var(--error);background:var(--error-bg)}
.expanded {padding:8px;background:var(--bg-primary);border-radius:6px}
pre {white-space:pre-wrap;overflow-wrap:anywhere}
.jump {position:absolute;right:20px;bottom:12px;background:var(--bg-card);border:1px solid var(--border-subtle);box-shadow:var(--shadow-sm);color:var(--primary-color)}
footer {border-top:1px solid var(--border-subtle);font-size:13px}

:where(section,article,li,.card,.panel){transition:border-color var(--transition-fast),box-shadow var(--transition-fast)}

</style>
