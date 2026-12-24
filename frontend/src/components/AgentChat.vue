<script setup lang="ts">
import {ref,watch,onBeforeUnmount} from 'vue';
import AgentThread from './AgentThread.vue';
import type {ConnectionConfigSummary} from '../types';
import {newThread,readHistory,writeHistory,type Thread} from '../composables/agentHistory';
defineProps<{configs:ConnectionConfigSummary[];counts?:Record<string,number>;revision?:number}>();defineEmits<{manage:[]}>();
const notice=ref('');let stored:Thread[]=[];try{stored=readHistory()}catch{notice.value='无法读取本地历史。'}
const threads=ref(stored.length?stored:[newThread()]),active=ref(threads.value[0].id),opened=ref(new Set([active.value])),showList=ref(false),action=ref(''),name=ref('');
const drawer = ref(false);
const renamingId=ref(''),deletingId=ref('');
function startRename(t:Thread){renamingId.value=t.id;deletingId.value='';name.value=t.title}
function commitRename(t:Thread){if(renamingId.value!==t.id)return;t.title=name.value.trim()||t.title;renamingId.value=''}
function removeThread(t:Thread){deletingId.value='';const wasActive=active.value===t.id;threads.value=threads.value.filter(x=>x.id!==t.id);if(!threads.value.length)add();else if(wasActive)select(threads.value[0].id)}
function select(id:string){drawer.value=false;active.value=id;opened.value.add(id);showList.value=false;action.value='';renamingId.value='';deletingId.value=''}
function add(){const t=newThread();threads.value.unshift(t);select(t.id)}
function remove(){threads.value=threads.value.filter(x=>x.id!==active.value);if(!threads.value.length)add();else select(threads.value[0].id)}
function save(){try{writeHistory(threads.value)}catch{notice.value='本地保存失败，当前会话仍可使用。'}}
let timer:ReturnType<typeof setTimeout>;watch(threads,()=>{clearTimeout(timer);timer=setTimeout(save,150)},{deep:true});
function flush(){clearTimeout(timer);save()}window.addEventListener('pagehide',flush);onBeforeUnmount(()=>{window.removeEventListener('pagehide',flush);flush()});
</script>
<template>
  <section class="chat-shell" aria-label="对话调试" @keydown.esc="drawer=false;showList=false;action=''">
    <aside id="conversation-list" :class="{open:showList}" aria-label="对话历史">
      <button data-new-chat @click="add">＋ 新建对话</button>
      <p>最近对话</p>
      <div class="history-scroll">
      <div v-for="t in threads" :key="t.id" data-thread role="button" tabindex="0" :title="t.title"
        :class="{confirming:deletingId===t.id}" :aria-current="active===t.id?'page':undefined" @click="select(t.id)" @keydown.enter="select(t.id)">
        <input v-if="renamingId===t.id" v-model="name" class="rename-input" aria-label="对话名称" maxlength="80"
          @click.stop @keydown.enter.stop="commitRename(t)" @keydown.esc.stop="renamingId=''" @blur="commitRename(t)">
        <span v-else>{{ t.title }}</span>
        <small v-if="renamingId!==t.id && t.createdAt != null && threads.some(other=>other.id!==t.id && other.title===t.title)">
          {{ new Date(t.createdAt).toLocaleString() }}
        </small>
        <span v-if="deletingId===t.id" class="delete-confirm"><span class="dc-label">删除这个对话？</span>
          <button type="button" class="dc-yes" @click.stop="removeThread(t)">确认删除</button>
          <button type="button" @click.stop="deletingId=''">取消</button>
        </span>
        <span v-else-if="renamingId!==t.id" class="ops">
          <button type="button" title="重命名" aria-label="重命名对话" @click.stop="startRename(t)"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg></button>
          <button type="button" class="del" title="删除" aria-label="删除对话" @click.stop="deletingId=t.id"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg></button>
        </span>
      </div>
      </div>
    </aside>
    <div class="body">
      <header>
        <button class="history-toggle" :aria-expanded="showList" @click="showList=!showList">历史</button>
        <h1>{{ threads.find(t=>t.id===active)?.title }}</h1>
        <button class="settings-toggle" :aria-expanded="drawer" @click="drawer=!drawer">设置</button>
      </header>
      <p v-if="notice" role="alert">{{ notice }}</p>
      <template v-for="t in threads" :key="t.id">
        <AgentThread v-if="opened.has(t.id)" v-show="active===t.id" :active="active===t.id" :drawer="drawer && active===t.id"
          :thread="t" :configs="configs" :counts="counts" :revision="revision" @drawer="drawer=$event"
          @manage="$emit('manage')" @change="Object.assign(t,$event)"/>
      </template>
    </div>
  </section>
