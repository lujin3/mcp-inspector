import createDOMPurify from 'dompurify';
import { marked, Marked } from 'marked';

const purifier = createDOMPurify(window);

const escapeText = (s: string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const chatParser = new Marked({ renderer: {
  html: ({ text }) => escapeText(text),
  image: ({ text }) => escapeText(text),
} });

export function renderChatMarkdown(source: string): string {
  return purifier.sanitize(chatParser.parse(source, { async: false }), {
    ALLOWED_TAGS: ['p','br','em','strong','del','blockquote','ul','ol','li','pre','code','h1','h2','h3','h4','h5','h6','table','thead','tbody','tr','th','td','hr','a'],
    ALLOWED_ATTR: ['href','start'],
  });
}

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
