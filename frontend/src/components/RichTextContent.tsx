
import React, { useMemo } from 'react';
import { sanitizeRichTextHtml, buildScopedStyleCss } from '../utils/richText';

const CONTENT_CSS = `
:where(.rich-text-content) {
  width: 100%;
  box-sizing: border-box;
  overflow-x: hidden;
  word-break: break-word;
}
:where(.rich-text-content, .rich-text-content *) {
  max-width: 100%;
  box-sizing: border-box;
  word-break: break-word;
  overflow-wrap: break-word;
}
:where(.rich-text-content) img {
  max-width: 100% !important;
  height: auto !important;
  display: block;
  margin: 8px 0;
}
:where(.rich-text-content) table {
  width: 100% !important;
  max-width: 100% !important;
  border-collapse: collapse;
  margin: 12px 0;
}
:where(.rich-text-content) table td, :where(.rich-text-content) table th {
  border: 1px solid var(--line-soft);
  padding: 8px 12px;
  word-break: break-word;
}
:where(.rich-text-content) table th { background-color: var(--accent-soft); font-weight: 500; }
:where(.rich-text-content) p { margin: 8px 0; }
:where(.rich-text-content) h1, :where(.rich-text-content) h2, :where(.rich-text-content) h3,
:where(.rich-text-content) h4, :where(.rich-text-content) h5, :where(.rich-text-content) h6 {
  margin: 16px 0 8px;
  font-weight: 600;
}
:where(.rich-text-content) ul, :where(.rich-text-content) ol { margin: 8px 0; padding-left: 24px; }
:where(.rich-text-content) a { color: var(--accent); }
:where(.rich-text-content) pre, :where(.rich-text-content) code {
  white-space: pre-wrap !important;
  word-break: break-word;
  overflow-x: hidden;
}
`;

let styleInjected = false;
function ensureStyleInjected() {
  if (styleInjected || typeof document === 'undefined') return;
  styleInjected = true;
  const el = document.createElement('style');
  el.setAttribute('data-rich-text-content', 'true');
  el.textContent = CONTENT_CSS;
  document.head.appendChild(el);
}

interface RichTextContentProps {
  html: string;
  className?: string;
  style?: React.CSSProperties;
}

const RichTextContent: React.FC<RichTextContentProps> = ({ html, className = '', style }) => {
  ensureStyleInjected();
  const scopedCss = useMemo(() => buildScopedStyleCss(html), [html]);
  const innerHtml = (scopedCss ? `<style>${scopedCss}</style>` : '') + sanitizeRichTextHtml(html || '');

  return (
    <div
      className={`rich-text-content ${className}`.trim()}
      style={style}
      dangerouslySetInnerHTML={{ __html: innerHtml }}
    />
  );
};

export default RichTextContent;
