// Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
// Licensed under the MIT License. See LICENSE file for details.

/**
 * [新增 2026-10-23] 标识采集包导入（数据管理 → 采集包导入）
 *
 * 三步式：
 *   ① 上传采集包 zip → 服务端预检（条数 / 缺图 / 字典版本 / 重复 / 预计编码）；
 *   ② 确认后创建后台导入任务，轮询进度；
 *   ③ 完成后可下载逐条结果报告（成功 / 跳过 / 失败原因）。
 *
 * 采集员在外网 H5 按「一人一天一包」导出，经 U 盘摆渡进内网后由管理员在此导入。
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, App, Button, Card, Checkbox, Descriptions, Empty, Progress, Radio, Space, Table, Tag, Typography, Upload,
} from 'antd';
import {
  CloudDownloadOutlined, FileZipOutlined, InboxOutlined, ReloadOutlined, UploadOutlined,
} from '@ant-design/icons';
import type { UploadFile } from 'antd';
import { getErrorMessage } from '../../api/client';
import {
  commitCapturePackage,
  downloadCaptureDictionary,
  downloadCaptureImportReport,
  getCaptureImportTask,
  getCaptureProgress,
  listCaptureImportBatches,
  previewCapturePackage,
} from '../../api/signageImport';
import type {
  CaptureImportBatch,
  CaptureImportTask,
  CapturePackageSummary,
  CaptureProgressItem,
} from '../../api/signageImport';
import { downloadBlob } from '../../utils/fileUtils';
import { formatDateTimeStandard } from '../../utils/time';

const { Text, Paragraph } = Typography;

const STATUS_MAP: Record<string, { text: string; color: string }> = {
  pending: { text: '排队中', color: 'default' },
  running: { text: '导入中', color: 'processing' },
  success: { text: '成功', color: 'success' },
  partial: { text: '部分失败', color: 'warning' },
  failed: { text: '失败', color: 'error' },
};

const SignagePackageImport: React.FC = () => {
  const { message } = App.useApp();
  const [file, setFile] = useState<File | null>(null);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<CapturePackageSummary | null>(null);
  const [committing, setCommitting] = useState(false);
  const [task, setTask] = useState<CaptureImportTask | null>(null);
  const [batches, setBatches] = useState<CaptureImportBatch[]>([]);
  const [batchLoading, setBatchLoading] = useState(false);
  // [P3] 字典版本不一致时需显式勾选强制导入
  const [forceDict, setForceDict] = useState(false);
  // [P4] 重复记录处理策略：skip 跳过 / update 覆盖内容字段
  const [onConflict, setOnConflict] = useState<'skip' | 'update'>('skip');
  // [P3] 采集进度（按楼栋/楼层）
  const [progressItems, setProgressItems] = useState<CaptureProgressItem[]>([]);
  const [progressTotal, setProgressTotal] = useState(0);
  const [progressLoading, setProgressLoading] = useState(false);
  const pollTimer = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) {
      window.clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  const loadBatches = useCallback(async () => {
    setBatchLoading(true);
    try {
      const result = await listCaptureImportBatches(1, 10);
      setBatches(result.items);
    } catch (error) {
      message.error(getErrorMessage(error, '获取导入批次失败'));
    } finally {
      setBatchLoading(false);
    }
  }, [message]);

  const loadProgress = useCallback(async () => {
    setProgressLoading(true);
    try {
      const result = await getCaptureProgress();
      setProgressItems(result.items);
      setProgressTotal(result.total);
    } catch (error) {
      message.error(getErrorMessage(error, '获取采集进度失败'));
    } finally {
      setProgressLoading(false);
    }
  }, [message]);

  useEffect(() => {
    loadBatches();
    loadProgress();
    return () => stopPolling();
  }, [loadBatches, loadProgress, stopPolling]);

  const startPolling = useCallback(
    (batchId: number) => {
      stopPolling();
      const tick = async () => {
        try {
          const current = await getCaptureImportTask(batchId);
          setTask(current);
          if (current.status !== 'pending' && current.status !== 'running') {
            stopPolling();
            loadBatches();
            loadProgress();
          }
        } catch (error) {
          stopPolling();
          message.error(getErrorMessage(error, '查询导入进度失败'));
        }
      };
      tick();
      pollTimer.current = window.setInterval(tick, 1500);
    },
    [loadBatches, loadProgress, message, stopPolling],
  );

  const handlePreview = async () => {
    if (!file) {
      message.warning('请先选择采集包文件');
      return;
    }
    setPreviewing(true);
    setUploadPercent(0);
    setPreview(null);
    setTask(null);
    setForceDict(false);
    setOnConflict('skip');
    try {
      const summary = await previewCapturePackage(file, setUploadPercent);
      setPreview(summary);
      if (summary.warnings.length) {
        message.warning('预检完成，存在需要确认的提示');
      } else {
        message.success('预检通过');
      }
    } catch (error) {
      message.error(getErrorMessage(error, '采集包解析失败'));
    } finally {
      setPreviewing(false);
    }
  };

  const handleCommit = async () => {
    if (!preview) return;
    setCommitting(true);
    try {
      const result = await commitCapturePackage(preview.preview_token, onConflict, forceDict);
      message.success(`已创建导入任务（共 ${result.total} 条），正在后台执行`);
      startPolling(result.batch_id);
    } catch (error) {
      message.error(getErrorMessage(error, '提交导入失败'));
    } finally {
      setCommitting(false);
    }
  };

  const handleDownloadReport = async (batchId: number) => {
    try {
      const blob = await downloadCaptureImportReport(batchId);
      downloadBlob(blob, `标识导入结果_${batchId}.xlsx`);
    } catch (error) {
      message.error(getErrorMessage(error, '下载报告失败'));
    }
  };

  const handleDownloadDict = async () => {
    try {
      const blob = await downloadCaptureDictionary();
      downloadBlob(blob, 'capture_dict.json');
      message.success('采集字典已下载，请摆渡到外网 H5 的「设置 → 导入字典」');
    } catch (error) {
      message.error(getErrorMessage(error, '下载采集字典失败'));
    }
  };

  const uploadProps = {
    accept: '.zip',
    maxCount: 1,
    fileList: file ? ([{ uid: '1', name: file.name, status: 'done' }] as UploadFile[]) : [],
    beforeUpload: (selected: File) => {
      setFile(selected);
      setPreview(null);
      setTask(null);
      return false;
    },
    onRemove: () => {
      setFile(null);
      setPreview(null);
      setTask(null);
    },
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Alert
        type="info"
        showIcon
        message="采集包导入说明"
        description="采集员在外网 H5 按「一人一天一包」导出 zip，经摆渡拷贝到内网后在此上传。导入前会先做预检（条数、缺图、字典版本、重复记录、预计编码），确认无误后再入库。导入过程在后台执行，可离开页面。"
      />

      <Card
        title="第一步：上传采集包"
        extra={
          <Button icon={<CloudDownloadOutlined />} onClick={handleDownloadDict}>
            下载采集字典
          </Button>
        }
      >
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <Upload.Dragger {...uploadProps}>
            <p className="ant-upload-drag-icon">
              <InboxOutlined />
            </p>
            <p className="ant-upload-text">点击或拖拽采集包（.zip）到此处</p>
            <p className="ant-upload-hint">文件名形如 capture_20261023_李四_01.zip，单包不超过 100MB</p>
          </Upload.Dragger>
          <Space>
            <Button
              type="primary"
              icon={<UploadOutlined />}
              loading={previewing}
              disabled={!file}
              onClick={handlePreview}
            >
              解析预检
            </Button>
            {file && <Text type="secondary">{file.name}</Text>}
          </Space>
          {previewing && uploadPercent > 0 && uploadPercent < 100 && (
            <Progress percent={uploadPercent} size="small" />
          )}
        </Space>
      </Card>

      {preview && (
        <Card title="第二步：预检结果确认">
          <Space direction="vertical" style={{ width: '100%' }} size="middle">
            {preview.warnings.map((warning) => (
              <Alert key={warning} type="warning" showIcon message={warning} />
            ))}
            {!preview.dict_version_match && (
              <Alert
                type="error"
                showIcon
                message="字典版本不一致"
                description={`采集包：${preview.dict_version || '未携带'}，内网：${preview.expected_dict_version}。请确认采集端已导入最新字典后再导入，否则分类/楼层可能对不上。`}
              />
            )}
            {!preview.dict_version_match && (
              <Checkbox checked={forceDict} onChange={(event) => setForceDict(event.target.checked)}>
                我确认字典差异可接受，强制导入（不推荐，可能导致分类/楼层错配）
              </Checkbox>
            )}

            <Descriptions bordered size="small" column={3}>
              <Descriptions.Item label="包名">{preview.package_name}</Descriptions.Item>
              <Descriptions.Item label="记录数">{preview.total}</Descriptions.Item>
              <Descriptions.Item label="图片数">{preview.image_count}</Descriptions.Item>
              <Descriptions.Item label="缺图">{preview.missing_images}</Descriptions.Item>
              <Descriptions.Item label="已存在">{preview.duplicated}</Descriptions.Item>
              <Descriptions.Item label="字典版本">
                {preview.dict_version_match ? (
                  <Tag color="success">一致</Tag>
                ) : (
                  <Tag color="error">不一致</Tag>
                )}
              </Descriptions.Item>
            </Descriptions>

            <Table
              size="small"
              rowKey={(row) => `${row.building}-${row.floor}`}
              dataSource={preview.floor_distribution}
              pagination={false}
              columns={[
                // [调整 2026-10-26] 院区级标识没有楼栋/楼层，明确标注而不是留白
                { title: '楼栋', dataIndex: 'building', render: (v: string) => v || '院区级' },
                { title: '楼层', dataIndex: 'floor', render: (v: string) => v || '-' },
                { title: '本包条数', dataIndex: 'count' },
                { title: '该层已有', dataIndex: 'existing' },
                {
                  title: '预计编码区间',
                  render: (_, row) => (
                    <Text code>{`${row.code_range[0]} ~ ${row.code_range[1]}`}</Text>
                  ),
                },
              ]}
            />

            {preview.unknown_categories.length > 0 && (
              <Alert
                type="error"
                showIcon
                message={`分类未匹配：${preview.unknown_categories.join('、')}`}
                description="这些分类在内网不存在，相关记录会导入失败，请先在「标识设置 → 标识分类」中补齐。"
              />
            )}
            {preview.remapped_categories.length > 0 && (
              <Alert
                type="info"
                showIcon
                message="分类已按编码自动对齐到新名称"
                description={preview.remapped_categories
                  .map((item) => `${item.from} → ${item.to}（${item.count} 条）`)
                  .join('；')}
              />
            )}
            {preview.remapped_locations.length > 0 && (
              <Alert
                type="info"
                showIcon
                message="楼栋/楼层已按编号自动对齐到新名称"
                description={preview.remapped_locations
                  .map((item) => `${item.from} → ${item.to}（${item.count} 条）`)
                  .join('；')}
              />
            )}
            {preview.unknown_floors.length > 0 && (
              <Alert
                type="error"
                showIcon
                message={`楼栋/楼层未匹配：${preview.unknown_floors.join('、')}`}
                description="请先在「标识设置 → 院区管理」中补齐楼栋与楼层。"
              />
            )}
            {preview.record_errors.length > 0 && (
              <Alert
                type="warning"
                showIcon
                message="部分记录格式有问题"
                description={preview.record_errors.join('；')}
              />
            )}

            {preview.suspected_duplicates.length > 0 && (
              <>
                <Alert
                  type="warning"
                  showIcon
                  message={`疑似重复拍摄 ${preview.suspected_duplicate_count} 条`}
                  description="以下记录与本层已录入标识同名。同一楼层可能存在多个同名标识（如多个「安全出口」），系统不会自动跳过，请人工确认。"
                />
                <Table
                  size="small"
                  rowKey={(row) => `${row.code}-${row.name}`}
                  dataSource={preview.suspected_duplicates}
                  pagination={false}
                  columns={[
                    { title: '名称', dataIndex: 'name' },
                    { title: '楼栋', dataIndex: 'building' },
                    { title: '楼层', dataIndex: 'floor' },
                    { title: '已存在编码', dataIndex: 'code' },
                  ]}
                />
              </>
            )}

            <Table
              size="small"
              rowKey={(row) => `${row.name}-${row.photo}`}
              dataSource={preview.samples}
              pagination={false}
              title={() => '前 5 条预览'}
              columns={[
                { title: '名称', dataIndex: 'name' },
                { title: '分类', dataIndex: 'category' },
                { title: '材质', dataIndex: 'material', width: 110, render: (v: string) => v || '-' },
                { title: '尺寸', dataIndex: 'size_spec', width: 120, render: (v: string) => v || '-' },
                { title: '楼栋', dataIndex: 'building', render: (v: string) => v || '院区级' },
                { title: '楼层', dataIndex: 'floor', render: (v: string) => v || '-' },
                { title: '照片', dataIndex: 'photo', ellipsis: true },
              ]}
            />

            <Space direction="vertical" size="small">
              <Space align="center" wrap>
                <Text>重复记录处理：</Text>
                <Radio.Group
                  value={onConflict}
                  onChange={(event) => setOnConflict(event.target.value as 'skip' | 'update')}
                >
                  <Radio.Button value="skip">跳过（默认）</Radio.Button>
                  <Radio.Button value="update">覆盖字段</Radio.Button>
                </Radio.Group>
                {onConflict === 'update' && (
                  <Text type="secondary">
                    仅覆盖名称/分类/位置等内容字段；编码、状态、有效期与已有照片不变
                  </Text>
                )}
              </Space>
              <Space>
                <Button
                  type="primary"
                  icon={<FileZipOutlined />}
                  loading={committing}
                  onClick={handleCommit}
                  disabled={!preview.dict_version_match && !forceDict}
                >
                  确认导入
                </Button>
                <Text type="secondary">导入后可在下方查看进度与结果报告</Text>
              </Space>
            </Space>
          </Space>
        </Card>
      )}

      {task && (
        <Card title="导入进度">
          <Space direction="vertical" style={{ width: '100%' }} size="middle">
            <Progress
              percent={task.progress}
              status={
                task.status === 'failed'
                  ? 'exception'
                  : task.status === 'success'
                    ? 'success'
                    : 'active'
              }
            />
            <Descriptions size="small" column={4}>
              <Descriptions.Item label="状态">
                <Tag color={STATUS_MAP[task.status]?.color}>{STATUS_MAP[task.status]?.text}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="总数">{task.total}</Descriptions.Item>
              <Descriptions.Item label="新建">{task.created}</Descriptions.Item>
              <Descriptions.Item label="更新">{task.updated}</Descriptions.Item>
              <Descriptions.Item label="跳过">{task.skipped}</Descriptions.Item>
              <Descriptions.Item label="失败">{task.failed}</Descriptions.Item>
              <Descriptions.Item label="结束时间">
                {task.finished_at ? formatDateTimeStandard(task.finished_at) : '-'}
              </Descriptions.Item>
            </Descriptions>
            {task.error_detail && (
              <Alert type="error" showIcon message="导入失败" description={task.error_detail} />
            )}
            {task.has_report && (
              <Button onClick={() => handleDownloadReport(task.id)}>下载结果报告</Button>
            )}
          </Space>
        </Card>
      )}

      <Card
        title={`采集进度（共 ${progressTotal} 块）`}
        extra={<Button size="small" icon={<ReloadOutlined />} onClick={loadProgress}>刷新</Button>}
      >
        <Table
          size="small"
          rowKey={(row) => `${row.building}-${row.floor}`}
          loading={progressLoading}
          dataSource={progressItems}
          pagination={{ pageSize: 10, showSizeChanger: false }}
          locale={{ emptyText: <Empty description="还没有采集数据" /> }}
          columns={[
            // [调整 2026-10-26] 院区级标识没有楼栋/楼层，明确标注而不是留白
            { title: '楼栋', dataIndex: 'building', render: (v: string) => v || '院区级' },
            { title: '楼层', dataIndex: 'floor', render: (v: string) => v || '-' },
            { title: '已录入', dataIndex: 'count', width: 100 },
            {
              title: '最近录入',
              dataIndex: 'last_at',
              width: 180,
              render: (value: string | null) => (value ? formatDateTimeStandard(value) : '-'),
            },
          ]}
        />
      </Card>

      <Card
        title="导入批次"
        extra={<Button size="small" icon={<ReloadOutlined />} onClick={loadBatches}>刷新</Button>}
      >
        <Table
          size="small"
          rowKey="id"
          loading={batchLoading}
          dataSource={batches}
          pagination={false}
          locale={{ emptyText: <Empty description="暂无导入记录" /> }}
          columns={[
            { title: '批次', dataIndex: 'id', width: 70 },
            { title: '采集包', dataIndex: 'package_name', ellipsis: true },
            {
              title: '状态',
              dataIndex: 'status',
              width: 100,
              render: (value: string) => (
                <Tag color={STATUS_MAP[value]?.color}>{STATUS_MAP[value]?.text || value}</Tag>
              ),
            },
            { title: '总数', dataIndex: 'total', width: 80 },
            { title: '新建', dataIndex: 'created', width: 80 },
            { title: '更新', dataIndex: 'updated', width: 80 },
            { title: '跳过', dataIndex: 'skipped', width: 80 },
            { title: '失败', dataIndex: 'failed', width: 80 },
            {
              title: '导入时间',
              dataIndex: 'created_at',
              width: 170,
              render: (value: string) => (value ? formatDateTimeStandard(value) : '-'),
            },
            {
              title: '操作',
              width: 120,
              render: (_, row) =>
                row.status === 'success' || row.status === 'partial' ? (
                  <Button type="link" size="small" onClick={() => handleDownloadReport(row.id)}>
                    结果报告
                  </Button>
                ) : (
                  <Text type="secondary">-</Text>
                ),
            },
          ]}
        />
      </Card>

      <Paragraph type="secondary" style={{ fontSize: 12, margin: 0 }}>
        提示：同一采集包重复上传会被拒绝（按包内容哈希判断）；同一条记录重复导入会按 client_uuid 自动跳过，不会产生重复台账。
      </Paragraph>
    </div>
  );
};

export default SignagePackageImport;
