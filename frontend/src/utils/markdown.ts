import createDOMPurify from 'dompurify';
import { marked } from 'marked';

const purifier = createDOMPurify(window);

export function renderSafeMarkdown(source: string): string {
  const rendered = marked.parse(source, { async: false });
  if (typeof rendered !== 'string') return '';
  return purifier.sanitize(rendered, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['style'],
    ALLOW_DATA_ATTR: false,
  });
}
