# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""角色初始化和数据库升级兼容代码（与 CRUD 分离）"""

import json
import logging
import os

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.models.role import Role, Permission

logger = logging.getLogger("role_initializer")

# [新增 2026-11-05] 预设角色默认口径的「存量对齐」开关（**默认关闭**）。
#
# 背景：线上角色权限以「角色管理」里的现场配置为准。此前的 1.12 / 2.6 段会在
# 每次启动时把「未被人工改动过」的预设角色对齐到代码里的最新默认口径 ——
# 一旦某次更新调整了默认权限清单，线上角色就会在重启后悄悄变化。
#
# 现在的规则：
#   - 新建角色 → 按默认口径授予一次（照旧）；
#   - 新增权限点 → 仅在该权限点**首次创建**时按历史口径补授（属"更新需要"，照旧）；
#   - 已有角色的权限集合 → **重启不再改动**。
#
# 确需随某次更新同步默认口径时，显式设置环境变量 MEDPAL_SYNC_ROLE_DEFAULTS=1
# 启动一次，完成对齐后移除该变量（对齐结果会写 perm_snapshot，重复执行无副作用）。
SYNC_ROLE_DEFAULTS = os.environ.get(
    "MEDPAL_SYNC_ROLE_DEFAULTS", "",
).strip().lower() in ("1", "true", "yes", "on")


def _ensure_role_snapshot_column(db: Session) -> None:
    """轻量迁移：为 roles 表补 perm_snapshot 列（CREATE TABLE 不会给存量表补列）。"""
    columns = {
        row[1] for row in db.execute(text("PRAGMA table_info(roles)")).fetchall()
    }
    if "perm_snapshot" not in columns:
        db.execute(text("ALTER TABLE roles ADD COLUMN perm_snapshot TEXT"))
        logger.info("[角色] 已补充列 roles.perm_snapshot")


def _grant_perm_to_role(db: Session, role: Role, perm: Permission) -> bool:
    """给角色授予权限（幂等：已存在则跳过）。

    [新增 2026-11-02] 原逻辑用 `perm not in role.permissions` 判断，
    在同一会话中集合状态过期时会重复 INSERT，触发 role_permissions 唯一约束冲突
    （role_id, permission_id 重复）。改为「内存集合 + 关联表」双重判断，
    并在授予后立即 flush，保证同一事务内后续判断可见。
    返回是否发生了新增。
    """
    if perm in role.permissions:
        return False
    exists = db.execute(
        text(
            "SELECT 1 FROM role_permissions WHERE role_id=:r AND permission_id=:p LIMIT 1"
        ),
        {"r": role.id, "p": perm.id},
    ).first()
    if exists:
        return False
    role.permissions.append(perm)
    db.flush()
    return True

# [新增 2026-10-05 / 调整 2026-10-05] 「品牌部员工」预设角色的默认权限点。
#
# 默认口径（按需求逐条落地，共 42 项）：
#   人员管理  —— 除「删除人员」外全部
#   科室管理  —— 除「删除科室」外全部
#   制度管理  —— 仅查看
#   标识平面  —— 全部（不含「标识设置」那四项：平面设置 / 院区管理 / 标识分类 / 供应商设置）
#   用户管理  —— 除「删除用户」外全部
#   站内信    —— 全部
#   文件库    —— 全部
#   协作需求  —— 除「删除任务」外全部
# 刻意**不授予**：删除类（staff.delete / department.delete / user.delete / task.delete）、
#   标识设置四项、角色管理、数据导入导出、系统管理（配置/备份/审计）、
#   功能开关与通知设置 —— 这些要么不可逆，要么属于医院管理层职责。
#
# 授予策略：仅在角色**首次创建时**授予一次，之后管理员在「角色管理」中的调整不被重启覆盖
# （与 dept_manager / employee 的 role_default_perms 无条件补齐策略刻意不同 ——
#  品牌部可能需要按人细分金额查看权，不能被重启悄悄改回去）。
_BRAND_STAFF_PERMS = (
    # [调整 2026-11-02] 人员与科室：只保留查看与对外输出（复制详情），
    # 维护权（新增/编辑/状态/审核/照片/历史）归科室管理员与超管，避免与科室管理员职责重叠
    "staff.view", "staff.copy_detail",
    "department.view", "department.copy_detail",
    # 制度管理：仅查看
    "regulation.view",
    # 标识平面：全部
    "signage.view", "signage.overview", "signage.create", "signage.edit", "signage.delete",
    "signage.export", "signage.marker", "signage.alert", "signage.inspection", "signage.repair",
    # 用户管理：仅查看（账号开通与密码重置归超管）
    "user.view",
    # 站内信：全部
    "message.view", "message.send", "message.broadcast",
    # 文件库：全部
    # [新增 2026-11-04] file.view_all：品牌部需要查阅全部设计文件（未授予者只能看本人上传的
    # 与被制度/宣传物料引用的文件）
    "file.view", "file.view_all", "file.upload", "file.edit", "file.delete",
    # 协作需求：需求推进（录入/编辑/状态/金额）；采购与安装单据填写归「采购职能」，
    # [调整 2026-11-02] 移出 task.purchase / task.install，避免品牌部与采购职能互相包含
    "task.view", "task.create", "task.edit", "task.status",
    # [新增 2026-11-05] 品牌部默认可见全部协作需求（「查看全部任务」权限点）
    "task.view_all",
    "task.view_amount",
    # [新增 2026-10-21] 宣传物料：品牌部既是主要维护方，也需下载过期物料原图
    "promo.view", "promo.manage",
)

# 历史版本（2026-10-05 首次实现时）的默认集合：仅任务 + 文件库查看 + 站内信查看。
# 用于判断角色是否被人工调整过 —— 见 _refresh_brand_staff_perms 的说明。
_BRAND_STAFF_PERMS_V1 = (
    "task.view", "task.create", "task.edit", "task.status",
    "task.purchase", "task.install", "task.view_amount",
    "file.view", "message.view",
)

# [新增 2026-11-02] 品牌部员工的旧默认集合（46 项，含人员/科室/账号的维护权）。
# 保留用于判定「该角色是否被人工调整过」，人工调整过的角色不会被自动刷新。
_BRAND_STAFF_PERMS_LEGACY = (
    "staff.view", "staff.create", "staff.edit", "staff.status", "staff.approve",
    "staff.photo_upload", "staff.view_resigned", "staff.view_history", "staff.copy_detail",
    "department.view", "department.create", "department.edit", "department.view_history",
    "department.copy_detail",
    "regulation.view",
    "signage.view", "signage.overview", "signage.create", "signage.edit", "signage.delete",
    "signage.export", "signage.marker", "signage.alert", "signage.inspection", "signage.repair",
    "user.view", "user.create", "user.edit", "user.reset_password", "user.approve",
    "message.view", "message.send", "message.broadcast",
    "file.view", "file.upload", "file.edit", "file.delete",
    "task.view", "task.create", "task.edit", "task.status",
    "task.purchase", "task.install", "task.view_amount",
    "promo.view", "promo.manage",
    # [新增 2026-11-03] 历史自动推导授予项（存量库已有，属旧口径的一部分）
    "signage.category", "signage.supplier",
)

# [新增 2026-11-02] 预设角色默认权限口径 V2：互补化，消除「角色包含链」与「菜单空洞」。
#
# 调整要点：
#   1. 品牌部员工收窄为「协作需求执行 + 资料输出」，不再兼管人员/科室/账号维护
#      （这些职责归科室管理员与超管），与 dept_manager 形成互补而非包含关系；
#   2. 科室管理员补 file.view、task.create：此前「文件库」菜单不可见、
#      且无法录入协作需求（科室管理员默认却管理着需求的下游环节）；
#   3. 职员补 file.view：消除「文件库」菜单不可见的空洞；
#   4. 采购职能补 promo.view / message.view / staff.view / department.view：
#      此前虽有「所有科室」的数据范围却几乎无查看类权限，菜单大面积不可见。
_DEPT_MANAGER_PERMS_V2 = (
    "staff.view", "staff.create", "staff.edit", "staff.approve",
    "department.view", "department.edit",
    "regulation.view",
    # [调整 2026-11-05] 标识总览仅品牌部员工与超级管理员可见，科室管理员不再默认拥有
    "signage.view", "signage.inspection",
    "user.approve",
    "message.view",
    "task.view", "task.create",
    "promo.view",
    "file.view",
)

_EMPLOYEE_PERMS_V2 = (
    "staff.view",
    "department.view",
    "regulation.view",
    "signage.view",
    "signage.inspection",
    "message.view",
    "task.view",
    "promo.view",
    "file.view",
)

_PURCHASER_PERMS_V2 = (
    "task.view",
    "task.purchase",
    "task.install",
    "file.view",
    "regulation.view",
    "promo.view",
    "message.view",
    "staff.view",
    "department.view",
)

# [新增 2026-11-02] 科室管理员与职员的旧默认集合：用于判断角色是否被人工调整过
_DEPT_MANAGER_PERMS_V1 = (
    "staff.view", "staff.create", "staff.edit", "staff.approve",
    "department.view", "department.edit",
    "regulation.view",
    "signage.view", "signage.inspection", "signage.overview",
    "user.approve",
    "message.view",
    "task.view",
    "promo.view",
)

_EMPLOYEE_PERMS_V1 = (
    "staff.view",
    "department.view",
    "regulation.view",
    "signage.view",
    "signage.inspection",
    "message.view",
    "task.view",
    "promo.view",
)

# 角色描述（首次创建与存量库补建共用，避免两处文案不一致）
_BRAND_STAFF_DESC = (
    "品牌部（协作需求执行方）：人员/科室/标识/用户/站内信/文件库的日常维护与协作需求全流程推进"
)

# [新增 2026-10-17] 采购职能角色：只负责需求进入采购/验收后的单据填写。
# 权限刻意收窄 —— 不改任务状态、不录入需求、不查看金额，避免与品牌部职责混淆。
PURCHASER_ROLE_NAME = "purchaser"
_PURCHASER_PERMS = (
    "task.view",        # 查看任务（默认全员已有，显式列出保证新建库一致）
    "task.purchase",    # 填写采购信息（采购单号 / 负责人 / 采购明细）
    "task.install",     # 填写安装结算明细（验收）
    "file.view",        # 查看文件库（下载设计文件核对规格）
    "regulation.view",  # 查看制度
)
# [新增 2026-11-03] 采购职能的旧默认口径：旧 5 项 + 全员补授的 promo.view
_PURCHASER_PERMS_V1 = _PURCHASER_PERMS + ("promo.view",)

