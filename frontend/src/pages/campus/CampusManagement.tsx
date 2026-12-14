

import React, { useEffect, useMemo, useState } from 'react';
import {
  App, Button, Col, Form, Input, Modal, Popconfirm, Row,
  Select, Spin, Switch, Tooltip, Typography,
} from 'antd';
import {
  ApartmentOutlined, AppstoreOutlined, BorderOutlined, DeleteOutlined,
  EditOutlined, HomeOutlined, PlusOutlined, ReloadOutlined, SearchOutlined,
} from '@ant-design/icons';

import { campusApi } from '../../api/campus';
import type { Area, Building, Campus, Floor } from '../../types/campus';
import PageContainer from '../../components/PageContainer';
import PageHeader from '../../components/PageHeader';
import { floorLabel, normalizeFloorNumber, FLOOR_NUMBER_HINT } from '../../utils/floor';

const { Text } = Typography;
const { Option } = Select;

const AREA_TYPE_TEXT: Record<string, string> = {
  east: '东区',
  west: '西区',
  merged: '合并区域',
};


interface CascadeColumnProps {
  icon: React.ReactNode;
  title: string;
  shown: number;
  total: number;
  parentName?: string;
  parentHint: string;
  addLabel: string;
  onAdd: () => void;
  addDisabled?: boolean;
  keyword: string;
  onKeywordChange: (v: string) => void;
  searchPlaceholder: string;
  emptyWhenNoParent: string;
  emptyWhenNoData: string;
  hasItems: boolean;
  loading?: boolean;
  children: React.ReactNode;
}

const CascadeColumn: React.FC<CascadeColumnProps> = ({
  icon, title, shown, total, parentName, parentHint, addLabel, onAdd, addDisabled,
  keyword, onKeywordChange, searchPlaceholder, emptyWhenNoParent, emptyWhenNoData,
  hasItems, loading = false, children,
}) => (
  <section className="panel campus-cascade__panel">
    { }
    <div className="campus-cascade__head">
      <span className="campus-cascade__icon">{icon}</span>
      <span className="campus-cascade__title">{title}</span>
      <span className="campus-cascade__count">
        {shown === total ? `共 ${total}` : `${shown} / ${total}`}
      </span>
      <span className="campus-cascade__head-extra">
        <Tooltip title={addDisabled ? '请先选择上级' : addLabel}>
          <Button
            type="text"
            size="small"
            icon={<PlusOutlined />}
            onClick={onAdd}
            disabled={addDisabled}
            aria-label={addLabel}
          />
        </Tooltip>
      </span>
    </div>

    { }
    <div className="campus-cascade__parent">
      {parentName ? (
        <>
          <ApartmentOutlined style={{ flexShrink: 0, marginTop: 2 }} />
          { }
          <span>{parentName}</span>
        </>
      ) : (
        <Text type="secondary" style={{ fontSize: 12 }}>{parentHint}</Text>
      )}
    </div>

    { }
    <div className="campus-cascade__search">
      <Input
        size="small"
        allowClear
        prefix={<SearchOutlined style={{ color: 'var(--text-icon)' }} />}
        placeholder={searchPlaceholder}
        value={keyword}
        onChange={(e) => onKeywordChange(e.target.value)}
      />
    </div>

    { }
    <div className="campus-cascade__list">
      {loading ? (
        <div className="campus-cascade__loading">
          <Spin size="small" />
          <span>加载中…</span>
        </div>
      ) : hasItems ? (
        children
      ) : (
        <div className="campus-cascade__empty">
          {parentName ? <AppstoreOutlined /> : <ApartmentOutlined />}
          <span>{parentName ? emptyWhenNoData : emptyWhenNoParent}</span>
        </div>
      )}
    </div>
  </section>
);


interface CascadeItemProps {
  title: string;
  meta?: React.ReactNode;
  inactive?: boolean;
  selected?: boolean;
  onSelect: () => void;
  onEdit: () => void;
  onDelete: () => void;
  deleteTitle: string;
}

