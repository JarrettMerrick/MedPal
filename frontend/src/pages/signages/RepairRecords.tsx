// [新增 2026-09-09] 维修记录页（标识标记下方菜单）：
// 查看全部标识的全部维修记录，支持关键词/日期范围/维修部门/供应商/状态筛选；
// 导出前弹窗确认筛选范围（条数），可导出 Excel / CSV；维修前后照片缩略图可点击放大对比
import React, { useCallback, useEffect, useState } from 'react';
// 别名导入：本文件另有一个同名的业务函数（带鉴权发起请求后下载），
// 公共工具冲突，故用别名引用（见下方 downloadBlob 的说明）。
import { downloadBlob as downloadBlobCore } from '../../utils/fileUtils';
import {
  Table, Button, Input, Select, DatePicker, Space, Tag, Modal, message, Image, Spin,
  Drawer, Descriptions, Divider, Typography,
} from 'antd';
// [新增 2026-09-14] 标识编码跳转标识详情
import { Link } from 'react-router-dom';
import { SearchOutlined, ReloadOutlined, FileExcelOutlined, FileTextOutlined } from '@ant-design/icons';
import type { Dayjs } from 'dayjs';
import api from '../../api/client';
import {
  getSignageRepairList, getSignageRepairCount, getRepairsExportUrl,
} from '../../api/signage';
import type { SignageRepairListItem, RepairListParams } from '../../api/signage';
import { getActiveSuppliers } from '../../api/signage-settings';
import type { Supplier } from '../../api/signage-settings';
import { getOriginalUrl } from '../../utils/imageUtils';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import { formatDateTimeStandard } from '../../utils/time';
// [新增 2026-12-11] 巡检提交人按「姓名（工号）」展示
import { formatPersonLabel } from '../../utils/person';

const { RangePicker } = DatePicker;
const { Text } = Typography;

/**
 * 带鉴权下载二进制流（导出接口返回文件流）。
 *
 * [修正 2026-09-22] 原先此处又写了一份自己的 Blob 下载实现 —— 全项目共有三份
 * （另两份在 utils/fileUtils 与 api/data）。三份写法**并不完全一致**，这正是
 * `api/audit.ts` 那份"少了一行 appendChild 导致 Firefox 下点了没反应"的成因。
 *
 * 现在只保留本函数的**业务部分**（携带 Bearer 令牌发起请求），
 * 把"生成并触发下载"这一步交给公共工具 downloadBlob —— 该工具的注释里写明了
 * 必须挂载到 DOM、以及 revoke 必须放在 click 之后的原因。
 *
 * 说明：本函数名保持不变（它描述的是"带鉴权的下载"这一业务动作，与公共工具
 * 的纯"触发下载"职责不同），因此无需改动任何调用点；公共工具以别名导入以免重名。
 */
async function downloadBlob(url: string, filename: string): Promise<void> {
  const response = await api.get(url.replace(/^\/api/, ''), { responseType: 'blob' });
  downloadBlobCore(response.data as Blob, filename);
}

// [修复 2026-09-19] 接入维修操作按钮。
// 历史原因：「标识预警」页下线时，其维修能力（发起维修 / 完成维修）约定并入本页，
// 共用组件 SignageRepairActions 也已建好，但**接入代码漏了** ——
// 结果是本项目任何页面都无法执行维修操作（无「标识维修」/「完成维修」按钮），
// 用户既发不起维修、也无法把「维修处理中」的记录更新为「已完成」。
import {
  useSignageRepairActions,
  SignageRepairButton,
  SignageCompleteButton,
} from '../../components/SignageRepairActions';
// [新增 2026-10-20] 维修操作成功后同步刷新左侧「标识维修」菜单红点（否则要等下一轮轮询才消失）
import { useSignageRepairBadge } from '../../contexts/SignageRepairBadgeContext';

