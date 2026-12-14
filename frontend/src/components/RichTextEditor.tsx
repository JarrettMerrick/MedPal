
import React, { useState, useEffect, useMemo, useRef } from 'react';
import '@wangeditor/editor/dist/css/style.css';
import { Editor, Toolbar } from '@wangeditor/editor-for-react';
import { IDomEditor, IEditorConfig, IToolbarConfig } from '@wangeditor/editor';
import { Segmented, Button, Alert } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import api from '../api/client';
import { sanitizeRichTextHtml, sanitizeRichTextHtmlKeepStyle } from '../utils/richText';
import RichTextContent from './RichTextContent';

interface RichTextEditorProps {
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  className?: string;
}

type EditorMode = 'visual' | 'source' | 'preview';

const isAdvancedHtml = (html: string): boolean =>
  /<style[\s>]/i.test(html) ||
  /class\s*=\s*["']/i.test(html) ||
  /<(div|section|article|header|footer|nav|aside|figure)[\s>]/i.test(html);

const EDITOR_CSS = `
.rte-root { width: 100%; box-sizing: border-box; }
.rte-container {
  width: 100%; box-sizing: border-box; border: 1px solid var(--line-soft);
  border-radius: var(--radius-control); overflow: hidden; background: var(--bg-surface);
}
.rte-header {
  display: flex; align-items: center; justify-content: flex-end;
  gap: 8px; flex-wrap: wrap; padding: 8px 10px;
  background: var(--bg-surface); border-bottom: 1px solid var(--line-softer);
}
.rte-body { width: 100%; box-sizing: border-box; }
.rte-body .w-e-bar { flex-wrap: wrap; }
.rte-body .w-e-bar-item-group { flex-wrap: wrap; }
.rte-body .w-e-scroll { overflow-x: hidden !important; }
.rte-body .w-e-text-container,
.rte-body .w-e-text-container * {
  max-width: 100%; box-sizing: border-box; word-break: break-word; overflow-wrap: break-word;
}
.rte-body .w-e-text-container img { max-width: 100% !important; height: auto !important; }
.rte-body .w-e-text-container table { width: 100% !important; table-layout: fixed; }
.rte-source {
  display: block; width: 100%; box-sizing: border-box; min-height: 360px;
  padding: 12px 14px; border: 0; outline: none; resize: vertical;
  font-family: Consolas, Monaco, 'Courier New', monospace; font-size: 13px; line-height: 1.7;
  white-space: pre-wrap; word-break: break-word; overflow-x: hidden; color: var(--text-1);
}
.rte-preview {
  width: 100%; box-sizing: border-box; padding: 12px 14px;
  min-height: 200px; max-height: 520px; overflow-y: auto; overflow-x: hidden;
}
.rte-notice { padding: 16px; }
@media (max-width: 768px) {
  .rte-header { justify-content: flex-start; }
  .rte-source { min-height: 260px; font-size: 12px; }
}
`;

const isImageFile = (file: File): boolean => file.type.startsWith('image/');

const uploadImage = async (file: File): Promise<string | null> => {
  const formData = new FormData();
  formData.append('file', file);
  try {
    const res = await api.post('/uploads/richtext', formData);
    return res.data?.url || null;
  } catch {
    return null;
  }
};

const RichTextEditor: React.FC<RichTextEditorProps> = ({
  value,
  onChange,
  placeholder = '请输入内容...',
  className = '',
}) => {
  const [editor, setEditor] = useState<IDomEditor | null>(null);
  const [html, setHtml] = useState<string>(value ?? '');
  const [advanced, setAdvanced] = useState<boolean>(() => isAdvancedHtml(value ?? ''));
  const [mode, setMode] = useState<EditorMode>(() => (isAdvancedHtml(value ?? '') ? 'source' : 'visual'));
  const [sourceText, setSourceText] = useState<string>(value ?? '');
  const [compact, setCompact] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches,
  );

  const suppressRef = useRef(false);

  const commit = (next: string, nextAdvanced: boolean) => {
    setHtml(next);
    setAdvanced(nextAdvanced);
    onChange?.(next);
  };

  const loadIntoEditor = (content: string) => {
    if (!editor) return;
    suppressRef.current = true;
    editor.setHtml(content || '');
    window.setTimeout(() => { suppressRef.current = false; }, 0);
  };

  const handleCreated = (ed: IDomEditor) => {
    setEditor(ed);
    if (advanced) return;
    suppressRef.current = true;
    ed.setHtml(sanitizeRichTextHtml(html) || '');
    window.setTimeout(() => { suppressRef.current = false; }, 0);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 768px)');
    const handler = (e: MediaQueryListEvent) => setCompact(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  useEffect(() => {
    if (value === undefined || value === html) return;
    const adv = isAdvancedHtml(value);
    setHtml(value);
    setAdvanced(adv);
    setSourceText(value);
    if (!adv) loadIntoEditor(sanitizeRichTextHtml(value));
  }, [value]);

  useEffect(() => {
    return () => {
      if (editor == null) return;
      editor.destroy();
      setEditor(null);
    };
  }, [editor]);

  const handleChange = (ed: IDomEditor) => {
    if (advanced || suppressRef.current) return;
    commit(ed.getHtml(), false);
  };

  const applySource = () => {
    const adv = isAdvancedHtml(sourceText);
    const cleaned = adv ? sanitizeRichTextHtmlKeepStyle(sourceText) : sanitizeRichTextHtml(sourceText);
    commit(cleaned, adv);
    setSourceText(cleaned);
    if (!adv) loadIntoEditor(cleaned);
  };

  const handleModeChange = (next: EditorMode) => {
    if (next === mode) return;
    if (mode === 'source' && next !== 'source') applySource();
    if (next === 'source') setSourceText(html);
    if (next === 'visual' && !advanced) loadIntoEditor(sanitizeRichTextHtml(html));
    setMode(next);
  };

  const forceVisualEdit = () => {
    const simple = sanitizeRichTextHtml(html);
    setAdvanced(false);
    commit(simple, false);
    loadIntoEditor(simple);
  };

  const toolbarConfig: Partial<IToolbarConfig> = {};

  const editorConfig: Partial<IEditorConfig> = {
    placeholder,
    MENU_CONF: {
      uploadImage: {
        customUpload: async (file: File, insertFn: (url: string, alt?: string, href?: string) => void) => {
          if (!isImageFile(file)) return;
          const url = await uploadImage(file);
          if (url) insertFn(url);
        },
      },
    },
    customPaste: (ed: IDomEditor, event: ClipboardEvent) => {
      const clipboard = event.clipboardData;
      if (!clipboard) return true;
      const pastedHtml = clipboard.getData('text/html');
      const plainText = clipboard.getData('text/plain');
      if (pastedHtml) {
        if (isAdvancedHtml(pastedHtml)) {
          const cleaned = sanitizeRichTextHtmlKeepStyle(pastedHtml);
          commit(cleaned, true);
          setSourceText(cleaned);
          setMode('source');
          return false;
        }
        ed.dangerouslyInsertHtml(sanitizeRichTextHtml(pastedHtml));
        return false;
      }
      if (plainText) {
        ed.insertText(plainText);
        return false;
      }
      return false;
    },
  };

  const showEditor = mode === 'visual' && !advanced;
  const previewHtml = useMemo(() => html, [html]);

  return (
    <div className={`rte-root ${className}`.trim()}>
      <style>{EDITOR_CSS}</style>
      <div className="rte-container">
        <div className="rte-header">
          {mode === 'source' && (
            <Button size="small" type="primary" icon={<CheckOutlined />} onClick={applySource}>
              应用源码
            </Button>
          )}
          <Segmented
            value={mode}
            onChange={(v) => handleModeChange(v as EditorMode)}
            options={[
              { label: '可视化', value: 'visual' },
              { label: '源码', value: 'source' },
              { label: '预览', value: 'preview' },
            ]}
          />
        </div>

        { }
        {mode === 'visual' && advanced && (
          <div className="rte-notice">
            <Alert
              type="info"
              showIcon
              message="当前内容包含自定义 HTML（class 排版 / 样式表 / div 布局）"
              description="可视化编辑会丢失这些结构，请在「源码」模式中编辑。预览与发布效果不受影响。"
              action={
                <Button size="small" danger onClick={forceVisualEdit}>
                  仍要可视化编辑
                </Button>
              }
            />
          </div>
        )}

        <div className="rte-body" style={{ display: showEditor ? 'block' : 'none' }}>
          <Toolbar editor={editor} defaultConfig={toolbarConfig} mode="default" style={{ borderBottom: '1px solid var(--line-softer)' }} />
          <Editor
            defaultConfig={editorConfig}
            onCreated={handleCreated}
            onChange={handleChange}
            mode="default"
            style={{ height: compact ? 300 : 420, overflowY: 'auto' }}
          />
        </div>

        { }
        {mode === 'source' && (
          <textarea
            className="rte-source"
            value={sourceText}
            onChange={(e) => setSourceText(e.target.value)}
            spellCheck={false}
            placeholder="可输入或粘贴完整 HTML（含 <style> 样式表与 class 排版）；点击「应用源码」自动安全过滤，结构与样式完整保留"
          />
        )}

        {mode === 'preview' && (
          <div className="rte-preview">
            {previewHtml ? (
              <RichTextContent html={previewHtml} />
            ) : (
              <span style={{ color: 'var(--text-3)' }}>暂无内容</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default RichTextEditor;
