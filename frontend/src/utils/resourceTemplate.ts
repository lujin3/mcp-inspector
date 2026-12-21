import uriTemplate from 'uri-template';

function variables(template: string): string[] {
  try {
    const ast = uriTemplate.parse(template).ast as { parts: Array<{ type: string; variables?: Array<{ name: string }> }> };
    return [...new Set(ast.parts.flatMap((part) => part.type === 'expression'
      ? (part.variables ?? []).map(({ name }) => name) : []))];
  } catch {
    return [];
  }
}

export function resourceTemplateVariables(template: string): string[] {
  return variables(template);
}

export function expandResourceTemplate(template: string, values: Record<string, string>): string {
  try {
    const parsedTemplate = uriTemplate.parse(template);
    const names = variables(template);
    if (names.some((name) => !values[name]?.trim())) throw new Error('模板变量未填写');
    const resolved = parsedTemplate.expand(values);
    if (/[{}]/.test(resolved)) throw new Error('未完成的资源模板变量');
    const parsed = new URL(resolved);
    if (['javascript:', 'data:', 'vbscript:'].includes(parsed.protocol)) throw new Error('不支持的资源 URI scheme');
    return resolved;
  } catch (error) {
    const diagnostic = error instanceof Error ? error.message : '模板变量无效';
    throw new Error(`无法展开资源模板 URI "${template}"：${diagnostic}`);
  }
}
