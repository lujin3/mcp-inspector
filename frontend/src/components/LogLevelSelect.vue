<template>
  <div ref="root" class="level-select" @focusout="leave">
    <button ref="trigger" type="button" class="trigger" aria-haspopup="listbox"
      :aria-label="'日志级别：' + options[selected].label" :aria-expanded="open"
      :aria-controls="open ? menuId : undefined" @click="open ? close() : show()"
      @keydown.down.prevent="show" @keydown.up.prevent="show">
      {{ options[selected].label }}
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="m3 6 5 5 5-5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </button>
    <ul v-if="open" :id="menuId" ref="menu" tabindex="-1" role="listbox" aria-label="日志级别"
      :aria-activedescendant="optionId(active)" @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)"
      @keydown.enter.prevent="choose(active)" @keydown.space.prevent="choose(active)" @keydown.esc.stop.prevent="close(true)">
      <li v-for="(option,index) in options" :id="optionId(index)" :key="option.value" role="option"
        :aria-selected="index === selected" :class="{ active:index === active }" @click="choose(index)">
        <i v-if="option.value" aria-hidden="true" :class="option.value"></i>{{ option.label }}
        <span v-if="index === selected" class="check" aria-hidden="true">✓</span>
      </li>
    </ul>
  </div>
</template>
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';

const props = defineProps<{ modelValue:string; menuId:string }>();
const emit = defineEmits<{ 'update:modelValue':[value:string] }>();
const options = [{value:'',label:'全部'}, {value:'WARN',label:'警告'}, {value:'ERROR',label:'错误'}];
const selected = computed(() => Math.max(0, options.findIndex(o => o.value === props.modelValue)));
const open = ref(false), active = ref(0);
const root = ref<HTMLElement>(), trigger = ref<HTMLButtonElement>(), menu = ref<HTMLElement>();
const optionId = (index:number) => props.menuId + '-' + index;
async function show() {
  if (open.value) return;
  active.value = selected.value;
  open.value = true;
  await nextTick();
  menu.value?.focus({preventScroll:true});
}
function close(restore = false) {
  open.value = false;
  if (restore) trigger.value?.focus({preventScroll:true});
}
function choose(index:number) {
  emit('update:modelValue', options[index].value);
  close(true);
}
function move(delta:number) {
  active.value = (active.value + delta + options.length) % options.length;
}
function leave(event:FocusEvent) {
  if (!root.value?.contains(event.relatedTarget as Node | null)) close();
}
function outside(event:PointerEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) close();
}
onMounted(() => document.addEventListener('pointerdown', outside, true));
onUnmounted(() => document.removeEventListener('pointerdown', outside, true));
</script>
<style scoped>
.level-select { position:relative; width:112px; flex:none; font-size:13px; }
.trigger { box-sizing:border-box; width:100%; height:34px; padding:0 10px; display:flex; align-items:center; justify-content:space-between; line-height:1.5; border:1px solid var(--border-subtle); border-radius:8px; background:var(--bg-card); color:var(--text-primary); cursor:pointer; }
.trigger:hover { border-color:#cbd5e1; }
.trigger svg { color:var(--text-secondary); }
.trigger[aria-expanded=true] { border-color:var(--primary-color); box-shadow:0 0 0 3px color-mix(in srgb,var(--primary-color) 15%,transparent); }
.trigger[aria-expanded=true] svg { transform:rotate(180deg); }
@media (prefers-reduced-motion:no-preference) { .trigger svg { transition:transform 140ms ease; } }
ul { position:absolute; z-index:10; inset:calc(100% + 4px) 0 auto; margin:0; padding:4px; list-style:none; border:1px solid var(--border-subtle); border-radius:10px; background:var(--bg-card); box-shadow:0 8px 24px rgb(15 23 42 / .12); outline:0; }
li { display:flex; align-items:center; gap:7px; height:32px; padding:0 10px; border-radius:6px; color:var(--text-primary); cursor:pointer; }
li:hover,li.active { background:var(--workspace-chip); }
li[aria-selected=true] { background:var(--primary-soft); color:var(--primary-color); }
ul:focus-visible li.active { outline:1px solid var(--primary-color); outline-offset:-1px; }
li i { width:6px; height:6px; flex:none; border-radius:50%; }
.WARN { background:#f59e0b; } .ERROR { background:#dc2626; }
.check { margin-left:auto; }
</style>
