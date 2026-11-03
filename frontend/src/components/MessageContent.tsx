// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * [新增 2026-10-20] 站内信正文渲染：把后端识别出的实体文本（科室 / 员工 / 工号 /
 * 标识编号 / 制度）自动包成站内跳转链接。
 *
 * 为什么在 HTML 字符串层注入、而不是渲染后再改 DOM：
 *   - RichTextContent 每次渲染都会重设 innerHTML，渲染后改 DOM 会被下一次 render 抹掉；
 *   - 先在字符串里插入 <a>，再交给 RichTextContent 统一清洗（DOMPurify 放行 a[href]），
 *     链接样式、排版、图片令牌逻辑都与原富文本完全一致。
 *
 * 安全与体验：
 *   - 只在**文本节点**内替换（DOMParser 遍历），不会动标签属性、<style>、<script>；
 *   - 长实体优先（「心血管内科」先于「内科」），且替换区间不重叠；
 *   - 站内链接点击由容器统一拦截，用 react-router 跳转（不整页刷新）；
 *     外部链接（非 / 开头）保持原有浏览器行为。
 */

import React, { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';

import RichTextContent from './RichTextContent';
import type { MessageLink } from '../api/messages';

interface MessageContentProps {
  /** 原富文本 HTML（或纯文本） */
  html: string;
  /** 后端返回的实体链接候选；为空时与原展示完全一致 */
  links?: MessageLink[];
}

/** 把命中的实体文本包成 <a class="msg-entity-link" href="...">（仅文本节点） */
export function injectEntityLinks(html: string, links: MessageLink[]): string {
  if (!html || !links.length) return html;

  // 同一实体可能来自姓名与工号两条候选，先按文本去重；长文本优先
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
    // 跳过已有链接、样式与脚本内容
    if (node.parentElement?.closest('a, style, script')) continue;
    textNodes.push(node);
  }

  textNodes.forEach((node) => {
    const value = node.nodeValue || '';
    if (!value.trim()) return;

    // 收集该文本节点内所有不重叠的命中区间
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

  /** 站内链接走 SPA 路由；外部链接保持默认行为 */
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