const CascadeItem: React.FC<CascadeItemProps> = ({
  title, meta, inactive, selected, onSelect, onEdit, onDelete, deleteTitle,
}) => (
  <div
    className={`cascade-item${selected ? ' is-selected' : ''}${inactive ? ' is-inactive' : ''}`}
    role="button"
    tabIndex={0}
    aria-pressed={selected}
    onClick={onSelect}
    onKeyDown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelect();
      }
    }}
  >
    <div className="cascade-item__main">
      <span className="cascade-item__title" title={title}>{title}</span>
      {inactive && <span className="cascade-item__badge">已禁用</span>}
      <span className="cascade-item__actions">
        <Tooltip title="编辑">
          <Button
            type="text"
            size="small"
            icon={<EditOutlined />}
            aria-label="编辑"
            onClick={(e) => { e.stopPropagation(); onEdit(); }}
          />
        </Tooltip>
        <Popconfirm title={deleteTitle} okText="确定" cancelText="取消" onConfirm={onDelete}>
          <Tooltip title="删除">
            <Button
              type="text"
              size="small"
              danger
              icon={<DeleteOutlined />}
              aria-label="删除"
              onClick={(e) => e.stopPropagation()}
            />
          </Tooltip>
        </Popconfirm>
      </span>
    </div>
    {meta && <div className="cascade-item__meta">{meta}</div>}
  </div>
);


