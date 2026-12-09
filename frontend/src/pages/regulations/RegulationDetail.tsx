// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 制度详情页（含富文本渲染 + 修改历史）。
 * [改进] 手写 div → Card/Tag/Timeline，权鉴 → LockOutlined 无权限提示
 */

import React, { useEffect, useState } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { Alert, Card, Descriptions, Tag, Button, Typography, Spin, Timeline, Modal, App, List, Space } from 'antd';
import { DownloadOutlined, EditOutlined, ClockCircleOutlined, EyeOutlined, FilePdfOutlined } from '@ant-design/icons';
import { getRegulation, getRegulationHistoryDetail, fetchRegulationFileCover } from '../../api/regulations';
import type { Regulation, RegulationHistory } from '../../types/regulation';
import { formatDateTime } from '../../utils/time';
// [新增 2026-11-04] 关联文件下载与大小展示
import { downloadDesignFile, formatFileSize } from '../../utils/fileUtils';
// [新增 2026-11-05] 制度以 PDF 为准：详情页直接展示 PDF 首页截图
import { isPdfExt, pickRegulationPdf } from '../../utils/regulationFile';
import RegulationPdfPreview from '../../components/RegulationPdfPreview';
// [修复 2026-09-09] 统一富文本渲染容器：制度正文/历史版本与编辑器预览口径一致
import RichTextContent from '../../components/RichTextContent';
import { useAuth } from '../../contexts/AuthContext';
import { hasPermission, PERM_REGULATION_EDIT } from '../../utils/permissions';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';

const { Text } = Typography;

