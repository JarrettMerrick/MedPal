

import React, { useEffect, useState, useRef } from 'react';
import { downloadBlob } from '../../utils/fileUtils';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { Descriptions, Tag, Button, Spin, Row, Col, Typography, Space, App, Flex, theme, Divider, Empty, Input } from 'antd';
import { EditOutlined, DeleteOutlined, UserDeleteOutlined, UserAddOutlined, DownloadOutlined, CheckOutlined, CloseOutlined, EyeOutlined, CopyOutlined } from '@ant-design/icons';
import { useAuth } from '../../contexts/AuthContext';
import { getStaff, deleteStaff, updateStaffStatus } from '../../api/staff';
import { getCards, confirmCard, rejectCard } from '../../api/staff-cards';
import { getOriginalUrl, getOriginalPreferredCandidates } from '../../utils/imageUtils';
import SafeImage, { type SafeImageRef } from '../../components/SafeImage';
import type { Staff } from '../../types/staff';
import type { StaffCard } from '../../types/staff-card';
import { parseExpertiseParagraphs } from '../../utils/expertiseParagraphs';
import { getErrorMessage } from '../../utils/format';
import { WORK_TYPE_LABELS, WORK_TYPE_HEX } from '../../types/staff';
import { hasPermission, PERM_STAFF_EDIT, PERM_STAFF_DELETE, PERM_STAFF_STATUS, PERM_CARD_UPLOAD, PERM_STAFF_VIEW, PERM_STAFF_VIEW_HISTORY, PERM_STAFF_COPY_DETAIL } from '../../utils/permissions';
import { copyText } from '../../utils/clipboard';
import ModificationHistoryButton from '../../components/ModificationHistoryButton';
import { listStaffChangesByStaff, type StaffChangeItem } from '../../api/staffChanges';
import StaffChangeNotice from '../../components/StaffChangeNotice';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';

const { Text, Title } = Typography;
const { useToken } = theme;

const PORTRAIT_PHOTO_W = 200; 
const PORTRAIT_PHOTO_H = 260; 
const CARD_BOX_MIN_W = 150;   
const CARD_BOX_MAX_W = 400;   

const buildStaffDetailText = (s: Staff): string => {
  const rows: [string, string | null | undefined][] = [
    ['姓名', s.name],
    ['工号', s.employee_id],
    ['工种', WORK_TYPE_LABELS[s.work_type] || s.work_type],
    ['科室', s.department],
    ['职称', s.title],
    ['职务', s.position],
    ['学历', s.education],
    ['专业特长', s.expertise_short],
    ['详细介绍', s.expertise_standard],
    ['社会任职', s.social_appointments],
    ['所获荣誉', s.honors],
    ['备注', s.remarks],
    ['状态', s.status === 'active' ? '在职' : '已离职'],
  ];
  return rows
    .filter(([, value]) => value && String(value).trim())
    .map(([label, value]) => `${label}：${String(value).trim()}`)
    .join('\n');
};

const STYLES = {
  loading: { textAlign: 'center' as const, padding: 80 } as React.CSSProperties,
  sectionTitle: { marginTop: 0, marginBottom: 8 } as React.CSSProperties,
  blockText: { display: 'block' as const, marginBottom: 8 } as React.CSSProperties,
  photoContainer: { display: 'flex' as const, flexDirection: 'column' as const, alignItems: 'center', gap: 4 } as React.CSSProperties,
  photoWrapper: { position: 'relative' as const } as React.CSSProperties,
  photoOverlay: { position: 'absolute' as const, inset: 0, background: 'rgba(0,0,0,0.4)', borderRadius: 4, display: 'flex' as const, alignItems: 'center', justifyContent: 'center', gap: 8, opacity: 0 } as React.CSSProperties,
  photoLabel: { fontSize: 12 } as React.CSSProperties,
  preWrap: { whiteSpace: 'pre-wrap' as const, display: 'block' as const, lineHeight: 1.8 } as React.CSSProperties,
  preWrapSimple: { whiteSpace: 'pre-wrap' as const } as React.CSSProperties,
};

const computeCardBox = (w: number, h: number): { width: number; height: number } => {
  const ratio = w / h;
  const width = Math.min(CARD_BOX_MAX_W, Math.max(CARD_BOX_MIN_W, Math.round(PORTRAIT_PHOTO_H * ratio)));
  return { width, height: PORTRAIT_PHOTO_H };
};

const StaffDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const { message, modal } = App.useApp();
  const { token } = useToken();

  const [staff, setStaff] = useState<Staff | null>(null);
  const [loading, setLoading] = useState(true);
  const [cards, setCards] = useState<StaffCard[]>([]);
  const [pendingChanges, setPendingChanges] = useState<StaffChangeItem[]>([]);
  const [cardSizes, setCardSizes] = useState<Record<number, { w: number; h: number }>>({});
  const cardImageRefs = useRef<Record<number, SafeImageRef | null>>({});
  const frontImageRef = useRef<SafeImageRef | null>(null);
  const sideImageRef = useRef<SafeImageRef | null>(null);

  const isSelf = staff && staff.employee_id === user?.employee_id;
  const canEdit = hasPermission(user, PERM_STAFF_EDIT) || isSelf;
  const canDelete = hasPermission(user, PERM_STAFF_DELETE);
  const canChangeStatus = hasPermission(user, PERM_STAFF_STATUS);
  const canConfirmCard = !!isSelf || hasPermission(user, PERM_CARD_UPLOAD);
  const canViewHistory = hasPermission(user, PERM_STAFF_VIEW) && hasPermission(user, PERM_STAFF_VIEW_HISTORY);
  const canCopyDetail = hasPermission(user, PERM_STAFF_COPY_DETAIL);

  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo;

  const loadPending = React.useCallback(() => {
    if (!id) return;
    listStaffChangesByStaff(id)
      .then((r) => setPendingChanges(r.items))
      .catch(() => setPendingChanges([]));
  }, [id]);

  useEffect(() => {
    if (id) {
      getStaff(id).then((data) => { setStaff(data); setLoading(false); }).catch(() => navigate(returnTo || '/staff'));
      getCards({ entity_id: id, page: 1, page_size: 100 }).then((data) => {
        setCards(data.items.filter((c) => c.status !== 'rejected'));
      }).catch(() => {});
      loadPending();
    }
  }, [id, navigate, returnTo, loadPending]);

  const handleDelete = () => {
    if (!staff) return;
    modal.confirm({
      title: `确定要删除 ${staff.name}（${staff.employee_id}）吗？`,
      content: '此操作不可恢复！',
      okText: '确认删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => { try { await deleteStaff(staff.employee_id); navigate(returnTo || '/staff'); } catch (err) { message.error(getErrorMessage(err, '删除失败')); } },
    });
  };

  const handleToggleStatus = () => {
    if (!staff) return;
    if (staff.status === 'resigned') {
      modal.confirm({
        title: `确定要将 ${staff.name}（${staff.employee_id}）恢复在职吗？`,
        content: '恢复后将清空其离职记录（离职时间/原因），登录账号同步恢复启用。',
        okText: '确认恢复', cancelText: '取消',
        onOk: async () => {
          try {
            await updateStaffStatus(staff.employee_id, 'active');
            setStaff({ ...staff, status: 'active', resigned_at: null, resign_reason: null });
            message.success('已恢复在职');
          } catch (err) { message.error(getErrorMessage(err, '操作失败')); }
        },
      });
      return;
    }

    let reason = '';
    modal.confirm({
      title: `确定要将 ${staff.name}（${staff.employee_id}）标记离职吗？`,
      okText: '确认离职', okType: 'danger', cancelText: '取消',
      content: (
        <div>
          <p style={{ marginBottom: 8 }}>
            标记后其登录账号将<strong>立即停用</strong>，并通过站内信通知超级管理员与相关科室管理员。
          </p>
          <Input
            placeholder="离职原因（可选，便于后续核查）"
            maxLength={200}
            onChange={(e) => { reason = e.target.value; }}
          />
        </div>
      ),
      onOk: async () => {
        try {
          const trimmed = reason.trim();
          await updateStaffStatus(staff.employee_id, 'resigned', trimmed || undefined);
          setStaff({
            ...staff, status: 'resigned',
            resigned_at: new Date().toISOString(),
            resign_reason: trimmed || null,
          });
          message.success('已标记离职');
        } catch (err) { message.error(getErrorMessage(err, '操作失败')); }
      },
    });
  };

  const handleCopyDetail = async () => {
    if (!staff) return;
    const ok = await copyText(buildStaffDetailText(staff));
    if (ok) message.success('员工详情已复制到剪贴板');
    else message.error('复制失败，请手动选择文本复制');
  };

  const handleConfirmCard = async (cardId: number) => {
    try { await confirmCard(cardId); setCards((p) => p.map((c) => c.id === cardId ? { ...c, status: 'confirmed' } : c)); } catch (err) { message.error(getErrorMessage(err, '确认失败')); }
  };

  const handleRejectCard = (cardId: number) => {
    const reason = window.prompt('请输入拒绝原因（可选）：');
    if (reason === null) return;
    rejectCard(cardId, reason || undefined).then(() => {
      setCards((p) => p.filter((c) => c.id !== cardId));
    }).catch((err) => message.error(getErrorMessage(err, '拒绝失败')));
  };

  const downloadImage = async (path: string, typeLabel: string) => {
    try {
      const employeeId = staff?.employee_id || 'unknown';
      const realExt = path.includes('.') ? path.slice(path.lastIndexOf('.')) : '.jpg';
      let finalName = `${employeeId}_${typeLabel}${realExt}`;
      let url = getOriginalUrl(path) || '';
      for (const cand of getOriginalPreferredCandidates(path)) {
        try {
          const probe = await fetch(cand, { method: 'HEAD' });
          if (probe.ok) {
            url = cand;
            break;
          }
        } catch {  }
      }
      const resp = await fetch(url);
      const blob = await resp.blob();
      const mimeExt: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
      finalName = `${employeeId}_${typeLabel}${mimeExt[blob.type] || realExt}`;
      downloadBlob(blob, finalName);
    } catch {  }
  };

  if (loading) return <div style={STYLES.loading}><Spin size="large" /></div>;
  if (!staff) return null;

  const showAdvanced = staff.work_type === 'doctor' || staff.work_type === 'technician';

  const renderExpertiseField = (label: string, raw: string | null | undefined) => {
    const paragraphs = parseExpertiseParagraphs(raw);
    if (paragraphs.length === 0) return null;
    return (
      <div style={{ marginBottom: token.marginLG }}>
        <Title level={5} style={{ marginTop: 0, marginBottom: token.marginSM, color: token.colorPrimary }}>{label}</Title>
        <Flex vertical gap={token.marginMD}>
          {paragraphs.map((p) => (
            <div key={p.sort_order}>
              {p.sort_order > 0 && <Divider style={{ margin: `${token.marginSM}px 0` }} />}
              {p.title && (
                <Text strong style={{ display: 'block', marginBottom: token.marginXS, color: token.colorText }}>
                  {p.title}
                </Text>
              )}
              <Text style={{ whiteSpace: 'pre-wrap', display: 'block', lineHeight: 1.8 }}>{p.content}</Text>
            </div>
          ))}
        </Flex>
      </div>
    );
  };

  return (
    <PageContainer maxWidth={960}>
      { }
      <div className="page-enter">
      { }
      <PageHeader
        title={staff.name}
        onBack={() => navigate(returnTo || '/staff')}
        extra={(
          <Space>
            { }
            {canViewHistory && (
              <ModificationHistoryButton
                entityType="staff"
                entityId={staff.employee_id}
                entityName={staff.name}
              />
            )}
            { }
            {canCopyDetail && (
              <Button icon={<CopyOutlined />} onClick={handleCopyDetail}>一键复制</Button>
            )}
            {canEdit && <Button type="primary" icon={<EditOutlined />} onClick={() => navigate(`/staff/edit/${staff.employee_id}`, { state: { returnTo } })}>编辑</Button>}
            {canChangeStatus && (
              <Button
                icon={staff.status === 'active' ? <UserDeleteOutlined /> : <UserAddOutlined />}
                danger={staff.status === 'active'}
                onClick={handleToggleStatus}
              >
                {staff.status === 'active' ? '标记离职' : '恢复在职'}
              </Button>
            )}
            {canDelete && <Button danger icon={<DeleteOutlined />} onClick={handleDelete}>删除</Button>}
          </Space>
        )}
      />

      { }
      <StaffChangeNotice
        changes={pendingChanges}
        onReviewed={() => {
          loadPending();
          if (id) getStaff(id).then(setStaff).catch(() => {});
        }}
      />

      { }
      { }
      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">基本信息</span>
        </div>
        <div className="panel__body">
          <Descriptions
            column={{ xs: 1, sm: 2, lg: 3 }}
            size="small"
            colon={false}
            labelStyle={{ color: 'var(--text-3)', marginInlineEnd: 16 }}
          >
            <Descriptions.Item label="工号">
              <span className="person-card__id">{staff.employee_id}</span>
            </Descriptions.Item>
            <Descriptions.Item label="姓名">{staff.name}</Descriptions.Item>
            <Descriptions.Item label="工种">
              <span className="person-card__type">
                <i
                  className="person-card__dot"
                  style={{ background: WORK_TYPE_HEX[staff.work_type] || 'var(--text-3)' }}
                />
                {WORK_TYPE_LABELS[staff.work_type] || staff.work_type}
              </span>
            </Descriptions.Item>
            <Descriptions.Item label="所属部门">{staff.department || '-'}</Descriptions.Item>
            <Descriptions.Item label="职称">{staff.title || '-'}</Descriptions.Item>
            <Descriptions.Item label="职务">{staff.position || '-'}</Descriptions.Item>
            <Descriptions.Item label="学历">{staff.education || '-'}</Descriptions.Item>
            <Descriptions.Item label="状态">
              <span className="person-card__type">
                <i
                  className="person-card__dot"
                  style={{ background: staff.status === 'active' ? 'var(--ok)' : 'var(--text-disabled)' }}
                />
                {staff.status === 'active' ? '在职' : '离职'}
              </span>
            </Descriptions.Item>
          </Descriptions>
        </div>
      </section>

      { }
      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">照片资料</span>
        </div>
        <div className="panel__body">
        <Row gutter={[token.marginLG, token.marginMD]} align="top">
          { }
          <Col flex="0 0 auto">
            <Text strong style={STYLES.blockText}>形象照</Text>
            <Flex gap={token.marginLG} align="flex-start" wrap="wrap">
              { }
              <div className="staff-detail-photo" style={STYLES.photoContainer}>
                <div className="staff-detail-image" style={STYLES.photoWrapper}>
                  <SafeImage
                    ref={frontImageRef}
                    src={staff.front_photo}
                    emptyText="暂未上传，请上传！"
                    alt="正面形象照"
                    style={{ width: PORTRAIT_PHOTO_W, height: PORTRAIT_PHOTO_H, objectFit: 'cover', borderRadius: token.borderRadius }}
                  />
                  {staff.front_photo && (
                    <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.4)', borderRadius: token.borderRadius, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: token.marginSM, opacity: 0 }}>
                      <Button size="small" ghost icon={<EyeOutlined />} onClick={() => frontImageRef.current?.preview()}>预览</Button>
                      <Button size="small" ghost icon={<DownloadOutlined />} onClick={() => downloadImage(staff.front_photo!, 'front')}>下载</Button>
                    </div>
                  )}
                </div>
                <Text type="secondary" style={STYLES.photoLabel}>正面</Text>
              </div>
              { }
              <div className="staff-detail-photo" style={STYLES.photoContainer}>
                <div className="staff-detail-image" style={STYLES.photoWrapper}>
                  <SafeImage
                    ref={sideImageRef}
                    src={staff.side_photo}
                    emptyText="暂未上传，请上传！"
                    alt="侧面形象照"
                    style={{ width: PORTRAIT_PHOTO_W, height: PORTRAIT_PHOTO_H, objectFit: 'cover', borderRadius: token.borderRadius }}
                  />
                  {staff.side_photo && (
                    <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.4)', borderRadius: token.borderRadius, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: token.marginSM, opacity: 0 }}>
                      <Button size="small" ghost icon={<EyeOutlined />} onClick={() => sideImageRef.current?.preview()}>预览</Button>
                      <Button size="small" ghost icon={<DownloadOutlined />} onClick={() => downloadImage(staff.side_photo!, 'side')}>下载</Button>
                    </div>
                  )}
                </div>
                <Text type="secondary" style={STYLES.photoLabel}>侧面</Text>
              </div>
            </Flex>
          </Col>

          { }
          <Col flex="1 1 0" style={{ minWidth: 280 }}>
            <Text strong style={STYLES.blockText}>工作卡片</Text>
            {cards.length > 0 ? (
              <Flex gap={token.marginLG} align="flex-start" wrap="wrap">
                {cards.map((card) => {
                  const size = cardSizes[card.id];
                  const box = size ? computeCardBox(size.w, size.h) : { width: PORTRAIT_PHOTO_W, height: PORTRAIT_PHOTO_H };
                  return (
                    <div key={card.id} className="staff-detail-photo" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: token.marginXS, width: 'fit-content' }}>
                      <div className="staff-detail-image" style={{ position: 'relative' }}>
                        <SafeImage
                          ref={(el) => { cardImageRefs.current[card.id] = el; }}
                          src={card.card_photo}
                          emptyText="暂未上传，请上传！"
                          alt="工作卡片"
                          onLoad={(e) => {
                            const img = e.target as HTMLImageElement;
                            if (img.naturalWidth && img.naturalHeight) {
                              setCardSizes((prev) => (
                                prev[card.id] && prev[card.id].w === img.naturalWidth && prev[card.id].h === img.naturalHeight
                                  ? prev
                                  : { ...prev, [card.id]: { w: img.naturalWidth, h: img.naturalHeight } }
                              ));
                            }
                          }}
                          style={{
                            width: box.width,
                            height: box.height,
                            objectFit: 'contain',
                            backgroundColor: token.colorFillQuaternary,
                            borderRadius: token.borderRadius,
                            objectPosition: 'center',
                          }}
                        />
                        {card.card_photo && (
                          <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.4)', borderRadius: token.borderRadius, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: token.marginSM, opacity: 0 }}>
                            <Button size="small" ghost icon={<EyeOutlined />} onClick={() => cardImageRefs.current[card.id]?.preview()}>预览</Button>
                            <Button size="small" ghost icon={<DownloadOutlined />} onClick={() => downloadImage(card.card_photo, 'card')}>下载</Button>
                            { }
                            {card.status === 'pending' && canConfirmCard && card.can_confirm && (
                              <>
                                <Button size="small" ghost icon={<CheckOutlined />} onClick={() => handleConfirmCard(card.id)}>确认</Button>
                                <Button size="small" danger ghost icon={<CloseOutlined />} onClick={() => handleRejectCard(card.id)}>拒绝</Button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                      <Space size={token.marginXS}>
                        <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>卡片照片</Text>
                        <Tag color={card.status === 'confirmed' ? 'green' : card.status === 'pending' ? 'gold' : 'default'}>
                          {card.status === 'confirmed' ? '已确认' : card.status === 'pending' ? '待确认' : '已拒绝'}
                        </Tag>
                      </Space>
                    </div>
                  );
                })}
              </Flex>
            ) : (
              <div className="staff-detail-photo" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: token.marginXS, width: 'fit-content' }}>
                <div className="staff-detail-image">
                  <SafeImage
                    src={null}
                    emptyText="暂未上传，请上传！"
                    alt="工作卡片"
                    style={{ width: PORTRAIT_PHOTO_W, height: PORTRAIT_PHOTO_H, objectFit: 'contain', backgroundColor: token.colorFillQuaternary, borderRadius: token.borderRadius, objectPosition: 'center' }}
                  />
                </div>
                <Space size={token.marginXS}>
                  <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>卡片照片</Text>
                  <Tag color="default">待上传</Tag>
                </Space>
              </div>
            )}
          </Col>
        </Row>
        </div>
      </section>

      { }
      {showAdvanced && (
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">专业能力</span>
          </div>
          <div className="panel__body">
          { }
          {staff.expertise_short && (
            <div style={{ marginBottom: token.marginLG }}>
              <Flex justify="space-between" align="center" wrap="wrap" gap={token.marginSM} style={{ marginBottom: token.marginXS }}>
                <Title level={5} style={{ ...STYLES.sectionTitle, color: 'var(--text-1)' }}>专业擅长（简）</Title>
                <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                  100 字以内，用于文字排版不能显示太多的地方
                </Text>
              </Flex>
              <Text style={STYLES.preWrapSimple}>{staff.expertise_short}</Text>
            </div>
          )}

          { }
          {renderExpertiseField('专业擅长', staff.expertise_standard)}
          {renderExpertiseField('社会任职', staff.social_appointments)}
          {renderExpertiseField('获得荣誉', staff.honors)}

          { }
          {!staff.expertise_short && !staff.expertise_standard && !staff.social_appointments && !staff.honors && (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无专业能力信息" />
          )}
          </div>
        </section>
      )}

      { }
      {staff.remarks && (
        <section className="panel">
          <div className="panel__head">
            <span className="panel__title">备注</span>
          </div>
          <div className="panel__body">
            <Text style={STYLES.preWrapSimple}>{staff.remarks}</Text>
          </div>
        </section>
      )}

      { }

      <style>{`
        .staff-detail-image:hover > button,
        .staff-detail-image:hover > div { opacity: 1 !important; }
      `}</style>
      </div>
    </PageContainer>
  );
};

export default StaffDetail;
