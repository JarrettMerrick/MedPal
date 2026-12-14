
import React, { useEffect, useState } from 'react';
import { App, Alert, Space, Spin, Switch, Tag, Typography, theme } from 'antd';
import {
  ControlOutlined, FileTextOutlined, FolderOpenOutlined, MessageOutlined,
  NotificationOutlined, PictureOutlined, ScheduleOutlined, TagsOutlined,
} from '@ant-design/icons';
import { useAuth } from '../../contexts/AuthContext';
import { useFeatures } from '../../contexts/FeaturesContext';
import { getFeatureSettings, type FeatureSettingItem } from '../../api/features';
import { updateSystemConfig } from '../../api/system-config';
import { hasPermission, PERM_SYSTEM_CONFIG } from '../../utils/permissions';
import { getErrorMessage } from '../../utils/format';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';

const { Text } = Typography;
const { useToken } = theme;

const FEATURE_ICONS: Record<string, React.ReactNode> = {
  messages: <MessageOutlined />,
  signage: <TagsOutlined />,
  regulation: <FileTextOutlined />,
  tasks: <ScheduleOutlined />,
  file: <FolderOpenOutlined />,
  announcement: <NotificationOutlined />,
  promo: <PictureOutlined />,
};

const FeatureSettings: React.FC = () => {
  const { user } = useAuth();
  const features = useFeatures();
  const { message } = App.useApp();
  const { token } = useToken();
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<FeatureSettingItem[]>([]);
  const [permName, setPermName] = useState('feature.access');
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const canEdit = hasPermission(user, PERM_SYSTEM_CONFIG);

  const load = async () => {
    setLoading(true);
    try {
      const r = await getFeatureSettings();
      setItems(r.features);
      setPermName(r.permission || 'feature.access');
    } catch (err) {
      message.error(getErrorMessage(err, '加载失败'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const toggle = async (item: FeatureSettingItem, next: boolean) => {
    setSavingKey(item.key);
    try {
      await updateSystemConfig(item.config_key, next ? '1' : '0');
      setItems((prev) => prev.map((it) => (it.key === item.key ? { ...it, enabled: next } : it)));
      await features.refresh();
      message.success(`已${next ? '开启' : '关闭'}「${item.label}」`);
    } catch (err) {
      message.error(getErrorMessage(err, '保存失败'));
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <PageContainer>
      <PageHeader title="功能开关" />

      <div style={{ marginBottom: token.marginMD }}>
        <Text type="secondary">
          控制本单位的整体功能启停。关闭后对应菜单入口隐藏、相关接口拒绝访问；数据不会删除，重新开启即可继续使用。
        </Text>
        { }
        <Tag style={{ marginLeft: token.marginXS }}>
          {canEdit ? '可编辑' : '只读'}
        </Tag>
      </div>

      <Alert
        type="info"
        showIcon
        style={{ marginBottom: token.marginMD }}
        message="本页是「单位级」开关；某个角色能否访问模块，由它的细粒度权限点决定"
        description={
          <>
            功能开关决定<Text strong>整个单位</Text>是否启用某个模块：关闭后菜单入口隐藏、相关接口返回 403。
            某个角色能否访问已启用的模块，由「角色管理 → 权限配置」中该模块的细粒度权限点控制
            （如 message.view / signage.view / regulation.view），两者都满足才会出现入口；
            模块内部的具体操作（群发站内信、新增标识、编辑制度等）同样由细粒度权限控制。
            备注：权限点 <Text code>{permName}</Text> 目前<Text strong>不参与</Text>各模块的接口与菜单门禁，
            仅作为本设置页相关授权项的标识。
          </>
        }
      />

      <Space direction="vertical" size={token.marginMD} style={{ width: '100%' }}>
        { }
        {items.map((item) => (
          <Spin key={item.key} spinning={loading}>
            <section className="panel">
              <div className="panel__head">
                <Space>
                  {FEATURE_ICONS[item.key] || <ControlOutlined />}
                  <span className="panel__title">{item.label}</span>
                </Space>
                <div className="panel__actions">
                  <Switch
                    checked={item.enabled}
                    checkedChildren="已开启"
                    unCheckedChildren="已关闭"
                    loading={savingKey === item.key}
                    disabled={!canEdit}
                    onChange={(next) => toggle(item, next)}
                  />
                </div>
              </div>
              <div className="panel__body">
                <Text type="secondary" style={{ display: 'block', marginBottom: token.marginXS }}>
                  影响范围：{item.applies_to}
                </Text>
                <Text>{item.description}</Text>
                { }
              </div>
            </section>
          </Spin>
        ))}
        {!loading && items.length === 0 && (
          <section className="panel">
            <div className="panel__empty panel__empty--compact">暂无可配置的功能开关</div>
          </section>
        )}
      </Space>
    </PageContainer>
  );
};

export default FeatureSettings;