const CampusManagement: React.FC = () => {
  const { message } = App.useApp();
  const [campuses, setCampuses] = useState<Campus[]>([]);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [floors, setFloors] = useState<Floor[]>([]);
  const [areas, setAreas] = useState<Area[]>([]);

  const [selectedCampus, setSelectedCampus] = useState<Campus | null>(null);
  const [selectedBuilding, setSelectedBuilding] = useState<Building | null>(null);
  const [selectedFloor, setSelectedFloor] = useState<Floor | null>(null);

  const [loadingCampus, setLoadingCampus] = useState(false);
  const [loadingBuilding, setLoadingBuilding] = useState(false);
  const [loadingFloor, setLoadingFloor] = useState(false);
  const [loadingArea, setLoadingArea] = useState(false);

  const [kwCampus, setKwCampus] = useState('');
  const [kwBuilding, setKwBuilding] = useState('');
  const [kwFloor, setKwFloor] = useState('');
  const [kwArea, setKwArea] = useState('');

  const [campusModalVisible, setCampusModalVisible] = useState(false);
  const [buildingModalVisible, setBuildingModalVisible] = useState(false);
  const [floorModalVisible, setFloorModalVisible] = useState(false);
  const [areaModalVisible, setAreaModalVisible] = useState(false);

  const [editingItem, setEditingItem] = useState<Campus | Building | Floor | Area | null>(null);
  const [campusForm] = Form.useForm();
  const [buildingForm] = Form.useForm();
  const [floorForm] = Form.useForm();
  const [areaForm] = Form.useForm();


  const loadCampuses = async () => {
    try {
      setLoadingCampus(true);
      const response = await campusApi.getCampuses(1, 100);
      setCampuses(response.items);
    } catch {
      message.error('加载院区列表失败');
    } finally {
      setLoadingCampus(false);
    }
  };

  const loadBuildings = async (campusId: number) => {
    try {
      setLoadingBuilding(true);
      const response = await campusApi.getBuildings(campusId, 1, 100);
      setBuildings(response.items);
    } catch {
      message.error('加载楼栋列表失败');
    } finally {
      setLoadingBuilding(false);
    }
  };

  const loadFloors = async (buildingId: number) => {
    try {
      setLoadingFloor(true);
      const response = await campusApi.getFloors(buildingId, 1, 200);
      setFloors(response.items);
    } catch {
      message.error('加载楼层列表失败');
    } finally {
      setLoadingFloor(false);
    }
  };

  const loadAreas = async (floorId: number) => {
    try {
      setLoadingArea(true);
      const response = await campusApi.getAreas(floorId, 1, 200);
      setAreas(response.items);
    } catch {
      message.error('加载区域列表失败');
    } finally {
      setLoadingArea(false);
    }
  };

  useEffect(() => {
    loadCampuses();
  }, []);

  useEffect(() => {
    if (selectedCampus) {
      loadBuildings(selectedCampus.id);
    } else {
      setBuildings([]);
      setFloors([]);
      setAreas([]);
    }
  }, [selectedCampus]);

  useEffect(() => {
    if (selectedBuilding) {
      loadFloors(selectedBuilding.id);
    } else {
      setFloors([]);
      setAreas([]);
    }
  }, [selectedBuilding]);

  useEffect(() => {
    if (selectedFloor) {
      loadAreas(selectedFloor.id);
    } else {
      setAreas([]);
    }
  }, [selectedFloor]);

  const handleRefreshAll = () => {
    loadCampuses();
    if (selectedCampus) loadBuildings(selectedCampus.id);
    if (selectedBuilding) loadFloors(selectedBuilding.id);
    if (selectedFloor) loadAreas(selectedFloor.id);
  };


  const filteredCampuses = useMemo(() => {
    const kw = kwCampus.trim().toLowerCase();
    if (!kw) return campuses;
    return campuses.filter(
      (c) => c.name.toLowerCase().includes(kw) || (c.code || '').toLowerCase().includes(kw),
    );
  }, [campuses, kwCampus]);

  const filteredBuildings = useMemo(() => {
    const kw = kwBuilding.trim().toLowerCase();
    if (!kw) return buildings;
    return buildings.filter(
      (b) => b.name.toLowerCase().includes(kw) || b.building_number.toLowerCase().includes(kw),
    );
  }, [buildings, kwBuilding]);

  const filteredFloors = useMemo(() => {
    const kw = kwFloor.trim().toLowerCase();
    if (!kw) return floors;
    return floors.filter(
      (f) =>
        (f.floor_name || '').toLowerCase().includes(kw) ||
        (f.floor_number || '').toLowerCase().includes(kw),
    );
  }, [floors, kwFloor]);

  const filteredAreas = useMemo(() => {
    const kw = kwArea.trim().toLowerCase();
    if (!kw) return areas;
    return areas.filter(
      (a) => a.name.toLowerCase().includes(kw) || (AREA_TYPE_TEXT[a.area_type] || '').includes(kw),
    );
  }, [areas, kwArea]);


  const handleSelectCampus = (record: Campus) => {
    setSelectedCampus(record);
    setSelectedBuilding(null);
    setSelectedFloor(null);
    setKwBuilding('');
    setKwFloor('');
    setKwArea('');
  };

  const handleSelectBuilding = (record: Building) => {
    setSelectedBuilding(record);
    setSelectedFloor(null);
    setKwFloor('');
    setKwArea('');
  };

  const handleSelectFloor = (record: Floor) => {
    setSelectedFloor(record);
    setKwArea('');
  };


  const handleCreateCampus = () => {
    setEditingItem(null);
    campusForm.resetFields();
    campusForm.setFieldsValue({ is_active: true });
    setCampusModalVisible(true);
  };

  const handleEditCampus = (record: Campus) => {
    setEditingItem(record);
    campusForm.setFieldsValue(record);
    setCampusModalVisible(true);
  };

  const handleDeleteCampus = async (id: number) => {
    try {
      await campusApi.deleteCampus(id);
      message.success('删除成功');
      if (selectedCampus?.id === id) {
        setSelectedCampus(null);
      }
      loadCampuses();
    } catch {
      message.error('删除失败');
    }
  };

  const handleCampusSubmit = async () => {
    try {
      const values = await campusForm.validateFields();
      if (editingItem) {
        await campusApi.updateCampus(editingItem.id, values);
        message.success('更新成功');
      } else {
        await campusApi.createCampus(values);
        message.success('创建成功');
      }
      setCampusModalVisible(false);
      loadCampuses();
    } catch {
      message.error('操作失败');
    }
  };


  const handleCreateBuilding = () => {
    setEditingItem(null);
    buildingForm.resetFields();
    buildingForm.setFieldsValue({ is_active: true });
    if (selectedCampus) {
      buildingForm.setFieldsValue({ campus_id: selectedCampus.id });
    }
    setBuildingModalVisible(true);
  };

  const handleEditBuilding = (record: Building) => {
    setEditingItem(record);
    buildingForm.setFieldsValue(record);
    setBuildingModalVisible(true);
  };

  const handleDeleteBuilding = async (id: number) => {
    try {
      await campusApi.deleteBuilding(id);
      message.success('删除成功');
      if (selectedBuilding?.id === id) {
        setSelectedBuilding(null);
      }
      if (selectedCampus) {
        loadBuildings(selectedCampus.id);
      }
    } catch {
      message.error('删除失败');
    }
  };

  const handleBuildingSubmit = async () => {
    try {
      const values = await buildingForm.validateFields();
      if (editingItem) {
        await campusApi.updateBuilding(editingItem.id, values);
        message.success('更新成功');
      } else {
        await campusApi.createBuilding(values);
        message.success('创建成功');
      }
      setBuildingModalVisible(false);
      if (selectedCampus) {
        loadBuildings(selectedCampus.id);
      }
    } catch {
      message.error('操作失败');
    }
  };


  const handleCreateFloor = () => {
    setEditingItem(null);
    floorForm.resetFields();
    floorForm.setFieldsValue({ is_active: true });
    if (selectedBuilding) {
      floorForm.setFieldsValue({ building_id: selectedBuilding.id });
    }
    setFloorModalVisible(true);
  };

  const handleEditFloor = (record: Floor) => {
    setEditingItem(record);
    floorForm.setFieldsValue(record);
    setFloorModalVisible(true);
  };

  const handleDeleteFloor = async (id: number) => {
    try {
      await campusApi.deleteFloor(id);
      message.success('删除成功');
      if (selectedFloor?.id === id) {
        setSelectedFloor(null);
      }
      if (selectedBuilding) {
        loadFloors(selectedBuilding.id);
      }
    } catch {
      message.error('删除失败');
    }
  };

  const handleFloorSubmit = async () => {
    try {
      const values = await floorForm.validateFields();
      if (values.floor_number) {
        const normalized = normalizeFloorNumber(values.floor_number);
        if (normalized) values.floor_number = normalized;
      }
      if (editingItem) {
        await campusApi.updateFloor(editingItem.id, values);
        message.success('更新成功');
      } else {
        await campusApi.createFloor(values);
        message.success('创建成功');
      }
      setFloorModalVisible(false);
      if (selectedBuilding) {
        loadFloors(selectedBuilding.id);
      }
    } catch {
      message.error('操作失败');
    }
  };


  const handleCreateArea = () => {
    setEditingItem(null);
    areaForm.resetFields();
    areaForm.setFieldsValue({ is_active: true });
    if (selectedFloor) {
      areaForm.setFieldsValue({ floor_id: selectedFloor.id });
    }
    setAreaModalVisible(true);
  };

  const handleEditArea = (record: Area) => {
    setEditingItem(record);
    areaForm.setFieldsValue(record);
    setAreaModalVisible(true);
  };

  const handleDeleteArea = async (id: number) => {
    try {
      await campusApi.deleteArea(id);
      message.success('删除成功');
      if (selectedFloor) {
        loadAreas(selectedFloor.id);
      }
    } catch {
      message.error('删除失败');
    }
  };

  const handleAreaSubmit = async () => {
    try {
      const values = await areaForm.validateFields();
      if (editingItem) {
        await campusApi.updateArea(editingItem.id, values);
        message.success('更新成功');
      } else {
        await campusApi.createArea(values);
        message.success('创建成功');
      }
      setAreaModalVisible(false);
      if (selectedFloor) {
        loadAreas(selectedFloor.id);
      }
    } catch {
      message.error('操作失败');
    }
  };


  return (
    <PageContainer>
      <PageHeader
        title="院区管理"
        extra={
          <Button icon={<ReloadOutlined />} onClick={handleRefreshAll} loading={loadingCampus}>
            刷新
          </Button>
        }
      />

      { }
      <Row gutter={[16, 16]} align="stretch">
        { }
        <Col xs={24} md={12} xl={6}>
          <CascadeColumn
            icon={<HomeOutlined />}
            title="院区"
            loading={loadingCampus}
            shown={filteredCampuses.length}
            total={campuses.length}
            parentHint="全部院区"
            addLabel="新增院区"
            onAdd={handleCreateCampus}
            keyword={kwCampus}
            onKeywordChange={setKwCampus}
            searchPlaceholder="搜索院区名称 / 代号"
            emptyWhenNoParent="暂无院区，点击右上角 + 新增"
            emptyWhenNoData="没有匹配的院区"
            hasItems={filteredCampuses.length > 0}
          >
            {filteredCampuses.map((c) => (
              <CascadeItem
                key={c.id}
                title={c.name}
                meta={c.code ? `代号 ${c.code}` : '未设置代号'}
                inactive={!c.is_active}
                selected={selectedCampus?.id === c.id}
                onSelect={() => handleSelectCampus(c)}
                onEdit={() => handleEditCampus(c)}
                onDelete={() => handleDeleteCampus(c.id)}
                deleteTitle="确定要删除此院区吗？"
              />
            ))}
          </CascadeColumn>
        </Col>

        { }
        <Col xs={24} md={12} xl={6}>
          <CascadeColumn
            icon={<ApartmentOutlined />}
            title="楼栋"
            loading={loadingBuilding}
            shown={filteredBuildings.length}
            total={buildings.length}
            parentName={selectedCampus?.name}
            parentHint="请先选择院区"
            addLabel="新增楼栋"
            onAdd={handleCreateBuilding}
            addDisabled={!selectedCampus}
            keyword={kwBuilding}
            onKeywordChange={setKwBuilding}
            searchPlaceholder="搜索楼栋名称 / 编号"
            emptyWhenNoParent="请先在上方选择一个院区"
            emptyWhenNoData="该院区暂无楼栋，点击右上角 + 新增"
            hasItems={filteredBuildings.length > 0}
          >
            {filteredBuildings.map((b) => (
              <CascadeItem
                key={b.id}
                title={b.name}
                meta={`编号 ${b.building_number} · ${b.floor_count} 个楼层`}
                inactive={!b.is_active}
                selected={selectedBuilding?.id === b.id}
                onSelect={() => handleSelectBuilding(b)}
                onEdit={() => handleEditBuilding(b)}
                onDelete={() => handleDeleteBuilding(b.id)}
                deleteTitle="确定要删除此楼栋吗？"
              />
            ))}
          </CascadeColumn>
        </Col>

        { }
        <Col xs={24} md={12} xl={6}>
          <CascadeColumn
            icon={<AppstoreOutlined />}
            title="楼层"
            loading={loadingFloor}
            shown={filteredFloors.length}
            total={floors.length}
            parentName={selectedBuilding?.name}
            parentHint="请先选择楼栋"
            addLabel="新增楼层"
            onAdd={handleCreateFloor}
            addDisabled={!selectedBuilding}
            keyword={kwFloor}
            onKeywordChange={setKwFloor}
            searchPlaceholder="搜索楼层号 / 名称"
            emptyWhenNoParent="请先在上方选择一个楼栋"
            emptyWhenNoData="该楼栋暂无楼层，点击右上角 + 新增"
            hasItems={filteredFloors.length > 0}
          >
            {filteredFloors.map((f) => (
              <CascadeItem
                key={f.id}
                title={f.floor_name || f.floor_number}
                meta={f.floor_name
                  ? `${f.floor_number} · ${f.area_count} 个区域`
                  : `${f.area_count} 个区域`}
                inactive={!f.is_active}
                selected={selectedFloor?.id === f.id}
                onSelect={() => handleSelectFloor(f)}
                onEdit={() => handleEditFloor(f)}
                onDelete={() => handleDeleteFloor(f.id)}
                deleteTitle="确定要删除此楼层吗？"
              />
            ))}
          </CascadeColumn>
        </Col>

        { }
        <Col xs={24} md={12} xl={6}>
          <CascadeColumn
            icon={<BorderOutlined />}
            title="区域"
            loading={loadingArea}
            shown={filteredAreas.length}
            total={areas.length}
            parentName={selectedFloor ? floorLabel(selectedFloor) : undefined}
            parentHint="请先选择楼层"
            addLabel="新增区域"
            onAdd={handleCreateArea}
            addDisabled={!selectedFloor}
            keyword={kwArea}
            onKeywordChange={setKwArea}
            searchPlaceholder="搜索区域名称 / 类型"
            emptyWhenNoParent="请先在上方选择一个楼层"
            emptyWhenNoData="该楼层暂无区域，点击右上角 + 新增"
            hasItems={filteredAreas.length > 0}
          >
            {filteredAreas.map((a) => (
              <CascadeItem
                key={a.id}
                title={a.name}
                meta={AREA_TYPE_TEXT[a.area_type] || a.area_type}
                inactive={!a.is_active}
                onSelect={() => {}}
                onEdit={() => handleEditArea(a)}
                onDelete={() => handleDeleteArea(a.id)}
                deleteTitle="确定要删除此区域吗？"
              />
            ))}
          </CascadeColumn>
        </Col>
      </Row>

      { }
      <Modal
        title={editingItem ? '编辑院区' : '新增院区'}
        open={campusModalVisible}
        onOk={handleCampusSubmit}
        onCancel={() => setCampusModalVisible(false)}
        width={600}
      >
        <Form form={campusForm} layout="vertical">
          <Form.Item
            name="name"
            label="院区名称"
            rules={[{ required: true, message: '请输入院区名称' }]}
          >
            <Input placeholder="请输入院区名称" />
          </Form.Item>
          <Form.Item name="code" label="院区代号">
            <Input placeholder="请输入院区代号（选填，如 HQ / EAST）" maxLength={50} />
          </Form.Item>
          <Form.Item name="address" label="地址">
            <Input placeholder="请输入地址" />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={3} placeholder="请输入描述" />
          </Form.Item>
          <Form.Item name="is_active" label="状态" valuePropName="checked">
            <Switch checkedChildren="启用" unCheckedChildren="禁用" />
          </Form.Item>
        </Form>
      </Modal>

      { }
      <Modal
        title={editingItem ? '编辑楼栋' : '新增楼栋'}
        open={buildingModalVisible}
        onOk={handleBuildingSubmit}
        onCancel={() => setBuildingModalVisible(false)}
        width={600}
      >
        <Form form={buildingForm} layout="vertical">
          <Form.Item name="campus_id" hidden>
            <Input />
          </Form.Item>
          <Form.Item
            name="building_number"
            label="楼栋编号"
            rules={[{ required: true, message: '请输入楼栋编号' }]}
          >
            <Input placeholder="请输入楼栋编号" />
          </Form.Item>
          <Form.Item
            name="name"
            label="楼栋名称"
            rules={[{ required: true, message: '请输入楼栋名称' }]}
          >
            <Input placeholder="请输入楼栋名称" />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={3} placeholder="请输入描述" />
          </Form.Item>
          <Form.Item name="is_active" label="状态" valuePropName="checked">
            <Switch checkedChildren="启用" unCheckedChildren="禁用" />
          </Form.Item>
        </Form>
      </Modal>

      { }
      <Modal
        title={editingItem ? '编辑楼层' : '新增楼层'}
        open={floorModalVisible}
        onOk={handleFloorSubmit}
        onCancel={() => setFloorModalVisible(false)}
        width={600}
      >
        <Form form={floorForm} layout="vertical">
          <Form.Item name="building_id" hidden>
            <Input />
          </Form.Item>
          <Form.Item
            name="floor_number"
            label="楼层号"
            rules={[
              { required: true, message: '请输入楼层号' },
              {
                validator: (_, value) => {
                  if (!value) return Promise.resolve(); 
                  return normalizeFloorNumber(value)
                    ? Promise.resolve()
                    : Promise.reject(new Error(FLOOR_NUMBER_HINT));
                },
              },
            ]}
            extra={FLOOR_NUMBER_HINT}
          >
            <Input
              placeholder="如 F3（三层）、B1（地下一层）"
              maxLength={5}
              allowClear
              onBlur={(e) => {
                const normalized = normalizeFloorNumber(e.target.value);
                if (normalized) floorForm.setFieldsValue({ floor_number: normalized });
              }}
            />
          </Form.Item>
          <Form.Item name="floor_name" label="楼层名称">
            <Input placeholder="请输入楼层名称" />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={3} placeholder="请输入描述" />
          </Form.Item>
          <Form.Item name="is_active" label="状态" valuePropName="checked">
            <Switch checkedChildren="启用" unCheckedChildren="禁用" />
          </Form.Item>
        </Form>
      </Modal>

      { }
      <Modal
        title={editingItem ? '编辑区域' : '新增区域'}
        open={areaModalVisible}
        onOk={handleAreaSubmit}
        onCancel={() => setAreaModalVisible(false)}
        width={600}
      >
        <Form form={areaForm} layout="vertical">
          <Form.Item name="floor_id" hidden>
            <Input />
          </Form.Item>
          <Form.Item
            name="name"
            label="区域名称"
            rules={[{ required: true, message: '请输入区域名称' }]}
          >
            <Input placeholder="请输入区域名称" />
          </Form.Item>
          <Form.Item
            name="area_type"
            label="区域类型"
            rules={[{ required: true, message: '请选择区域类型' }]}
          >
            <Select placeholder="请选择区域类型">
              <Option value="east">东区</Option>
              <Option value="west">西区</Option>
              <Option value="merged">合并区域</Option>
            </Select>
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea rows={3} placeholder="请输入描述" />
          </Form.Item>
          <Form.Item name="is_active" label="状态" valuePropName="checked">
            <Switch checkedChildren="启用" unCheckedChildren="禁用" />
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
};

export default CampusManagement;