_PURCHASER_DESC = (
    "采购职能：接收需求后填写采购单与验收结算明细（采购 / 安装），只读任务与文件库，不改任务状态"
)

# [新增 2026-11-02] 预设角色清单：这些角色的权限一律按 V2 默认口径管理，
# 不参与「细粒度权限自动推导」，避免口径再次漂移。
_PRESET_ROLE_NAMES = frozenset({
    "admin_manager", "dept_manager", "employee", "brand_staff", PURCHASER_ROLE_NAME,
})


def _grant_brand_staff_perms(db: Session, role: Role) -> int:
    """把当前默认权限口径授予角色（只补缺失的，不动已有的）"""
    granted = 0
    for perm_name in _BRAND_STAFF_PERMS:
        perm = db.query(Permission).filter(Permission.name == perm_name).first()
        if perm is not None and _grant_perm_to_role(db, role, perm):
            granted += 1
    return granted


def _is_pristine_perms(db: Session, current: set, defaults) -> bool:
    """判断角色的权限集合是否**恰好等于**某版默认口径（说明未被人工增删）。

    [新增 2026-11-02] 原判定用「子集」：管理员回收掉一项后仍算子集，
    会导致默认口径对齐把管理员的回收结果悄悄补回。改为集合相等才允许对齐。
    库中不存在的权限点（该版本默认口径里有、但权限点已被删除）不参与比较。
    """
    valid = {
        row[0]
        for row in db.query(Permission.name).filter(Permission.name.in_(list(defaults))).all()
    }
    return current == valid


def _refresh_brand_staff_perms(db: Session, role: Role) -> bool:
    """默认口径变更后，刷新**未被人工调整过**的品牌部员工权限集合。

    背景：默认权限是「创建时授予一次」的（尊重管理员后续调整）。但如果默认口径本身
    变了（先从"仅任务相关 9 项"扩到"多模块 46 项"，[调整 2026-11-02] 又收窄为
    30 项的互补口径），已经按旧口径建好的库需要被纠正，否则品牌部员工会一直
    带着与科室管理员重叠的维护权，或永远缺权限。

    判定：当前权限集合**恰好等于**旧默认集合（46 项）→ 说明没人动过 → 可安全覆盖；
    只要人工增删过，一律保持原样。
    返回是否发生了变更。
    """
    # [新增 2026-11-03] 与其他预设角色统一使用快照语义
    return _refresh_preset_role_perms(db, role, _BRAND_STAFF_PERMS_LEGACY, _BRAND_STAFF_PERMS)


def _replace_brand_staff_perms(db: Session, role: Role) -> bool:
    """把品牌部员工角色的权限整体替换为当前默认口径。

    [新增 2026-11-02] 收窄默认口径时需要「移除」权限，只补不删的
    _grant_brand_staff_perms 不适用，故单独提供整体替换版本。
    """
    perms = []
    for perm_name in _BRAND_STAFF_PERMS:
        perm = db.query(Permission).filter(Permission.name == perm_name).first()
        if perm is not None:
            perms.append(perm)
    before = {p.name for p in role.permissions}
    after = {p.name for p in perms}
    if before == after:
        return False
    role.permissions = perms
    return True


def _refresh_preset_role_perms(db: Session, role: Role, old_defaults, new_defaults) -> bool:
    """预设角色默认口径变更后的受控对齐（未被人工调整过才覆盖）。

    [新增 2026-11-02] 角色权限默认策略统一为「仅首次创建时授予」，
    默认口径变更时靠本函数做一次性对齐。

    [新增 2026-11-03] 判定改为「快照」语义，精确区分两种情形：
      - 首次对齐（无快照）：当前权限集合必须落在**历史口径**范围内
        （历史自动推导、全员补授予的权限点也算历史口径），才视为未被人工调整；
      - 已对齐过（有快照）：当前集合必须与快照**完全一致**，
        说明管理员没动过；不一致则保留现场配置不动。
    对齐成功后写入新快照，后续管理员的增删不会被启动流程改回。

    返回是否发生了变更。
    """
    if role is None:
        return False
    current = {p.name for p in role.permissions}
    snapshot_raw = (role.perm_snapshot or "").strip()
    if snapshot_raw:
        try:
            snapshot = set(json.loads(snapshot_raw))
        except (json.JSONDecodeError, TypeError):
            snapshot = None
        if snapshot is None or current != snapshot:
            # 管理员动过：保留现场配置
            return False
    else:
        # 首次对齐：当前集合必须落在「历史口径 ∪ 新口径」内
        if not current.issubset(set(old_defaults) | set(new_defaults)):
            return False
    perms = []
    for perm_name in new_defaults:
        perm = db.query(Permission).filter(Permission.name == perm_name).first()
        if perm is not None:
            perms.append(perm)
    after = {p.name for p in perms}
    if current == after:
        role.perm_snapshot = json.dumps(sorted(after), ensure_ascii=False)
        return False
    role.permissions = perms
    role.perm_snapshot = json.dumps(sorted(after), ensure_ascii=False)
    return True


def _backfill_user_role_ids(db: Session) -> int:
    """回填 users.role_id：把「role 字符串有效、但 role_id 为空」的账号关联到角色。

    [新增 2026-09-22] 补齐一处逻辑缺口。

    背景：用户表早期只存 `role` 字符串（如 'employee'），后来引入 `role_id`
    外键。`_validate_all_user_roles` 会在**角色名需要修正时**顺带写入 role_id：

        u.role = corrected
        if correct_role:
            u.role_id = correct_role.id      # ← 仅此一处

    但**角色名本身有效、只是 role_id 为空**的情况不在它的覆盖范围内 —— 于是这些
    账号查不到任何角色，权限判定返回空集，表现为「登录后到处提示缺少权限」。

    该情况在**恢复旧版本备份**后必然出现（旧库天然没有 role_id），且症状
    （"缺少权限"）与原因（"外键为空"）之间没有提示关系，排查成本很高。

    本函数补上这半边：以 role 字符串为准回填 role_id。幂等，可重复执行。

    返回：回填的账号数。
    """
    from app.models.user import User

    role_id_by_name = {r.name: r.id for r in db.query(Role).all()}
    if not role_id_by_name:
        return 0

    pending = (
        db.query(User)
        .filter(User.role_id.is_(None), User.role.isnot(None))
        .all()
    )
    filled = 0
    for user in pending:
        role_id = role_id_by_name.get(user.role)
        if role_id is not None:
            user.role_id = role_id
            filled += 1

    if filled:
        db.flush()
        # 与「发现孤立角色名」同级：均属启动时发现的脏数据自愈，值得留痕但不构成故障
        logger.warning(
            "已回填 %d 个账号的角色关联（role_id 为空，按 role 字符串匹配）",
            filled,
        )
    return filled


def backfill_user_roles(db: Session) -> int:
    """把历史单角色回填到多角色关联表 user_roles。

    [新增 2026-10-17] 多角色改造的兼容步骤，与 _backfill_user_role_ids 的区别：
      - _backfill_user_role_ids 补的是 users.role_id（主角色外键镜像）；
      - 本函数补的是 user_roles（真正的多角色关联），二者互不替代。

    幂等：已有关联记录的账号直接跳过；role 字符串已失效的账号打 WARN 后跳过，
    避免因为一条脏数据让整个启动流程失败。
    """
    from app.models.role import user_roles
    from app.models.user import User

    role_id_by_name = {r.name: r.id for r in db.query(Role).all()}
    if not role_id_by_name:
        return 0

    existing = {row[0] for row in db.query(user_roles.c.employee_id).all()}
    filled = 0
    for user in db.query(User).all():
        if user.employee_id in existing:
            continue
        role_id = role_id_by_name.get(user.role) or user.role_id
        if role_id is None:
            logger.warning(
                "账号 %s 的主角色 '%s' 在角色表中不存在，跳过角色回填",
                user.employee_id, user.role,
            )
            continue
        db.execute(
            user_roles.insert().values(employee_id=user.employee_id, role_id=role_id)
        )
        filled += 1

    if filled:
        db.flush()
        logger.info("多角色回填完成：为 %d 个历史账号补齐角色关联", filled)
    return filled


