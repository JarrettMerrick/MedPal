

import React, { useEffect, useState } from 'react';
import { downloadBlob } from '../../utils/fileUtils';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { Card, Descriptions, Tag, Button, Spin, Row, Col, Typography, Space, Empty, Modal, theme, App } from 'antd';
import { EditOutlined, DeleteOutlined, DownloadOutlined, CopyOutlined } from '@ant-design/icons';
import { getDepartment, deleteDepartment, getDepartmentStaffStats } from '../../api/departments';
import type { DepartmentStaffMember } from '../../api/departments';
import { useAuth } from '../../contexts/AuthContext';
import { getOriginalUrl } from '../../utils/imageUtils';
import SafeImage from '../../components/SafeImage';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import type { Department } from '../../types/department';
import { hasPermission, PERM_DEPT_EDIT, PERM_DEPT_DELETE, PERM_DEPT_VIEW, PERM_DEPT_VIEW_HISTORY, PERM_DEPT_COPY_DETAIL } from '../../utils/permissions';
import { copyText } from '../../utils/clipboard';
import ModificationHistoryButton from '../../components/ModificationHistoryButton';

const { Title, Text } = Typography;
const { useToken } = theme;

const buildDepartmentText = (d: Department): string => {
  const lines: string[] = [`科室名称：${d.name}`, `科室分类：${d.category}`];
  if (d.description?.trim()) {
    lines.push(`科室介绍：${d.description.trim()}`);
  }
  if (d.specialties?.length) {
    lines.push('', '特色技术：');
    d.specialties.forEach((spec, index) => {
      const detail = spec.detail?.trim();
      lines.push(`${index + 1}. ${spec.name}${detail ? `：${detail}` : ''}`);
    });
  }
  if (d.equipments?.length) {
    lines.push('', '特色设备：');
    d.equipments.forEach((equip, index) => {
      const meta = [
        equip.model?.trim() ? `型号 ${equip.model.trim()}` : '',
        equip.function_description?.trim() ? `功能：${equip.function_description.trim()}` : '',
        equip.features?.trim() ? `特点：${equip.features.trim()}` : '',
      ].filter(Boolean).join('；');
      lines.push(`${index + 1}. ${equip.name}${meta ? `（${meta}）` : ''}`);
    });
  }
  return lines.join('\n');
};

const TITLE_ORDER = [
  '主任医师', '副主任医师', '主治医师', '住院医师',
  '主任技师', '副主任技师', '主管技师', '技师',
  '主任护师', '副主任护师', '主管护师', '护师', '护士',
];

const titleRank = (title: string): number => {
  if (title === '未知') return TITLE_ORDER.length + 1;
  const index = TITLE_ORDER.indexOf(title);
  return index === -1 ? TITLE_ORDER.length : index;
};

