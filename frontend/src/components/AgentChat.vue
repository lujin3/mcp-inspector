<script setup lang="ts">
import {ref,watch,onBeforeUnmount} from 'vue';
import AgentThread from './AgentThread.vue';
import type {ConnectionConfigSummary} from '../types';
import {newThread,readHistory,writeHistory,type Thread} from '../composables/agentHistory';
defineProps<{configs:ConnectionConfigSummary[];counts?:Record<string,number>;revision?:number}>();defineEmits<{manage:[]}>();
const notice=ref('');let stored:Thread[]=[];try{stored=readHistory()}catch{notice.value='无法读取本地历史。'}
const threads=ref(stored.length?stored:[newThread()]),active=ref(threads.value[0].id),opened=ref(new Set([active.value])),showList=ref(false),action=ref(''),name=ref('');
const drawer = ref(false);
function select(id:string){drawer.value=false;active.value=id;opened.value.add(id);showList.value=false;action.value=''}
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
      <button v-for="t in threads" :key="t.id" data-thread :title="t.title"
        :aria-current="active===t.id?'page':undefined" @click="select(t.id)">
        <span>{{ t.title }}</span>
        <small v-if="t.createdAt != null && threads.some(other=>other.id!==t.id && other.title===t.title)">
          {{ new Date(t.createdAt).toLocaleString() }}
        </small>
      </button>
      </div>
    </aside>
    <div class="body">
      <header>
        <button class="history-toggle" :aria-expanded="showList" @click="showList=!showList">历史</button>
        <h1>{{ threads.find(t=>t.id===active)?.title }}</h1>
        <button class="settings-toggle" :aria-expanded="drawer" @click="drawer=!drawer">设置</button>
        <div class="more" @focusout="action==='menu' && !($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node) && (action='')">
          <button aria-label="更多对话操作" :aria-expanded="action==='menu'" @click="action=action==='menu'?'':'menu'">⋯</button>
          <div v-if="action==='menu'" class="menu">
            <button @click="name=threads.find(t=>t.id===active)!.title;action='rename'">重命名</button>
            <button @click="action='delete'">删除对话</button>
          </div>
        </div>
      </header>
      <p v-if="notice" role="alert">{{ notice }}</p>
      <form v-if="action==='rename'" class="feedback" @submit.prevent="threads.find(t=>t.id===active)!.title=name.trim()||threads.find(t=>t.id===active)!.title;action=''">
        <input v-model="name" aria-label="对话名称" maxlength="80"><button>保存名称</button><button type="button" @click="action=''">取消</button>
      </form>
      <div v-if="action==='delete'" class="feedback">删除本地记录并关闭此对话？<button @click="action=''">取消</button><button class="danger" @click="remove">确认删除</button></div>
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
</style>
