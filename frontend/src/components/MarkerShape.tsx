import React from 'react';

export interface MarkerShapeOption {
  value: string;
  label: string;
}

export const MARKER_SHAPES: MarkerShapeOption[] = [
  { value: 'circle', label: '圆形' },
  { value: 'square', label: '方形' },
  { value: 'triangle', label: '三角形' },
  { value: 'diamond', label: '菱形' },
  { value: 'star', label: '星形' },
  { value: 'hydrant', label: '消防栓' },
];

export const MARKER_SHAPE_LABELS: Record<string, string> = MARKER_SHAPES.reduce(
  (acc, s) => ({ ...acc, [s.value]: s.label }),
  {} as Record<string, string>,
);

export function renderMarkerShape(
  shape: string | undefined,
  color: string,
  size: number,
): React.ReactNode {
  const s = size;
  const common = { fill: color, stroke: '#fff', strokeWidth: size >= 20 ? 2 : 1.5 };
  switch (shape) {
    case 'square':
      return <rect x={s * 0.15} y={s * 0.15} width={s * 0.7} height={s * 0.7} rx={s * 0.1} {...common} />;
    case 'triangle':
      return (
        <polygon
          points={`${s / 2},${s * 0.08} ${s * 0.92},${s * 0.88} ${s * 0.08},${s * 0.88}`}
          {...common}
          strokeLinejoin="round"
        />
      );
    case 'diamond':
      return (
        <polygon
          points={`${s / 2},${s * 0.05} ${s * 0.92},${s / 2} ${s / 2},${s * 0.95} ${s * 0.08},${s / 2}`}
          {...common}
          strokeLinejoin="round"
        />
      );
    case 'star': {
      const pts: string[] = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 === 0 ? s * 0.48 : s * 0.22;
        const a = (Math.PI / 5) * i - Math.PI / 2;
        pts.push(`${s / 2 + r * Math.cos(a)},${s / 2 + r * Math.sin(a)}`);
      }
      return <polygon points={pts.join(' ')} {...common} strokeLinejoin="round" />;
    }
    case 'hydrant': {
      const k = s / 24;
      return (
        <g transform={`scale(${k})`}>
          <path
            d="M9.5 10.5 L5 10.5 L5 14 L9.5 14 L9.5 17 L6.5 17 L6.5 20 L17.5 20 L17.5 17 L14.5 17 L14.5 14 L19 14 L19 10.5 L14.5 10.5 L14.5 8.6 A2.6 2.6 0 0 0 9.5 8.6 Z"
            {...common}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </g>
      );
    }
    case 'circle':
    default:
      return <circle cx={s / 2} cy={s / 2} r={s * 0.42} {...common} />;
  }
}

export const ALERT_MARKER_COLOR = '#D93025';

export function renderAlertMarkerShape(size: number): React.ReactNode {
  const k = size / 24; 
  return (
    <g transform={`scale(${k})`}>
      { }
      <rect
        x={2} y={2} width={20} height={20} rx={3}
        fill={ALERT_MARKER_COLOR} stroke="#fff" strokeWidth={2}
      />
      { }
      <rect x={10.6} y={6.4} width={2.8} height={7.6} rx={1.4} fill="#fff" />
      <circle cx={12} cy={16.7} r={1.6} fill="#fff" />
    </g>
  );
}

interface MarkerShapeIconProps {
  shape?: string;
  color?: string;
  size?: number;
}

const MarkerShapeIcon: React.FC<MarkerShapeIconProps> = ({ shape, color = '#CED4DA', size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox={`0 0 ${size} ${size}`}
    style={{ display: 'block', flexShrink: 0, filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.2))' }}
  >
    {renderMarkerShape(shape, color, size)}
  </svg>
);

export default MarkerShapeIcon;
