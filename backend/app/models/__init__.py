from app.database import Base
from app.models.user import User
from app.models.staff import Staff
from app.models.department import Department, DepartmentSpecialty, SpecialtyImage, DepartmentEquipment, EquipmentImage
from app.models.audit_log import ModificationHistory
# [调整 2026-10-17] 新增 user_roles（多角色关联表），需在此导出才能注册进 Base.metadata
from app.models.role import Role, Permission, role_permissions, user_roles
from app.models.staff_card import StaffCard
from app.models.notification import Notification
# [新增 2026-09-11] 站内信（统一消息中心：系统通知 + 人工群发/私发）
from app.models.message import Message, MessageRecipient, MessageTag
from app.models.upload_session import UploadSession
from app.models.export_package import ExportPackage
from app.models.regulation import Regulation, RegulationCategory, RegulationHistory
from app.models.token_blacklist import TokenBlacklist
# [修复/问题14] 登录/刷新限流计数持久化模型（替代进程内存字典）
from app.models.rate_limit import RateLimitRecord
from app.models.system_config import SystemConfig
# [新增 2026-09-10] 注册申请（登录页自助注册 → 科室管理员审核）
from app.models.registration_request import RegistrationRequest
# [新增 2026-09-11] 人员信息变更审核（立即生效 + 追认/回滚）
from app.models.staff_change import StaffChangeRequest
from app.models.user_department_scope import UserDepartmentScope
# [修复 2026-09-01] 新增 SystemLog 模型导入，支持系统日志查询/导出功能
from app.models.system_log import SystemLog
# [新增 2026-09-03] 标识管理模型导入
from app.models.signage import Signage, FloorPlan, SignagePoint, SignagePhoto, SignageHistory, SignageInspection
# [修复 2026-09-03] 院区-楼栋-楼层-区域模型导入
from app.models.campus import Campus, Building, Floor, Area
# [修复 2026-09-04] 标识分类和供应商模型导入
from app.models.signage_settings import SignageCategory, Supplier
# [新增 2026-09-15] 通知规则模型导入（可配置通知中心：事件级开关 / 文案模板 / 收件人规则）
from app.models.notification_rule import NotificationRule
# [新增 2026-09-15] 批量重置密码任务（后台执行 + 前端进度条）
from app.models.password_reset_task import PasswordResetTask
# [新增 2026-09-17] 文件库模型（设计文件集中管理：标签 / 文件 / 版本）
# [调整 2026-09-17] FileCategory 已移除：文件分类统一沿用标识分类（signage_categories）
from app.models.design_file import (
    FileTag, DesignFile, DesignFileTag, DesignFileVersion,
)
# [新增 2026-09-30] 协作需求排期（需求 + 关联人 + 采购/安装明细 + 附件 + 流转轨迹）
from app.models.task import (
    DesignTask, DesignTaskMember, DesignTaskPurchaseItem, DesignTaskInstallItem,
    DesignTaskAttachment, DesignTaskTimeline, DesignTaskFileRef,
)
# [新增 2026-10-20] 排队号月度计数器（YYMM + 三位序号，落库保证号码永久稳定）
from app.models.queue_counter import QueueNoCounter
# [新增 2026-10-16] 自动运维（孤儿图片安全清理批次/明细/忽略清单 + 运维台账）
from app.models.ops import (
    OpsHistory, OrphanCleanupBatch, OrphanCleanupItem, OrphanIgnorePath,
)
# [新增 2026-10-20] 系统公告（登录弹窗 + 历史查阅 + 阅读/不再显示记录）
from app.models.announcement import Announcement, AnnouncementRead
# [新增 2026-10-21] 宣传物料（品牌协作 → 宣传物料：视频/折页/手册/Logo/PPT/照片）
from app.models.promo_material import PromoMaterial
# [新增 2026-10-23] 标识采集包导入批次（外网 H5 采集 → 摆渡 → 内网批量导入）
from app.models.signage_import import SignageImportBatch
# [新增 2026-10-30] 外网协作站：基线 / 回传批次 / 账号映射 / 异常待确认
from app.models.portal_sync import (
    PortalBaseline, PortalBaselineSeq, PortalExternalUser, PortalImportBatch,
    PortalImportItem, PortalInspectionReview,
)

__all__ = ["Base", "User", "Staff", "Department", "DepartmentSpecialty", "SpecialtyImage", "DepartmentEquipment", "EquipmentImage", "ModificationHistory", "Role", "Permission", "StaffCard", "Notification", "UploadSession", "ExportPackage", "Regulation", "RegulationCategory", "RegulationHistory", "TokenBlacklist", "SystemConfig", "UserDepartmentScope", "SystemLog", "Signage", "FloorPlan", "SignagePoint", "SignagePhoto", "SignageHistory", "SignageInspection", "Campus", "Building", "Floor", "Area", "SignageCategory", "Supplier", "SignageImportBatch", "RateLimitRecord", "RegistrationRequest", "Message", "MessageRecipient", "MessageTag", "StaffChangeRequest", "PasswordResetTask", "NotificationRule", "FileTag", "DesignFile", "DesignFileTag", "DesignFileVersion", "Announcement", "AnnouncementRead", "PromoMaterial", "PortalBaseline", "PortalBaselineSeq", "PortalImportBatch", "PortalImportItem", "PortalExternalUser", "PortalInspectionReview"]
