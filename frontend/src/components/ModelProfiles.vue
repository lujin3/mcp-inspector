<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import LogLevelSelect from './LogLevelSelect.vue';
import {
  deleteModelProfile, discoverProfileModels, listModelProfiles, saveModelProfile, testProfileModel,
  type ModelProfile, type ModelProtocol, type ModelTestResult,
} from '../api/agentApi';

const emit = defineEmits<{ changed: [] }>();
const list = ref<ModelProfile[]>([]), editing = ref(false), saving = ref(false);
const notice = ref(''), removing = ref(''), original = ref<ModelProfile>();
const name = ref(''), model = ref(''), endpoint = ref(''), key = ref('');
const protocol = ref<ModelProtocol | ''>('');
const models = ref<string[]>([]), discoveryStatus = ref(''), testStatus = ref('');
const testing = ref(false), verified = ref<ModelTestResult>();
let discoveryVersion = 0, testVersion = 0, timer: ReturnType<typeof setTimeout> | undefined;

const reuseKey = computed(() => !!original.value && original.value.endpoint === endpoint.value);
const ready = computed(() => {
  if (!editing.value || (!key.value && !reuseKey.value)) return false;
  try { return ['http:', 'https:'].includes(new URL(endpoint.value).protocol); }
  catch { return false; }
});
function probeInput() {
  return { id: original.value?.id ?? null, endpoint: endpoint.value, apiKey: key.value || null, protocol: protocol.value || null };
}
function endpointProtocol(): ModelProtocol {
  const path = new URL(endpoint.value).pathname.replace(/\/+$/, '');
  if (path.endsWith('/responses')) return 'responses';
  if (path.endsWith('/messages')) return 'anthropic';
  return 'open_ai';
}
const dialog = ref<HTMLDialogElement>();
const discard = ref(false);
const baseline = ref('');
const fields = () => JSON.stringify([name.value, endpoint.value, model.value, protocol.value]);
const dirty = computed(() => fields() !== baseline.value || key.value !== '');
function requestClose() {
  if (saving.value) return;
  if (discard.value) { discard.value = false; return; }
  if (dirty.value) discard.value = true;
  else close();
}
function edit(p?: ModelProfile) {
  close(); original.value = p;
  name.value = p?.name ?? ''; endpoint.value = p?.endpoint ?? ''; model.value = p?.model ?? '';
  protocol.value = p && p.provider !== 'open_ai' ? p.provider : '';
  baseline.value = fields(); discard.value = false;
  notice.value = ''; removing.value = ''; editing.value = true;
  nextTick(() => dialog.value?.showModal?.());
}
function close() { dialog.value?.close?.(); discard.value = false; editing.value = false; key.value = ''; }
watch(endpoint, () => { key.value = ''; protocol.value = ''; }, { flush: 'sync' });
watch([editing, endpoint, key, protocol], () => {
  discoveryVersion++; clearTimeout(timer); models.value = []; discoveryStatus.value = '';
  if (ready.value) timer = setTimeout(discover, 450);
}, { flush: 'sync' });
watch([editing, endpoint, key, protocol, model], () => {
  testVersion++; verified.value = undefined; testing.value = false; testStatus.value = '';
}, { flush: 'sync' });
onBeforeUnmount(() => { close(); clearTimeout(timer); });

