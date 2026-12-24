import type {CallRecord} from '../api/agentApi';
export interface Turn { modelName?:string; prompt:string; text:string; calls:CallRecord[]; error?:string }
export interface Thread { createdAt?:number; id:string; title:string; profile:string; endpoint:string; draft:string; turns:Turn[]; running:boolean }
const key = 'mcp-inspector:agent-chat-history:v1';
export function newThread():Thread{return {createdAt:Date.now(),id:crypto.randomUUID(),title:'新对话',profile:'',endpoint:'',draft:'',turns:[],running:false}}
export function readHistory():Thread[]{
  const raw=localStorage.getItem(key);if(!raw)return [];
  const data=JSON.parse(raw);if(data.version!==1||!Array.isArray(data.threads))throw Error('invalid history');
  const ids=new Set();
  for(const t of data.threads){
    if(!t||['id','title','profile','endpoint','draft'].some(k=>typeof t[k]!=='string')||ids.has(t.id)||!Array.isArray(t.turns))throw Error('invalid thread');
    ids.add(t.id);
    for(const r of t.turns){
      if(!r||typeof r.prompt!=='string'||typeof r.text!=='string'||!Array.isArray(r.calls))throw Error('invalid turn');
      for(const c of r.calls){if(!c||typeof c.callId!=='string'||typeof c.tool!=='string')throw Error('invalid call');if(c.status==='dispatched')c.status='outcome_unknown';if(c.status==='proposed')c.status='cancelled'}
    }
    if(t.running&&t.turns.length)t.turns.at(-1).error='上次运行已中断';t.running=false;
  }return data.threads;
}
export function writeHistory(threads:Thread[]){
  localStorage.setItem(key,JSON.stringify({version:1,threads:threads.map(t=>({...t,turns:t.turns.map(r=>({...r,calls:r.calls.map(c=>({callId:c.callId,tool:c.tool,serverConfigId:c.serverConfigId,status:c.status,arguments:c.arguments,result:c.result}))}))}))}));
}
