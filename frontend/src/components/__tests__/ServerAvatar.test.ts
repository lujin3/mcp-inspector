// @vitest-environment jsdom
import { createApp, h } from 'vue';
import { expect, it } from 'vitest';
import ServerAvatar from '../ServerAvatar.vue';

it.each([
  ['  gateway', 'G'], ['服务器', '服'], ['🛰server', '🛰'],
  ['1号节点', ''], ['９号节点', ''], ['', ''], ['  ', ''],
])('renders a decorative initial or connection icon for %j', (name, initial) => {
  const root = document.createElement('div');
  const app = createApp({ render: () => h(ServerAvatar, { name }) });
  app.mount(root);
  try {
    expect(root.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
    expect(root.textContent?.trim()).toBe(initial);
    expect(Boolean(root.querySelector('svg'))).toBe(!initial);
  } finally { app.unmount(); }
});