def init_default_roles(db: Session):
    """初始化默认角色和权限
    
    [改进] 每次启动都执行以下安全检查：
    1. 补充新增权限
    2. 验证所有用户的角色名有效性并自动修正
    3. 同步有效角色名到 User 模型的 ORM 校验器
    """
    if db.query(Role).count() > 0:
        # 已有数据时，更新新增的权限和字段（兼容已有数据库升级）
        _add_new_permissions(db)
        # [改进] 每次启动都校验用户角色完整性
        _validate_all_user_roles(db)
        # [新增 2026-09-22] 回填 role_id 为空但 role 字符串有效的账号
        _backfill_user_role_ids(db)
        # [改进] 同步有效角色名到 ORM 层校验器
        sync_valid_role_names(db)
        return

    # ==================== 权限定义 ====================
    permissions_data = [
        # 人员管理（实际可见范围受科室范围和工种范围双重限制）
        ("staff.view", "查看人员信息", "staff", "查看人员列表和详情（实际范围受科室/工种限制）"),
        ("staff.create", "新增人员", "staff", "新增人员信息（仅限管辖科室）"),
        ("staff.edit", "修改人员信息", "staff", "修改人员信息（仅限管辖科室内人员）"),
        ("staff.delete", "删除人员", "staff", "删除人员信息"),
        ("staff.status", "修改人员状态", "staff", "修改人员在职/离职状态（仅限管辖科室）"),
        # [新增 2026-09-11] 人员信息变更审核（立即生效 + 追认/回滚）
        ("staff.approve", "审核人员信息变更", "staff",
         "审核人员信息修改（科室管理员仅限管辖科室的科室级变更；超管审全部）"),
        # [新增 2026-09-15] 照片上传：控制能否上传人员形象照（正面/侧面）
        # 本人上传自己的照片始终允许（上传接口单独放行，无需本权限）；为他人上传需本权限 + 科室/工种数据范围
        ("staff.photo_upload", "照片上传", "staff",
         "上传人员照片（正面/侧面形象照）。本人可上传自己的照片；为他人上传受科室/工种数据范围限制；科室管理员默认拥有"),
        # [新增 2026-09-15] 修改历史（人员）：人员详情页「修改历史」入口与 /api/audit/history 接口访问；
        # 默认仅超级管理员拥有（不列入下方 role_default_perms 无条件补齐表，可自由授予/回收）
        ("staff.view_history", "修改历史", "staff", "查看人员详情页的最近三次修改记录（字段级修改前后对比）"),
        # [新增 2026-10-20] 一键复制员工详情：人员详情页「一键复制」按钮；
        # 默认仅品牌部员工与超级管理员拥有（品牌部负责对外输出人员介绍）
        ("staff.copy_detail", "一键复制员工详情", "staff",
         "复制人员详情文本（姓名/工号/科室/职称/专长等），用于对外介绍与排版"),
        # 科室管理
        ("department.view", "查看科室信息", "department", "查看科室列表和详情（实际范围受科室限制）"),
        ("department.create", "新增科室", "department", "新增科室"),
        ("department.edit", "修改科室信息", "department", "修改科室信息（仅限管辖科室）"),
        ("department.delete", "删除科室", "department", "删除科室"),
        # [新增 2026-09-15] 修改历史（科室）：科室详情页「修改历史」入口与接口访问；默认仅超级管理员拥有
        ("department.view_history", "修改历史", "department", "查看科室详情页的最近三次修改记录（字段级修改前后对比）"),
        # [新增 2026-10-20] 一键复制科室介绍：科室详情页「一键复制」按钮；
        # 默认仅品牌部员工与超级管理员拥有（与人员详情的复制权限保持同一授权口径）
        ("department.copy_detail", "一键复制科室介绍", "department",
         "复制科室介绍文本（名称/分类/简介/特色技术/特色设备），用于对外介绍与排版"),
        # 制度管理
        ("regulation.view", "查看制度", "regulation", "查看制度列表和详情"),
        ("regulation.create", "新增制度", "regulation", "新增制度"),
        ("regulation.edit", "编辑制度", "regulation", "编辑修改制度"),
        ("regulation.delete", "删除制度", "regulation", "删除制度"),
        # [修复 2026-09-07] 标识权限细化：拆分为「标识平面」与「标识设置」两大分类
        # 标识平面（workspace）
        ("signage.view", "查看标识", "signage_workspace", "查看标识列表和详情（标识管理/标记/预警/巡检页面访问基础）"),
        ("signage.create", "新增标识", "signage_workspace", "新增标识记录"),
        ("signage.edit", "编辑标识", "signage_workspace", "修改标识信息和状态"),
        ("signage.delete", "删除标识", "signage_workspace", "删除标识记录"),
        ("signage.marker", "标识标记", "signage_workspace", "在平面图上新增/删除标识点位"),
        ("signage.alert", "查看标识预警", "signage_workspace", "查看标识预警（状态异常/巡检到期/超期/有效期）"),
        ("signage.inspection", "标识巡检", "signage_workspace", "提交巡检结果与现场照片"),
        ("signage.export", "标识导入导出", "signage_workspace", "导出标识台账/附件压缩包，批量导入标识"),
        ("signage.repair", "查看维修记录", "signage_workspace", "查看全部标识维修记录并按条件导出"),
        # [新增 2026-09-18] 标识总览：独立权限点
        # [调整 2026-11-05] 默认仅品牌部员工与超级管理员拥有（科室管理员 / 普通员工不含）
        ("signage.overview", "标识总览", "signage_workspace",
         "查看标识总览的统计看板（KPI、分布图、趋势与最近动态）；默认仅品牌部员工与超级管理员拥有"),
        # 标识设置（settings）
        ("signage.floorplan", "平面设置", "signage_settings", "管理平面图底图（新增/删除/上传图片）"),
        ("signage.campus", "院区管理", "signage_settings", "维护院区/楼栋/楼层/区域数据"),
        ("signage.category", "标识分类设置", "signage_settings", "维护标识分类（名称/编码/颜色/形状/巡检周期）"),
        ("signage.supplier", "供应商设置", "signage_settings", "维护供应商信息"),
        # [新增 2026-09-17] 文件库（设计文件集中管理：分类 / 标签 / 版本 / 回收站 / 标准设计文件）
        ("file.view", "查看文件库", "file_library", "浏览、预览、下载设计文件"),
        ("file.upload", "上传文件", "file_library", "向文件库上传设计文件"),
        ("file.edit", "编辑文件", "file_library", "重命名、改分类、打标签、标记标准设计文件，并维护分类与标签"),
        ("file.delete", "删除文件", "file_library", "删除文件（含批量、回收站恢复与彻底删除）"),
        # [新增 2026-11-04] 文件可见范围：未授予时仅能看自己上传的与被制度/宣传物料引用的文件
        ("file.view_all", "查看全部文件", "file_library", "可浏览文件库全部文件；未授予时仅能看到本人上传的及被制度、宣传物料引用的文件"),
        # 用户管理
        ("user.view", "查看用户", "user", "查看用户列表"),
        ("user.create", "新增用户", "user", "新增用户账号"),
        ("user.edit", "修改用户", "user", "修改用户信息"),
        ("user.delete", "删除用户", "user", "删除用户账号"),
        ("user.reset_password", "重置密码", "user", "重置用户密码"),
        # [新增 2026-09-10] 账号审核（登录页自助注册申请的通过/驳回）
        ("user.approve", "账号审核", "user", "审核登录页自助注册申请（仅限管辖科室）"),
        # 角色管理
        ("role.view", "查看角色", "role", "查看角色列表"),
        ("role.create", "新增角色", "role", "新增自定义角色"),
        ("role.edit", "修改角色", "role", "修改角色信息和权限"),
        ("role.delete", "删除角色", "role", "删除自定义角色"),
        # 数据管理
        ("data.export", "数据导出", "data", "导出数据到Excel（受科室/工种范围限制）"),
        ("data.import", "数据导入", "data", "从Excel导入数据"),
        # 系统管理
        ("system.config", "系统配置", "system", "修改系统配置参数"),
        # [调整 2026-10-16] 文案同步「自动运维」：该权限点同时管控系统设置 → 自动运维
        ("system.backup", "数据备份与自动运维", "system",
         "手动备份/恢复数据库，以及查看与手动执行定时运维任务（系统设置 → 自动运维）"),
        ("system.audit", "审计日志", "system", "查看操作审计日志"),
        # 特殊功能
        ("card.upload", "上传工卡照片", "card", "上传医护人员的工卡照片"),
        # 人员管理 - 离职人员查看（归入人员管理分类）
        ("staff.view_resigned", "查看离职人员", "staff", "查看已离职人员（实际范围受科室/工种限制）"),
        # [新增 2026-09-11] 站内信（查看人人都有；私发/群发仅超级管理员）
        ("message.view", "查看站内信", "message", "查看本人站内信（收件箱/发件箱/标注）"),
        ("message.send", "发送站内信", "message", "向指定人员私发站内信"),
        ("message.broadcast", "群发站内信", "message", "按全员/科室/角色/权限群发站内信"),
        # [新增 2026-09-14] 功能开关权限点：与「系统设置 → 功能开关」构成两层控制——
        # 开关管单位级启停，本权限点管角色级访问。
        # [调整 2026-09-14] 原按功能拆分的 feature.messages / feature.signage / feature.regulation
        # 已合并为本单一权限点（需求：所有功能开关权限合并为一个权限，命名为「功能开关」）。
        # 功能内部的具体操作仍由原有细粒度权限（message.send / signage.create 等）控制。
        ("feature.access", "功能开关", "feature",
         "是否可访问受「功能开关」管控的功能（站内信、标识平面与标识设置、制度牌）"),
        # [新增 2026-09-15] 通知设置权限点：控制「系统设置 → 通知设置」的访问
        # （事件级开关 / 文案模板 / 收件人范围）。归入同一「系统设置」分类，
        # 与「功能开关」构成该分类下的两个权限项。
        ("feature.notification", "通知设置", "feature",
         "是否可访问「系统设置 → 通知设置」（配置系统站内信的开关、文案与收件人）"),
        # [新增 2026-09-30] 协作需求排期（品牌部协作需求），归入权限分类「协作需求」。
        # 默认仅超级管理员拥有；task.view 对预设角色直接授予（默认全员口径），
        # 存量库中的其他角色由 1.11 段一次性补授。
        ("task.view", "查看任务", "task",
         "进入「协作需求」模块并查看与本人相关的任务（申请人/负责人/关联人）"),
        # [新增 2026-11-05] 查看全部任务：勾选后可见全部协作需求；未勾选只看与本人相关的。
        # 默认仅品牌部员工与超级管理员拥有（其他角色可在角色管理中按需授予）。
        ("task.view_all", "查看全部任务", "task",
         "勾选后可查看全部协作需求；未勾选时只能查看与本人相关的需求（本人申请 / 本人负责 / 被列为关联人）"),
        ("task.create", "录入任务", "task", "录入 OA 协作需求并指定关联账号"),
        ("task.edit", "编辑任务", "task", "修改需求标题、需求说明、需求时间、关联人与制作规格要求"),
        ("task.status", "更新任务状态", "task", "推进/跳步/回退任务状态，作废与恢复任务"),
        ("task.purchase", "填写采购信息", "task", "填写采购单号、采购负责人与采购明细"),
        ("task.install", "填写安装结算", "task", "填写安装明细（项目/单价/数量/金额）与总价"),
        ("task.view_amount", "查看金额", "task", "查看采购与安装的单价、金额与总价（默认仅品牌部可见）"),
        ("task.delete", "删除任务", "task", "删除尚未产生流转的任务"),
        # [新增 2026-10-21] 宣传物料（品牌协作 → 宣传物料）
        # 默认全员可查看/下载；维护权限默认授予品牌部员工与超级管理员。
        ("promo.view", "查看宣传物料", "promo",
         "查看与下载医院标准宣传物料（视频/折页/手册/Logo/PPT/照片等）"),
        ("promo.manage", "维护宣传物料", "promo",
         "新增/修改/删除宣传物料，以及标记或取消「过期物料」（含过期图片无水印原图下载）"),
    ]

    perm_map = {}
    for name, display_name, category, description in permissions_data:
        p = Permission(name=name, display_name=display_name, category=category, description=description)
        db.add(p)
        db.flush()
        perm_map[name] = p

    all_perms = list(perm_map.values())

    # ==================== 预设角色（3个） ====================

    # 超级管理员 — 拥有系统全部管理权限（替代旧 super_admin）
    admin_manager = Role(
        name="admin_manager", display_name="超级管理员",
        description="拥有系统全部管理权限",
        is_system=True, department_scope="all", work_type_scope="all",
    )
    admin_manager.permissions = all_perms
    db.add(admin_manager)

    # 科室管理员 — 管理管辖科室的所有工种人员
    dept_manager = Role(
        name="dept_manager", display_name="科室管理员",
        description="管理管辖科室的所有人员，编辑管辖科室介绍。支持多科室管理",
        is_system=True, department_scope="managed", work_type_scope="all",
    )
    # [改进] 科室管理员不需要数据导出和上传工卡照片权限
    # [调整 2026-09-15] 默认权限收窄（需求）：科室管理员不再默认拥有
    #   照片上传、修改历史（人员 / 科室）、查看离职人员、修改人员状态、
    #   新增标识、编辑标识、标识标记、查看标识预警、标识导入导出、查看维修记录、
    #   功能开关、标识设置的所有权限（院区管理 / 平面设置 / 标识分类 / 供应商设置）。
    #   其中除「修改历史」外的权限同时列入下方第 4 段「科室管理员禁止集合」，
    #   每次启动强制移除（含存量库中已被历史版本授予的部分）。
    dept_manager.permissions = [
        perm_map[name] for name in _DEPT_MANAGER_PERMS_V2 if name in perm_map
    ]
    db.add(dept_manager)

    # 普通员工 — 查看本科室人员，可查看所有科室介绍
    employee = Role(
        # [调整 2026-10-21] 角色显示名由「普通员工」改为「职员」
        name="employee", display_name="职员",
        description="查看本科室人员信息和所有科室介绍，可修改个人资料",
        is_system=True, department_scope="own", work_type_scope="all",
    )
    # [调整 2026-09-15] 默认权限调整（需求）：普通员工不再默认拥有
    #   查看标识预警（signage.alert）、查看维修记录（signage.repair）、功能开关（feature.access）；
    #   并新增「标识巡检」（signage.inspection），以支撑移动端扫码巡检。
    employee.permissions = [
        perm_map[name] for name in _EMPLOYEE_PERMS_V2 if name in perm_map
    ]
    db.add(employee)

    # [新增 2026-10-05] 品牌部员工 — 协作需求模块的默认执行角色
    #
    # 需求：新增「品牌部员工」预设角色，承载品牌部日常执行所需的默认权限
    #（[调整 2026-10-05] 任务「项目负责人」已不限角色，不再从此角色中选取）。
    # 权限口径（与「品牌部 = 拥有任一任务管理权限」的既有判定一致，见 dependencies.is_task_manager）：
    #   任务全流程（查看/录入/编辑/状态/采购/安装/查看金额）+ 文件库查看（关联与下载设计文件）
    #   + 站内信查看（接收任务通知）。刻意不含 task.delete（删除仅超级管理员）。
    brand_staff = Role(
        name="brand_staff", display_name="品牌部员工",
        description=_BRAND_STAFF_DESC,
        is_system=True, department_scope="own", work_type_scope="all",
    )
    brand_staff.permissions = [
        perm_map[name] for name in _BRAND_STAFF_PERMS if name in perm_map
    ]
    db.add(brand_staff)

    # [新增 2026-10-17] 采购职能 — 需求进入采购/验收阶段后的单据填写角色
    purchaser = Role(
        name=PURCHASER_ROLE_NAME, display_name="采购职能",
        description=_PURCHASER_DESC,
        is_system=True, department_scope="all", work_type_scope="all",
    )
    purchaser.permissions = [
        perm_map[name] for name in _PURCHASER_PERMS_V2 if name in perm_map
    ]
    db.add(purchaser)

    db.flush()
    # [新增 2026-11-03] 写入默认口径快照：之后管理员在角色管理中的增删
    # 会被识别为「人工调整」，启动流程不再改回（与存量库对齐机制同一口径）
    for role_obj, defaults in (
        (admin_manager, None),
        (dept_manager, _DEPT_MANAGER_PERMS_V2),
        (employee, _EMPLOYEE_PERMS_V2),
        (brand_staff, _BRAND_STAFF_PERMS),
        (purchaser, _PURCHASER_PERMS_V2),
    ):
        if defaults is None:
            role_obj.perm_snapshot = json.dumps(
                sorted(p.name for p in role_obj.permissions), ensure_ascii=False
            )
        else:
            valid = sorted(
                name for name in defaults
                if any(p.name == name for p in role_obj.permissions)
            )
            role_obj.perm_snapshot = json.dumps(valid, ensure_ascii=False)
    logger.info("默认角色和权限初始化完成（5个预设角色）")

    # [改进] 首次初始化后同样执行完整性校验
    _validate_all_user_roles(db)
    sync_valid_role_names(db)


