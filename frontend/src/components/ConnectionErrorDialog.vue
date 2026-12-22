<template>
    <dialog ref="errorDialog" class="error-dialog" :aria-label="detail ? detail.name + '：错误详情' : '错误详情'" @close="detail = null">
      <template v-if="detail">
        <h3>{{ detail.name }}：{{ connectionIssue(detail.raw).reason }}</h3>
        <pre>{{ detail.raw || '没有更多错误信息。' }}</pre>
        <div class="modal-actions"><span role="status">{{ copyFeedback }}</span>
          <button type="button" class="btn" :disabled="!detail.raw" @click="copyError">复制</button>
          <button type="button" class="btn primary" autofocus @click="errorDialog?.close()">关闭</button>
        </div>
      </template>
    </dialog>
</template>
<script setup lang="ts">
import { nextTick, ref } from 'vue';
import { connectionIssue } from '@/utils/connectionIssue';
const errorDialog = ref<HTMLDialogElement | null>(null);
const detail = ref<{ name: string; raw: string } | null>(null);
const copyFeedback = ref('');
async function show(name: string, raw: string) {
  copyFeedback.value = '';
  detail.value = { name, raw };
  await nextTick();
  errorDialog.value?.showModal();
}
async function copyError() {
  const selected = detail.value;
  if (!selected?.raw) return;
  let copied = false;
  try {
    await navigator.clipboard.writeText(selected.raw);
    copied = true;
  } catch {
    // Keep the selection inside the modal; the rest of the document is inert.
    const field = document.createElement('textarea');
    field.value = selected.raw;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    const previous = document.activeElement;
    errorDialog.value?.append(field);
    try {
      field.select();
      copied = document.execCommand('copy');
    } catch { /* Manual selection remains available. */ }
    finally {
      field.remove();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll:true });
    }
  }
  if (detail.value === selected) copyFeedback.value = copied ? '已复制' : '复制失败，请手动复制';
}
defineExpose({ show });
</script>
<style scoped>
.btn { cursor: pointer; border: 1px solid var(--border-subtle); border-radius: 9px; padding: 8px 14px; background: var(--bg-card); color: var(--text-primary); font-weight: 600; font-size: 14px; }
.btn.primary { border-color: var(--primary-color); color: var(--on-primary); background: var(--primary-color); }
.error-dialog { margin:auto; width:min(520px, calc(100% - 32px)); max-height:85vh; overflow:auto; padding:22px; border:1px solid var(--border-subtle); border-radius:14px; background:var(--bg-card); color:var(--text-primary); }
.error-dialog::backdrop { background:rgba(15,23,42,.42); }
.error-dialog pre { margin:12px 0; padding:12px; max-height:50vh; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; background:var(--error-bg); color:var(--error); }
.error-dialog [role=status] { margin-right:auto; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
pre { font: 400 12.5px/1.5 var(--font-mono); }
</style>
