

import React, { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';

import RichTextContent from './RichTextContent';
import type { MessageLink } from '../api/messages';

interface MessageContentProps {
  html: string;
  links?: MessageLink[];
}

export function injectEntityLinks(html: string, links: MessageLink[]): string {
  if (!html || !links.length) return html;

  const sorted = [...links]
    .filter((item) => item.text)
    .sort((a, b) => b.text.length - a.text.length);

  const doc = new DOMParser().parseFromString(`<div id="__msg_root__">${html}</div>`, 'text/html');
  const root = doc.getElementById('__msg_root__');
  if (!root) return html;

  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest('a, style, script')) continue;
    textNodes.push(node);
  }

  textNodes.forEach((node) => {
    const value = node.nodeValue || '';
    if (!value.trim()) return;

    const hits: { start: number; end: number; link: MessageLink }[] = [];
    sorted.forEach((link) => {
      let from = 0;
      while (from <= value.length - link.text.length) {
        const index = value.indexOf(link.text, from);
        if (index < 0) break;
        const end = index + link.text.length;
        const overlapped = hits.some((hit) => index < hit.end && hit.start < end);
        if (!overlapped) hits.push({ start: index, end, link });
        from = end;
      }
    });
    if (!hits.length) return;

    hits.sort((a, b) => a.start - b.start);
    const fragment = doc.createDocumentFragment();
    let cursor = 0;
    hits.forEach((hit) => {
      if (hit.start < cursor) return;
      if (hit.start > cursor) {
        fragment.appendChild(doc.createTextNode(value.slice(cursor, hit.start)));
      }
      const anchor = doc.createElement('a');
      anchor.setAttribute('href', hit.link.href);
      anchor.setAttribute('class', 'msg-entity-link');
      anchor.setAttribute('title', hit.link.label || hit.link.text);
      anchor.textContent = value.slice(hit.start, hit.end);
      fragment.appendChild(anchor);
      cursor = hit.end;
    });
    if (cursor < value.length) {
      fragment.appendChild(doc.createTextNode(value.slice(cursor)));
    }
    node.parentNode?.replaceChild(fragment, node);
  });

  return root.innerHTML;
}

const MessageContent: React.FC<MessageContentProps> = ({ html, links = [] }) => {
  const navigate = useNavigate();
  const mergedHtml = useMemo(() => injectEntityLinks(html || '', links), [html, links]);

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (!href.startsWith('/')) return;
    event.preventDefault();
    navigate(href);
  };

  return (
    <div onClick={handleClick}>
      <RichTextContent html={mergedHtml} />
    </div>
  );
};

export default MessageContent;
