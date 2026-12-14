// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 自动运维 - 孤儿文件安全清理
 *
 * 「磁盘有、数据库无引用」的图片文件不会由系统直接删除，而是走人工审阅流程：
 *
 *   ① 扫描（只读，不删除不移动）→ 生成批次与完整清单，供人工审阅
 *   ② 标记（只改数据库状态，文件仍在原处）→ 进入 7 天延迟期
 *   ③ 期满 → 移入回收站（移动，不是 unlink）→ 保留 30 天
 *   ④ 期满且无人回滚 → 才真正物理删除（全流程唯一的删除入口，无手动按钮）
 *   ⑤ 任一步骤都可回滚：延迟期内撤销标记零副作用；回收站期内移回原位置
 *
 * 页面职责：把上述流程的每一步都暴露成"可审阅、可回滚"的操作入口。
 * - 扫描是只读操作，无需二次确认；标记 / 执行 / 回滚均有确认弹窗说明后果；
 * - 执行前后端会重新校验引用关系，已被重新引用的文件自动拦截；
 * - 可疑目录（命中目录级异常保护）在明细中单独标记，默认不参与"标记全部"。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, App, Button, Checkbox, Descriptions, Drawer, Empty, Image, Input, Modal, Select,
  Space, Table, Tag, Tooltip, Typography, theme,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CloudDownloadOutlined, DeleteOutlined, DownloadOutlined, ExclamationCircleOutlined,
  FileSearchOutlined, PictureOutlined, ReloadOutlined, RollbackOutlined, ScanOutlined,
  StopOutlined,
} from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import {
  deleteOrphanIgnore, excludeOrphanItems, executeOrphanBatch, exportOrphanBatch,
  getOrphanBatches, getOrphanBatch, getOrphanIgnores, getOrphanItems,
  markOrphanItems, orphanItemDownloadUrl, orphanItemPreviewUrl, restoreOrphanItems,
  scanOrphans, unmarkOrphanItems,
} from '../../../api/ops';
import type { OrphanActionResult, OrphanBatch, OrphanIgnore, OrphanItem } from '../../../types/ops';
import { hasPermission, PERM_SYSTEM_BACKUP } from '../../../utils/permissions';
import { getErrorMessage, formatSize } from '../../../utils/format';
import { downloadBlob, ensureBlobIsFile } from '../../../utils/fileUtils';
import { describeRemaining, fmtUtcToBeijing } from '../../../utils/opsTime';

const { Text, Paragraph } = Typography;
const { useToken } = theme;

const BATCH_STATUS_COLORS: Record<string, string> = {
  reviewing: 'blue', marked: 'orange', done: 'green', partial: 'gold', cancelled: 'default',
};

const ITEM_STATUS_COLORS: Record<string, string> = {
  pending: 'blue', excluded: 'default', marked: 'orange',
  quarantined: 'geekblue', purged: 'red', restored: 'green',
};

const ITEM_STATUS_OPTIONS = [
  { value: 'pending', label: '待审阅' },
  { value: 'excluded', label: '已排除' },
  { value: 'marked', label: '已标记待清理' },
  { value: 'quarantined', label: '回收站中' },
  { value: 'purged', label: '已彻底删除' },
  { value: 'restored', label: '已恢复' },
];

const KIND_OPTIONS = [
  { value: 'main', label: '正式图' },
  { value: 'thumb', label: '缩略图' },
  { value: 'orig', label: '原始副本' },
];

const SCAN_SOURCE_LABELS: Record<string, string> = { manual: '手动扫描', auto: '自动扫描' };

const ITEM_PAGE_SIZE = 50;
const BATCH_PAGE_SIZE = 20;

interface ItemFilters {
  status?: string;
  kind?: string;
  group_dir?: string;
  keyword?: string;
}

/** 后端返回的操作结果统计 → 可读提示（只展示非零项） */
const describeAction = (r: OrphanActionResult): string => {
  const parts: string[] = [];
  if (r.excluded) parts.push(`排除 ${r.excluded} 个`);
  if (r.ignored) parts.push(`永久忽略 ${r.ignored} 个`);
  if (r.marked) parts.push(`标记 ${r.marked} 个`);
  if (r.skipped_suspicious) parts.push(`跳过可疑目录 ${r.skipped_suspicious} 个`);
  if (r.unmarked) parts.push(`撤销标记 ${r.unmarked} 个`);
  if (r.moved) parts.push(`移入回收站 ${r.moved} 个`);
  if (r.blocked) parts.push(`复核拦截 ${r.blocked} 个`);
  if (r.failed) parts.push(`失败 ${r.failed} 个`);
  if (r.restored) parts.push(`恢复 ${r.restored} 个`);
  if (r.unrecoverable) parts.push(`无法恢复 ${r.unrecoverable} 个`);
  if (r.conflicts) parts.push(`原位置有同名文件未覆盖 ${r.conflicts} 个`);
  return parts.length ? parts.join('，') : '没有可处理的项目';
};

