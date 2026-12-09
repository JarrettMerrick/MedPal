// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * 设计文件选择器（协作需求「关联附件」用）
 *
 * [新增 2026-09-30] 任务附件有两种来源，本组件负责第二种：从**文件库**里挑已有文件做关联，
 * 与"上传新文件"互补 ——
 *   - 上传：文件只属于这个任务，落盘在 uploads/tasks/<任务ID>/；
 *   - 关联：引用文件库里的同一份文件（磁盘只存一份），适合通用素材/标准设计文件复用。
 *
 * 权限：浏览文件库需要 file.view（品牌部亦可）；无权限时后端返回 403，
 * 这里把后端文案原样提示，避免用户以为是"系统坏了"。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { App, Input, Modal, Space, Switch, Table, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';

import { listDesignFiles, type DesignFileItem } from '../api/designFiles';
import { fileExtLabel, formatFileSize } from '../utils/fileUtils';
import { getErrorMessage } from '../utils/format';

const { Text } = Typography;

export interface PickedFile {
  id: number;
  name: string;
  /** [新增 2026-11-05] 文件扩展名（含点小写），供调用方判别 PDF 等类型 */
  file_ext?: string | null;
  /** [新增 2026-11-05] 文件是否已进回收站（回显历史关联时用） */
  is_deleted?: boolean | null;
}

interface TaskFilePickerProps {
  open: boolean;
  onCancel: () => void;
  /** 确认回调：返回选中文件（含显示名，便于调用方直接渲染标签） */
  onOk: (files: PickedFile[]) => void | Promise<void>;
  /** 已关联的文件 ID：列表里置灰，避免重复关联 */
  excludeIds?: number[];
  confirmLoading?: boolean;
  title?: string;
}

const TaskFilePicker: React.FC<TaskFilePickerProps> = ({
  open, onCancel, onOk, excludeIds = [], confirmLoading = false, title = '从文件库关联设计文件',
}) => {
  const { message } = App.useApp();
  const [items, setItems] = useState<DesignFileItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [keyword, setKeyword] = useState('');
  const [onlyStandard, setOnlyStandard] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  // 选中文件的显示名：跨页选择时，上一页的行不在当前 items 里，必须自己记住名字
  const [selectedNames, setSelectedNames] = useState<Record<number, string>>({});
  // [新增 2026-11-05] 同理会记住扩展名（跨页后仍能判别 PDF）
  const [selectedExts, setSelectedExts] = useState<Record<number, string | null>>({});

  const load = useCallback(async (nextPage = page, nextSize = pageSize) => {
    setLoading(true);
    try {
      const data = await listDesignFiles({
        page: nextPage,
        page_size: nextSize,
        keyword: keyword.trim() || undefined,
        is_standard: onlyStandard || undefined,
      });
      setItems(data.items || []);
      setTotal(data.total || 0);
    } catch (err) {
      message.error(getErrorMessage(err));
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, keyword, onlyStandard, message]);

  useEffect(() => {
    if (open) {
      setSelected([]);
      setSelectedNames({});
      setSelectedExts({});
      load(1, pageSize);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const columns: ColumnsType<DesignFileItem> = [
    {
      title: '文件名',
      dataIndex: 'name',
      render: (value: string, record) => (
        <Space size={6} wrap>
          <Text>{value}</Text>
          {record.is_standard && <Tag color="gold">标准设计文件</Tag>}
        </Space>
      ),
    },
    {
      title: '类型',
      dataIndex: 'file_ext',
      width: 90,
      render: (value?: string | null) => fileExtLabel(value),
    },
    {
      title: '分类',
      dataIndex: 'category_name',
      width: 130,
      render: (value?: string | null) => value || <Text type="secondary">未分类</Text>,
    },
    {
      title: '大小',
      dataIndex: 'file_size',
      width: 100,
      render: (value?: number | null) => formatFileSize(value),
    },
    {
      title: '上传时间',
      dataIndex: 'created_at',
      width: 160,
      render: (value?: string | null) => (value ? String(value).replace('T', ' ').slice(0, 16) : '-'),
    },
  ];

  return (
    <Modal
      open={open}
      title={title}
      width={880}
      onCancel={onCancel}
      okText={selected.length ? `关联所选（${selected.length}）` : '关联所选'}
      okButtonProps={{ disabled: selected.length === 0 }}
      confirmLoading={confirmLoading}
      onOk={() => onOk(selected.map((id) => ({
        id,
        name: selectedNames[id] || `文件 #${id}`,
        file_ext: selectedExts[id] ?? null,
      })))}
      // [修复 2026-10-20] antd 5.25+ 用 destroyOnHidden 取代已废弃的 destroyOnHidden
      destroyOnHidden
    >
      <Space style={{ marginBottom: 12 }} wrap>
        <Input.Search
          placeholder="按文件名 / 备注搜索"
          allowClear
          style={{ width: 280 }}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onSearch={() => load(1, pageSize)}
        />
        <Space size={6}>
          <Switch
            size="small"
            checked={onlyStandard}
            onChange={(checked) => {
              setOnlyStandard(checked);
              setPage(1);
            }}
          />
          <Text>只看标准设计文件</Text>
        </Space>
      </Space>

      <Table<DesignFileItem>
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={items}
        rowSelection={{
          selectedRowKeys: selected,
          onChange: (keys) => {
            const ids = keys as number[];
            setSelected(ids);
            // 合并当前页的显示名（跨页选择时保留先前记录的名字）
            setSelectedNames((prev) => {
              const next: Record<number, string> = {};
              ids.forEach((id) => {
                const hit = items.find((item) => item.id === id);
                next[id] = hit?.name || prev[id] || `文件 #${id}`;
              });
              return next;
            });
            setSelectedExts((prev) => {
              const next: Record<number, string | null> = {};
              ids.forEach((id) => {
                const hit = items.find((item) => item.id === id);
                next[id] = hit ? (hit.file_ext ?? null) : (prev[id] ?? null);
              });
              return next;
            });
          },
          getCheckboxProps: (record) => ({
            disabled: excludeIds.includes(record.id),
            name: record.name,
          }),
        }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          onChange: (nextPage, nextSize) => {
            setPage(nextPage);
            setPageSize(nextSize);
            load(nextPage, nextSize);
          },
        }}
        locale={{ emptyText: '文件库暂无匹配文件；也可以直接在任务里上传新附件' }}
      />
      <Text type="secondary" style={{ fontSize: 12 }}>
        说明：关联只是引用文件库里的同一个文件（磁盘只存一份）；不复制文件、也不会改动文件本身。
        已关联的文件不可重复选择。下载预览会走文件库权限（需「查看文件库」权限）。
      </Text>
    </Modal>
  );
};

export default TaskFilePicker;
