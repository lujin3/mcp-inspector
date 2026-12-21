import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, it } from 'vitest';

const { window } = new JSDOM('');
Object.assign(globalThis, { window, document: window.document });

const { renderSafeMarkdown } = await import('../markdown');

describe('renderSafeMarkdown', () => {
  beforeEach(() => {
    window.document.body.innerHTML = '';
  });

  it('removes script tags while preserving safe markdown text', () => {
    const html = renderSafeMarkdown('# Safe title\n\n<script>alert(1)</script>visible');
    expect(html).toContain('<h1>Safe title</h1>');
    expect(html).toContain('visible');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('alert(1)');
  });

  it('removes event-handler attributes from raw HTML', () => {
    const html = renderSafeMarkdown('<img src="x" onerror="alert(1)">');
    expect(html).not.toMatch(/onerror\s*=/i);
    expect(html).not.toContain('alert(1)');
  });

  it('removes javascript URLs from links', () => {
    const html = renderSafeMarkdown('[click](javascript:alert%281%29)');
    expect(html).not.toMatch(/href\s*=\s*["']?javascript:/i);
    expect(html).not.toContain('javascript:');
  });
});
