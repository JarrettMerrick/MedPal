import React, { useState, useEffect } from 'react';
import { App, Badge, Table, Button, Input, Segmented, Select, Space, Tag, Tooltip } from 'antd';
import { PlusOutlined, SearchOutlined, EyeOutlined, CopyOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { getSignageList, getSignageStatusCounts } from '../../api/signage';
import type { Signage } from '../../api/signage';
import { getSignageCategories } from '../../api/signage-settings';
import { campusApi } from '../../api/campus';
import type { Campus, Building, Floor } from '../../types/campus';
import { hasPermission, PERM_SIGNAGE_CREATE } from '../../utils/permissions';
import { useAuth } from '../../contexts/AuthContext';
import { SIGNAGE_STATUS_MAP } from '../../constants/signageStatus';
import { copyText } from '../../utils/clipboard';
import { signageLocation } from '../../utils/signageLocation';
import { floorLabel } from '../../utils/floor';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';

const { Option } = Select;

type SignageStatusGroup = 'all' | 'normal' | 'damaged' | 'removed';

const SignageList: React.FC = () => {
  const { message } = App.useApp();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<Signage[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string | undefined>();
  const [statusGroup, setStatusGroup] = useState<SignageStatusGroup>('normal');
  const [counts, setCounts] = useState({ total: 0, normal: 0, damaged: 0, removed: 0 });
  const [campus, setCampus] = useState<string | undefined>();
  const [building, setBuilding] = useState<string | undefined>();
  const [floor, setFloor] = useState<string | undefined>();
  const [categoryOptions, setCategoryOptions] = useState<string[]>([]);
  const [campusOptions, setCampusOptions] = useState<Campus[]>([]);
  const [buildingOptions, setBuildingOptions] = useState<Building[]>([]);
  const [floorOptions, setFloorOptions] = useState<Floor[]>([]);

  useEffect(() => {
    getSignageCategories({ page: 1, page_size: 200 })
      .then((r) => setCategoryOptions(r.items.map((c) => c.name)))
      .catch(() => {  });
  }, []);

  useEffect(() => {
    campusApi.getAllCampuses()
      .then((list) => setCampusOptions(list || []))
      .catch(() => {  });
  }, []);

  const campusId = campusOptions.find((c) => c.name === campus)?.id;

  useEffect(() => {
    setBuilding(undefined);
    setFloor(undefined);
    setBuildingOptions([]);
    setFloorOptions([]);
    if (!campusId) return;
    campusApi.getBuildings(campusId, 1, 200)
      .then((r) => setBuildingOptions(r.items || []))
      .catch(() => {  });
  }, [campusId]);

  const buildingId = buildingOptions.find(
    (b) => `${b.building_number}-${b.name}` === building,
  )?.id;

  useEffect(() => {
    setFloor(undefined);
    setFloorOptions([]);
    if (!buildingId) return;
    campusApi.getFloors(buildingId, 1, 200)
      .then((r) => setFloorOptions(r.items || []))
      .catch(() => {  });
  }, [buildingId]);

  const loadCounts = async () => {
    try {
      setCounts(await getSignageStatusCounts());
    } catch {
    }
  };

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await getSignageList({
        page, page_size: pageSize, search, category,
        status_group: statusGroup === 'all' ? undefined : statusGroup,
        campus, building, floor,
      });
      setData(res.items);
      setTotal(res.total);
      void loadCounts();
    } catch {
      message.error('获取标识列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchData(); }, [page, pageSize, category, statusGroup, campus, building, floor]);

  const handleCopyCode = async (code: string) => {
    const ok = await copyText(code);
    if (ok) message.success(`已复制编码：${code}`);
    else message.error('复制失败，请手动选中复制');
  };

  const columns = [
    {
      title: '编码', dataIndex: 'code', key: 'code', width: 158,
      render: (code: string) => (
        <Space size={2}>
          <span>{code}</span>
          <Tooltip title="复制编码">
            <Button
              type="text"
              size="small"
              icon={<CopyOutlined />}
              onClick={() => handleCopyCode(code)}
              aria-label={`复制编码 ${code}`}
            />
          </Tooltip>
        </Space>
      ),
    },
    {
      title: '名称', dataIndex: 'name', key: 'name',
      onCell: () => ({
        style: { whiteSpace: 'normal', wordBreak: 'break-word', minWidth: 160 } as React.CSSProperties,
      }),
    },
    { title: '分类', dataIndex: 'category', key: 'category', width: 100 },
    {
      title: '位置', key: 'location', width: 200,
      render: (_: unknown, record: Signage) => {
        const text = signageLocation(record.campus, record.building, record.floor);
        return (
          <Tooltip title={text}>
            <span
              style={{
                display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}
            >
              {text}
            </span>
          </Tooltip>
        );
      },
    },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 100,
      render: (v: string) => {
        const s = SIGNAGE_STATUS_MAP[v] || { label: v, color: 'default' };
        return <Tag color={s.color}>{s.label}</Tag>;
      },
    },
    {
      title: '操作', key: 'action', width: 100,
      render: (_: unknown, record: Signage) => (
        <Button size="small" icon={<EyeOutlined />} onClick={() => navigate(`/signages/${record.id}`)}>查看</Button>
      ),
    },
  ];

  return (
    <PageContainer>
      <PageHeader
        title="标识查询"
        extra={hasPermission(user, PERM_SIGNAGE_CREATE) ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => navigate('/signages/new')}>新增标识</Button>
        ) : undefined}
      />

      { }
      <div className="filters filters--stacked">
      { }
      <Segmented
        value={statusGroup}
        onChange={(value) => {
          setStatusGroup(value as SignageStatusGroup);
          setPage(1);
        }}
        options={[
          { value: 'all', label: '全部标识' },
          { value: 'normal', label: '正常' },
          {
            value: 'damaged',
            label: (
              <Space size={4}>
                <span>破损</span>
                {counts.damaged > 0 && <Badge count={counts.damaged} size="small" />}
              </Space>
            ),
          },
          { value: 'removed', label: '已拆除' },
        ]}
      />

      <div className="filters__row">
        <Space wrap>
          { }
          <Input id="signage-search" placeholder="搜索编码/名称" value={search} onChange={(e) => setSearch(e.target.value)}
            onPressEnter={fetchData} style={{ width: 200 }} suffix={<SearchOutlined onClick={fetchData} />} />
          { }
          <Select
            id="signage-filter-campus"
            placeholder="院区" allowClear showSearch optionFilterProp="label"
            style={{ width: 150 }} value={campus}
            onChange={(v) => { setCampus(v); setPage(1); }}
            options={campusOptions.map((c) => ({ value: c.name, label: c.name }))}
          />
          <Select
            id="signage-filter-building"
            placeholder="楼栋" allowClear showSearch optionFilterProp="label"
            style={{ width: 170 }} value={building}
            disabled={!campus}
            onChange={(v) => { setBuilding(v); setPage(1); }}
            options={buildingOptions.map((b) => ({
              value: `${b.building_number}-${b.name}`,
              label: `${b.building_number}-${b.name}`,
            }))}
          />
          <Select
            id="signage-filter-floor"
            placeholder="楼层" allowClear showSearch optionFilterProp="label"
            style={{ width: 150 }} value={floor}
            disabled={!building}
            onChange={(v) => { setFloor(v); setPage(1); }}
            options={floorOptions.map((f) => {
              const label = floorLabel(f);
              return { value: label, label };
            })}
          />
          <Select placeholder="分类" allowClear style={{ width: 120 }} value={category} onChange={(v) => { setCategory(v); setPage(1); }}>
            {categoryOptions.map((c) => <Option key={c} value={c}>{c}</Option>)}
          </Select>
        </Space>
        <span className="filters__count">共 {total} 条</span>
      </div>
      </div>

      { }
      <section className="panel">
        <div className="panel__body panel__body--flush">
      <Table
        columns={columns}
        dataSource={data}
        rowKey="id"
        loading={loading}
        tableLayout="fixed"
        pagination={{ current: page, pageSize, total, onChange: (p, ps) => { setPage(p); setPageSize(ps); } }}
      />
        </div>
      </section>
    </PageContainer>
  );
};

export default SignageList;
