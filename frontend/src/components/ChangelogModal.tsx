// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 业务背景说明
 * ============
 * 版本更新记录弹窗组件：
 * 1. 由侧边栏左下角「版本号」点击触发，展示系统版本更新历史
 * 2. 版本历史以数据数组（VERSION_HISTORY）维护，新增版本时在数组头部追加即可
 * 3. 内容为纯静态数据，无网络请求，内网可用
 *
 * 改造说明（v1.1.0）：
 * - [改进] 新增组件，替代原先不可点击的纯文本版本号
 *
 * [重写 2026-09-21] 三条改动：
 *   ① 每个版本条目**默认折叠** —— 原实现把全部版本的明细一次性平铺，
 *      八个版本近百条内容堆在一个弹窗里，用户要滚动很久才能看到想找的版本。
 *      现改为「折叠头常驻、明细按需展开」：收起状态只留「版本号 + 主题 + 日期」，
 *      一屏即可纵览全部版本，想看细节再点开。
 *   ② 文案大幅精简 —— 每条只说清「新增 / 优化 / 修复 / 移除」了什么，
 *      控制在 25 字内。原条目动辄上百字并夹带实现细节（阴影参数、字段名、
 *      内部表名等），对使用者没有价值，反而淹没了真正要传达的信息。
 *   ③ ⚠️ **安全类更新统一表述为「升级系统安全，修复 bug」**，
 *      不再写明具体的漏洞位置、成因与利用方式。
 *      原因：更新日志是任何登录用户都能打开的界面，原实现写着
 *      「阻断 =HYPERLINK(...) 一类窃取表格数据的攻击」「令牌缺少内嵌改密时间时
 *      跳过校验」等描述 —— 这等于把尚未修补完毕系统的攻击路线图公开出去，
 *      属典型的「更新日志信息泄露」（CWE-200）。业界做法（如各大发行版的安全
 *      公告）也是先给概括性说明、细节延后披露或不公开。
 *      因此凡涉及权限、认证、注入、越权、数据泄露等条目，一律归并为统一表述。
 */

import React from 'react';
import { Modal, Typography, Tag, Collapse } from 'antd';
import { ClockCircleOutlined } from '@ant-design/icons';

const { Text } = Typography;

/** 单个版本更新记录的数据结构 */
interface ChangelogEntry {
  /** 版本号，如 v1.1.0 */
  version: string;
  /** 发布日期，格式 YYYY-MM-DD */
  date: string;
  /** 版本代号 / 主题说明（短语，控制在 20 字内） */
  codename: string;
  /** 更新内容列表（每项一条短语，25 字内；安全类统一为固定表述） */
  changes: string[];
}

/**
 * 安全类更新的统一表述。
 *
 * [重写 2026-09-21] 抽成常量而不是散落各处字面量，有两个好处：
 *   ① 表述天然一致 —— 不会出现「安全加固」「会话安全」「部署加固」等
 *      各版本各写一版的情况，用户看到的是同一个说法；
 *   ② 便于统一调整 —— 将来若要改口径（如加一句「详情见内网安全通报」），
 *      只需改这一处。
 *
 * ⚠️ 注意：**不要**在这里或各处补充具体的漏洞细节 —— 见文件头改造说明 ③。
 */
const SECURITY_NOTE = '升级系统安全，修复 bug';

/**
 * 版本更新历史（按时间倒序，最新版本在最前）
 * [改进] 数据集中维护，新增发版时在此追加，无需改动组件渲染逻辑
 *
 * [重写 2026-09-21] 条目统一改为「动词开头 + 一句话」的短语式：
 *   - 新增 / 优化 / 修复 / 移除 / 调整 五类动词打头，扫一眼就知道是什么性质的改动；
 *   - 不再罗列实现细节、内部名称、数值指标与括号补充说明；
 *   - 同类改动尽量合并为一条（原 v1.2.0 的十条已合并为八条）。
 *
 * [精简 2026-11-30] 按维护要求，**只保留 v1.5.0 及之后的版本记录**。
 *   v1.5.0 之前的历史（v1.1.0 ~ v1.2.8，共 11 条）已从本数组删除，不再在
 *   应用内展示；如需追溯更早版本，请查阅 git 历史中本文件的对应修订。
 *   新增版本时仍按约定在数组**头部**追加，不要插到中间。
 */
const VERSION_HISTORY: ChangelogEntry[] = [
  {
    version: 'v1.6.3',
    date: '2026-12-11',
    codename: '视觉统一与信息完善',
    changes: [
      // 本次发布主线：界面收敛为一套风格并统一改版，信息展示补全人员明细与
      // 需求单号溯源，审核粒度下沉到单份设计文件。无安全类改动。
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
      // 本次发布主线：MFRP 外网协作站（采集包导入 + 外网同步）整体下线，
      // 并集中处理一轮安全与稳定性加固。按文件头约定 ③，涉及认证 / 越权 /
      // 限流 / 攻击面收敛的改动统一并入 SECURITY_NOTE，不写具体位置与成因。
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
      // 本次发布主线：协作需求从"线性七步"改为"带审核回退 + 交付验收"的闭环流程，
      // 审核粒度下沉到单份设计文件；配套制度关联文件、文件库查看权限细分。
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
  /** 弹窗是否可见 */
  open: boolean;
  /** 关闭回调 */
  onClose: () => void;
}

const ChangelogModal: React.FC<Props> = ({ open, onClose }) => {
  const newestVersion = VERSION_HISTORY[0]?.version;

  /**
   * 折叠项：每个版本一块。
   *
   * 折叠头必须**自带完整信息**（版本号 + 主题 + 日期）——
   * 因为默认全部收起，用户只能靠这一行判断要不要展开。
   * 日期靠右对齐、用小一号的辅助色，视觉上让「版本号 + 主题」承担主要识别作用。
   */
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
        {/* 最新版本加标记：全部收起时，让用户一眼看出哪个是刚更新的 */}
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

      {/*
        defaultActiveKey 显式传空数组 → **全部默认收起**。
        （不传该属性时 antd 同样默认全收起，但显式写出能防止后人误以为
          「没指定就是全展开」而加上默认项；此处按需求固定为全收起。）

        accordion 保持 false：允许同时展开多个版本，便于跨版本对比同一功能的演进。
      */}
      {/* 只传 bordered={false}：antd 5.x 中它等价于过去「无边框 / 透明底」的 ghost，
          两者同传会触发 deprecated 警告。无边框正是本项目要的效果 ——
          拟物模式下 .ant-collapse-item 的下分隔线由 neumorphism.css 提供。 */}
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