const protocolNames: Record<ModelProtocol, string> = {open_ai: 'Chat Completions', responses: 'Responses', anthropic: 'Anthropic Messages'};
function probeError(error: unknown): string {
  const msg = typeof error === 'string' ? error : '';
  const status = /^模型端点返回 HTTP (\d{3})$/.exec(msg)?.[1];
  if (status === '401') return '认证失败，请检查 API 密钥。';
  if (status === '403') return '当前密钥没有访问权限。';
  if (status === '404') return '找不到接口或所选模型。';
  if (status === '429') return '请求受限，请检查配额或稍后重试。';
  if (status) return `端点返回 HTTP ${status}。`;
  if (msg === '模型端点请求超时') return '请求超时，请检查端点或稍后重试。';
  return '请检查端点、密钥和模型名称。';
}
async function discover() {
  clearTimeout(timer);
  if (!ready.value) return;
  const version = ++discoveryVersion;
  discoveryStatus.value = '正在获取模型列表…';
  try {
    const result = await discoverProfileModels(probeInput());
    if (version !== discoveryVersion) return;
    models.value = result;
    discoveryStatus.value = result.length ? '已获取列表，可选择或手填模型。' : '列表为空，请手填模型名称。';
  } catch (error) {
    if (version !== discoveryVersion) return;
    models.value = []; discoveryStatus.value = `无法获取列表：${probeError(error)} 可刷新或手填模型名称。`;
  }
}
async function testModel() {
  if (!ready.value || !model.value || testing.value) return;
  const version = ++testVersion;
  verified.value = undefined; testing.value = true; testStatus.value = '正在测试模型…';
  try {
    const result = await testProfileModel({ ...probeInput(), model: model.value });
    if (version !== testVersion) return;
    verified.value = result; testStatus.value = `测试成功：${protocolNames[result.provider]}，耗时 ${result.elapsedMs} ms。`;
  } catch (error) {
    if (version === testVersion) testStatus.value = `测试失败：${probeError(error)}`;
  } finally { if (version === testVersion) testing.value = false; }
}
async function load() {
  try { list.value = await listModelProfiles(); } catch { notice.value = '无法读取模型配置。'; }
}
onMounted(load);
async function save() {
  if (saving.value || !ready.value || !name.value || !model.value) return;
  saving.value = true;
  try {
    const result = await saveModelProfile({
      id: original.value?.id, name: name.value, endpoint: endpoint.value, model: model.value,
      provider: protocol.value || verified.value?.provider || endpointProtocol(),
    }, key.value || null);
    close(); emit('changed'); await load();
    notice.value = result.memoryOnly ? '密钥仅在本次运行有效。' : '模型配置已保存。';
  } catch { notice.value = '保存失败，请检查端点和密钥。'; }
  finally { saving.value = false; }
}
async function remove(id: string) {
  try { await deleteModelProfile(id); removing.value = ''; close(); emit('changed'); await load(); }
  catch { notice.value = '删除失败。'; }
}
</script>
<template>
  <main>
    <header class="page-head"><div><h1>模型管理</h1><p>配置对话调试使用的模型和服务端点。</p></div>
      <button v-if="list.length" class="primary" @click="edit()">添加模型</button>
    </header>
    <div v-if="!list.length" class="empty"><h2>尚无模型配置</h2><p>添加服务端点和模型，开始对话调试。</p><button class="primary" @click="edit()">添加模型</button></div>
    <ul v-else class="profiles">
      <li v-for="p in list" :key="p.id">
        <div class="profile-row">
          <span class="avatar" aria-hidden="true">{{ Array.from(p.name.trim())[0]?.toLocaleUpperCase() || 'M' }}</span>
          <div class="identity"><h2 :title="p.name">{{p.name}}</h2><p class="model-id">{{p.model}}</p><p class="endpoint">{{p.endpoint}}</p></div>
          <div class="actions"><button @click="edit(p)">编辑</button><button class="danger text" @click="removing=p.id">删除</button></div>
        </div>
        <div v-if="removing===p.id" class="confirmation">删除「{{p.name}}」及其密钥？<button @click="removing=''">取消</button><button class="danger" @click="remove(p.id)">确认删除</button></div>
      </li>
    </ul>
    <p v-if="notice && !editing" role="status">{{notice}}</p>

    <dialog class="model-drawer" v-if="editing" ref="dialog" aria-labelledby="editor-title" @cancel.prevent="requestClose">
      <form @submit.prevent="!discard && save()">
        <header class="drawer-head"><h2 id="editor-title">{{original ? '编辑模型' : '添加模型'}}</h2>
          <button type="button" class="close" aria-label="关闭模型编辑" :disabled="saving" @click="requestClose">×</button>
        </header>
        <div class="fields" role="group" aria-labelledby="editor-title" :inert="saving || discard">
          <label>配置名称<input v-model.trim="name" name="name" required autofocus></label>
          <fieldset><legend>服务连接</legend><label>端点地址<input v-model.trim="endpoint" name="endpoint" type="url" required></label>
          <label>API 密钥 <input v-model="key" name="apiKey" type="password" autocomplete="off" :required="!reuseKey" :placeholder="reuseKey ? '留空以沿用此端点的密钥' : ''"></label>
          </fieldset><fieldset><legend>模型验证</legend><div class="model-field">
            <label for="model-name">模型名称</label>
            <div class="model-line"><input id="model-name" v-model.trim="model" name="model" placeholder="手动填写模型名称" required>
              <button type="button" :disabled="!ready" @click="discover">刷新列表</button></div>
            <p v-if="discoveryStatus" role="status">{{discoveryStatus}}</p>
            <LogLevelSelect v-if="models.length" class="model-picker" label="从列表选择" menu-id="profile-models"
              :model-value="models.includes(model) ? model : ''" :choices="[{value:'',label:'从列表选择模型'}, ...models.map(m=>({value:m,label:m}))]"
              @update:model-value="value=>{if(value)model=value}"/>
          </div>
          <button type="button" :disabled="saving || !ready || !model || testing" @click="testModel">测试模型</button>
            <p v-if="testStatus" class="test-result" :class="testing?'pending':verified?'success':'error'" role="status">{{testStatus}}</p>
          </fieldset><details><summary>高级设置</summary><label>接口格式<select v-model="protocol" name="protocol">
            <option value="">自动识别</option><option value="open_ai">OpenAI Chat Completions</option>
            <option value="responses">OpenAI Responses</option><option value="anthropic">Anthropic Messages</option>
          </select></label></details>
        </div>
        <footer>
          <div v-if="discard" class="discard" role="alert"><h3>放弃未保存的修改？</h3><p>当前填写的内容不会保存。</p>
            <button type="button" @click="discard=false">继续编辑</button><button type="button" class="danger" @click="close">放弃修改</button>
          </div>
          <template v-else>
            <p v-if="notice" class="error" role="alert">{{notice}}</p>
            <div class="footer-actions">
              <button type="button" :disabled="saving" @click="requestClose">取消</button>
              <button type="submit" class="primary" :disabled="saving || !ready || !name || !model">保存</button></div>
          </template>
        </footer>
      </form>
    </dialog>
  </main>
