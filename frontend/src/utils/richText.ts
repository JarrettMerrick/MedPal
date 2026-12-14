
import DOMPurify from 'dompurify';
import { getFileToken } from './tokenStore';


const ALLOWED_TAGS = [
  'div', 'p', 'br', 'span', 'section', 'article',
  'header', 'footer', 'nav', 'main', 'aside',
  'figure', 'figcaption', 'address', 'details', 'summary',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup', 'col',
  'img', 'a',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup',
  'blockquote', 'hr', 'pre', 'code', 'kbd', 'samp', 'var', 'time', 'abbr',
  'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'defs', 'stop', 'title',
  'linearGradient', 'lineargradient', 'radialGradient', 'radialgradient',
];

const ALLOWED_ATTR = [
  'style', 'class', 'id', 'role', 'title', 'lang', 'dir',
  'src', 'alt', 'width', 'height', 'loading',
  'href', 'target', 'rel',
  'colspan', 'rowspan', 'span', 'align', 'valign',
  'border', 'cellpadding', 'cellspacing',
  'viewBox', 'viewbox', 'xmlns', 'fill', 'fill-rule', 'clip-rule',
  'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray',
  'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'points', 'transform', 'preserveAspectRatio', 'preserveaspectratio',
  'opacity', 'offset', 'stop-color', 'stop-opacity',
];

const FORBID_TAGS = [
  'script', 'iframe', 'embed', 'object', 'link', 'style',
  'form', 'input', 'button', 'select', 'textarea', 'meta', 'base', 'math',
  'foreignObject', 'foreignobject', 'use', 'image', 'animate', 'set',
  'animateMotion', 'animatemotion', 'animateTransform', 'animatetransform',
];

const FORBID_ATTR = [
  'onclick', 'ondblclick', 'onerror', 'onload', 'onunload',
  'onmouseover', 'onmouseout', 'onmousedown', 'onmouseup', 'onmousemove',
  'onkeydown', 'onkeyup', 'onkeypress',
  'onfocus', 'onblur', 'onchange', 'onsubmit', 'onreset',
  'onabort', 'ondrag', 'ondrop', 'oncopy', 'onpaste', 'oncut',
  'srcdoc', 'formaction', 'xlink:href',
];

const DANGEROUS_CSS_RE = /(javascript\s*:|vbscript\s*:|expression\s*\(|behavior\s*:|-moz-binding|@import)/gi;

const DANGEROUS_CSS_URL_RE = /url\s*\(\s*['"]?\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^)]*\)/gi;

const ALLOWED_URI_REGEXP = /^(?:(?:https?|mailto|tel):|\/|#|\.\/|\.\.\/|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i;

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.nodeType !== 1) return; 
  const el = node as Element;

  if (el.tagName === 'IMG') {
    const src = el.getAttribute('src') || '';
    if (src.trim().toLowerCase().startsWith('data:')) {
      el.removeAttribute('src');
    } else if (src.startsWith('/uploads/')) {
      const ftoken = getFileToken();
      if (ftoken) {
        const sep = src.includes('?') ? '&' : '?';
        el.setAttribute('src', `${src}${sep}ftoken=${encodeURIComponent(ftoken)}`);
      }
    }
  }

  if (el.tagName === 'A') {
    const href = el.getAttribute('href') || '';
    if (href.trim().toLowerCase().startsWith('javascript:')) {
      el.removeAttribute('href');
    } else if (el.getAttribute('target') === '_blank') {
      el.setAttribute('rel', 'noopener noreferrer');
    }
  }

  if (el.hasAttribute('style')) {
    const raw = el.getAttribute('style') || '';
    const cleaned = raw.replace(DANGEROUS_CSS_RE, '').replace(DANGEROUS_CSS_URL_RE, '');
    if (cleaned !== raw) {
      el.setAttribute('style', cleaned);
    }
  }
});

const STYLE_BLOCK_RE = /<style[^>]*>([\s\S]*?)<\/style>/gi;

export function extractStyleBlocks(html: string): string[] {
  const blocks: string[] = [];
  (html || '').replace(STYLE_BLOCK_RE, (_m, css: string) => {
    blocks.push(String(css || ''));
    return '';
  });
  return blocks.map((css) =>
    css
      .replace(DANGEROUS_CSS_RE, '')
      .replace(DANGEROUS_CSS_URL_RE, '')
      .replace(/\/\*[\s\S]*?\*\//g, ''),
  );
}

function splitSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      cur += ch;
      if (ch === quote && selector[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function prefixSelector(selectorGroup: string, scope: string): string {
  return splitSelectorList(selectorGroup)
    .map((raw) => {
      const sel = raw.trim();
      if (!sel) return '';
      if (/^(html|body|:root)$/i.test(sel)) return scope;
      if (sel === '*') return `${scope}, ${scope} *`;
      return `${scope} ${sel}`;
    })
    .filter(Boolean)
    .join(', ');
}

function findMatchingBrace(css: string, openIdx: number): number {
  let depth = 0;
  let quote = '';
  for (let i = openIdx; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === quote && css[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return i; }
  }
  return css.length; 
}

const NON_SCOPING_AT_RULES = new Set([
  'font-face', 'page', 'keyframes', '-webkit-keyframes', '-moz-keyframes',
  'counter-style', 'property', 'font-feature-values', 'viewport',
]);

function scopeNodes(css: string, scope: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const braceIdx = css.indexOf('{', i);
    const semiIdx = css.indexOf(';', i);
    if (semiIdx !== -1 && (braceIdx === -1 || semiIdx < braceIdx)) {
      const stmt = css.slice(i, semiIdx + 1).trim();
      if (stmt.startsWith('@')) { out += stmt; i = semiIdx + 1; continue; }
    }
    if (braceIdx === -1) { out += css.slice(i); break; }

    const prelude = css.slice(i, braceIdx).trim();
    const endIdx = findMatchingBrace(css, braceIdx);
    const inner = css.slice(braceIdx + 1, endIdx);

    if (prelude.startsWith('@')) {
      const name = (prelude.slice(1).match(/^[-a-z]+/i) || [''])[0].toLowerCase();
      out += NON_SCOPING_AT_RULES.has(name)
        ? `${prelude}{${inner}}`
        : `${prelude}{${scopeNodes(inner, scope)}}`;
    } else if (prelude) {
      out += `${prefixSelector(prelude, scope)}{${inner}}`;
    } else {
      out += `{${inner}}`;
    }
    i = endIdx + 1;
  }
  return out;
}

export function scopeCss(css: string, scope = '.rich-text-content'): string {
  return scopeNodes(css || '', scope);
}

export function buildScopedStyleCss(html: string, scope = '.rich-text-content'): string {
  const blocks = extractStyleBlocks(html).filter((b) => b.trim());
  if (!blocks.length) return '';
  return scopeCss(blocks.join('\n'), scope);
}

export function sanitizeRichTextHtml(html: string): string {
  const withoutStyleBlocks = (html || '').replace(STYLE_BLOCK_RE, '');
  return DOMPurify.sanitize(withoutStyleBlocks, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOWED_URI_REGEXP,
    ALLOW_DATA_ATTR: false,
    KEEP_CONTENT: true,
    RETURN_TRUSTED_TYPE: false,
  } as Parameters<typeof DOMPurify.sanitize>[1]);
}

export function sanitizeRichTextHtmlKeepStyle(html: string): string {
  const clean = sanitizeRichTextHtml(html);
  const blocks = extractStyleBlocks(html).filter((b) => b.trim());
  if (!blocks.length) return clean;
  const styleTag = blocks.map((css) => `<style>${css}</style>`).join('');
  return clean + styleTag;
}
