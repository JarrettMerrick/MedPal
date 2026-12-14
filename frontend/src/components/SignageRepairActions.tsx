
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Image, Input, Modal, Radio, Select, Space, Typography } from 'antd';
import { getErrorMessage } from '../api/client';
import { CameraOutlined, CheckCircleOutlined, PictureOutlined, ToolOutlined } from '@ant-design/icons';

import { completeSignageRepair, startSignageRepair, uploadRepairPhoto } from '../api/signage';
import { getActiveSuppliers } from '../api/signage-settings';
import type { Supplier } from '../api/signage-settings';
import { compressImageFile } from '../utils/imageUtils';

const { Text } = Typography;

export interface SignageRepairTarget {
  signage_id: number;
  repair_id?: number;
  name?: string;
  code?: string;
}

export const SignageRepairButton: React.FC<{ onClick: () => void; disabled?: boolean }> = ({
  onClick, disabled,
}) => (
  <Button size="small" type="primary" icon={<ToolOutlined />} onClick={onClick} disabled={disabled}>
    标识维修
  </Button>
);

export const SignageCompleteButton: React.FC<{ onClick: () => void; disabled?: boolean }> = ({
  onClick, disabled,
}) => (
  <Button size="small" icon={<CheckCircleOutlined />} onClick={onClick} disabled={disabled}>
    完成维修
  </Button>
);

interface UseSignageRepairActionsOptions {
  onStarted?: () => void;
  onCompleted?: () => void;
}