const DepartmentDetail: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams<{ id: string }>();
  const { token } = useToken();
  const { user } = useAuth();
  const [department, setDepartment] = useState<Department | null>(null);
  const [staffStats, setStaffStats] = useState<{ category: string; titles: Record<string, number>; total: number; members?: DepartmentStaffMember[] } | null>(null);
  const [memberPreview, setMemberPreview] = useState<DepartmentStaffMember | null>(null);
  const [loading, setLoading] = useState(true);

  const returnTo = (location.state as { returnTo?: string } | null)?.returnTo;

  const canEdit = department ? hasPermission(user, PERM_DEPT_EDIT) : false;
  const canDelete = hasPermission(user, PERM_DEPT_DELETE);
  const canViewHistory = hasPermission(user, PERM_DEPT_VIEW) && hasPermission(user, PERM_DEPT_VIEW_HISTORY);
  const canCopyDetail = hasPermission(user, PERM_DEPT_COPY_DETAIL);
  const { modal, message } = App.useApp();

  useEffect(() => {
    if (id) {
      const deptId = Number(id);
      getDepartment(deptId).then((data) => { setDepartment(data); setLoading(false); }).catch(() => setLoading(false));
      getDepartmentStaffStats(deptId).then(setStaffStats).catch(() => {});
    }
  }, [id]);

  const handleDelete = () => {
    modal.confirm({
      title: '确定要删除该科室吗？',
      content: '删除后数据无法恢复，是否继续？',
      okText: '确认删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => { try { await deleteDepartment(Number(id)); navigate(returnTo || '/departments'); } catch {  } },
    });
  };

  const handleCopyDetail = async () => {
    if (!department) return;
    const ok = await copyText(buildDepartmentText(department));
    if (ok) message.success('科室介绍已复制到剪贴板');
    else message.error('复制失败，请手动选择文本复制');
  };

  const downloadImage = async (path: string, filename: string) => {
    try {
      const realExt = path.includes('.') ? path.slice(path.lastIndexOf('.')) : '.jpg';
      let base = filename.includes('.') ? filename.slice(0, filename.lastIndexOf('.')) : filename;
      base = base.replace(/[\\/:*?"<>|]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '') || '图片';
      const finalName = `${base}${realExt}`;
      const url = getOriginalUrl(path) || '';
      const resp = await fetch(url);
      const blob = await resp.blob();
      downloadBlob(blob, finalName);
    } catch {  }
  };

  const categoryColorMap: Record<string, string> = { '护理病区': 'purple', '行政科室': 'green', '临床专科': 'blue' };

  const sortedTitles = staffStats
    ? Object.keys(staffStats.titles).sort((a, b) => titleRank(a) - titleRank(b))
    : [];

  const memberGroups: { title: string; members: DepartmentStaffMember[] }[] = [];
  if (staffStats?.members?.length) {
    const grouped = new Set<DepartmentStaffMember>();
    sortedTitles.forEach((title) => {
      const group = staffStats.members!.filter((m) => (m.title || '未知') === title);
      group.forEach((m) => grouped.add(m));
      if (group.length) memberGroups.push({ title, members: group });
    });
    const rest = staffStats.members.filter((m) => !grouped.has(m));
    if (rest.length) memberGroups.push({ title: '未知', members: rest });
  }

  if (loading) return <div style={{ textAlign: 'center', padding: 80 }}><Spin size="large" /></div>;
  if (!department) return <div style={{ textAlign: 'center', padding: 80, color: 'var(--text-3)' }}>科室信息不存在</div>;

  return (
    <PageContainer maxWidth={960}>
      { }
      <div className="page-enter">
      <PageHeader
        title="科室详情"
        onBack={() => navigate(returnTo || '/departments')}
        extra={(
          <Space>
            { }
            {canViewHistory && (
              <ModificationHistoryButton
                entityType="department"
                entityId={department.id}
                entityName={department.name}
              />
            )}
            { }
            {canCopyDetail && (
              <Button icon={<CopyOutlined />} onClick={handleCopyDetail}>一键复制</Button>
            )}
            {canEdit && <Button icon={<EditOutlined />} onClick={() => navigate(`/departments/edit/${department.id}`, { state: { returnTo } })}>编辑</Button>}
            {canDelete && <Button danger icon={<DeleteOutlined />} onClick={handleDelete}>删除</Button>}
          </Space>
        )}
      />

      <Card style={{ marginBottom: 16 }}>
        { }
        { }
        { }
        <Descriptions column={2} size="small" style={{ marginTop: 8 }}>
          <Descriptions.Item label="科室名称"><Text strong style={{ fontSize: 16 }}>{department.name}</Text></Descriptions.Item>
          <Descriptions.Item label="科室ID">{department.id}</Descriptions.Item>
          <Descriptions.Item label="分类">
            <Tag color={categoryColorMap[department.category] || 'default'}>{department.category}</Tag>
          </Descriptions.Item>
        </Descriptions>

        { }
        {staffStats && (
          <Card size="small" style={{ marginTop: token.marginMD, background: token.colorFillQuaternary }}>
            <Text strong style={{ fontSize: token.fontSizeSM }}>
              {department.category === '护理病区' ? '护理人员' : '医技人员'}构成
            </Text>
            <div style={{ marginTop: token.marginSM, display: 'flex', flexWrap: 'wrap', gap: `8px ${token.marginXL}px` }}>
              { }
              {sortedTitles.map((title) => (
                <Text key={title}>{title}: <Text strong style={{ color: token.colorPrimary }}>{staffStats.titles[title]}</Text>人</Text>
              ))}
              <Text>总计: <Text strong>{staffStats.total}</Text>人</Text>
            </div>
            { }
            {memberGroups.length > 0 && (
              <div style={{ marginTop: token.marginSM }}>
                {memberGroups.map((group) => (
                  <div key={group.title} style={{ marginTop: token.marginXS }}>
                    <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                      {group.title}（{group.members.length} 人）
                    </Text>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: token.marginXS, marginTop: 4 }}>
                      {group.members.map((m) => (
                        <div
                          key={m.employee_id}
                          role="button"
                          aria-label={`查看 ${m.name} 的人员简介`}
                          onClick={() => setMemberPreview(m)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            padding: '2px 8px 2px 2px',
                            background: token.colorBgContainer,
                            borderRadius: token.borderRadiusSM,
                            border: `1px solid ${token.colorBorderSecondary}`,
                            cursor: 'pointer',
                          }}
                        >
                          { }
                          <div style={{ width: 30, height: 38, borderRadius: token.borderRadiusSM, overflow: 'hidden', flexShrink: 0, background: token.colorFillTertiary, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            {m.photo ? (
                              <SafeImage src={m.photo} alt={m.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            ) : (
                              <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>{m.name.slice(0, 1)}</Text>
                            )}
                          </div>
                          <div style={{ lineHeight: 1.3 }}>
                            <div style={{ fontSize: 13, fontWeight: 600 }}>{m.name}</div>
                            <div style={{ fontSize: 11, color: token.colorTextTertiary }}>
                              {[m.title, m.position].filter(Boolean).join(' · ') || '—'}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        )}

        { }
        <div style={{ marginTop: token.marginMD }}>
          <Title level={5}>科室合照</Title>
          {department.group_photo ? (
            <div style={{ position: 'relative', display: 'inline-block' }} className="dept-detail-image">
              <SafeImage src={department.group_photo} alt="科室合照" style={{ maxWidth: 400, borderRadius: token.borderRadius }} />
              <Button size="small" icon={<DownloadOutlined />} style={{ position: 'absolute', bottom: token.marginSM, right: token.marginSM, opacity: 0 }} onClick={() => downloadImage(department.group_photo!, `科室合照-${department.name}.jpg`)}>下载</Button>
            </div>
          ) : (
            <div style={{ border: `1px dashed ${token.colorBorder}`, borderRadius: token.borderRadius, padding: token.paddingMD, display: 'flex', alignItems: 'center', gap: token.marginMD, color: token.colorTextTertiary }}>
              <Empty description={false} image={Empty.PRESENTED_IMAGE_SIMPLE} />
              <Text type="secondary" style={{ fontSize: token.fontSizeSM }}>暂未上传，请在编辑页面上传</Text>
            </div>
          )}
        </div>

        { }
        <div style={{ marginTop: token.marginMD }}>
          <Title level={5}>科室介绍</Title>
          <Text style={{ whiteSpace: 'pre-wrap' }}>{department.description || '-'}</Text>
        </div>
      </Card>

      { }
      <Card title="科室特色技术" style={{ marginBottom: token.marginMD }}>
        {!department.specialties?.length ? (
          <Empty description="暂无特色技术" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <div>
            {department.specialties.map((spec, index) => (
              <Card key={spec.id || index} size="small" style={{ marginBottom: token.marginSM }}>
                <Space align="start">
                  <Tag color="blue">{index + 1}</Tag>
                  <div>
                    <Text strong>{spec.name}</Text>
                    {spec.detail && <Text style={{ display: 'block', whiteSpace: 'pre-wrap', marginTop: token.marginXS }}>{spec.detail}</Text>}
                    {spec.images?.length && (
                      <Row gutter={token.marginSM} style={{ marginTop: token.marginSM }}>
                        {spec.images.map((img) => (
                          <Col key={img.id}>
                            <div className="dept-detail-image" style={{ position: 'relative' }}>
                              <SafeImage src={img.image_url} alt={img.caption || ''} style={{ width: 160, height: 120, objectFit: 'contain', background: token.colorFillQuaternary, borderRadius: token.borderRadius }} />
                              <Button size="small" icon={<DownloadOutlined />} style={{ position: 'absolute', inset: 0, margin: 'auto', opacity: 0, width: 'fit-content', height: 'fit-content' }} onClick={() => downloadImage(img.image_url, img.caption ? `${spec.name}-${img.caption}` : (spec.name || '技术图片'))}>下载</Button>
                              {img.caption && <Text type="secondary" style={{ fontSize: token.fontSizeSM, display: 'block', textAlign: 'center' }}>{img.caption}</Text>}
                            </div>
                          </Col>
                        ))}
                      </Row>
                    )}
                  </div>
                </Space>
              </Card>
            ))}
          </div>
        )}
      </Card>

      { }
      <Card title="科室特色设备" style={{ marginBottom: token.marginMD }}>
        {!department.equipments?.length ? (
          <Empty description="暂无特色设备" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <div>
            {department.equipments.map((equip, index) => (
              <Card key={equip.id || index} size="small" style={{ marginBottom: token.marginSM }}>
                <Space align="start">
                  <Tag color="blue">{index + 1}</Tag>
                  <div style={{ flex: 1 }}>
                    <Text strong>{equip.name}</Text>
                    {equip.model && <Text type="secondary" style={{ display: 'block' }}>型号：{equip.model}</Text>}
                    {equip.function_description && <Text style={{ display: 'block', whiteSpace: 'pre-wrap', marginTop: token.marginXS }}>功能：{equip.function_description}</Text>}
                    {equip.features && <Text style={{ display: 'block', whiteSpace: 'pre-wrap', marginTop: token.marginXS }}>特点：{equip.features}</Text>}
                    {equip.images?.length && (
                      <Row gutter={token.marginSM} style={{ marginTop: token.marginSM }}>
                        {equip.images.map((img) => (
                          <Col key={img.id}>
                            <div className="dept-detail-image" style={{ position: 'relative' }}>
                              <SafeImage src={img.image_url} alt={img.caption || ''} style={{ width: 160, height: 120, objectFit: 'contain', background: token.colorFillQuaternary, borderRadius: token.borderRadius }} />
                              <Button size="small" icon={<DownloadOutlined />} style={{ position: 'absolute', inset: 0, margin: 'auto', opacity: 0, width: 'fit-content', height: 'fit-content' }} onClick={() => downloadImage(img.image_url, img.caption ? `${equip.name}-${img.caption}` : (equip.name || '设备图片'))}>下载</Button>
                              {img.caption && <Text type="secondary" style={{ fontSize: token.fontSizeSM, display: 'block', textAlign: 'center' }}>{img.caption}</Text>}
                            </div>
                          </Col>
                        ))}
                      </Row>
                    )}
                  </div>
                </Space>
              </Card>
            ))}
          </div>
        )}
      </Card>

      { }
      <Modal
        open={Boolean(memberPreview)}
        onCancel={() => setMemberPreview(null)}
        width={420}
        title="人员简介"
        footer={(
          <Space>
            <Button onClick={() => setMemberPreview(null)}>关闭</Button>
            <Button
              type="primary"
              onClick={() => {
                const member = memberPreview;
                setMemberPreview(null);
                if (member) navigate(`/staff/${member.employee_id}`, { state: { returnTo: location.pathname } });
              }}
            >
              查看详情
            </Button>
          </Space>
        )}
      >
        {memberPreview && (
          <div style={{ display: 'flex', gap: token.marginMD }}>
            { }
            <div style={{ width: 84, height: 108, borderRadius: token.borderRadius, overflow: 'hidden', flexShrink: 0, background: token.colorFillTertiary, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {memberPreview.photo ? (
                <SafeImage src={memberPreview.photo} alt={memberPreview.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <Text type="secondary" style={{ fontSize: 24 }}>{memberPreview.name.slice(0, 1)}</Text>
              )}
            </div>
            <div style={{ flex: 1, lineHeight: 2.1 }}>
              <div><Text type="secondary">姓名：</Text><Text strong>{memberPreview.name}</Text></div>
              <div><Text type="secondary">工号：</Text>{memberPreview.employee_id}</div>
              <div><Text type="secondary">科室：</Text>{department.name}</div>
              <div><Text type="secondary">职称：</Text>{memberPreview.title || '—'}</div>
              <div><Text type="secondary">职务：</Text>{memberPreview.position || '—'}</div>
            </div>
          </div>
        )}
      </Modal>

      <style>{`
        .dept-detail-image:hover > button { opacity: 1 !important; }
      `}</style>
      </div>
    </PageContainer>
  );
};

export default DepartmentDetail;
