# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String, Table, Text
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from app.database import Base

# 角色-权限关联表
role_permissions = Table(
    "role_permissions",
    Base.metadata,
    Column("role_id", Integer, ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True),
    Column("permission_id", Integer, ForeignKey("permissions.id", ondelete="CASCADE"), primary_key=True),
)

# [新增 2026-10-17] 用户-角色关联表：支持「一个账号拥有多个角色」。
#
# 设计说明（与旧结构的共存关系）：
#   - users.role / users.role_id 保留为「主角色」镜像列：历史查询、审计、通知收件人
#     等 20+ 处仍按单角色筛选，删除会连锁破坏；新增/编辑时把第一个角色写进去即可。
#   - 真正的权限判定改为 user_roles 的并集（见 dependencies.has_permission），
#     因此「采购职能 + 普通员工」这类组合无需再复制一份角色。
#   - 联合主键天然去重；删除账号/角色时级联清理，不留悬空记录。
user_roles = Table(
    "user_roles",
    Base.metadata,
    Column(
        "employee_id", String(20),
        ForeignKey("users.employee_id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "role_id", Integer,
        ForeignKey("roles.id", ondelete="CASCADE"),
        primary_key=True,
    ),
)


class Role(Base):
    """角色表"""
    __tablename__ = "roles"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(50), nullable=False, unique=True, comment="角色标识: admin/department_head/employee")
    display_name = Column(String(50), nullable=False, comment="角色显示名称")
    description = Column(Text, nullable=True, comment="角色描述")
    is_system = Column(Boolean, default=False, comment="是否系统预设角色（不可删除）")
    # 数据范围控制
    department_scope = Column(String(20), nullable=False, default="own", comment="科室数据范围: own-仅本科室, managed-管辖科室, all-所有科室")
    work_type_scope = Column(String(200), nullable=False, default="all", comment="工种数据范围: all 或逗号分隔的工种列表如 doctor,nurse")
    # [新增 2026-11-03] 上次与默认口径对齐后的权限集合快照（JSON）。
    # 用途：精确区分「默认口径变更」与「管理员手工增删」——
    # 快照存在且与当前集合一致 → 说明管理员没动过，可安全对齐新口径；
    # 不一致 → 管理员动过，保持现场配置不动。
    perm_snapshot = Column(Text, nullable=True, comment="默认口径对齐后的权限集合快照(JSON)")
    created_at = Column(DateTime, server_default=func.now(), comment="创建时间")
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now(), comment="更新时间")

    # 关联权限
    permissions = relationship(
        "Permission",
        secondary=role_permissions,
        back_populates="roles",
        lazy="joined",
    )


class Permission(Base):
    """权限表"""
    __tablename__ = "permissions"

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(100), nullable=False, unique=True, comment="权限标识: staff.view, department.view等")
    display_name = Column(String(100), nullable=False, comment="权限显示名称")
    category = Column(String(50), nullable=False, comment="权限分类: staff/department/regulation/user/role/data/system/card/staff_rest_area")
    description = Column(Text, nullable=True, comment="权限描述")

    # 关联角色
    roles = relationship(
        "Role",
        secondary=role_permissions,
        back_populates="permissions",
    )