def _enforce_signage_overview_brand_only(db: Session) -> None:
    """[新增 2026-11-05] 一次性收回非品牌部/超管的「标识总览」权限。

    需求：标识总览仅品牌部员工与超级管理员可见。存量库里科室管理员默认拥有该权限，
    需要一次性收回；用 system_configs 标记保证**只执行一次** —— 之后管理员在角色管理中
    重新授予的角色，不会被重启再次收回。
    """
    from app.models.system_config import SystemConfig

    marker_key = "migration.signage_overview_brand_only"
    if db.query(SystemConfig).filter(SystemConfig.config_key == marker_key).first():
        return

    permission = db.query(Permission).filter(Permission.name == "signage.overview").first()
    removed = 0
    if permission is not None:
        allowed = {"brand_staff", "admin_manager"}
        for role in db.query(Role).all():
            if role.name in allowed:
                continue
            if permission in role.permissions:
                role.permissions.remove(permission)
                removed += 1

    db.add(SystemConfig(
        config_key=marker_key,
        config_value="1",
        description="一次性迁移：标识总览权限收敛为品牌部员工与超级管理员",
        updated_by="system",
    ))
    db.flush()
    logger.info(
        "标识总览权限已收敛为品牌部员工/超级管理员（收回 %d 个角色的授权）", removed,
    )