const OpsOrphanTab: React.FC = () => {
  const { user } = useAuth();
  const { message, modal } = App.useApp();
  const { token } = useToken();
  const canManage = hasPermission(user, PERM_SYSTEM_BACKUP);

  // ── 批次列表 ──
  const [loading, setLoading] = useState(true);
  const [batches, setBatches] = useState<OrphanBatch[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<string | undefined>(undefined);
  const [scanning, setScanning] = useState(false);

  // ── 批次明细（Drawer）──
  const [detail, setDetail] = useState<OrphanBatch | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [items, setItems] = useState<OrphanItem[]>([]);
  const [itemsTotal, setItemsTotal] = useState(0);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemPage, setItemPage] = useState(1);
  const [itemFilters, setItemFilters] = useState<ItemFilters>({ status: 'pending' });
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // ── 图片预览（点击明细行「预览」按钮：查看文件实际内容，人工确认是否为业务文件）──
  const [previewItem, setPreviewItem] = useState<OrphanItem | null>(null);
  const previewErrNotifiedRef = useRef(false);

  /** 打开预览（每次打开重置「加载失败已提示」标记，最多提示一次） */
  const openPreview = (row: OrphanItem) => {
    previewErrNotifiedRef.current = false;
    setPreviewItem(row);
  };

  /** 预览加载失败提示（每次打开最多提示一次） */
  const notifyPreviewError = () => {
    if (previewErrNotifiedRef.current) return;
    previewErrNotifiedRef.current = true;
    message.warning('文件加载失败：可能已被移动或删除');
  };

  // ── 标记 / 排除弹窗（含勾选项，不能使用 modal.confirm）──
  const [markOpen, setMarkOpen] = useState(false);
  const [markSuspicious, setMarkSuspicious] = useState(false);
  const [excludeOpen, setExcludeOpen] = useState(false);
  const [excludePermanent, setExcludePermanent] = useState(false);
  const [acting, setActing] = useState(false);

  // ── 永久忽略清单 ──
  const [ignoreOpen, setIgnoreOpen] = useState(false);
  const [ignores, setIgnores] = useState<OrphanIgnore[]>([]);
  const [ignoreTotal, setIgnoreTotal] = useState(0);
  const [ignoreLoading, setIgnoreLoading] = useState(false);
  const [ignorePage, setIgnorePage] = useState(1);
  const [ignoreKeyword, setIgnoreKeyword] = useState('');

  /** 拉取批次列表；页码与筛选值在请求成功时同步到 state（避免依赖 state 造成重复请求） */
  const fetchBatches = useCallback(async (nextPage: number, status?: string) => {
    setLoading(true);
    try {
      const data = await getOrphanBatches({ page: nextPage, page_size: BATCH_PAGE_SIZE, status });
      setBatches(data.items);
      setTotal(data.total);
      setPage(nextPage);
      setStatusFilter(status);
    } catch (err) {
      message.error(getErrorMessage(err, '加载清理批次失败'));
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { void fetchBatches(1, undefined); }, [fetchBatches]);

  const loadItems = useCallback(async (
    batchId: number, nextPage: number, filters: ItemFilters,
  ) => {
    setItemsLoading(true);
    try {
      const data = await getOrphanItems(batchId, {
        page: nextPage, page_size: ITEM_PAGE_SIZE,
        status: filters.status, kind: filters.kind,
        group_dir: filters.group_dir, keyword: filters.keyword,
      });
      setItems(data.items);
      setItemsTotal(data.total);
    } catch (err) {
      message.error(getErrorMessage(err, '加载文件明细失败'));
    } finally {
      setItemsLoading(false);
    }
  }, [message]);

  const openBatch = async (batchId: number, filters: ItemFilters = { status: 'pending' }) => {
    setDetailLoading(true);
    setSelectedIds([]);
    setItemPage(1);
    setItemFilters(filters);
    try {
      const data = await getOrphanBatch(batchId);
      setDetail(data);
      await loadItems(batchId, 1, filters);
    } catch (err) {
      message.error(getErrorMessage(err, '加载批次详情失败'));
    } finally {
      setDetailLoading(false);
    }
  };

  /** 操作完成后：刷新批次列表 + 详情计数 + 明细（保持当前筛选与页码） */
  const afterAction = async () => {
    if (!detail) return;
    setSelectedIds([]);
    const fresh = await getOrphanBatch(detail.id).catch(() => null);
    if (fresh) setDetail(fresh);
    await Promise.all([fetchBatches(page, statusFilter), loadItems(detail.id, itemPage, itemFilters)]);
  };

  const handleScan = async () => {
    setScanning(true);
    try {
      const batch = await scanOrphans(false);
      message.success(`扫描完成：命中 ${batch.total_count} 个候选（${formatSize(batch.total_bytes)}）`);
      await fetchBatches(1, undefined);
      await openBatch(batch.id);
    } catch (err) {
      message.error(getErrorMessage(err, '扫描失败'));
    } finally {
      setScanning(false);
    }
  };

  // ── 审阅操作 ──

  const confirmExclude = async () => {
    if (!detail || selectedIds.length === 0) return;
    setActing(true);
    try {
      const res = await excludeOrphanItems(detail.id, selectedIds, excludePermanent);
      message.success(`操作完成：${describeAction(res)}`);
      setExcludeOpen(false);
      await afterAction();
    } catch (err) {
      message.error(getErrorMessage(err, '排除失败'));
    } finally {
      setActing(false);
    }
  };

  const confirmMark = async () => {
    if (!detail) return;
    setActing(true);
    try {
      // 未勾选文件 → 标记本批次全部待审阅项（可疑目录默认跳过，与后端语义一致）
      const ids = selectedIds.length > 0 ? selectedIds : null;
      const res = await markOrphanItems(detail.id, ids, markSuspicious);
      message.success(`操作完成：${describeAction(res)}`);
      setMarkOpen(false);
      await afterAction();
    } catch (err) {
      message.error(getErrorMessage(err, '标记失败'));
    } finally {
      setActing(false);
    }
  };

  const handleUnmark = () => {
    if (!detail) return;
    const ids = selectedIds.length > 0 ? selectedIds : null;
    modal.confirm({
      title: '撤销待清理标记',
      content: selectedIds.length > 0
        ? `将撤销选中的 ${selectedIds.length} 个文件的标记。文件始终在原位置，此操作无任何副作用。`
        : '未勾选文件：将撤销本批次全部已标记的文件。文件始终在原位置，此操作无任何副作用。',
      okText: '撤销标记',
      cancelText: '取消',
      onOk: async () => {
        try {
          const res = await unmarkOrphanItems(detail.id, ids);
          message.success(`操作完成：${describeAction(res)}`);
          await afterAction();
        } catch (err) {
          message.error(getErrorMessage(err, '撤销标记失败'));
        }
      },
    });
  };

  const handleExecute = () => {
    if (!detail) return;
    modal.confirm({
      title: `立即执行「${detail.batch_no}」`,
      content: (
        <>
          将把本批次已标记的 <Text strong>{detail.marked_count}</Text> 个文件
          （{formatSize(detail.marked_bytes)}）从 uploads 移入回收站。
          <Text strong>这不是物理删除</Text>：回收站保留 {detail.trash_days} 天，到期前可随时回滚恢复；
          正常流程由延迟期（{detail.grace_days} 天）满后自动执行，此处用于人工提前处理。
        </>
      ),
      okText: '移入回收站',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const res = await executeOrphanBatch(detail.id);
          message.success(`操作完成：${describeAction(res)}`);
          await afterAction();
        } catch (err) {
          message.error(getErrorMessage(err, '执行失败'));
        }
      },
    });
  };

  const handleRestore = () => {
    if (!detail) return;
    const ids = selectedIds.length > 0 ? selectedIds : null;
    modal.confirm({
      title: '回滚清理',
      content: selectedIds.length > 0
        ? `将回滚选中的 ${selectedIds.length} 个文件：延迟期内的撤销标记（零副作用），回收站中的移回原位置。已被彻底删除的文件无法恢复。`
        : '未勾选文件：将回滚本批次全部可回滚的文件：延迟期内的撤销标记（零副作用），回收站中的移回原位置。已被彻底删除的文件无法恢复。',
      okText: '回滚恢复',
      cancelText: '取消',
      onOk: async () => {
        try {
          const res = await restoreOrphanItems(detail.id, ids);
          message.success(`操作完成：${describeAction(res)}`);
          await afterAction();
        } catch (err) {
          message.error(getErrorMessage(err, '回滚失败'));
        }
      },
    });
  };

  const handleExport = async () => {
    if (!detail) return;
    try {
      const blob = await exportOrphanBatch(detail.id);
      downloadBlob(await ensureBlobIsFile(blob), `孤儿文件清单_${detail.batch_no}.xlsx`);
    } catch (err) {
      message.error(getErrorMessage(err, '导出失败'));
    }
  };

  // ── 永久忽略清单 ──

  const loadIgnores = async (nextPage: number, keyword: string) => {
    setIgnoreLoading(true);
    try {
      const data = await getOrphanIgnores({
        page: nextPage, page_size: 50, keyword: keyword || undefined,
      });
      setIgnores(data.items);
      setIgnoreTotal(data.total);
    } catch (err) {
      message.error(getErrorMessage(err, '加载永久忽略清单失败'));
    } finally {
      setIgnoreLoading(false);
    }
  };

  const openIgnores = () => {
    setIgnoreOpen(true);
    setIgnorePage(1);
    setIgnoreKeyword('');
    void loadIgnores(1, '');
  };

  const handleDeleteIgnore = (row: OrphanIgnore) => {
    modal.confirm({
      title: '取消永久忽略',
      content: `取消后，该路径在后续扫描中会重新作为候选出现：${row.rel_path}`,
      okText: '取消忽略',
      cancelText: '返回',
      onOk: async () => {
        try {
          await deleteOrphanIgnore(row.id);
          message.success('已取消永久忽略');
          void loadIgnores(ignorePage, ignoreKeyword);
        } catch (err) {
          message.error(getErrorMessage(err, '取消忽略失败'));
        }
      },
    });
  };

  // ── 列定义 ──

  const batchColumns: ColumnsType<OrphanBatch> = [
    {
      title: '批次',
      dataIndex: 'batch_no',
      width: 210,
      render: (value: string, row) => (
        <Space direction="vertical" size={2}>
          <Text strong>{value}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {SCAN_SOURCE_LABELS[row.scan_source] || row.scan_source} · {fmtUtcToBeijing(row.scanned_at)}
          </Text>
        </Space>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status_label',
      width: 120,
      render: (value: string, row) => (
        <Tag color={BATCH_STATUS_COLORS[row.status]}>{value}</Tag>
      ),
    },
    {
      title: '候选文件',
      dataIndex: 'total_count',
      width: 150,
      render: (_: unknown, row) => (
        <Space direction="vertical" size={2}>
          <Text>{row.total_count} 个 · {formatSize(row.total_bytes)}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            待审阅 {row.pending_review ?? 0}
            {row.skipped_by_age ? ` · 保护期跳过 ${row.skipped_by_age}` : ''}
          </Text>
        </Space>
      ),
    },
    {
      title: '清理进度',
      key: 'progress',
      width: 190,
      render: (_: unknown, row) => (
        <Space direction="vertical" size={2}>
          <Text style={{ fontSize: 12 }}>
            已标记 {row.marked_count} · 回收站 {row.status_counts?.quarantined ?? 0} · 已删除 {row.purged_count}
          </Text>
          {(row.blocked_count > 0 || row.restored_count > 0) && (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {row.blocked_count > 0 ? `复核拦截 ${row.blocked_count}` : ''}
              {row.blocked_count > 0 && row.restored_count > 0 ? ' · ' : ''}
              {row.restored_count > 0 ? `已回滚 ${row.restored_count}` : ''}
            </Text>
          )}
        </Space>
      ),
    },
    {
      title: '关键时间',
      key: 'due',
      width: 210,
      render: (_: unknown, row) => {
        if (row.purge_due_at) {
          return (
            <Tooltip title={`回收站保留至 ${fmtUtcToBeijing(row.purge_due_at)}，到期后彻底删除`}>
              <Text style={{ fontSize: 12 }}>
                回收站到期：{fmtUtcToBeijing(row.purge_due_at)}
                <br />
                <Text type="secondary">（{describeRemaining(row.purge_due_at)}）</Text>
              </Text>
            </Tooltip>
          );
        }
        if (row.mark_due_at) {
          return (
            <Tooltip title={`延迟期至 ${fmtUtcToBeijing(row.mark_due_at)}，到期后自动移入回收站`}>
              <Text style={{ fontSize: 12 }}>
                延迟期至：{fmtUtcToBeijing(row.mark_due_at)}
                <br />
                <Text type="secondary">（{describeRemaining(row.mark_due_at)}）</Text>
              </Text>
            </Tooltip>
          );
        }
        return <Text type="secondary">—</Text>;
      },
    },
    {
      title: '操作',
      key: 'action',
      // [调整 2026-12-10] 110 → 164：「取消忽略 / 下载」实测约 135px 内容，
      // 加内边距需 159px，原 110px 会溢出。
      width: 164,
      align: 'right',
      render: (_: unknown, row) => (
        <Button size="small" icon={<FileSearchOutlined />} onClick={() => openBatch(row.id)}>
          审阅
        </Button>
      ),
    },
  ];

  const itemColumns: ColumnsType<OrphanItem> = [
    {
      title: '文件路径',
      dataIndex: 'rel_path',
      ellipsis: true,
      render: (value: string, row) => (
        <Space size={4}>
          {row.suspicious && (
            <Tooltip title="命中目录级异常保护（该目录孤儿比例异常）：默认不参与「标记全部」，请人工确认">
              <Tag color="volcano" icon={<ExclamationCircleOutlined />}>可疑</Tag>
            </Tooltip>
          )}
          {/* [调整 2026-10-21] 预览按类型可用：图片 / PDF / PPT / 视频；其他类型只能下载 */}
          <Tooltip
            title={
              row.status === 'purged'
                ? '文件已彻底删除，无法预览'
                : !row.can_preview
                  ? `该类型（${row.file_type_label}）不支持在线预览，请下载后查看`
                  : `预览${row.file_type_label}内容（审阅辅助）`
            }
          >
            <Button
              type="text"
              size="small"
              icon={<PictureOutlined />}
              disabled={row.status === 'purged' || !row.can_preview}
              onClick={() => openPreview(row)}
            />
          </Tooltip>
          <Tooltip title={row.status === 'purged' ? '文件已彻底删除，无法下载' : '下载文件（任意类型）'}>
            <Button
              type="text"
              size="small"
              icon={<DownloadOutlined />}
              disabled={row.status === 'purged'}
              onClick={() => window.open(orphanItemDownloadUrl(row.id), '_blank', 'noopener')}
            />
          </Tooltip>
          <Tooltip title={value}>
            <Text style={{ fontSize: 12 }}>{value}</Text>
          </Tooltip>
        </Space>
      ),
    },
    {
      // [调整 2026-10-21] 展示文件类型 + 扩展名（原来是派生文件类别 main/thumb/orig）
      title: '类型',
      dataIndex: 'file_type_label',
      width: 120,
      render: (value: string, row) => (
        <Space size={4}>
          <Tag>{value}</Tag>
          <Text type="secondary" style={{ fontSize: 11 }}>{row.file_ext}</Text>
        </Space>
      ),
    },
    {
      title: '大小',
      dataIndex: 'size_bytes',
      width: 90,
      render: (value: number) => <Text style={{ fontSize: 12 }}>{formatSize(value)}</Text>,
    },
    {
      title: '文件时间',
      dataIndex: 'file_mtime',
      width: 150,
      render: (value: string | null) => (
        <Text style={{ fontSize: 12 }}>{fmtUtcToBeijing(value)}</Text>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status_label',
      width: 110,
      render: (value: string, row) => <Tag color={ITEM_STATUS_COLORS[row.status]}>{value}</Tag>,
    },
    {
      title: '说明',
      dataIndex: 'remark',
      width: 220,
      ellipsis: true,
      render: (value: string | null) => (
        value ? <Tooltip title={value}><Text type="secondary" style={{ fontSize: 12 }}>{value}</Text></Tooltip>
          : <Text type="secondary">—</Text>
      ),
    },
  ];

  const groupOptions = (detail?.groups || []).map((g) => ({
    value: g.group_dir,
    label: `${g.group_dir}（${g.count} 个 · ${formatSize(g.bytes)}）`,
  }));

  const detailAlert = (() => {
    if (!detail) return null;
    const quarantined = detail.status_counts?.quarantined ?? 0;
    if (detail.status === 'marked') {
      return (
        <Alert
          type="warning"
          showIcon
          message={`延迟期内（${describeRemaining(detail.mark_due_at)}）`}
          description={`已标记的文件仍在原位置（uploads），到期后由「孤儿文件延迟执行」自动移入回收站；期间可随时撤销标记，零副作用。`}
        />
      );
    }
    if (quarantined > 0 && detail.purge_due_at) {
      return (
        <Alert
          type="warning"
          showIcon
          message={`回收站保留期内（${describeRemaining(detail.purge_due_at)}）`}
          description={`回收站中的 ${quarantined} 个文件将在 ${fmtUtcToBeijing(detail.purge_due_at)} 到期后被彻底删除（不可恢复），此前可回滚恢复；到期前 3 天系统会再次提醒管理员。`}
        />
      );
    }
    if (detail.status === 'reviewing' && (detail.pending_review ?? 0) > 0) {
      return (
        <Alert
          type="info"
          showIcon
          message="待人工审阅"
          description="确认不是正常业务文件后可标记待清理（文件不会立即移动，先进入延迟期）；确认是正常文件的请排除，其他系统不再提示。"
        />
      );
    }
    return null;
  })();

  return (
    <>
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: token.marginMD }}
        message="孤儿文件不会被自动删除：扫描只是生成清单，清理必须经人工审阅确认"
        description={(
          <>
            完整流程：扫描（本步<Text strong>只读</Text>）→ 人工标记待清理 → 延迟 {detail?.grace_days ?? 7} 天（文件仍在原处，可撤销）
            → 自动移入回收站（可回滚）→ 回收站保留 {detail?.trash_days ?? 30} 天 → 期满才真正物理删除。
            物理删除<Text strong>没有任何手动入口</Text>，只能由系统在"人工确认 + 回收站到期"后执行。
            执行前会重新校验引用关系，期间被重新引用的文件自动拦截。
          </>
        )}
      />

      {/* [调整 2026-12-11] 操作/筛选行改用全局 .filters；批次表包进 panel（贴边） */}
      <div className="filters">
        <Button
          type="primary"
          icon={<ScanOutlined />}
          loading={scanning}
          disabled={!canManage}
          onClick={handleScan}
        >
          扫描孤儿文件
        </Button>
        <Button
          icon={<ReloadOutlined />}
          onClick={() => { void fetchBatches(page, statusFilter); }}
          loading={loading}
        >
          刷新
        </Button>
        <Button icon={<StopOutlined />} onClick={openIgnores}>永久忽略清单</Button>
        <Select
          allowClear
          placeholder="按状态筛选"
          style={{ width: 160 }}
          value={statusFilter}
          options={[
            { value: 'reviewing', label: '待审阅' },
            { value: 'marked', label: '已标记待清理' },
            { value: 'done', label: '已执行' },
            { value: 'partial', label: '部分执行' },
          ]}
          onChange={(value) => { void fetchBatches(1, value); }}
        />
      </div>

      <section className="panel">
        <div className="panel__head">
          <span className="panel__title">清理批次</span>
        </div>
        <div className="panel__body panel__body--flush">
      <Table<OrphanBatch>
        rowKey="id"
        size="small"
        loading={loading}
        columns={batchColumns}
        dataSource={batches}
        pagination={{
          current: page,
          pageSize: BATCH_PAGE_SIZE,
          total,
          showSizeChanger: false,
          showTotal: (t) => `共 ${t} 个批次`,
          onChange: (p) => { void fetchBatches(p, statusFilter); },
        }}
        locale={{ emptyText: <Empty description="暂无清理批次，点击「扫描孤儿文件」开始第一次只读扫描" /> }}
      />
        </div>
      </section>

      <Paragraph type="secondary" style={{ fontSize: 12, marginTop: token.marginMD }}>
        说明：扫描会完整比对数据库引用关系，数据量大时耗时较长，请勿重复点击；
        「永久忽略清单」中的路径后续扫描默认不再列出（可在清单中取消忽略）。
      </Paragraph>

      {/* ── 批次明细审阅 ── */}
      <Drawer
        title={detail ? `批次 ${detail.batch_no}` : '批次明细'}
        width={1000}
        open={detail !== null}
        onClose={() => { setDetail(null); setSelectedIds([]); setPreviewItem(null); }}
        loading={detailLoading}
        extra={(
          <Button size="small" icon={<DownloadOutlined />} onClick={handleExport}>
            导出 Excel
          </Button>
        )}
      >
        {detail && (
          <Space direction="vertical" size={token.marginMD} style={{ width: '100%' }}>
            <Descriptions
              size="small"
              bordered
              column={2}
              items={[
                {
                  key: 'status', label: '状态',
                  children: <Tag color={BATCH_STATUS_COLORS[detail.status]}>{detail.status_label}</Tag>,
                },
                {
                  key: 'scan', label: '扫描',
                  children: `${fmtUtcToBeijing(detail.scanned_at)}（${detail.scanned_by || '—'}）`,
                },
                {
                  key: 'total', label: '候选文件',
                  children: `${detail.total_count} 个 · ${formatSize(detail.total_bytes)}`,
                },
                {
                  key: 'referenced', label: '引用集合',
                  children: `${detail.referenced_count} 条`,
                },
                {
                  key: 'marked', label: '已标记',
                  children: `${detail.marked_count} 个 · ${formatSize(detail.marked_bytes)}`,
                },
                {
                  key: 'counts', label: '各状态',
                  children: `待审阅 ${detail.status_counts?.pending ?? 0} · 已排除 ${detail.status_counts?.excluded ?? 0} · 回收站 ${detail.status_counts?.quarantined ?? 0} · 已删除 ${detail.status_counts?.purged ?? 0}`,
                },
                {
                  key: 'grace', label: '延迟期',
                  children: detail.mark_due_at
                    ? `${detail.grace_days} 天（${fmtUtcToBeijing(detail.mark_due_at)} 到期）`
                    : `${detail.grace_days} 天`,
                },
                {
                  key: 'trash', label: '回收站保留',
                  children: detail.purge_due_at
                    ? `${detail.trash_days} 天（${fmtUtcToBeijing(detail.purge_due_at)} 到期）`
                    : `${detail.trash_days} 天`,
                },
              ]}
            />

            {detailAlert}

            <Space wrap>
              <Button
                icon={<CloudDownloadOutlined />}
                disabled={!canManage || selectedIds.length === 0 || acting}
                onClick={() => { setExcludePermanent(false); setExcludeOpen(true); }}
              >
                排除选中
              </Button>
              <Tooltip title="未勾选时：标记本批次全部待审阅项（可疑目录默认跳过）">
                <Button
                  type="primary"
                  icon={<DeleteOutlined />}
                  disabled={!canManage || acting}
                  onClick={() => { setMarkSuspicious(false); setMarkOpen(true); }}
                >
                  标记待清理
                </Button>
              </Tooltip>
              <Button
                icon={<RollbackOutlined />}
                disabled={!canManage || acting}
                onClick={handleUnmark}
              >
                撤销标记
              </Button>
              <Button
                danger
                disabled={!canManage || acting || detail.marked_count === 0}
                onClick={handleExecute}
              >
                立即执行（移入回收站）
              </Button>
              <Button
                disabled={!canManage || acting}
                onClick={handleRestore}
              >
                回滚恢复
              </Button>
              <Text type="secondary" style={{ fontSize: 12 }}>
                已勾选 {selectedIds.length} 个
              </Text>
            </Space>

            <Space wrap>
              <Select
                allowClear
                placeholder="按状态筛选"
                style={{ width: 150 }}
                value={itemFilters.status}
                options={ITEM_STATUS_OPTIONS}
                onChange={(value) => { setItemPage(1); setItemFilters({ ...itemFilters, status: value }); loadItems(detail.id, 1, { ...itemFilters, status: value }); }}
              />
              <Select
                allowClear
                placeholder="按类型筛选"
                style={{ width: 130 }}
                value={itemFilters.kind}
                options={KIND_OPTIONS}
                onChange={(value) => { setItemPage(1); setItemFilters({ ...itemFilters, kind: value }); loadItems(detail.id, 1, { ...itemFilters, kind: value }); }}
              />
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="按目录筛选"
                style={{ width: 260 }}
                value={itemFilters.group_dir}
                options={groupOptions}
                onChange={(value) => { setItemPage(1); setItemFilters({ ...itemFilters, group_dir: value }); loadItems(detail.id, 1, { ...itemFilters, group_dir: value }); }}
              />
              <Input.Search
                allowClear
                placeholder="按文件路径搜索"
                style={{ width: 240 }}
                onSearch={(value) => {
                  const keyword = value || undefined;
                  setItemPage(1);
                  setItemFilters({ ...itemFilters, keyword });
                  loadItems(detail.id, 1, { ...itemFilters, keyword });
                }}
              />
            </Space>

            <Table<OrphanItem>
              rowKey="id"
              size="small"
              loading={itemsLoading}
              columns={itemColumns}
              dataSource={items}
              scroll={{ x: 900 }}
              rowSelection={{
                selectedRowKeys: selectedIds,
                preserveSelectedRowKeys: true,
                onChange: (keys) => setSelectedIds(keys.map((k) => Number(k))),
              }}
              pagination={{
                current: itemPage,
                pageSize: ITEM_PAGE_SIZE,
                total: itemsTotal,
                showSizeChanger: false,
                showTotal: (t) => `共 ${t} 个文件`,
                onChange: (p) => { setItemPage(p); loadItems(detail.id, p, itemFilters); },
              }}
            />
          </Space>
        )}
      </Drawer>

      {/* ── 标记确认（含可疑目录勾选）── */}
      <Modal
        title="标记待清理"
        open={markOpen}
        onCancel={() => setMarkOpen(false)}
        onOk={confirmMark}
        confirmLoading={acting}
        okText="确认标记"
        cancelText="取消"
      >
        <Space direction="vertical" size={token.marginSM} style={{ width: '100%' }}>
          <Text>
            {selectedIds.length > 0
              ? `将标记选中的 ${selectedIds.length} 个文件进入延迟期。`
              : '未勾选文件：将标记本批次全部待审阅项进入延迟期。'}
          </Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            标记只改数据库状态：文件仍在原位置，延迟 {detail?.grace_days ?? 7} 天后才会自动移入回收站，
            期间可随时撤销标记（零副作用）。
          </Text>
          <Checkbox
            checked={markSuspicious}
            onChange={(e) => setMarkSuspicious(e.target.checked)}
          >
            同时标记「可疑」目录中的文件（默认不勾选，需人工确认）
          </Checkbox>
        </Space>
      </Modal>

      {/* ── 排除确认（含永久忽略勾选）── */}
      <Modal
        title="排除候选"
        open={excludeOpen}
        onCancel={() => setExcludeOpen(false)}
        onOk={confirmExclude}
        confirmLoading={acting}
        okText="确认排除"
        cancelText="取消"
      >
        <Space direction="vertical" size={token.marginSM} style={{ width: '100%' }}>
          <Text>将选中的 {selectedIds.length} 个文件标记为「已排除」（人工判定不是孤儿）。</Text>
          <Checkbox
            checked={excludePermanent}
            onChange={(e) => setExcludePermanent(e.target.checked)}
          >
            加入永久忽略清单（后续扫描不再列出这些路径）
          </Checkbox>
        </Space>
      </Modal>

      {/* ── 永久忽略清单 ── */}
      <Modal
        title="永久忽略清单"
        open={ignoreOpen}
        onCancel={() => setIgnoreOpen(false)}
        footer={<Button onClick={() => setIgnoreOpen(false)}>关闭</Button>}
        width={760}
      >
        <Space direction="vertical" size={token.marginSM} style={{ width: '100%' }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            清单中的路径在后续扫描中默认不再列出（扫描时可选择包含）。
          </Text>
          <Input.Search
            allowClear
            placeholder="按路径搜索"
            style={{ width: 300 }}
            onSearch={(value) => {
              setIgnorePage(1);
              setIgnoreKeyword(value);
              void loadIgnores(1, value);
            }}
          />
          <Table<OrphanIgnore>
            rowKey="id"
            size="small"
            loading={ignoreLoading}
            dataSource={ignores}
            pagination={{
              current: ignorePage,
              pageSize: 50,
              total: ignoreTotal,
              showSizeChanger: false,
              showTotal: (t) => `共 ${t} 条`,
              onChange: (p) => { setIgnorePage(p); void loadIgnores(p, ignoreKeyword); },
            }}
            columns={[
              { title: '路径', dataIndex: 'rel_path', ellipsis: true },
              { title: '原因', dataIndex: 'reason', width: 180, ellipsis: true },
              { title: '创建人', dataIndex: 'created_by', width: 100 },
              {
                title: '创建时间', dataIndex: 'created_at', width: 150,
                render: (value: string | null) => (
                  <Text style={{ fontSize: 12 }}>{fmtUtcToBeijing(value)}</Text>
                ),
              },
              {
                title: '操作', key: 'action', width: 100, align: 'right',
                render: (_: unknown, row) => (
                  <Button size="small" danger disabled={!canManage} onClick={() => handleDeleteIgnore(row)}>
                    取消忽略
                  </Button>
                ),
              },
            ]}
          />
        </Space>
      </Modal>

      {/* ── 孤儿文件预览（按需加载，不预请求）──
          [调整 2026-10-21] 按类型渲染：图片直接显示、PDF 内嵌浏览器阅读器、
          视频原生播放（后端 Range 支持拖动）、PPT 显示服务端渲染的首页图；
          其他类型不提供预览，明细行只保留下载。 */}
      <Modal
        title={previewItem
          ? `${previewItem.file_type_label}预览 · ${previewItem.rel_path.split('/').pop()}`
          : '预览'}
        open={previewItem !== null}
        onCancel={() => setPreviewItem(null)}
        width={900}
        destroyOnHidden
        footer={previewItem ? (
          <Space>
            <Text type="secondary" style={{ fontSize: 12 }}>{previewItem.rel_path}</Text>
            <Button
              icon={<DownloadOutlined />}
              onClick={() => window.open(orphanItemDownloadUrl(previewItem.id), '_blank', 'noopener')}
            >
              下载
            </Button>
          </Space>
        ) : null}
      >
        {previewItem && (
          previewItem.file_type === 'video' ? (
            <video
              src={orphanItemPreviewUrl(previewItem.id)}
              controls
              style={{ width: '100%', maxHeight: '70vh' }}
              onError={notifyPreviewError}
            />
          ) : previewItem.file_type === 'pdf' ? (
            <iframe
              src={orphanItemPreviewUrl(previewItem.id)}
              title={previewItem.rel_path}
              style={{ width: '100%', height: '70vh', border: 0 }}
            />
          ) : previewItem.file_type === 'image' || previewItem.file_type === 'ppt' ? (
            <Image
              src={orphanItemPreviewUrl(previewItem.id)}
              alt={previewItem.rel_path}
              style={{ width: '100%' }}
              onError={notifyPreviewError}
            />
          ) : (
            <Empty description="该类型不支持在线预览，请下载后查看" />
          )
        )}
      </Modal>
    </>
  );
};

export default OpsOrphanTab;
