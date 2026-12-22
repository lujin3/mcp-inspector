import { describe, expect, it } from 'vitest';
import { expandResourceTemplate, resourceTemplateVariables } from '../resourceTemplate';

describe('resource template expansion', () => {
  it('returns variables and expands a valid resource URI', () => {
    const template = 'file:///workspace/{+path}';
    expect(resourceTemplateVariables(template)).toEqual(['path']);
    expect(expandResourceTemplate(template, { path: 'notes/today.txt' })).toBe('file:///workspace/notes/today.txt');
  });

  it('reports the original URI and a safe diagnostic for invalid expansion', () => {
    const template = 'file:///workspace/{path}';
    expect(() => expandResourceTemplate(template, {})).toThrow(`无法展开资源模板 URI "${template}"`);
    expect(() => expandResourceTemplate('javascript:{value}', { value: 'alert(1)' })).toThrow(/无法展开资源模板 URI .*不支持的资源 URI scheme/);
  });
});