def _add_new_permissions(db: Session):
    """增量添加新增的权限和字段到已有数据库（兼容升级）"""
    # [新增 2026-11-03] 角色默认口径快照列（存量库补列）
    _ensure_role_snapshot_column(db)
    # 1. 添加新版权限
    new_perms = [
        # 统一人员管理权限
        ("staff.view", "查看人员信息", "staff", "查看人员列表和详情（实际范围受科室/工种限制）"),
        ("staff.create", "新增人员", "staff", "新增人员信息（仅限管辖科室）"),
        ("staff.edit", "修改人员信息", "staff", "修改人员信息（仅限管辖科室内人员）"),
        ("staff.delete", "删除人员", "staff", "删除人员信息"),
        ("staff.status", "修改人员状态", "staff", "修改人员在职/离职状态（仅限管辖科室）"),
        # [新增 2026-09-11] 人员信息变更审核（存量库增量补齐）
        ("staff.approve", "审核人员信息变更", "staff",
         "审核人员信息修改（科室管理员仅限管辖科室的科室级变更；超管审全部）"),
        # [新增 2026-09-15] 照片上传（存量库增量补齐）；存量角色的授权回填见下方 1.9 段
        ("staff.photo_upload", "照片上传", "staff",
         "上传人员照片（正面/侧面形象照）。本人可上传自己的照片；为他人上传受科室/工种数据范围限制；科室管理员默认拥有"),
        ("staff.view_resigned", "查看离职人员", "staff", "查看已离职人员（实际范围受科室/工种限制）"),
        # [新增 2026-09-15] 修改历史（人员 / 科室，存量库增量补齐）；
        # 默认仅超级管理员拥有：超管由下方第 2 段「补充所有缺失权限」自动获得，
        # 刻意不对存量角色做回填（本能力为新增追溯权限，不随旧权限扩大范围）
        ("staff.view_history", "修改历史", "staff", "查看人员详情页的最近三次修改记录（字段级修改前后对比）"),
        ("department.view_history", "修改历史", "department", "查看科室详情页的最近三次修改记录（字段级修改前后对比）"),
        # [新增 2026-10-20] 一键复制员工详情（存量库增量补齐）；
        # 品牌部员工的默认授予在此权限**首次创建时**执行一次（见下方 1.14b 段），
        # 之后管理员在角色管理中回收不会被重启改回来；超管由「补充所有缺失权限」自动获得
        ("staff.copy_detail", "一键复制员工详情", "staff",
         "复制人员详情文本（姓名/工号/科室/职称/专长等），用于对外介绍与排版"),
        # [新增 2026-10-20] 一键复制科室介绍（存量库增量补齐），授予策略同上
        ("department.copy_detail", "一键复制科室介绍", "department",
         "复制科室介绍文本（名称/分类/简介/特色技术/特色设备），用于对外介绍与排版"),
        # 数据管理
        ("data.export", "数据导出", "data", "导出数据到Excel（受科室/工种范围限制）"),
        ("data.import", "数据导入", "data", "从Excel导入数据"),
        # 系统管理
        ("system.config", "系统配置", "system", "修改系统配置参数"),
        # [调整 2026-10-16] 文案同步「自动运维」（存量库由 1.13 段就地改写，此处供新库使用）
        ("system.backup", "数据备份与自动运维", "system",
         "手动备份/恢复数据库，以及查看与手动执行定时运维任务（系统设置 → 自动运维）"),
        ("system.audit", "审计日志", "system", "查看操作审计日志"),
        # 特殊功能
        ("card.upload", "上传工卡照片", "card", "上传医护人员的工卡照片"),
        # [新增 2026-09-11] 站内信（存量库增量补齐）
        ("message.view", "查看站内信", "message", "查看本人站内信（收件箱/发件箱/标注）"),
        ("message.send", "发送站内信", "message", "向指定人员私发站内信"),
        ("message.broadcast", "群发站内信", "message", "按全员/科室/角色/权限群发站内信"),
        # [新增 2026-09-14] 功能级权限点（存量库增量补齐）
        # [调整 2026-09-14] 三个功能级权限点已合并为单一「功能开关」权限
        ("feature.access", "功能开关", "feature",
         "是否可访问受「功能开关」管控的功能（站内信、标识平面与标识设置、制度牌）"),
        # [新增 2026-09-15] 通知设置权限点（存量库增量补齐）；
        # 存量角色的授权回填见下方 1.8 段
        ("feature.notification", "通知设置", "feature",
         "是否可访问「系统设置 → 通知设置」（配置系统站内信的开关、文案与收件人）"),
        # 统一科室管理（如有缺失）
        ("department.create", "新增科室", "department", "新增科室"),
        ("department.delete", "删除科室", "department", "删除科室"),
        # 制度管理（如有缺失）
        ("regulation.view", "查看制度", "regulation", "查看制度列表和详情"),
        ("regulation.create", "新增制度", "regulation", "新增制度"),
        ("regulation.edit", "编辑制度", "regulation", "编辑修改制度"),
        ("regulation.delete", "删除制度", "regulation", "删除制度"),
        # [修复 2026-09-07] 标识权限细化：两大分类下的细粒度权限（存量库增量补齐）
        ("signage.view", "查看标识", "signage_workspace", "查看标识列表和详情（标识管理/标记/预警/巡检页面访问基础）"),
        ("signage.create", "新增标识", "signage_workspace", "新增标识记录"),
        ("signage.edit", "编辑标识", "signage_workspace", "修改标识信息和状态"),
        ("signage.delete", "删除标识", "signage_workspace", "删除标识记录"),
        ("signage.marker", "标识标记", "signage_workspace", "在平面图上新增/删除标识点位"),
        ("signage.alert", "查看标识预警", "signage_workspace", "查看标识预警（状态异常/巡检到期/超期/有效期）"),
        ("signage.inspection", "标识巡检", "signage_workspace", "提交巡检结果与现场照片"),
        ("signage.export", "标识导入导出", "signage_workspace", "导出标识台账/附件压缩包，批量导入标识"),
        ("signage.repair", "查看维修记录", "signage_workspace", "查看全部标识维修记录并按条件导出"),
        # [新增 2026-09-18] 标识总览（存量库增量补齐）；存量角色授权回填见下方 1.6 段
        # [调整 2026-11-05] 默认仅品牌部员工与超级管理员；存量库中其他角色的该权限
        # 由 _enforce_signage_overview_brand_only 一次性收回（见函数说明）。
        ("signage.overview", "标识总览", "signage_workspace",
         "查看标识总览的统计看板（KPI、分布图、趋势与最近动态）；默认仅品牌部员工与超级管理员拥有"),
        ("signage.floorplan", "平面设置", "signage_settings", "管理平面图底图（新增/删除/上传图片）"),
        ("signage.campus", "院区管理", "signage_settings", "维护院区/楼栋/楼层/区域数据"),
        ("signage.category", "标识分类设置", "signage_settings", "维护标识分类（名称/编码/颜色/形状/巡检周期）"),
        ("signage.supplier", "供应商设置", "signage_settings", "维护供应商信息"),
        # [新增 2026-09-17] 文件库（存量库增量补齐）
        ("file.view", "查看文件库", "file_library", "浏览、预览、下载设计文件"),
        ("file.upload", "上传文件", "file_library", "向文件库上传设计文件"),
        ("file.edit", "编辑文件", "file_library", "重命名、改分类、打标签、标记标准设计文件，并维护分类与标签"),
        ("file.delete", "删除文件", "file_library", "删除文件（含批量、回收站恢复与彻底删除）"),
        # [新增 2026-11-04] 文件可见范围细分（存量库增量补齐）
        ("file.view_all", "查看全部文件", "file_library", "可浏览文件库全部文件；未授予时仅能看到本人上传的及被制度、宣传物料引用的文件"),
        # 用户管理（如有缺失）
        ("user.view", "查看用户", "user", "查看用户列表"),
        ("user.create", "新增用户", "user", "新增用户账号"),
        ("user.edit", "修改用户", "user", "修改用户信息"),
        ("user.delete", "删除用户", "user", "删除用户账号"),
        ("user.reset_password", "重置密码", "user", "重置用户密码"),
        # [新增 2026-09-10] 账号审核（存量库增量补齐）
        ("user.approve", "账号审核", "user", "审核登录页自助注册申请（仅限管辖科室）"),
        # 角色管理（如有缺失）
        ("role.view", "查看角色", "role", "查看角色列表"),
        ("role.create", "新增角色", "role", "新增自定义角色"),
        ("role.edit", "修改角色", "role", "修改角色信息和权限"),
        ("role.delete", "删除角色", "role", "删除自定义角色"),
        # 科室管理（如有缺失）
        ("department.view", "查看科室信息", "department", "查看科室列表和详情（实际范围受科室限制）"),
        ("department.edit", "修改科室信息", "department", "修改科室信息（仅限管辖科室）"),
        # [新增 2026-09-30] 协作需求排期（存量库增量补齐）
        # 默认仅超级管理员拥有（下方第 2 段自动补齐）；task.view 由 1.11 段一次性
        # 补授给所有存量角色，以满足「查看任务默认全员赋予」。
        ("task.view", "查看任务", "task",
         "进入「协作需求」模块并查看与本人相关的任务（申请人/负责人/关联人）"),
        # [新增 2026-11-05] 查看全部任务（存量库增量补齐）；默认仅品牌部员工与超管，
        # 首次创建时由 1.14e 段授予品牌部员工角色，超管由「补齐全部权限」获得。
        ("task.view_all", "查看全部任务", "task",
         "勾选后可查看全部协作需求；未勾选时只能查看与本人相关的需求（本人申请 / 本人负责 / 被列为关联人）"),
        ("task.create", "录入任务", "task", "录入 OA 协作需求并指定关联账号"),
        ("task.edit", "编辑任务", "task", "修改需求标题、需求说明、需求时间、关联人与制作规格要求"),
        ("task.status", "更新任务状态", "task", "推进/跳步/回退任务状态，作废与恢复任务"),
        ("task.purchase", "填写采购信息", "task", "填写采购单号、采购负责人与采购明细"),
        ("task.install", "填写安装结算", "task", "填写安装明细（项目/单价/数量/金额）与总价"),
        ("task.view_amount", "查看金额", "task", "查看采购与安装的单价、金额与总价（默认仅品牌部可见）"),
        ("task.delete", "删除任务", "task", "删除尚未产生流转的任务"),
        # [新增 2026-10-21] 宣传物料（存量库增量补齐；默认授权见下方 1.14c 段）
        ("promo.view", "查看宣传物料", "promo",
         "查看与下载医院标准宣传物料（视频/折页/手册/Logo/PPT/照片等）"),
        ("promo.manage", "维护宣传物料", "promo",
         "新增/修改/删除宣传物料，以及标记或取消「过期物料」（含过期图片无水印原图下载）"),
    ]

    perm_map = {}
    new_perm_names: list[str] = []
    for name, display_name, category, description in new_perms:
        existing = db.query(Permission).filter(Permission.name == name).first()
        if not existing:
            p = Permission(name=name, display_name=display_name, category=category, description=description)
            db.add(p)
            db.flush()
            perm_map[name] = p
            # [修正 2026-09-19] 原先在循环内逐条打 INFO（一次权限升级可刷十余行），
            # 按规范「禁止在循环中打 INFO」改为累积后循环外汇总一条，
            # 避免关键启动信息被逐条明细挤出视野。
            new_perm_names.append(name)

    if new_perm_names:
        logger.info("新增权限 %d 个: %s", len(new_perm_names), new_perm_names)

    # 1.14b [新增 2026-10-20] 「一键复制员工详情」权限点首次创建时，默认授予品牌部员工。
    #  - 新库：品牌部角色创建时由 _BRAND_STAFF_PERMS 直接授予；
    #  - 存量库：角色已存在、不会重跑创建逻辑，这里在其权限点**首次出现**时补授一次；
    #  - 只在 new_perm_names 命中时执行，因此管理员后续在角色管理中回收该权限，
    #    不会被下次重启再次授予（尊重现场配置）。
    # [调整 2026-10-20] 人员 / 科室两个复制权限共用同一补授逻辑
    for copy_perm_name, copy_label in (
        ("staff.copy_detail", "一键复制员工详情"),
        ("department.copy_detail", "一键复制科室介绍"),
    ):
        if copy_perm_name not in new_perm_names:
            continue
        brand_role = db.query(Role).filter(Role.name == "brand_staff").first()
        copy_perm = perm_map.get(copy_perm_name) or (
            db.query(Permission).filter(Permission.name == copy_perm_name).first()
        )
        if brand_role is not None and copy_perm is not None and _grant_perm_to_role(db, brand_role, copy_perm):
            logger.info("已将「%s」权限默认授予品牌部员工角色", copy_label)

    # 1.14c [新增 2026-10-21] 宣传物料权限首次创建时的默认授权
    #
    # 需求：默认所有人员可查看与下载；仅品牌部员工与超级管理员可新增/修改/删除。
    #  - promo.view：默认全员 → 权限点首次出现时补授给**所有**存量角色
    #    （与 task.view 的 1.11 段口径一致）；
    #  - promo.manage：品牌部 → 仅授予预设角色「品牌部员工」(brand_staff)；
    #    超级管理员由下方第 2 段「补充全部缺失权限」自动获得。
    #    ⚠️ 刻意**不**用「拥有任一任务管理权限」作为判定：采购职能（task.purchase /
    #    task.install）虽可查看全部任务，但职责是填写采购单，不属于品牌部，
    #    不应默认获得宣传物料的维护与过期物料下载权。
    # 只在权限首次创建时执行：管理员后续在角色管理中回收，不会被重启再次授予。
    if "promo.view" in new_perm_names:
        promo_view_perm = perm_map.get("promo.view")
        if promo_view_perm is not None:
            granted_roles = 0
            for role in db.query(Role).all():
                if _grant_perm_to_role(db, role, promo_view_perm):
                    granted_roles += 1
            if granted_roles:
                logger.info("已为 %d 个存量角色补授宣传物料查看权限: promo.view", granted_roles)

    if "promo.manage" in new_perm_names:
        promo_manage_perm = perm_map.get("promo.manage")
        brand_role = db.query(Role).filter(Role.name == "brand_staff").first()
        if promo_manage_perm is not None and brand_role is not None:
            if _grant_perm_to_role(db, brand_role, promo_manage_perm):
                logger.info("已将宣传物料维护权限授予品牌部员工角色: promo.manage")

    # 1.14d [新增 2026-11-04] 「查看全部文件」权限首次创建时默认授予品牌部员工
    #  - 新库：品牌部角色创建时由 _BRAND_STAFF_PERMS 直接授予；
    #  - 存量库：角色已存在，这里在权限点首次出现时补授一次；
    #  - 只在 new_perm_names 命中时执行，管理员后续回收后不会被重启再次授予。
    #  - 科室管理员 / 普通员工 / 采购职能**不**默认授予，保持"只看与自己相关的文件"。
    if "file.view_all" in new_perm_names:
        view_all_perm = perm_map.get("file.view_all") or (
            db.query(Permission).filter(Permission.name == "file.view_all").first()
        )
        brand_role = db.query(Role).filter(Role.name == "brand_staff").first()
        if view_all_perm is not None and brand_role is not None:
            if _grant_perm_to_role(db, brand_role, view_all_perm):
                logger.info("已将「查看全部文件」权限默认授予品牌部员工角色: file.view_all")

    # 1.14e [新增 2026-11-05] 「查看全部任务」权限首次创建时授予品牌部员工
    #  - 新库：品牌部角色创建时由 _BRAND_STAFF_PERMS 直接授予；
    #  - 存量库：角色已存在，这里在权限点首次出现时补授一次；超管由「补齐全部权限」获得；
    #  - 其他角色（含科室管理员 / 采购 / 普通员工）**不**默认授予，保持"只看与自己相关的需求"；
    #  - 仅在 new_perm_names 命中时执行，管理员后续回收后不会被重启再次授予。
    if "task.view_all" in new_perm_names:
        task_view_all_perm = perm_map.get("task.view_all") or (
            db.query(Permission).filter(Permission.name == "task.view_all").first()
        )
        brand_role = db.query(Role).filter(Role.name == "brand_staff").first()
        if task_view_all_perm is not None and brand_role is not None:
            if _grant_perm_to_role(db, brand_role, task_view_all_perm):
                logger.info("已将「查看全部任务」权限默认授予品牌部员工角色: task.view_all")

    # 1.5 [修复 2026-09-07] 存量分类迁移：旧 signage 分类按新口径拆分到「标识平面/标识设置」
    legacy_category_map = {
        "signage.view": "signage_workspace",
        "signage.create": "signage_workspace",
        "signage.edit": "signage_workspace",
        "signage.delete": "signage_workspace",
        "signage.export": "signage_workspace",
        "signage.floorplan": "signage_settings",
    }
    migrated = 0
    for pname, new_cat in legacy_category_map.items():
        row = db.query(Permission).filter(Permission.name == pname, Permission.category == "signage").first()
        if row:
            row.category = new_cat
            migrated += 1
    if migrated:
        logger.info(f"已迁移 {migrated} 个存量标识权限到新分类（标识平面/标识设置）")

    # 1.6 [修复 2026-09-07] 细粒度权限的能力迁移：按旧权限自动授予新权限，保证存量角色升级后能力不缩水
    #  - 有 signage.view        → 授 signage.alert（预警页面原以 view 门禁）
    #  - 有 signage.edit        → 授 signage.inspection（巡检提交原要求 edit）、signage.marker
    #  - 有 signage.floorplan   → 授 signage.marker
    #  - 有 signage.create/edit/delete → 授 signage.category / signage.supplier（分类与供应商原用 CRUD 权限）
    #  [调整 2026-09-15] 原「有 department.create/edit/delete 任一 → 授 signage.campus」规则已移除：
    #  院区管理已纳入科室管理员禁止集合（dept_manager 必被收回），该规则对预设角色已无正向意义，
    #  却会把「院区管理」误授予自定义角色（doctor_admin / bread_admin / nurse_admin）。
    all_roles = db.query(Role).all()
    for role in all_roles:
        # [调整 2026-11-02] 预设角色一律按 V2 默认口径管理，不再参与下面的细粒度推导，
        # 否则「有 signage.view 就补 signage.alert」会把科室管理员重新拖回宽权限口径。
        if role.name in _PRESET_ROLE_NAMES:
            continue
        owned = {p.name for p in role.permissions}
        to_grant: set[str] = set()
        # [调整 2026-11-02] 推导只在「相关权限点首次创建」的那次升级里执行：
        # 否则每次启动都会补回权限，管理员在角色管理中的回收结果无法持久。
        if "signage.alert" in new_perm_names and "signage.view" in owned:
            to_grant.add("signage.alert")
        # [新增 2026-09-09] 维修记录权限补授：凡有预警权限的角色均可查看全部维修记录
        if "signage.repair" in new_perm_names and "signage.alert" in owned:
            to_grant.add("signage.repair")
        if "signage.marker" in new_perm_names and ("signage.edit" in owned or "signage.floorplan" in owned):
            to_grant.add("signage.marker")
        if "signage.inspection" in new_perm_names and "signage.edit" in owned:
            to_grant.add("signage.inspection")
        if set(new_perm_names) & {"signage.category", "signage.supplier"} and owned & {"signage.create", "signage.edit", "signage.delete"}:
            to_grant.update({"signage.category", "signage.supplier"})
        # [调整 2026-09-15] 不再自动授予 signage.campus（原因见上方说明）
        granted = 0
        for pname in to_grant:
            perm = db.query(Permission).filter(Permission.name == pname).first()
            if _grant_perm_to_role(db, role, perm):
                granted += 1
        if granted:
            logger.info(f"已为角色 {role.name} 迁移授予 {granted} 个细粒度标识权限")

    # 1.7 [调整 2026-09-14] 功能开关权限点：合并为单一 feature.access
    #
    # 背景：此前按功能拆分为 feature.messages / feature.signage / feature.regulation 三个权限点，
    # 现按需求合并为一个「功能开关」权限。本段完成：
    #   a) [调整 2026-09-15] **取消存量回填**——原先按「已有哪些细粒度权限」把 feature.access
    #      回填给所有相关角色，但 ① 模块菜单门禁已改为细粒度权限（frontend/Layout.tsx），
    #      feature.access 不再决定菜单可见性；② 该权限的默认范围已收窄为「仅超级管理员」。
    #      继续回填只会把「功能开关」误授予自定义角色（如 doctor_admin / Hosp_leader）。
    #      超管由下方第 2 段统一补齐，不依赖本回填。
    #   b) 合并迁移——把三个旧功能权限的持有关系折算到新权限，并**删除旧权限本身**，
    #      否则「角色管理」里会残留已废弃的勾选项，与"合并为一个权限"的预期不符。
    FEATURE_ACCESS_NAME = "feature.access"
    LEGACY_FEATURE_NAMES = ("feature.messages", "feature.signage", "feature.regulation")

    access_perm = db.query(Permission).filter(Permission.name == FEATURE_ACCESS_NAME).first()
    legacy_perms = db.query(Permission).filter(Permission.name.in_(LEGACY_FEATURE_NAMES)).all()

    # b) 合并迁移：旧功能权限的持有者折算为拥有新权限，随后移除关联并删除旧权限
    if legacy_perms and access_perm:
        legacy_ids = {p.id for p in legacy_perms}
        migrated = 0
        for role in db.query(Role).all():
            owned_ids = {p.id for p in role.permissions}
            if not (owned_ids & legacy_ids):
                continue
            _grant_perm_to_role(db, role, access_perm)
            # 摘除旧功能权限（保留该角色其余权限不变）
            role.permissions = [p for p in role.permissions if p.id not in legacy_ids]
            migrated += 1
        # 先落盘关联表删除，再删除权限本身，避免残留悬空关联
        db.flush()
        for p in legacy_perms:
            db.delete(p)
        db.flush()
        logger.info(
            f"功能开关权限已合并：删除 {len(legacy_perms)} 个旧权限点，{migrated} 个角色完成迁移"
        )

    # 1.8 [新增 2026-09-15] 通知设置权限点：新增独立权限 feature.notification
    #
    # 背景：通知设置（系统设置 → 通知设置）此前复用 system.config，与「功能开关」共用同一门槛，
    # 无法按角色单独授权。现按需求在角色管理中新增独立权限项「通知设置」（分类「系统设置」）。
    #
    # a) 存量回填——新权限"本次新建"时，凡已拥有 system.config 的角色（即改造前本就能访问
    #    通知设置页的角色）一并授予，保证升级后访问范围不缩水；仅执行一次，
    #    此后管理员在「角色管理」中取消不会被下次重启覆盖（故 feature.notification
    #    刻意不写入下方 role_default_perms 的无条件补齐表）。
    NOTIFY_PERM_NAME = "feature.notification"
    notify_perm = db.query(Permission).filter(Permission.name == NOTIFY_PERM_NAME).first()
    if notify_perm and NOTIFY_PERM_NAME in perm_map:
        backfilled = 0
        for role in db.query(Role).all():
            owned = {p.name for p in role.permissions}
            if "system.config" in owned and _grant_perm_to_role(db, role, notify_perm):
                backfilled += 1
        if backfilled:
            logger.info(f"已为 {backfilled} 个存量角色回填通知设置权限: {NOTIFY_PERM_NAME}")

    # 2. 给 admin_manager 角色补充所有缺失权限（确保拥有全部权限）
    # 1.9 [新增 2026-09-15] 照片上传权限点：新增独立权限 staff.photo_upload
    #
    # 背景：人员形象照（正面/侧面）上传此前与「修改人员信息」（staff.edit）共用同一门禁，
    # 无法按角色单独授予/回收。现按需求在「角色管理 → 人员管理」中新增独立权限项「照片上传」。
    #
    # a) 存量回填——新权限首次创建时，凡已拥有 staff.edit 的角色（即改造前本就能为他人
    #    上传照片的角色）一并授予，保证升级后能力不缩水；仅执行一次，此后管理员在「角色管理」
    #    中取消不会被下次重启覆盖（故刻意不写入下方 role_default_perms 的无条件补齐表）。
    #    本人上传自己的照片不受本权限限制（上传接口单独放行），故普通员工无需该权限。
    PHOTO_UPLOAD_PERM_NAME = "staff.photo_upload"
    photo_upload_perm = db.query(Permission).filter(Permission.name == PHOTO_UPLOAD_PERM_NAME).first()
    if photo_upload_perm and PHOTO_UPLOAD_PERM_NAME in perm_map:
        backfilled = 0
        for role in db.query(Role).all():
            owned = {p.name for p in role.permissions}
            if "staff.edit" in owned and _grant_perm_to_role(db, role, photo_upload_perm):
                backfilled += 1
        if backfilled:
            logger.info(f"已为 {backfilled} 个存量角色回填照片上传权限: {PHOTO_UPLOAD_PERM_NAME}")

    # 1.10 [新增 2026-09-15] 废弃科室权限清理：department.create_clinic / create_ward /
    #      delete_clinic / delete_ward 是「统一科室管理」改造前的旧权限点
    #      （新增/删除科室现由 department.create / department.delete 承载）。
    #      新代码不再定义它们，但历史库仍残留权限行与角色关联，导致：
    #        - 「角色管理 → 科室管理」分组显示 9 项（应为 5 项）；
    #        - dept_manager 通过默认表被补回 create_clinic / create_ward。
    #      本段对**所有角色**摘除关联后删除权限行（幂等，仅在有残留时执行）；
    #      必须位于第 2 段「超管补齐全部权限」之前，避免清理前又被补回。
    LEGACY_DEPT_PERMS = (
        "department.create_clinic", "department.create_ward",
        "department.delete_clinic", "department.delete_ward",
    )
    legacy_dept_rows = db.query(Permission).filter(Permission.name.in_(LEGACY_DEPT_PERMS)).all()
    if legacy_dept_rows:
        legacy_dept_ids = {p.id for p in legacy_dept_rows}
        detached = 0
        for role in db.query(Role).all():
            if {p.id for p in role.permissions} & legacy_dept_ids:
                role.permissions = [p for p in role.permissions if p.id not in legacy_dept_ids]
                detached += 1
        db.flush()  # 先落盘关联表删除，避免悬空引用
        removed_names = [p.name for p in legacy_dept_rows]
        for p in legacy_dept_rows:
            db.delete(p)
        db.flush()
        logger.info(f"已清理 {len(removed_names)} 个废弃科室权限（涉及 {detached} 个角色）: {removed_names}")

    # 1.11 [新增 2026-09-30] 协作需求查看权限：一次性补授给**所有存量角色**
    #
    # 需求：「查看任务的权限默认全员赋予」。补授范围是所有角色（含自定义角色），
    # 而非仅预设角色 —— 存量库里的自定义角色同样需要看到与自己关联的任务。
    #
    # 仅在 `task.view` **本次首次创建**时执行一次（perm_map 是本次新建权限的集合）：
    # 若每次启动都强制补回，管理员在「角色管理」中回收该权限后会被重启悄悄恢复，
    # 与项目既有的"人工配置不被覆盖"原则冲突。
    # 新建库无需本段：预设角色在 init_default_roles 中已直接授予。
    TASK_VIEW_PERM_NAME = "task.view"
    task_view_perm = db.query(Permission).filter(Permission.name == TASK_VIEW_PERM_NAME).first()
    if task_view_perm and TASK_VIEW_PERM_NAME in perm_map:
        backfilled = 0
        for role in db.query(Role).all():
            if _grant_perm_to_role(db, role, task_view_perm):
                backfilled += 1
        if backfilled:
            logger.info(f"已为 {backfilled} 个存量角色回填协作需求查看权限: {TASK_VIEW_PERM_NAME}")

    # 1.12 [新增 2026-10-05] 存量库补齐「品牌部员工」预设角色
    #
    # 背景：init_default_roles 只在角色表为空（全新安装）时创建预设角色，
    # 存量库升级不会执行到那里；而品牌部员工是任务模块的执行角色，缺失会导致
    # 品牌部成员默认没有任务管理权限（录入/状态/采购/安装/查看金额）。
    # 策略与 1.11 段一致：**仅在本角色不存在时创建并授予一次**，之后尊重管理员的调整。
    BRAND_ROLE_NAME = "brand_staff"
    brand_role = db.query(Role).filter(Role.name == BRAND_ROLE_NAME).first()
    if brand_role is None:
        brand_role = Role(
            name=BRAND_ROLE_NAME, display_name="品牌部员工",
            description=_BRAND_STAFF_DESC,
            is_system=True, department_scope="own", work_type_scope="all",
        )
        db.add(brand_role)
        db.flush()
        granted = _grant_brand_staff_perms(db, brand_role)
        logger.info(
            "已创建预设角色「品牌部员工」(brand_staff) 并授予 %d 个默认权限", granted,
        )
    elif SYNC_ROLE_DEFAULTS and _refresh_brand_staff_perms(db, brand_role):
        # [调整 2026-11-05] 默认关闭：升级/重启不再自动改写已有角色的权限集合，
        # 仅当显式设置 MEDPAL_SYNC_ROLE_DEFAULTS=1 时才做一次性对齐。
        logger.info(
            "品牌部员工角色的默认权限已按新口径刷新，当前共 %d 项",
            len(brand_role.permissions),
        )

    # 1.13 [新增 2026-10-16] 存量库同步「数据备份」权限点的显示名与说明
    #
    # 背景：新增「系统设置 → 自动运维」页面时**复用**了 system.backup 权限点
    #（该页能力全部是备份与数据库维护的延伸，另起权限点只会多一个开关却无隔离价值）。
    # 但权限点在角色管理里仍显示为旧的「数据备份 / 手动备份数据库」，
    # 管理员按"自动运维"找不到入口。这里就地改写文案，**不动任何授权关系**。
    #
    # 只在文案仍是旧值时改写：管理员若自行改过显示名，尊重其配置。
    BACKUP_PERM_NAME = "system.backup"
    backup_perm = db.query(Permission).filter(Permission.name == BACKUP_PERM_NAME).first()
    if backup_perm is not None and backup_perm.display_name == "数据备份":
        backup_perm.display_name = "数据备份与自动运维"
        backup_perm.description = (
            "手动备份/恢复数据库，以及查看与手动执行定时运维任务（系统设置 → 自动运维）"
        )
        logger.info("已更新权限点文案: %s → 数据备份与自动运维", BACKUP_PERM_NAME)

    # 1.14 [新增 2026-10-17] 存量库补齐「采购职能」预设角色
    #
    # 背景：需求进入「待采购 / 采购中」后，需要专人在任务详情里填写采购单与验收结算，
    # 但此前只能借用「品牌部员工」（权限过宽：可录入需求、改状态、看金额）。
    # 策略与 1.12 一致：**不存在才创建**，之后尊重管理员在角色管理里的调整。
    purchaser_role = db.query(Role).filter(Role.name == PURCHASER_ROLE_NAME).first()
    if purchaser_role is None:
        purchaser_role = Role(
            name=PURCHASER_ROLE_NAME,
            display_name="采购职能",
            description=_PURCHASER_DESC,
            is_system=True,
            # 采购需跨科室看任务与文件，数据范围给全量；不含人员/科室等敏感模块，风险可控
            department_scope="all",
            work_type_scope="all",
        )
        db.add(purchaser_role)
        db.flush()
        granted = 0
        for pname in _PURCHASER_PERMS:
            perm = db.query(Permission).filter(Permission.name == pname).first()
            if perm is not None and _grant_perm_to_role(db, purchaser_role, perm):
                granted += 1
        db.flush()
        logger.info("已创建预设角色「采购职能」(purchaser) 并授予 %d 个权限", granted)

    # 1.15 [新增 2026-10-17] 多角色改造：把历史单角色回填到 user_roles
    #
    # 老账号只有 users.role 一个字符串；不回填的话「角色列表」为空，
    # 人员管理里看不到任何角色标签，按角色筛选也容易让人以为数据丢了。
    # 回填幂等：已有关联记录的账号跳过，重复启动不会重复插入。
    backfill_user_roles(db)

    admin_role = db.query(Role).filter(Role.name == "admin_manager").first()
    if admin_role:
        all_perms = db.query(Permission).all()
        added_count = 0
        for p in all_perms:
            # [说明 2026-11-02] 超管保持「始终拥有全部权限」这一系统不变量，
            # 不参与普通角色的策略收敛：否则管理员误删超管权限后，
            # 角色治理能力将永久锁死且无法自愈。
            if _grant_perm_to_role(db, admin_role, p):
                added_count += 1
        if added_count > 0:
            logger.info(f"已为 admin_manager 补充 {added_count} 个缺失权限")

    # 2.5 更新预设角色的权限（补充缺失权限）
    role_default_perms = {
        # [调整 2026-11-02] 默认口径集中到模块常量（互补化后的 V2 口径），
        # 避免同一份权限清单在多处重复维护。
        "dept_manager": list(_DEPT_MANAGER_PERMS_V2),
        "employee": list(_EMPLOYEE_PERMS_V2),
    }
    for role_name, perm_names in role_default_perms.items():
        role = db.query(Role).filter(Role.name == role_name).first()
        if role:
            added = 0
            for pname in perm_names:
                # [调整 2026-11-02] 策略收敛：默认表只对「本次新增的权限点」生效。
                # 旧权限点若被管理员在角色管理中回收，不再每次启动悄悄补回。
                if pname not in new_perm_names:
                    continue
                perm = db.query(Permission).filter(Permission.name == pname).first()
                if _grant_perm_to_role(db, role, perm):
                    added += 1
            if added > 0:
                logger.info(f"已为 {role_name} 角色补充 {added} 个缺失权限")

    # 2.6 [调整 2026-11-05] 预设角色默认口径对齐：默认关闭
    #
    # 背景：角色权限的默认策略是「仅首次创建时授予」，管理员现场配置应持久。
    # 原实现在每次启动都执行一次对齐（当前集合等于快照时替换为新口径），
    # 一旦版本更新调整了默认权限清单，线上角色就会在重启后变化。
    # 现在改为必须显式开启 MEDPAL_SYNC_ROLE_DEFAULTS=1 才执行，用于确实需要
    # 同步默认口径的那一次更新；执行结果会写入快照，重复执行无副作用。
    if SYNC_ROLE_DEFAULTS:
        preset_refreshes = (
            ("dept_manager", _DEPT_MANAGER_PERMS_V1, _DEPT_MANAGER_PERMS_V2),
            ("employee", _EMPLOYEE_PERMS_V1, _EMPLOYEE_PERMS_V2),
            (PURCHASER_ROLE_NAME, _PURCHASER_PERMS_V1, _PURCHASER_PERMS_V2),
        )
        for role_name, old_defaults, new_defaults in preset_refreshes:
            preset_role = db.query(Role).filter(Role.name == role_name).first()
            if _refresh_preset_role_perms(db, preset_role, old_defaults, new_defaults):
                logger.info(
                    "预设角色 %s 的默认权限已对齐到 V2 口径（%d 项）",
                    role_name, len(new_defaults),
                )

    # 3. 用户角色完整性校验已提升到 init_default_roles() 每次启动都执行，
    #    不再仅依赖增量权限升级时的修复逻辑。见 _validate_all_user_roles()。

    # 4. [改进] 从科室管理员角色移除数据导出、上传工卡照片、删除临床专科、删除护理病区权限
    #    [调整 2026-09-15] 默认权限收窄（需求）：科室管理员不再拥有以下权限，
    #    统一并入本禁止集合，每次启动强制移除（含存量库中已被历史版本授予的部分）：
    #      照片上传 / 查看离职人员 / 修改人员状态；
    #      新增标识 / 编辑标识 / 标识标记 / 查看标识预警 / 标识导入导出 / 查看维修记录；
    #      功能开关；标识设置全部权限（院区管理 / 平面设置 / 标识分类 / 供应商设置）。
    #    说明：本集合为「硬性禁止」（与既有 card.upload / data.export 的处理方式一致），
    #    如需放开某个权限，请从本集合中移除对应权限名。
    #    「修改历史」（staff.view_history / department.view_history）不在本集合内：
    #    其定位为「默认仅超管、可在角色管理中授予/回收」，故仅不出现在默认表。
    dept_role = db.query(Role).filter(Role.name == "dept_manager").first()
    if dept_role:
        removed_count = 0
        perm_keys_to_remove = {
            "card.upload", "data.export", "department.delete_clinic", "department.delete_ward",
            # [新增 2026-09-15] 科室管理员默认权限收窄
            "staff.status", "staff.photo_upload", "staff.view_resigned",
            "signage.create", "signage.edit", "signage.marker", "signage.alert",
            "signage.export", "signage.repair",
            "signage.floorplan", "signage.campus", "signage.category", "signage.supplier",
            "feature.access",
        }
        for pname in perm_keys_to_remove:
            # [调整 2026-11-02] 策略收敛：禁止集合只对「本次新增的权限点」生效。
            # 旧权限点若管理员已手动授予，不再每次启动强制回收（现场配置可持久）。
            if pname not in new_perm_names:
                continue
            perm = db.query(Permission).filter(Permission.name == pname).first()
            if perm and perm in dept_role.permissions:
                dept_role.permissions.remove(perm)
                removed_count += 1
        if removed_count > 0:
            logger.info(f"已从 dept_manager 角色移除 {removed_count} 个权限: {perm_keys_to_remove}")

    # 4.1 [新增 2026-09-15] 普通员工默认权限调整（需求）：
    #     移除「查看标识预警」「查看维修记录」「功能开关」，新增「标识巡检」（由上方 2.5 段默认表补齐）。
    #     与 dept_manager 处理方式一致：本集合为「硬性禁止」，每次启动强制移除，
    #     确保存量库中已被历史版本授予的这些权限被一并收回。
    emp_role = db.query(Role).filter(Role.name == "employee").first()
    if emp_role:
        emp_removed = 0
        emp_keys_to_remove = {"signage.alert", "signage.repair", "feature.access"}
        for pname in emp_keys_to_remove:
            # [调整 2026-11-02] 策略收敛：同科室管理员，仅回收本次新增的权限点
            if pname not in new_perm_names:
                continue
            perm = db.query(Permission).filter(Permission.name == pname).first()
            if perm and perm in emp_role.permissions:
                emp_role.permissions.remove(perm)
                emp_removed += 1
        if emp_removed > 0:
            logger.info(f"已从 employee 角色移除 {emp_removed} 个权限: {emp_keys_to_remove}")

    # 4.2 [调整 2026-10-21] 角色显示名调整：employee「普通员工」→「职员」。
    # 只改「恰好是旧名」的记录：管理员若已在角色管理里自定义过显示名，不覆盖。
    if emp_role and (emp_role.display_name or "").strip() == "普通员工":
        emp_role.display_name = "职员"
        logger.info("角色显示名已更新：employee 普通员工 → 职员")

    # 5. 更新已有角色的 department_scope 和 work_type_scope（仅当字段为空/NULL时设置默认值，保护管理员UI修改）
    scope_mapping = {
        "admin_manager": ("all", "all"),
        "dept_manager": ("managed", "all"),
        "employee": ("own", "all"),
    }

    for role_name, (dept_scope, work_scope) in scope_mapping.items():
        role = db.query(Role).filter(Role.name == role_name).first()
        if role:
            # 仅当字段为空时设置默认值，避免覆盖管理员通过UI修改的配置
            if not role.department_scope:
                role.department_scope = dept_scope
                logger.info(f"已设置角色 {role_name} 的 department_scope 默认值: {dept_scope}")
            if not role.work_type_scope:
                role.work_type_scope = work_scope
                logger.info(f"已设置角色 {role_name} 的 work_type_scope 默认值: {work_scope}")

    # 6. [新增 2026-11-05] 标识总览权限收敛：仅品牌部员工与超级管理员保留
    _enforce_signage_overview_brand_only(db)

    db.flush()