</template>
<style scoped>
.chat-shell {
  position:relative; display:grid; grid-template-columns:var(--chat-sidebar) minmax(0,1fr);
  grid-template-rows:minmax(0,1fr); height:100vh; height:100dvh; overflow:hidden;
  color:var(--text-primary); background:var(--bg-card);
}
aside,.body { min-width:0; min-height:0; display:flex; flex-direction:column; }
aside { background:var(--bg-primary); border-right:var(--chat-hairline); }
[data-new-chat] { flex:none; margin:var(--chat-pad); box-shadow:var(--shadow-sm); }
aside p { padding:0 var(--chat-pad); color:var(--text-secondary); font-size:12px; font-weight:600; }
.history-scroll { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; padding:var(--chat-gap); }
[data-thread] {
  display:flex; align-items:center; gap:var(--chat-gap); width:100%; text-align:start;
  border-color:transparent; background:transparent; font-weight:400;
}
[data-thread]:hover { background:var(--workspace-chip); }
[data-thread][aria-current] { border-color:var(--tool-hover-border); background:var(--primary-soft); color:var(--primary-color); font-weight:600; }
[data-thread] span,h1 { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
[data-thread] small { flex:none; margin-left:auto; color:var(--text-secondary); font-size:11px; }
header,.feedback { flex:none; display:flex; align-items:center; gap:var(--chat-gap); padding:8px var(--chat-gutter); border-bottom:var(--chat-hairline); }
header { min-height:56px; }
h1 { flex:1; font-size:18px; font-weight:600; }
.feedback { flex-wrap:wrap; }
.danger { color:var(--error); }
.more { position:relative; }
.menu { position:absolute; z-index:5; right:0; top:100%; width:8rem; padding:4px; background:var(--bg-card); border:var(--chat-hairline); border-radius:var(--radius-md); box-shadow:var(--shadow-md); }
.menu button { width:100%; text-align:start; border:0; }
.settings-toggle,.history-toggle { display:none; }
@media(max-width:1200px) {
  .chat-shell { --chat-sidebar:220px; }
  .settings-toggle { display:block; }
}
@media(max-width:768px) {
  .chat-shell { grid-template-columns:minmax(0,1fr); }
  aside { display:none; }
  aside.open { display:flex; position:absolute; inset:56px auto 0 0; width:min(var(--chat-sidebar),100%); z-index:4; box-shadow:var(--shadow-md); }
  .history-toggle { display:block; }
}

[data-thread]{position:relative;min-width:0;cursor:pointer;border-radius:10px;padding:10px 12px}
[data-thread]>span:first-child{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
[data-thread] small{flex:0 0 auto}
[data-thread] .ops{display:inline-flex;flex-wrap:nowrap;gap:3px;flex:0 0 auto;margin-left:auto;opacity:0;visibility:hidden;transition:opacity .15s ease,visibility .15s ease}
[data-thread]:hover .ops,[data-thread]:focus-within .ops{opacity:1;visibility:visible}
[data-thread] .ops button{display:grid;place-items:center;flex:0 0 26px;width:26px;height:26px;min-height:26px;padding:0;border:1px solid transparent;border-radius:7px;background:transparent;color:#94a3b8;cursor:pointer;transition:background-color .15s ease,color .15s ease,border-color .15s ease}
[data-thread] .ops button svg{display:block;width:14px;height:14px}
[data-thread] .ops button:hover{background:#fff;border-color:var(--border-subtle);color:var(--primary-color)}
[data-thread] .ops button.del:hover{background:#fef2f2;border-color:#fecaca;color:var(--error)}
[data-thread] .ops button:focus-visible{outline:2px solid #93c5fd;outline-offset:1px}
@media(hover:none){[data-thread] .ops{opacity:1;visibility:visible}}
.rename-input{flex:1;min-width:0;height:28px;border:1px solid var(--primary-color);border-radius:7px;padding:0 8px;font:inherit;font-size:14px;outline:none;box-shadow:0 0 0 3px var(--primary-soft)}
.delete-confirm{display:inline-flex;align-items:center;gap:4px;flex:none;margin-left:auto;font-size:12px;color:var(--error)}
.delete-confirm button{border:1px solid var(--border-subtle);background:#fff;border-radius:6px;padding:2px 8px;min-height:24px;font-size:12px;cursor:pointer}
.delete-confirm .dc-yes{background:var(--error);border-color:var(--error);color:#fff}

[data-thread].confirming>span:first-child,[data-thread].confirming small{display:none}
.delete-confirm{margin-left:0;width:100%;justify-content:flex-end}
.delete-confirm .dc-label{margin-right:auto;color:var(--text-primary);font-size:13px}
</style>
