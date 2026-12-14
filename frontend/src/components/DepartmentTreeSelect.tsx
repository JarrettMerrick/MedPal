

import React, { useMemo, useCallback } from 'react';
import { Tree, Empty } from 'antd';
import type { DataNode } from 'antd/es/tree';


interface DeptItem {
  id: number;
  name: string;
  category: string;
}

interface DepartmentTreeSelectProps {
  departments: DeptItem[];
  selectedIds: number[];
  onChange: (ids: number[]) => void;
}


const CATEGORY_LABELS: Record<string, string> = {
  '临床专科': '临床科室',
  '护理病区': '护理病区',
  '行政科室': '行政科室',
};

const CATEGORY_ORDER = ['临床专科', '护理病区', '行政科室'];


const DepartmentTreeSelect: React.FC<DepartmentTreeSelectProps> = ({ departments, selectedIds, onChange }) => {
  const grouped = useMemo(() => {
    const map: Record<string, DeptItem[]> = {};
    for (const d of departments) {
      const cat = d.category || '其他';
      if (!map[cat]) map[cat] = [];
      map[cat].push(d);
    }
    const ordered: { category: string; items: DeptItem[] }[] = [];
    for (const cat of CATEGORY_ORDER) {
      if (map[cat]) {
        ordered.push({ category: cat, items: map[cat].sort((a, b) => a.name.localeCompare(b.name, 'zh')) });
      }
    }
    for (const cat of Object.keys(map).sort()) {
      if (!CATEGORY_ORDER.includes(cat)) {
        ordered.push({ category: cat, items: map[cat].sort((a, b) => a.name.localeCompare(b.name, 'zh')) });
      }
    }
    return ordered;
  }, [departments]);

  const treeData: DataNode[] = useMemo(() => {
    return grouped.map((group) => {
      const catLabel = CATEGORY_LABELS[group.category] || group.category;
      const checkedCount = group.items.filter((d) => selectedIds.includes(d.id)).length;
      return {
        key: `cat_${group.category}`,
        title: `${catLabel}（${checkedCount}/${group.items.length}）`,
        selectable: false,
        children: group.items.map((dept) => ({
          key: dept.id,
          title: dept.name,
        })),
      };
    });
  }, [grouped, selectedIds]);

  const handleCheck = useCallback(
    (checkedKeysValue: React.Key[] | { checked: React.Key[]; halfChecked: React.Key[] }) => {
      const checkedKeys = Array.isArray(checkedKeysValue)
        ? checkedKeysValue
        : checkedKeysValue.checked;
      const deptIds = checkedKeys
        .filter((key) => typeof key === 'number')
        .map((key) => key as number);
      onChange(deptIds);
    },
    [onChange]
  );

  if (grouped.length === 0) {
    return <Empty description="暂无科室数据" />;
  }

  return (
    <Tree
      checkable
      defaultExpandAll
      treeData={treeData}
      checkedKeys={selectedIds}
      onCheck={handleCheck}
      style={{ maxHeight: 400, overflowY: 'auto' }}
    />
  );
};

export default DepartmentTreeSelect;