# ==================== 用户角色完整性校验（每次启动执行） ====================

# 旧版角色名 → 正确角色名映射
_LEGACY_ROLE_MAP = {
    "admin": "admin_manager",
    "super_admin": "admin_manager",
    "department_head": "dept_manager",
}


def _validate_all_user_roles(db: Session):
    """[改进] 每次启动校验所有用户的 role 字段，自动修正脏数据。
    
    当用户 role 字段值与 roles 表不匹配时，user.role_obj 为 None，
    has_permission() 始终返回 False，用户失去所有权限。
    此函数在每次启动时扫描并修正，作为数据库层面的最后保障。
    """
    from app.models.user import User as UserModel

    # 获取所有有效角色名
    valid_role_names = {r.name for r in db.query(Role).all()}
    if not valid_role_names:
        logger.warning("角色表为空，跳过用户角色校验")
        return

    all_users = db.query(UserModel).all()
    fixed_count = 0
    orphan_count = 0

    for u in all_users:
        if u.role not in valid_role_names:
            # 检查是否为已知旧版值
            if u.role in _LEGACY_ROLE_MAP:
                corrected = _LEGACY_ROLE_MAP[u.role]
                logger.warning(
                    "启动时自动修正用户角色: employee_id=%s, '%s' → '%s'",
                    u.employee_id, u.role, corrected,
                )
                u.role = corrected
                correct_role = db.query(Role).filter(Role.name == corrected).first()
                if correct_role:
                    u.role_id = correct_role.id
                fixed_count += 1
            else:
                # 既不是有效值也不是已知旧版值 — 保持原样，仅计数
                # [修正 2026-09-19] 原为循环内 logger.error（逐用户一条）。
                # 按规范「禁止在循环中打 ERROR」+「同一问题只记录一次」，
                # 改为循环内 DEBUG 记录明细、循环外按总数汇总一条 WARN。
                logger.debug(
                    "发现孤立角色名: employee_id=%s, role='%s'（不在 roles 表中）",
                    u.employee_id, u.role,
                )
                orphan_count += 1

    if fixed_count > 0:
        db.flush()
        logger.info("已自动修正 %d 个用户的角色名", fixed_count)
    if orphan_count > 0:
        # [修正 2026-09-19] ERROR → WARN：这是**脏数据自愈流程的输出**（启动时扫描发现），
        # 不是程序启动失败或核心组件故障，且不会自行扩散；打 ERROR 会在每次启动时
        # 触发告警。保留醒目文案，但降级避免告警噪音。
        logger.warning(
            "发现 %d 个用户使用了数据库中不存在的角色名，这些用户将没有任何权限！"
            "请立即通过管理界面修正这些用户的角色。", orphan_count,
        )


def sync_valid_role_names(db: Session) -> None:
    """[改进] 将当前有效角色名同步到 User 模型的 ORM 校验器（幂等、可重复调用）。
    
    这确保 @validates('role') 在 ORM 层拦截无效角色名写入。

    [修复 2026-09-10] 除启动时调用外，**角色新建/删除后也必须调用**
    （已在 role_service.create_role / delete_role 内自动调用），
    同时 user_service 在创建/修改用户前会再同步一次兜底。
    否则本次运行内新角色的名称不在校验集合中，给用户分配该角色会被
    @validates 误判为「无效角色名」，必须重启才生效。
    """
    from app.models.user import set_valid_role_names
    valid_names = {r.name for r in db.query(Role).all()}
    set_valid_role_names(valid_names)
    # [修正 2026-09-19] INFO → DEBUG：本函数在每次新建/修改用户与角色时都会被调用，
    # 属高频内部同步动作，且角色名清单较长（会独占一整行）。
    # 排查时如需确认同步结果，把日志级别调到 DEBUG 即可。
    logger.debug("已同步 %d 个有效角色名到 ORM 校验器: %s", len(valid_names), sorted(valid_names))
