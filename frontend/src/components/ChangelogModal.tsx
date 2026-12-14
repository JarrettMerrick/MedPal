

import React from 'react';
import { Modal, Typography, Tag, Collapse } from 'antd';
import { ClockCircleOutlined } from '@ant-design/icons';

const { Text } = Typography;

interface ChangelogEntry {
  version: string;
  date: string;
  codename: string;
  changes: string[];
}

const SECURITY_NOTE = '升级系统安全，修复 bug';

const VERSION_HISTORY: ChangelogEntry[] = [
  {
    version: 'v1.6.3',
    date: '2026-12-11',
    codename: '视觉统一与信息完善',
    changes: [
      '新增：设计文件审核可逐份通过或退回',
      '新增：科室详情人员构成展示具体人员',
      '优化：入库设计文件备注自动附需求单号',
      '优化：巡检与文件版本记录显示提交人',
      '优化：工作面板版面重构，需求一目了然',
      '优化：启动画面与登录页视觉改版',
      '调整：界面统一为一套风格，移除双皮肤',
      '调整：菜单更名为工作面板、站内信息等',
    ],
  },
  {
    version: 'v1.6.0',
    date: '2026-11-30',
    codename: '功能精简与安全加固',
    changes: [
      '移除：MFRP服务（采集包导入与外网同步）',
      '移除：用户管理的「外网账号」映射开关',
      '移除：需求与附件的「MFRP共享」开关',
      '新增：页面不存在时显示 404 提示与返回入口',
      '优化：接口异常时不再显示模拟数据，改为明确提示',
      '优化：容器日志自动轮转，避免长期运行占满磁盘',
      '调整：容器改用非 root 账号运行',
      SECURITY_NOTE,
    ],
  },
  {
    version: 'v1.5.0',
    date: '2026-11-04',
    codename: '协作需求流程重构',
    changes: [
      '新增：设计文件逐份审核，支持部分通过、部分退回',
      '新增：需求流转补充「需修改」与「待验收」环节',
      '新增：设计文件审核通过后才进入文件管理',
      '新增：退回设计文件满 90 天自动降质，满 365 天清理',
      '新增：附件分片上传，支持断点续传与进度弹窗',
      '新增：制度可关联文件管理中的制度设计文件',
      '新增：文件库「查看全部文件」权限，按归属与引用收窄范围',
      '优化：设计文件上传上限提高到 300MB',
      '优化：采购信息仅允许在采购流程中填写',
      '优化：需求类型改为完整表述，四类选项更清晰',
      '优化：品牌部可一键复制需求进度回复给申请人',
      '优化：无操作自动退出时长由 5 分钟改为 30 分钟',
      '修复：悬浮提示文字与背景颜色相近导致看不清',
    ],
  },
];

interface Props {
  open: boolean;
  onClose: () => void;
}

const ChangelogModal: React.FC<Props> = ({ open, onClose }) => {
  const newestVersion = VERSION_HISTORY[0]?.version;

  const items = VERSION_HISTORY.map((entry) => ({
    key: entry.version,
    label: (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingRight: 4 }}>
        <Tag
          color={entry.version === newestVersion ? 'blue' : 'default'}
          style={{ fontSize: 13, lineHeight: '20px', marginRight: 0, fontWeight: 600 }}
        >
          {entry.version}
        </Tag>
        { }
        {entry.version === newestVersion && (
          <Tag color="green" style={{ fontSize: 11, lineHeight: '18px', marginRight: 0 }}>
            最新
          </Tag>
        )}
        <Text style={{ fontSize: 13 }}>{entry.codename}</Text>
        <Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto', whiteSpace: 'nowrap' }}>
          <ClockCircleOutlined style={{ marginRight: 4 }} />
          {entry.date}
        </Text>
      </div>
    ),
    children: (
      <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.9, fontSize: 13 }}>
        {entry.changes.map((item, index) => (
          <li key={index} style={{ color: item === SECURITY_NOTE ? 'var(--text-2)' : 'var(--text-1)' }}>
            {item}
          </li>
        ))}
      </ul>
    ),
  }));

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      centered
      width={560}
      title={
        <Text strong style={{ fontSize: 16 }}>
          版本更新记录
        </Text>
      }
    >
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 12 }}>
        点击任意版本可展开查看该版本的更新明细
      </Text>

      { }
      { }
      <Collapse
        items={items}
        defaultActiveKey={[]}
        bordered={false}
        style={{ maxHeight: '60vh', overflowY: 'auto' }}
      />
    </Modal>
  );
};

export default ChangelogModal;
