<template>
  <div ref="root" class="level-select" @focusout="leave">
    <button :disabled="disabled || !options.length" ref="trigger" type="button" class="trigger select-trigger" aria-haspopup="listbox"
      :title="options[selected]?.label ?? placeholder" :aria-label="label + '：' + (options[selected]?.label ?? placeholder)" :aria-expanded="open"
      :aria-controls="open ? menuId : undefined" @click="open ? close() : show()"
      @keydown.down.prevent="show" @keydown.up.prevent="show">
      <span class="caption">{{ options[selected]?.label ?? placeholder }}</span>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="m3 6 5 5 5-5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </button>
    <ul v-if="open" :id="menuId" ref="menu" tabindex="-1" role="listbox" :aria-label="label"
      :aria-activedescendant="optionId(active)" @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)"
      @keydown.enter.prevent="choose(active)" @keydown.space.prevent="choose(active)" @keydown.esc.stop.prevent="close(true)">
      <li v-for="(option,index) in options" :id="optionId(index)" :key="option.value" role="option"
        :aria-selected="index === selected" :class="{ active:index === active }" @click="choose(index)">
        <i v-if="!choices && option.value" aria-hidden="true" :class="option.value"></i><span class="caption" :title="option.label">{{ option.label }}</span>
        <span v-if="index === selected" class="check" aria-hidden="true">✓</span>
      </li>
    </ul>
  </div>
</template>
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';

const props = withDefaults(defineProps<{ modelValue:string; menuId:string; choices?:{value:string;label:string}[]; label?:string; placeholder?:string; disabled?:boolean }>(), {label:'日志级别', placeholder:'请选择'});
const emit = defineEmits<{ 'update:modelValue':[value:string] }>();
const options = computed(()=>props.choices ?? [{value:'',label:'全部'}, {value:'WARN',label:'警告'}, {value:'ERROR',label:'错误'}]);
const selected = computed(() => Math.max(0, options.value.findIndex(o => o.value === props.modelValue)));
const open = ref(false), active = ref(0);
const root = ref<HTMLElement>(), trigger = ref<HTMLButtonElement>(), menu = ref<HTMLElement>();
const optionId = (index:number) => props.menuId + '-' + index;
async function show() {
  if (open.value || props.disabled || !options.value.length) return;
  active.value = selected.value;
  open.value = true;
  await nextTick();
  menu.value?.focus({preventScroll:true});
  revealActive();
}
function close(restore = false) {
  open.value = false;
  if (restore) trigger.value?.focus({preventScroll:true});
}
function choose(index:number) {
  emit('update:modelValue', options.value[index].value);
  close(true);
}
function revealActive() {
  menu.value?.children[active.value]?.scrollIntoView?.({ block: 'nearest' });
}
function move(delta:number) {
  active.value = (active.value + delta + options.value.length) % options.value.length;
  revealActive();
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
.caption { min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
ul { box-sizing:border-box; max-height:240px; overflow-y:auto; }
.trigger:hover { border-color:var(--border-light); }
.trigger svg { flex:none; color:var(--text-secondary); }
.trigger[aria-expanded=true] { border-color:var(--primary-color); box-shadow:0 0 0 3px color-mix(in srgb,var(--primary-color) 15%,transparent); }
.trigger[aria-expanded=true] svg { transform:rotate(180deg); }
@media (prefers-reduced-motion:no-preference) { .trigger svg { transition:transform 140ms ease; } }
ul { position:absolute; z-index:10; inset:calc(100% + 4px) 0 auto; margin:0; padding:4px; list-style:none; border:1px solid var(--border-subtle); border-radius:10px; background:var(--bg-card); box-shadow:var(--shadow-md); outline:0; }
li { display:flex; align-items:center; gap:7px; height:34px; padding:0 10px; border-radius:6px; color:var(--text-primary); cursor:pointer; }
li:hover,li.active { background:var(--workspace-chip); }
li[aria-selected=true] { background:var(--primary-soft); color:var(--primary-color); }
ul:focus-visible li.active { outline:1px solid var(--primary-color); outline-offset:-1px; }
li i { width:6px; height:6px; flex:none; border-radius:50%; }
.WARN { background:#f59e0b; } .ERROR { background:#dc2626; }
.check { margin-left:auto; }
</style>