</template>
<style scoped>
main { max-width:76rem; margin:auto; padding:clamp(1rem,3vw,2rem); color:var(--text-primary); }
.page-head,.profile-row,.actions,.drawer-head,.footer-actions,.model-line { display:flex; align-items:center; gap:12px; }
.page-head,.drawer-head { justify-content:space-between; }
.page-head { margin-bottom:24px; }
h1 { font-size:22px; font-weight:600; }
h2 { font-size:17px; font-weight:600; }
p { color:var(--text-secondary); font-size:14px; }
.profiles,.empty { background:var(--bg-card); border:1px solid var(--border-subtle); border-radius:14px; }
.profiles { list-style:none; padding:0; }
li+li { border-top:1px solid var(--border-subtle); }
.profile-row { padding:16px 20px; }
.actions { flex:none; gap:8px; }
.avatar { display:grid; place-items:center; width:40px; height:40px; flex:none; border-radius:12px; background:linear-gradient(145deg,#60a5fa,var(--button-blue)); color:white; font-weight:650; font-size:18px; }
.identity { flex:1; min-width:0; }
.identity h2,.identity p { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.identity p { margin-top:3px; font:13px/1.5 var(--font-mono); }
.empty { text-align:center; padding:44px 16px; } .empty p { margin:6px 0 16px; }
button,input,select { height:40px; border-radius:8px; border:1px solid var(--border-subtle); background:var(--bg-card); color:var(--text-primary); padding:0 12px; }
button,summary { cursor:pointer; }
button:disabled { cursor:not-allowed; opacity:.55; }
button:hover:not(:disabled) { background:var(--workspace-chip); }
button.primary { background:var(--primary-color); color:var(--on-primary); border-color:transparent; }
button.primary:hover:not(:disabled) { background:var(--primary-hover); }
.text,.close { border:0; background:transparent; }
.danger,.error { color:var(--error); }
.confirmation { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:8px; padding:0 18px 14px; }
dialog { position:fixed; inset:0 0 0 auto; margin:0; width:min(480px,100vw); height:100dvh; max-width:none; max-height:none; border:0; padding:0; color:var(--text-primary); background:var(--bg-card); box-shadow:var(--shadow-lg); }
dialog::backdrop { background:rgb(15 23 42 / .4); }
@media(prefers-reduced-motion:no-preference) { dialog[open] { animation:enter .16s ease-out; } @keyframes enter { from {transform:translateX(100%)} } }
form { height:100%; display:flex; flex-direction:column; }
.drawer-head,footer { flex:none; padding:16px 24px; }
.drawer-head { border-bottom:1px solid var(--border-subtle); } .close { width:40px; font-size:22px; }
.fields { display:flex; flex-direction:column; gap:16px; overflow:auto; min-height:0; min-width:0; flex:1; padding:20px 24px; }
.fields > * { flex:none; }
label,.model-field { display:grid; gap:6px; font-size:14px; }
input,select { width:100%; min-width:0; background:white; color:#0f172a; border-color:#e2e8f0; }
input:focus,select:focus { outline:0; border-color:#3b82f6; box-shadow:0 0 0 3px rgb(59 130 246 /.15); }
.model-line input { flex:1; } .model-line button { flex:none; }
.fields .model-picker { width:100%; } .model-picker :deep(.trigger) { height:40px; }
.model-field p,.test-result { font-size:13px; } details label { margin-top:12px; }
footer { border-top:1px solid var(--border-subtle); } footer p { margin-bottom:8px; }
.footer-actions { flex-wrap:nowrap; gap:8px; } .footer-actions button:first-child { margin-right:auto; }
.success { color:var(--success); } .pending { color:var(--primary-color); }
.discard button+button { margin-left:8px; }
main { width:100%; max-width:64rem; box-sizing:border-box; padding:clamp(1.25rem,4vw,3.5rem); }
.page-head { align-items:flex-end; gap:1.25rem; }
.page-head h1 { font-size:clamp(1.5rem,3vw,2rem); line-height:1.2; letter-spacing:-.03em; }
.page-head p { margin-top:.5rem; }
.profiles,.empty { box-shadow:var(--shadow-sm); }
.empty { padding:clamp(2.5rem,8vw,6rem) 1rem; }
.empty h2 { font-size:1.25rem; }
.empty p { margin:.5rem 0 1.25rem; }
.profile-row { gap:1rem; padding:1.25rem; }
.avatar { background:var(--primary-soft); color:var(--primary-color); }
.identity .model-id { display:inline-block; max-width:100%; color:var(--workspace-action-ink); background:var(--workspace-chip); border-radius:4px; padding:1px 6px; }
.identity p { white-space:normal; overflow-wrap:anywhere; }
.identity .endpoint { font: .8125rem/1.5 var(--font-sans); }
.fields { background:var(--bg-primary); gap:1.25rem; }
fieldset { min-width:0; display:grid; gap:.875rem; margin:0; padding:1rem; background:var(--bg-card); border:1px solid var(--border-subtle); border-radius:var(--radius-lg); }
legend { padding:0 .375rem; font-size:.875rem; font-weight:650; }
fieldset > button { justify-self:start; }
input,select { background:var(--input-bg); color:var(--text-primary); border-color:var(--border-light); }
:where(button,input,select,summary):focus-visible { outline:2px solid var(--border-focus); outline-offset:2px; }
.footer-actions { justify-content:flex-end; flex-wrap:wrap; }
.footer-actions button:first-child { margin-right:0; }
@media(max-width:520px) {
  dialog { width:100vw; }
  .profile-row { display:grid; grid-template-columns:auto minmax(0,1fr); }
  .actions { grid-column:2; }
  .page-head { align-items:flex-start; flex-wrap:wrap; }
  .model-line { flex-wrap:wrap; }
  .model-line input { flex-basis:10rem; }
}

.page-head h1{display:flex;align-items:center;gap:12px}
.page-head h1::before{content:"";width:6px;height:30px;border-radius:3px;background:linear-gradient(180deg,#60a5fa,var(--primary-color))}
.profiles,.empty{border-radius:18px;overflow:hidden;box-shadow:0 8px 28px rgba(15,23,42,.07)}
.profile-row{transition:background .15s}
.profile-row:hover{background:color-mix(in srgb,var(--primary-color) 4%,var(--bg-card))}
.avatar{width:44px;height:44px;border-radius:14px;color:#fff;background:linear-gradient(135deg,var(--primary-color),#60a5fa);box-shadow:0 4px 12px color-mix(in srgb,var(--primary-color) 30%,transparent)}
button.primary{box-shadow:0 4px 14px color-mix(in srgb,var(--primary-color) 30%,transparent)}
dialog{border-radius:20px 0 0 20px}
fieldset{border-radius:16px;box-shadow:var(--shadow-sm)}
legend{color:var(--primary-color)}
.test-result.success{background:var(--success-bg);border:1px solid color-mix(in srgb,var(--success) 35%,transparent);border-radius:9px;padding:8px 12px}
</style>
