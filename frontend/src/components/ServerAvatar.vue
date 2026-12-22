<template>
  <span class="server-avatar" aria-hidden="true">
    <template v-if="initial">{{ initial }}</template>
    <svg v-else width="26" height="26" viewBox="0 0 32 32" focusable="false" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
      <path d="M6 10h5l5 6h9M6 23h5l4-5"/><circle cx="5" cy="10" r="2.5"/><circle cx="5" cy="23" r="2.5"/><rect x="24" y="13" width="5" height="6" rx="1.5"/>
    </svg>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ name: string }>();
const initial = computed(() => {
  const first = Array.from(props.name.trim())[0];
  if (!first || /\p{Nd}/u.test(first)) return '';
  return /[a-z]/.test(first) ? first.toUpperCase() : first;
});
</script>

<style scoped>
.server-avatar {
  display: grid;
  place-items: center;
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  background: linear-gradient(135deg, #3B82F6, #60A5FA);
  color: #fff;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.5;
}
</style>