const RegulationDetail: React.FC = () => {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [data, setData] = useState<Regulation | null>(null);
  // [改进] 获取来源页面URL，用于返回按钮恢复原始状态
  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo;

  const canEdit = hasPermission(user, PERM_REGULATION_EDIT);
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  // [新增] 历史版本详情弹窗
  const [historyDetail, setHistoryDetail] = useState<RegulationHistory | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  // [新增 2026-11-05] PDF 首页截图与在线预览
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [coverLoading, setCoverLoading] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [previewFileId, setPreviewFileId] = useState<number | null>(null);
  const [previewFileName, setPreviewFileName] = useState<string>('');

  const showHistoryDetail = async (h: RegulationHistory) => {
    setHistoryLoading(true);
    try {
      const detail = await getRegulationHistoryDetail(Number(id), h.id);
      setHistoryDetail(detail);
    } catch { message.error('获取版本详情失败'); }
    finally { setHistoryLoading(false); }
  };

  useEffect(() => {
    if (id) {
      getRegulation(Number(id))
        .then((res) => setData(res))
        .catch(() => {})
        .finally(() => setLoading(false));
    }
  }, [id]);

  // [新增 2026-11-05] 制度以 PDF 为准：有 PDF 就不再展示富文本
  const pdfFile = pickRegulationPdf(data?.files);

  useEffect(() => {
    if (!data || !pdfFile) {
      setCoverUrl(null);
      setCoverFailed(false);
      return undefined;
    }
    let objectUrl: string | null = null;
    let cancelled = false;
    setCoverLoading(true);
    setCoverFailed(false);
    fetchRegulationFileCover(data.id, pdfFile.file_id)
      .then((url) => {
        if (cancelled) { URL.revokeObjectURL(url); return; }
        objectUrl = url;
        setCoverUrl(url);
      })
      .catch(() => { if (!cancelled) setCoverFailed(true); })
      .finally(() => { if (!cancelled) setCoverLoading(false); });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [data, pdfFile]);

  if (loading) return <div style={{ textAlign: 'center', padding: 48 }}><Spin size="large" /></div>;
  if (!data) return <div style={{ textAlign: 'center', padding: 48, color: 'var(--text-3)' }}>制度不存在</div>;

  // [新增 2026-11-05] 审核状态（存量记录无值视为已发布）
  const reviewStatus = data.review_status || 'approved';

  return (
    <PageContainer maxWidth={960}>
      <PageHeader
        title="制度详情"
        onBack={() => navigate(returnTo || '/regulations')}
        extra={canEdit && reviewStatus !== 'pending'
          ? <Button type="primary" icon={<EditOutlined />} onClick={() => navigate(`/regulations/edit/${id}`, { state: { returnTo } })}>编辑</Button>
          : undefined}
      />

      {/* [新增 2026-11-05] 审核状态提示：待审核不发布、驳回可修改后重新提交 */}
      {reviewStatus === 'pending' && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="该制度待制度来源人审核确认"
          description={`来源人：${data.source_name || data.source_user_id || '-'}；审核通过后才会发布并能继续修改。`}
        />
      )}
      {reviewStatus === 'rejected' && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message="制度已被来源人驳回，修改后可重新提交审核"
          description={data.review_comment ? `驳回原因：${data.review_comment}` : undefined}
        />
      )}

      {/* 基本信息 */}
      <Card title="基本信息" style={{ marginBottom: 16 }}>
        <Descriptions column={{ xs: 1, sm: 2 }} size="small">
          <Descriptions.Item label="制度名称"><Text strong>{data.name}</Text></Descriptions.Item>
          <Descriptions.Item label="所属类别">
            {data.category_name ? <Tag color="blue">{data.category_name}</Tag> : '-'}
          </Descriptions.Item>
          <Descriptions.Item label="制度来源">
            {data.source_name || data.source_user_id
              ? `${data.source_name || ''}${data.source_user_id ? `（${data.source_user_id}）` : ''}`
              : '-'}
          </Descriptions.Item>
          <Descriptions.Item label="审核状态">
            {reviewStatus === 'pending' ? <Tag color="gold">待审核</Tag>
              : reviewStatus === 'rejected' ? <Tag color="red">已驳回</Tag>
                : <Tag color="green">已发布</Tag>}
            {data.reviewed_by ? <Text type="secondary" style={{ marginLeft: 8 }}>审核人：{data.reviewed_by}</Text> : null}
          </Descriptions.Item>
          <Descriptions.Item label="制度版本">{data.version || '-'}</Descriptions.Item>
          <Descriptions.Item label="创建人">{data.created_by || '-'}</Descriptions.Item>
          <Descriptions.Item label="创建时间">{data.created_at ? formatDateTime(data.created_at) : '-'}</Descriptions.Item>
          <Descriptions.Item label="最后修改人">{data.updated_by || '-'}</Descriptions.Item>
          <Descriptions.Item label="最后修改时间">{data.updated_at ? formatDateTime(data.updated_at) : '-'}</Descriptions.Item>
        </Descriptions>
      </Card>

      {/* 制度内容：[新增 2026-11-05] 有 PDF 时以 PDF 为准，直接显示首页截图 */}
      <Card
        title={pdfFile ? '制度内容（PDF）' : '制度内容'}
        style={{ marginBottom: 16 }}
        extra={pdfFile ? (
          <Space size={8}>
            <Button
              size="small"
              icon={<EyeOutlined />}
              onClick={() => { setPreviewFileId(pdfFile.file_id); setPreviewFileName(pdfFile.name || '制度 PDF'); }}
            >
              在线预览
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              onClick={() => downloadDesignFile(pdfFile.file_id, pdfFile.name || `文件 #${pdfFile.file_id}`)}
            >
              下载
            </Button>
          </Space>
        ) : undefined}
      >
        {pdfFile ? (
          coverLoading ? (
            <div style={{ textAlign: 'center', padding: 32 }}><Spin /></div>
          ) : coverUrl ? (
            <img
              src={coverUrl}
              alt={pdfFile.name || '制度 PDF'}
              onClick={() => { setPreviewFileId(pdfFile.file_id); setPreviewFileName(pdfFile.name || '制度 PDF'); }}
              style={{
                display: 'block', width: '100%', maxWidth: 680, margin: '0 auto',
                borderRadius: 6, boxShadow: '0 2px 12px rgba(0,0,0,0.10)', cursor: 'zoom-in',
              }}
            />
          ) : (
            <Alert
              type={coverFailed ? 'warning' : 'info'}
              showIcon
              message="PDF 首页截图暂不可用"
              description="可点击右上角「在线预览」查看完整 PDF。"
            />
          )
        ) : data.content ? (
          <RichTextContent className="regulation-content" html={data.content} />
        ) : (
          <Text type="secondary">暂无内容</Text>
        )}
      </Card>

      {/* [新增 2026-11-04] 关联的制度设计文件（引用文件管理，不复制） */}
      {(data.files || []).length > 0 && (
        <Card title={`关联制度文件（${(data.files || []).length}）`} style={{ marginBottom: 16 }}>
          <List
            size="small"
            dataSource={data.files || []}
            renderItem={(item) => (
              <List.Item
                actions={[
                  // [新增 2026-11-05] PDF 文件提供在线预览
                  ...(isPdfExt(item.file_ext) && !item.is_deleted ? [
                    <Button
                      key="preview"
                      type="link"
                      size="small"
                      icon={<FilePdfOutlined />}
                      onClick={() => { setPreviewFileId(item.file_id); setPreviewFileName(item.name || `文件 #${item.file_id}`); }}
                    >
                      在线预览
                    </Button>,
                  ] : []),
                  <Button
                    key="download"
                    type="link"
                    size="small"
                    icon={<DownloadOutlined />}
                    onClick={() => downloadDesignFile(item.file_id, item.name || `文件 #${item.file_id}`)}
                  >
                    下载
                  </Button>,
                ]}
              >
                <Space size={8} wrap>
                  <Text>{item.name || `文件 #${item.file_id}`}</Text>
                  {item.file_ext && <Tag>{item.file_ext.replace('.', '').toUpperCase()}</Tag>}
                  {item.file_size ? (
                    <Text type="secondary" style={{ fontSize: 12 }}>{formatFileSize(item.file_size)}</Text>
                  ) : null}
                  {item.is_deleted && <Tag color="orange">已进回收站</Tag>}
                </Space>
              </List.Item>
            )}
          />
        </Card>
      )}

      {/* 修改历史 */}
      {data.history && data.history.length > 0 && (
        <Card title="历史版本" style={{ marginBottom: 16 }}>
          <Timeline
            items={data.history.map((h) => ({
              dot: <ClockCircleOutlined />,
              children: (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <Text strong>{h.version || '-'}</Text>
                    <Button size="small" type="link" icon={<EyeOutlined />} loading={historyLoading} onClick={() => showHistoryDetail(h)}>查看</Button>
                  </div>
                  {h.change_summary && <Text style={{ display: 'block' }}>{h.change_summary}</Text>}
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {h.edited_by || '-'} · {h.edited_at ? formatDateTime(h.edited_at) : '-'}
                  </Text>
                </div>
              ),
            }))}
          />
        </Card>
      )}

      {/* 历史版本详情弹窗 */}
      <Modal
        open={!!historyDetail}
        title={`版本详情: ${historyDetail?.version || '-'}`}
        onCancel={() => setHistoryDetail(null)}
        footer={<Button onClick={() => setHistoryDetail(null)}>关闭</Button>}
        width={800}
      >
        {historyDetail && (
          <div style={{ maxHeight: '60vh', overflow: 'auto' }}>
            <div style={{ marginBottom: 12 }}>
              <Text type="secondary">修改人: {historyDetail.edited_by || '-'}</Text>
              <br />
              <Text type="secondary">修改时间: {historyDetail.edited_at ? formatDateTime(historyDetail.edited_at) : '-'}</Text>
              {historyDetail.change_summary && (
                <>
                  <br />
                  <Text type="secondary">修改摘要: {historyDetail.change_summary}</Text>
                </>
              )}
            </div>
            <RichTextContent
              className="regulation-content"
              html={historyDetail.content || '暂无内容'}
              style={{ border: '1px solid var(--line-soft)', borderRadius: 6, padding: 16, background: 'var(--neu-page-bg)' }}
            />
          </div>
        )}
      </Modal>

      {/* [新增 2026-11-05] PDF 在线预览弹窗 */}
      <RegulationPdfPreview
        open={previewFileId !== null}
        regulationId={data.id}
        fileId={previewFileId ?? undefined}
        fileName={previewFileName}
        onClose={() => setPreviewFileId(null)}
      />

      <style>{`
        .regulation-content img { max-width: 100%; height: auto; margin: 8px 0; }
        .regulation-content table { border-collapse: collapse; width: 100%; margin: 12px 0; }
        .regulation-content table td, .regulation-content table th { border: 1px solid var(--line-soft); padding: 8px 12px; }
        .regulation-content table th { background-color: var(--neu-page-bg); font-weight: 500; }
        .regulation-content p { margin: 8px 0; }
        .regulation-content h1,.regulation-content h2,.regulation-content h3,.regulation-content h4,.regulation-content h5,.regulation-content h6 { margin: 16px 0 8px; font-weight: 600; }
        .regulation-content ul,.regulation-content ol { margin: 8px 0; padding-left: 24px; }
        .regulation-content li { margin: 4px 0; }
      `}</style>
    </PageContainer>
  );
};

export default RegulationDetail;
