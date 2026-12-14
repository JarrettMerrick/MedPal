

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Button, Slider, Space, Typography } from 'antd';
import { ScissorOutlined } from '@ant-design/icons';

const { Text } = Typography;

const OUTPUT_WIDTH = 750;
const OUTPUT_HEIGHT = 1000;
const OUTPUT_QUALITY = 0.9;
const MIN_CROP_RATIO = 0.3;
const INIT_CROP_RATIO = 0.85;

interface PhotoCropperProps {
  file: File;
  aspect: number;
  onConfirm: (blob: Blob) => void;
  onCancel: () => void;
}

interface DisplayRect {
  dw: number;
  dh: number;
  dx: number;
  dy: number;
}

interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const PhotoCropper: React.FC<PhotoCropperProps> = ({ file, aspect, onConfirm, onCancel }) => {
  const imgRef = useRef<HTMLImageElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [imgUrl, setImgUrl] = useState('');
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [display, setDisplay] = useState<DisplayRect | null>(null);
  const [crop, setCrop] = useState<CropBox | null>(null);
  const [scale, setScale] = useState(INIT_CROP_RATIO);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setImgUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    if (!natural || !stageRef.current) return;
    const stageW = stageRef.current.clientWidth;
    const stageH = stageRef.current.clientHeight;
    const ratio = Math.min(stageW / natural.w, stageH / natural.h);
    const dw = natural.w * ratio;
    const dh = natural.h * ratio;
    const rect: DisplayRect = { dw, dh, dx: (stageW - dw) / 2, dy: (stageH - dh) / 2 };
    setDisplay(rect);

    const cw = Math.min(dw * INIT_CROP_RATIO, dh * aspect, dw);
    const ch = cw / aspect;
    setCrop({ x: rect.dx + (dw - cw) / 2, y: rect.dy + (dh - ch) / 2, w: cw, h: ch });
    setScale(cw / dw);
  }, [natural, aspect]);

  const handleScaleChange = useCallback((value: number) => {
    if (!display || !crop) return;
    const cw = Math.min(display.dw * value, display.dh * aspect, display.dw);
    const ch = cw / aspect;
    const cx = crop.x + crop.w / 2;
    const cy = crop.y + crop.h / 2;
    let x = cx - cw / 2;
    let y = cy - ch / 2;
    x = Math.max(display.dx, Math.min(display.dx + display.dw - cw, x));
    y = Math.max(display.dy, Math.min(display.dy + display.dh - ch, y));
    setCrop({ x, y, w: cw, h: ch });
    setScale(value);
  }, [display, crop, aspect]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!crop) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: crop.x, origY: crop.y };
  };
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !display || !crop) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    let nx = dragRef.current.origX + dx;
    let ny = dragRef.current.origY + dy;
    nx = Math.max(display.dx, Math.min(display.dx + display.dw - crop.w, nx));
    ny = Math.max(display.dy, Math.min(display.dy + display.dh - crop.h, ny));
    setCrop({ ...crop, x: nx, y: ny });
  };
  const handlePointerUp = () => {
    dragRef.current = null;
  };

  const handleConfirm = () => {
    if (!natural || !display || !crop || !imgRef.current) return;
    const canvas = document.createElement('canvas');
    canvas.width = OUTPUT_WIDTH;
    canvas.height = OUTPUT_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    const sx = ((crop.x - display.dx) / display.dw) * natural.w;
    const sy = ((crop.y - display.dy) / display.dh) * natural.h;
    const sw = (crop.w / display.dw) * natural.w;
    const sh = (crop.h / display.dh) * natural.h;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imgRef.current, sx, sy, sw, sh, 0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    canvas.toBlob((b) => {
      if (b) onConfirm(b);
    }, 'image/jpeg', OUTPUT_QUALITY);
  };

  return (
    <Modal
      open
      footer={null}
      onCancel={onCancel}
      width={560}
      centered
      closable
      title="裁剪照片（统一 3:4 比例）"
    >
      { }
      <div
        ref={stageRef}
        style={{
          position: 'relative',
          width: '100%',
          height: 420,
          background: 'var(--bg-surface)',
          borderRadius: 'var(--radius-control)',
          overflow: 'hidden',
          touchAction: 'none',
          userSelect: 'none',
        }}
      >
        <img
          ref={imgRef}
          src={imgUrl}
          alt="裁剪预览"
          draggable={false}
          onLoad={() => {
            if (imgRef.current) {
              setNatural({ w: imgRef.current.naturalWidth, h: imgRef.current.naturalHeight });
            }
          }}
          style={{
            position: 'absolute',
            left: display?.dx,
            top: display?.dy,
            width: display?.dw,
            height: display?.dh,
            pointerEvents: 'none',
          }}
        />
        { }
        {display && crop && (
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            style={{
              position: 'absolute',
              left: crop.x,
              top: crop.y,
              width: crop.w,
              height: crop.h,
              border: '2px solid #ffffff',
              outline: '1px solid var(--accent)',
              boxSizing: 'border-box',
              cursor: 'move',
              zIndex: 2,
              boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.55)',
            }}
          >
            { }
            <div style={{ position: 'absolute', left: '33.33%', top: 0, bottom: 0, width: 1, background: 'rgba(255,255,255,0.7)' }} />
            <div style={{ position: 'absolute', left: '66.66%', top: 0, bottom: 0, width: 1, background: 'rgba(255,255,255,0.7)' }} />
            <div style={{ position: 'absolute', top: '33.33%', left: 0, right: 0, height: 1, background: 'rgba(255,255,255,0.7)' }} />
            <div style={{ position: 'absolute', top: '66.66%', left: 0, right: 0, height: 1, background: 'rgba(255,255,255,0.7)' }} />

            { }
            <svg
              viewBox="0 0 100 140"
              style={{
                position: 'absolute',
                bottom: 0,
                left: '50%',
                transform: 'translateX(-50%)',
                height: crop.h * 0.9,
                width: 'auto',
                opacity: 0.4,
                pointerEvents: 'none',
                filter: 'drop-shadow(0 0 2px rgba(0,0,0,0.5))',
              }}
            >
              <circle cx="50" cy="30" r="16" fill="#ffffff" />
              <path
                d="M50 48 C 28 48, 14 64, 14 88 L 14 140 L 86 140 L 86 88 C 86 64, 72 48, 50 48 Z"
                fill="#ffffff"
              />
            </svg>
          </div>
        )}
      </div>

      { }
      <div style={{ marginTop: 16, display: 'flex', alignItems: 'center', gap: 12 }}>
        <Text type="secondary" style={{ fontSize: 13, whiteSpace: 'nowrap' }}>裁剪框大小</Text>
        <Slider
          min={MIN_CROP_RATIO}
          max={1}
          step={0.01}
          value={scale}
          onChange={handleScaleChange}
          style={{ flex: 1, margin: '0 8px' }}
        />
        <Text type="secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{Math.round(scale * 100)}%</Text>
      </div>

      { }
      <div style={{ marginTop: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text type="secondary" style={{ fontSize: 12 }}>
          输出 750×1000；原图保留用于下载溯源
        </Text>
        <Space>
          <Button onClick={onCancel}>跳过裁剪</Button>
          <Button type="primary" icon={<ScissorOutlined />} onClick={handleConfirm}>
            确认裁剪
          </Button>
        </Space>
      </div>
    </Modal>
  );
};

export default PhotoCropper;