const RepairRecords: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<SignageRepairListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);

  // 筛选条件
  const [keyword, setKeyword] = useState('');
  const [range, setRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [party, setParty] = useState<'vendor' | 'engineering' | undefined>();
  const [supplierId, setSupplierId] = useState<number | undefined>();
  const [status, setStatus] = useState<'in_progress' | 'completed' | undefined>();
  const [exporting, setExporting] = useState(false);
  const [exportModal, setExportModal] = useState<{ open: boolean; format: 'xlsx' | 'csv' | null }>({ open: false, format: null });
  // [新增 2026-10-20] 详情抽屉：列表只保留关键列，其余字段与前后照片都放到详情里看
  const [detail, setDetail] = useState<SignageRepairListItem | null>(null);

  useEffect(() => {
    getActiveSuppliers().then(setSuppliers).catch(() => setSuppliers([]));
  }, []);

  // 组装当前筛选参数（列表与导出共用同一口径）
  const buildParams = useCallback((): RepairListParams => ({
    keyword: keyword.trim() || undefined,
    start_date: range?.[0]?.format('YYYY-MM-DD'),
    end_date: range?.[1]?.format('YYYY-MM-DD'),
    repair_party: party,
    supplier_id: party === 'vendor' ? supplierId : undefined,
    status,
  }), [keyword, range, party, supplierId, status]);

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const r = await getSignageRepairList({ page, page_size: pageSize, ...buildParams() });
      setItems(r.items);
      setTotal(r.total);
    } catch {
      message.error('获取维修记录失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, buildParams]);

  useEffect(() => { fetchList(); }, [fetchList]);

  const handleSearch = () => { setPage(1); fetchList(); };

  const handleReset = () => {
    setKeyword('');
    setRange(null);
    setParty(undefined);
    setSupplierId(undefined);
    setStatus(undefined);
    setPage(1);
  };

  // 导出：先按筛选条件取总数，弹窗确认范围后下载
  const openExportModal = (format: 'xlsx' | 'csv') => {
    setExportModal({ open: true, format });
  };

  const [exportCount, setExportCount] = useState<number | null>(null);

  useEffect(() => {
    if (!exportModal.open) return;
    setExportCount(null);
    getSignageRepairCount(buildParams())
      .then((r) => setExportCount(r.total))
      .catch(() => setExportCount(null));
  }, [exportModal.open, buildParams]);

  const confirmExport = async () => {
    const format = exportModal.format;
    if (!format) return;
    setExporting(true);
    try {
      await downloadBlob(getRepairsExportUrl(buildParams(), format), `维修记录.${format}`);
      message.success('导出成功');
      setExportModal({ open: false, format: null });
    } catch {
      message.error('导出失败');
    } finally {
      setExporting(false);
    }
  };

  // [修复 2026-09-19] 维修操作：发起 / 完成维修成功后都刷新列表。
  // openRepair 打开「发起维修」弹窗（选择维修方、供应商、OA 单号）；
  // openComplete 打开「完成维修」弹窗（可附维修后照片）；modals 需在页面中渲染。
  // [新增 2026-10-20] 菜单红点与列表同源：发起 / 完成维修后立刻重算待办数量
  const { refresh: refreshRepairBadge } = useSignageRepairBadge();
  const { openRepair, openComplete, modals, submitting } = useSignageRepairActions({
    // [调整 2026-10-20] 操作成功后关闭详情抽屉：该行状态已变化，继续停留在旧快照上会误导
    onStarted: () => { fetchList(); refreshRepairBadge(); setDetail(null); },
    onCompleted: () => { fetchList(); refreshRepairBadge(); setDetail(null); },
  });

  const columns = [
    {
      // [调整 2026-10-20] 列表精简：编码改为纯文本，跳转标识详情放到「查看详情」抽屉里
      title: '标识编码', dataIndex: 'code', key: 'code', width: 140,
      render: (code?: string) => code || '-',
    },
    // [调整 2026-09-19] 「标识名称」与「位置」去掉固定宽度，改为**自适应 + 允许换行**。
    // 本表原 11 列全部定宽（合计 1510px），没有任何列能伸缩 —— 容器不足时必然横向滚动。
    // 这两列是全表最长的文本列，让它们吸收/让出空间后，表格总宽可随容器收缩：
    // 宽屏各自展开、窄屏折行（不再截断，用户能看到完整名称与位置）。
    {
      // [调整 2026-10-20] 名称 / 位置改为固定宽度 + 单行截断（完整内容见 tooltip 与详情抽屉），
      // 避免按内容撑宽表格导致横向滚动
      title: '标识名称', dataIndex: 'name', key: 'name', width: 170,
      render: (name?: string) => (
        <Text ellipsis={{ tooltip: name }}>{name || '-'}</Text>
      ),
    },
    {
      title: '位置', key: 'location', width: 180,
      render: (_: unknown, r: SignageRepairListItem) => {
        const text = [r.campus, r.building, r.floor].filter(Boolean).join(' / ') || '-';
        return <Text ellipsis={{ tooltip: text }}>{text}</Text>;
      },
    },
    {
      title: '维修部门', dataIndex: 'party_label', key: 'party_label', width: 130,
      // 待维修行尚未决定维修方，party_label 为空，显示「-」而不是空白单元格
      render: (v: string | undefined, r: SignageRepairListItem) => (
        v ? <span>{v}{r.supplier_name ? `（${r.supplier_name}）` : ''}</span> : <Text type="secondary">-</Text>
      ),
    },
    {
      // [调整 2026-10-20] 统一「维修前照片」口径：后端已把异常提交 / 巡检照片合并进
      // repair_photo_before，这里保留一次回退兜底，历史数据同样可见
      title: '维修前照片', key: 'before', width: 90, align: 'center' as const,
      render: (_: unknown, r: SignageRepairListItem) => {
        const photo = r.repair_photo_before || r.inspection_photo;
        if (!photo) {
          return <span style={{ color: 'var(--text-3)', fontSize: 12 }}>暂无现场照片</span>;
        }
        return (
          <Image
            src={getOriginalUrl(photo) || ''}
            alt={r.repair_photo_before ? '维修前' : '巡检现场'}
            width={48}
            height={48}
            style={{ objectFit: 'cover', borderRadius: 4 }}
          />
        );
      },
    },
    // [调整 2026-10-20] 维修后照片 / 发起 / 完成 / 时长 移到「查看详情」抽屉，
    // 列表只保留用户要求的字段，避免 11 列横向拥挤。
    {
      title: '状态', dataIndex: 'status_label', key: 'status', width: 100,
      render: (v: string, r: SignageRepairListItem) => (
        <Space direction="vertical" size={0}>
          <Tag color={r.status === 'completed' ? 'green' : 'processing'} style={{ marginInlineEnd: 0 }}>
            {v}
          </Tag>
          {/* [新增 2026-10-20] 待维修行补充损坏等级（原在标识状态列，列表精简后并入状态） */}
          {r.status === 'pending' && r.signage_status_label && (
            <Text type="secondary" style={{ fontSize: 12 }}>{r.signage_status_label}</Text>
          )}
        </Space>
      ),
    },
    {
      // [调整 2026-10-20] 操作列统一为「维修 / 完成维修」+「查看详情」：
      //   pending      → 标识维修（发起）
      //   in_progress  → 完成维修
      //   completed    → 仅查看详情
      // 其余字段（OA 单号、发起/完成人、时长、维修后照片等）都收进详情抽屉。
      title: '操作', key: 'actions', width: 180,
      render: (_: unknown, r: SignageRepairListItem) => (
        <Space size={4}>
          {r.status === 'pending' && (
            // 待维修行的 id 由后端复用**标识 id**，发起维修优先用 signage_id
            <SignageRepairButton
              onClick={() => openRepair({
                signage_id: r.signage_id || r.id,
                name: r.name,
                code: r.code,
              })}
              disabled={submitting}
            />
          )}
          {r.status === 'in_progress' && (
            <SignageCompleteButton
              onClick={() => openComplete({
                repair_id: r.id,
                signage_id: r.signage_id,
                name: r.name,
                code: r.code,
              })}
              disabled={submitting}
            />
          )}
          <Button size="small" onClick={() => setDetail(r)}>查看详情</Button>
        </Space>
      ),
    },
  ];

  /** 时间 + 操作人（优先姓名，回退工号）；详情抽屉用 */
  const personTime = (time?: string, name?: string, id?: string) => {
    if (!time) return '-';
    const who = name || id;
    return who ? `${formatDateTimeStandard(time)}（${who}）` : formatDateTimeStandard(time);
  };

  return (
    <PageContainer>
      <PageHeader title="标识维修" />
      <div className="filters">
        <Space wrap>
          <Input
            allowClear
            placeholder="标识编码 / 名称"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onPressEnter={handleSearch}
            style={{ width: 200 }}
          />
          <RangePicker
            value={range}
            onChange={(d) => setRange(d as [Dayjs, Dayjs] | null)}
            placeholder={['发起时间起', '发起时间止']}
          />
          <Select
            allowClear
            placeholder="维修部门"
            style={{ width: 150 }}
            value={party}
            onChange={(v) => { setParty(v); if (v !== 'vendor') setSupplierId(undefined); }}
            options={[
              { value: 'engineering', label: '工程部维修' },
              { value: 'vendor', label: '供应商维修' },
            ]}
          />
          {party === 'vendor' && (
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="选择供应商"
              style={{ width: 200 }}
              value={supplierId}
              onChange={setSupplierId}
              options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
            />
          )}
          <Select
            allowClear
            placeholder="维修状态"
            style={{ width: 150 }}
            value={status}
            onChange={setStatus}
            options={[
              { value: 'in_progress', label: '维修处理中' },
              { value: 'completed', label: '已完成' },
            ]}
          />
          <Button type="primary" icon={<SearchOutlined />} onClick={handleSearch}>查询</Button>
          <Button icon={<ReloadOutlined />} onClick={handleReset}>重置</Button>
          <Button icon={<FileExcelOutlined />} onClick={() => openExportModal('xlsx')}>导出 Excel</Button>
          <Button icon={<FileTextOutlined />} onClick={() => openExportModal('csv')}>导出 CSV</Button>
        </Space>
      </div>

      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">维修记录</span>
          <span className="panel__meta">共 {total} 条</span>
        </div>
        <div className="panel__body panel__body--flush">
        <Table
          columns={columns}
          dataSource={items}
          // [修复 2026-09-19] rowKey 由 "id" 改为「状态 + id」的复合键：
          // 本列表混排两类数据 —— 「待维修」行（pending）的 id 由后端复用**标识 id**，
          // 而维修记录行的 id 是**维修记录 id**，两者取值空间重叠，
          // 只用 id 作 key 会出现重复键，导致行复用错乱（勾选/展开错位）。
          rowKey={(r) => `${r.status}-${r.id}`}
          loading={loading}
          // [调整 2026-10-20] 固定列宽布局：列宽合计 990px < 容器可用宽度，
          // 不再使用 max-content（会按最长位置文本撑宽）；长文本统一单行截断 + tooltip。
          tableLayout="fixed"
          pagination={{
            current: page, pageSize, total,
            onChange: (p, ps) => { setPage(p); setPageSize(ps); },
            showTotal: (t) => `共 ${t} 条`,
          }}
        />
        </div>
      </section>

      {/* [新增 2026-10-20] 维修详情抽屉：列表未展示的字段（分类 / OA 单号 / 发起与完成人 /
          时长 / 维修后照片等）集中在这里；抽屉头部同样提供发起 / 完成维修入口 */}
      <Drawer
        title={detail ? `维修详情 · ${detail.code || ''}` : '维修详情'}
        open={!!detail}
        onClose={() => setDetail(null)}
        width={640}
        extra={detail ? (
          <Space>
            {detail.status === 'pending' && (
              <SignageRepairButton
                disabled={submitting}
                onClick={() => openRepair({
                  signage_id: detail.signage_id || detail.id,
                  name: detail.name,
                  code: detail.code,
                })}
              />
            )}
            {detail.status === 'in_progress' && (
              <SignageCompleteButton
                disabled={submitting}
                onClick={() => openComplete({
                  repair_id: detail.id,
                  signage_id: detail.signage_id,
                  name: detail.name,
                  code: detail.code,
                })}
              />
            )}
          </Space>
        ) : null}
      >
        {detail && (
          <>
            {/* [修复 2026-10-20] antd 5 已废弃 labelStyle，改用 styles.label 消除控制台告警 */}
            <Descriptions column={1} bordered size="small" styles={{ label: { width: 110 } }}>
              <Descriptions.Item label="标识编码">{detail.code || '-'}</Descriptions.Item>
              <Descriptions.Item label="标识名称">{detail.name || '-'}</Descriptions.Item>
              <Descriptions.Item label="标识分类">{detail.category || '-'}</Descriptions.Item>
              <Descriptions.Item label="位置">
                {[detail.campus, detail.building, detail.floor].filter(Boolean).join(' / ') || '-'}
              </Descriptions.Item>
              <Descriptions.Item label="标识状态">{detail.signage_status_label || '-'}</Descriptions.Item>
              <Descriptions.Item label="维修状态">
                <Tag
                  color={detail.status === 'completed' ? 'green' : 'processing'}
                  style={{ marginInlineEnd: 0 }}
                >
                  {detail.status_label}
                </Tag>
              </Descriptions.Item>
              <Descriptions.Item label="维修部门">{detail.party_label || '-'}</Descriptions.Item>
              <Descriptions.Item label="供应商">{detail.supplier_name || '-'}</Descriptions.Item>
              <Descriptions.Item label="OA 单号">{detail.oa_number || '-'}</Descriptions.Item>
              <Descriptions.Item label="发起">
                {personTime(detail.started_at, detail.started_by_name, detail.started_by)}
              </Descriptions.Item>
              <Descriptions.Item label="完成">
                {personTime(detail.completed_at, detail.completed_by_name, detail.completed_by)}
              </Descriptions.Item>
              <Descriptions.Item label="维修时长">
                {detail.duration_hours === null || detail.duration_hours === undefined
                  ? '-'
                  : `${detail.duration_hours} 小时`}
              </Descriptions.Item>
            </Descriptions>

            {/* [调整 2026-10-20] 「维修前照片」与异常提交 / 巡检照片合并展示：
                两者在实际工作中用途一致（损坏现场佐证），后端已统一取值，这里只补来源说明。 */}
            <Divider orientation="left" plain>维修前照片</Divider>
            {detail.repair_photo_before ? (
              <>
                {detail.repair_photo_before_from_inspection && (
                  <Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>
                    来源：异常提交 / 巡检照片
                    {detail.inspection_date
                      ? `（${detail.inspection_date}${detail.inspection_inspector || detail.inspection_inspector_name ? ` · ${formatPersonLabel(detail.inspection_inspector_name, detail.inspection_inspector)}` : ''}）`
                      : ''}
                  </Text>
                )}
                <Image
                  src={getOriginalUrl(detail.repair_photo_before) || ''}
                  alt="维修前"
                  width={240}
                  style={{ borderRadius: 6, objectFit: 'cover' }}
                />
              </>
            ) : (
              <Text type="secondary">暂无现场照片</Text>
            )}

            <Divider orientation="left" plain>维修后照片</Divider>
            {detail.repair_photo ? (
              <Image
                src={getOriginalUrl(detail.repair_photo) || ''}
                alt="维修后"
                width={240}
                style={{ borderRadius: 6, objectFit: 'cover' }}
              />
            ) : (
              <Text type="secondary">暂无现场照片</Text>
            )}

            <Divider />
            <Link to={`/signages/${detail.signage_id}`}>查看该标识的完整信息</Link>
          </>
        )}
      </Drawer>

      {/* [修复 2026-09-19] 渲染维修操作弹窗（完成维修 / 照片上传）——
          必须挂载在页面中，否则点击操作列的按钮不会有任何反应 */}
      {modals}

      {/* 导出确认弹窗：展示当前筛选范围与条数 */}
      <Modal
        title="确认导出范围"
        open={exportModal.open}
        onOk={confirmExport}
        onCancel={() => setExportModal({ open: false, format: null })}
        confirmLoading={exporting}
        okText="确认导出"
        cancelText="取消"
      >
        <p>将按当前筛选条件导出维修记录（{exportModal.format === 'xlsx' ? 'Excel' : 'CSV'}）：</p>
        <ul style={{ fontSize: 13, color: 'var(--text-2)' }}>
          <li>关键词：{keyword.trim() || '不限'}</li>
          <li>日期范围：{range ? `${range[0].format('YYYY-MM-DD')} ~ ${range[1].format('YYYY-MM-DD')}` : '不限'}</li>
          <li>维修部门：{party === 'vendor' ? `供应商维修${supplierId ? `（${suppliers.find((s) => s.id === supplierId)?.name || ''}）` : ''}` : party === 'engineering' ? '工程部维修' : '不限'}</li>
          <li>维修状态：{status === 'in_progress' ? '维修处理中' : status === 'completed' ? '已完成' : '不限'}</li>
        </ul>
        <p style={{ marginTop: 12 }}>
          预计导出条数：
          {exportCount === null ? <Spin size="small" /> : <b>{exportCount}</b>}
        </p>
      </Modal>
    </PageContainer>
  );
};

export default RepairRecords;