export function useSignageRepairActions(options?: UseSignageRepairActionsOptions) {
  const { message } = App.useApp();
  const onStartedRef = useRef(options?.onStarted);
  const onCompletedRef = useRef(options?.onCompleted);
  useEffect(() => { onStartedRef.current = options?.onStarted; }, [options?.onStarted]);
  useEffect(() => { onCompletedRef.current = options?.onCompleted; }, [options?.onCompleted]);

  const [repairTarget, setRepairTarget] = useState<SignageRepairTarget | null>(null);
  const [repairParty, setRepairParty] = useState<'vendor' | 'engineering'>('engineering');
  const [oaNumber, setOaNumber] = useState('');
  const [supplierId, setSupplierId] = useState<number | undefined>(undefined);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [repairSubmitting, setRepairSubmitting] = useState(false);

  const [completeTarget, setCompleteTarget] = useState<SignageRepairTarget | null>(null);
  const [repairPhotoPreview, setRepairPhotoPreview] = useState<string | null>(null);
  const [repairPhotoPath, setRepairPhotoPath] = useState<string | undefined>(undefined);
  const [repairPhotoUploading, setRepairPhotoUploading] = useState(false);
  const [completeSubmitting, setCompleteSubmitting] = useState(false);
  const repairPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const suppliersLoadedRef = useRef(false);
  const ensureSuppliers = useCallback(() => {
    if (suppliersLoadedRef.current) return;
    getActiveSuppliers()
      .then((list) => { setSuppliers(list); suppliersLoadedRef.current = true; })
      .catch(() => setSuppliers([]));
  }, []);

  useEffect(() => () => {
    if (repairPhotoPreview) URL.revokeObjectURL(repairPhotoPreview);
  }, []);

  const openRepair = useCallback((target: SignageRepairTarget) => {
    ensureSuppliers();
    setRepairTarget(target);
    setRepairParty('engineering');
    setOaNumber('');
    setSupplierId(undefined);
  }, [ensureSuppliers]);

  const handleStartRepair = async () => {
    if (!repairTarget) return;
    if (repairParty === 'vendor' && !supplierId) {
      message.warning('选择供应商维修时必须选择供应商');
      return;
    }
    setRepairSubmitting(true);
    try {
      await startSignageRepair({
        signage_id: repairTarget.signage_id,
        repair_party: repairParty,
        oa_number: repairParty === 'vendor' && oaNumber.trim() ? oaNumber.trim() : undefined,
        supplier_id: repairParty === 'vendor' ? supplierId : undefined,
      });
      message.success('已发起维修，状态变更为「维修处理中」');
      setRepairTarget(null);
      onStartedRef.current?.();
    } catch (e) {
      message.error(getErrorMessage(e, '发起维修失败'));
    } finally {
      setRepairSubmitting(false);
    }
  };

  const openComplete = useCallback((target: SignageRepairTarget) => {
    setCompleteTarget(target);
    setRepairPhotoPreview(null);
    setRepairPhotoPath(undefined);
  }, []);

  const closeCompleteModal = useCallback(() => {
    if (repairPhotoPreview) URL.revokeObjectURL(repairPhotoPreview);
    setCompleteTarget(null);
    setRepairPhotoPreview(null);
    setRepairPhotoPath(undefined);
  }, [repairPhotoPreview]);

  const handleRepairPhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; 
    if (!file) return;
    setRepairPhotoUploading(true);
    try {
      const compressed = await compressImageFile(file);
      if (repairPhotoPreview) URL.revokeObjectURL(repairPhotoPreview);
      setRepairPhotoPreview(URL.createObjectURL(compressed));
      const r = await uploadRepairPhoto(compressed);
      setRepairPhotoPath(r.file_path);
      message.success('维修完成照片已上传');
    } catch {
      message.error('照片上传失败，请重试');
    } finally {
      setRepairPhotoUploading(false);
    }
  };

  const clearRepairPhoto = () => {
    if (repairPhotoPreview) URL.revokeObjectURL(repairPhotoPreview);
    setRepairPhotoPreview(null);
    setRepairPhotoPath(undefined);
  };

  const handleCompleteRepair = async () => {
    if (!completeTarget) return;
    if (!completeTarget.repair_id) {
      message.error('缺少维修记录 ID，无法完成维修');
      return;
    }
    setCompleteSubmitting(true);
    try {
      await completeSignageRepair(completeTarget.repair_id, repairPhotoPath);
      message.success('维修已完成，状态变更为「正常」');
      closeCompleteModal();
      onCompletedRef.current?.();
    } catch (e) {
      message.error(getErrorMessage(e, '完成维修失败'));
    } finally {
      setCompleteSubmitting(false);
    }
  };

  const modals = (
    <>
      { }
      <Modal
        title={`标识维修 - ${repairTarget?.name || ''}（${repairTarget?.code || ''}）`}
        open={!!repairTarget}
        onCancel={() => setRepairTarget(null)}
        onOk={handleStartRepair}
        confirmLoading={repairSubmitting}
        okText="确认"
        cancelText="取消"
        destroyOnHidden
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <div>
            <Text strong style={{ display: 'block', marginBottom: 8 }}>维修方</Text>
            <Radio.Group value={repairParty} onChange={(e) => setRepairParty(e.target.value)}>
              <Radio.Button value="vendor">供应商维修</Radio.Button>
              <Radio.Button value="engineering">工程部维修</Radio.Button>
            </Radio.Group>
          </div>
          {repairParty === 'vendor' && (
            <>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>
                  OA 单号 <Text type="secondary">（可选）</Text>
                </Text>
                <Input
                  placeholder="请输入 OA 单号"
                  value={oaNumber}
                  onChange={(e) => setOaNumber(e.target.value)}
                  allowClear
                />
              </div>
              <div>
                <Text strong style={{ display: 'block', marginBottom: 8 }}>
                  供应商 <Text type="danger">*</Text>
                </Text>
                <Select
                  placeholder="请选择供应商（制作厂商）"
                  style={{ width: '100%' }}
                  showSearch
                  optionFilterProp="label"
                  value={supplierId}
                  onChange={(v) => setSupplierId(v)}
                  options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
                />
              </div>
            </>
          )}
          {repairParty === 'engineering' && (
            <Text type="secondary">工程部维修可直接确认，状态将变更为「维修处理中」。</Text>
          )}
        </Space>
      </Modal>

      { }
      <Modal
        title={`完成维修 - ${completeTarget?.name || ''}（${completeTarget?.code || ''}）`}
        open={!!completeTarget}
        onCancel={closeCompleteModal}
        onOk={handleCompleteRepair}
        confirmLoading={completeSubmitting || repairPhotoUploading}
        okText="确认完成"
        cancelText="取消"
        destroyOnHidden
      >
        <Space direction="vertical" style={{ width: '100%' }} size={12}>
          <Text type="secondary">
            确认后状态自动变更为「正常」；可选择性上传维修完成照片，上传后将替换标识详情页的安装现场照片。
          </Text>
          {repairPhotoPreview ? (
            <>
              { }
              <Image
                src={repairPhotoPreview}
                alt="维修完成照片预览"
                style={{ width: '100%', maxHeight: 260, objectFit: 'contain', borderRadius: 'var(--radius-control)', background: 'var(--bg-surface)' }}
                wrapperStyle={{ width: '100%' }}
              />
              <Space>
                <Button icon={<PictureOutlined />} disabled={repairPhotoUploading} onClick={() => repairPhotoInputRef.current?.click()}>
                  重新选择
                </Button>
                <Button type="text" danger onClick={clearRepairPhoto}>移除照片</Button>
              </Space>
            </>
          ) : (
            <Space wrap>
              <Button icon={<CameraOutlined />} loading={repairPhotoUploading} onClick={() => cameraInputRef.current?.click()}>
                拍照
              </Button>
              <Button icon={<PictureOutlined />} loading={repairPhotoUploading} onClick={() => repairPhotoInputRef.current?.click()}>
                从文件选择
              </Button>
            </Space>
          )}
          <input
            ref={repairPhotoInputRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={handleRepairPhotoSelected}
          />
          { }
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: 'none' }}
            onChange={handleRepairPhotoSelected}
          />
        </Space>
      </Modal>
    </>
  );

  return {
    openRepair,
    openComplete,
    modals,
    submitting: repairSubmitting || completeSubmitting,
  };
}

export default useSignageRepairActions;
