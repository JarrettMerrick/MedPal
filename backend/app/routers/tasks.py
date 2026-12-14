# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""协作需求排期接口

[新增 2026-09-30] 权限与可见性（两层）：

    权限点（角色级）
        task.view        查看（默认全员；接口入口）
        task.create      录入 / task.edit 编辑 / task.status 状态流转
        task.purchase    采购信息 / task.install 安装结算
        task.view_amount 查看金额（无此权限时响应中不含任何金额字段）
        task.delete      删除任务

    数据可见性（接口内部）
        品牌部（有任一任务管理权限）→ 全部任务
        其余 → 仅与本人账号关联的任务（申请人 / 相关人）

排期序号 seq 由**全部「排队中」任务**计算后按可见性返回：申请人看到的
"第 N 位"必须是真实队列位置，而不是"在我自己的任务里排第几"。
"""

import logging
import os
import shutil
import uuid
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import (
    PERM_FILE_VIEW, PERM_TASK_CREATE, PERM_TASK_DELETE, PERM_TASK_EDIT, PERM_TASK_INSTALL,
    PERM_TASK_PURCHASE, PERM_TASK_STATUS, PERM_TASK_VIEW, PERM_TASK_VIEW_AMOUNT,
    get_current_user, has_permission, is_task_manager,
    require_any_permission, require_permission,
)
from app.models.task import (
    ACTIVE_STATUSES, STATUS_CANCELLED, STATUS_INSTALLED, STATUS_LABELS, STATUS_QUEUED,
    DesignTask, DesignTaskMember,
)
from app.models.user import User
from app.schemas.task import (
    InstallIn, PurchaseIn, TaskCreateIn, TaskFileRefIn, TaskStatusIn, TaskUpdateIn,
)
from app.services import task_export_service, task_service
from app.services.task_schedule import (
    URGENCY_LABELS, collect_stats, compute_urgency, estimate_finish, estimate_hint,
    is_overdue, queue_sort_key,
)
from app.utils import get_client_ip

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/tasks", tags=["协作需求"])

# [新增 2026-10-20] 列表页顶部页签允许的分组取值
TASK_STATUS_GROUPS = ("all", "active", "completed", "cancelled")

# 列表排序：排队 → 进行中（含待采购/采购中）→ 任务完成 → 已作废；组内按排期顺序
_STATUS_GROUP = {
    STATUS_QUEUED: 0,
    **{status: 1 for status in ACTIVE_STATUSES},
}


def _group_order(task: DesignTask) -> int:
    if task.status in _STATUS_GROUP:
        return _STATUS_GROUP[task.status]
    if task.status == STATUS_INSTALLED:
        return 3
    if task.status == STATUS_CANCELLED:
        return 4
    return 2


def _queue_seq_map(db: Session) -> dict[int, int]:
    """全量「排队中」任务的序号表（不按可见性裁剪，保证序号真实）"""
    queued = db.query(DesignTask).filter(DesignTask.status == STATUS_QUEUED).all()
    queued.sort(key=queue_sort_key)
    return {task.id: index + 1 for index, task in enumerate(queued)}


def _queue_fields(task: DesignTask, seq_map: dict[int, int]) -> dict:
    """排队任务附加字段：前方还有多少个任务正在排队。

    [调整 2026-10-20] 排队号（queue_no）改为建单时落库，由 task_to_dict 统一输出，
    这里只补动态的队列位置差：
        「前方还有」= 当前队列位置 - 1（seq 由全量排队任务计算，不按可见性裁剪），
    保证申请人看到的是真实排队人数，而不是"在我自己的任务里排第几"。
    """
    if task.status != STATUS_QUEUED:
        return {}
    seq = seq_map.get(task.id) or 1
    return {"queue_ahead": max(seq - 1, 0)}


@router.get("")
def list_tasks(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200),
    status: str | None = Query(None, description="状态筛选"),
    # [新增 2026-10-20] 顶部页签：all 全部 / active 未完成 / completed 已完成 / cancelled 已作废
    status_group: str | None = Query(None, description="状态分组：all / active / completed / cancelled"),
    urgency: str | None = Query(None, description="紧急度筛选：critical / urgent / normal"),
    overdue: bool | None = Query(None, description="是否只看已逾期"),
    applicant: str | None = Query(None, description="申请人账号"),
    owner: str | None = Query(None, description="项目负责人账号（品牌部员工）"),
    task_type: str | None = Query(
        None,
        description="需求类型：signage 标识标牌 / floorplan 平面设计 / photo 视频拍摄 / promotion 文案发表",
    ),
    keyword: str | None = Query(None, description="需求编号 / 标题关键字"),
    demand_from: str | None = Query(None, description="需求时间起（含）"),
    demand_to: str | None = Query(None, description="需求时间止（不含）"),
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """任务列表（分页 + 筛选 + 排期序号 + 紧急度 + 预计完成日期）"""
    if status and status not in STATUS_LABELS:
        raise HTTPException(status_code=400, detail=f"未知状态: {status}")
    if status_group and status_group not in TASK_STATUS_GROUPS:
        raise HTTPException(status_code=400, detail=f"未知状态分组: {status_group}")

    tasks = task_service.fetch_tasks(
        db, current_user, status=status, status_group=status_group,
        urgency=urgency, overdue=overdue,
        applicant=applicant, owner=owner, task_type=task_type,
        keyword=keyword, demand_from=demand_from, demand_to=demand_to,
    )
    tasks.sort(key=lambda t: (_group_order(t), queue_sort_key(t)))

    total = len(tasks)
    start = (page - 1) * page_size
    page_tasks = tasks[start:start + page_size]

    stats = collect_stats(db)
    seq_map = _queue_seq_map(db)
    include_amount = has_permission(current_user, PERM_TASK_VIEW_AMOUNT)

    # 关联人数（列表展示用，一次聚合查询，避免逐条 count）
    ids = [t.id for t in page_tasks]
    counts: dict[int, int] = {}
    if ids:
        rows = (
            db.query(DesignTaskMember.task_id)
            .filter(DesignTaskMember.task_id.in_(ids))
            .all()
        )
        for (task_id,) in rows:
            counts[task_id] = counts.get(task_id, 0) + 1

    items = []
    for task in page_tasks:
        item = task_service.task_to_dict(
            db, task, seq=seq_map.get(task.id), stats=stats, include_amount=include_amount,
        )
        item.update(_queue_fields(task, seq_map))
        item["member_count"] = counts.get(task.id, 0)
        items.append(item)

    return {
        "items": items,
        "total": total,
        "page": page,
        "page_size": page_size,
        "estimate_hint": estimate_hint(stats),
        "amount_visible": include_amount,
    }


@router.get("/dashboard")
def task_dashboard(
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """工作台卡片数据：我的任务（按排期顺序取前 5）+ 品牌部概览计数。"""
    visible = task_service.fetch_tasks(db, current_user)
    stats = collect_stats(db)
    seq_map = _queue_seq_map(db)
    include_amount = has_permission(current_user, PERM_TASK_VIEW_AMOUNT)

    ordered = sorted(visible, key=lambda t: (_group_order(t), queue_sort_key(t)))
    mine = []
    for task in ordered[:5]:
        item = task_service.task_to_dict(
            db, task, seq=seq_map.get(task.id), stats=stats, include_amount=include_amount,
        )
        item.update(_queue_fields(task, seq_map))
        mine.append(item)

    overview = None
    if is_task_manager(current_user):
        all_tasks = db.query(DesignTask).all()
        open_tasks = [t for t in all_tasks if t.status not in (STATUS_INSTALLED, STATUS_CANCELLED)]
        overview = {
            "queued": sum(1 for t in all_tasks if t.status == STATUS_QUEUED),
            "active": sum(1 for t in all_tasks if t.status in ACTIVE_STATUSES),
            "purchasing": sum(1 for t in all_tasks if t.status == "purchasing"),
            "installed": sum(1 for t in all_tasks if t.status == STATUS_INSTALLED),
            "critical": sum(
                1 for t in open_tasks if compute_urgency(t.created_at, t.demand_date) == "critical"
            ),
            "overdue": sum(1 for t in open_tasks if is_overdue(t)),
            "open_total": len(open_tasks),
        }

    return {
        "mine": {"items": mine, "total": len(visible)},
        "overview": overview,
        "estimate_hint": estimate_hint(stats),
    }


@router.get("/member-options")
def member_options(
    keyword: str | None = Query(None, description="工号 / 姓名关键字"),
    limit: int = Query(50, ge=1, le=200),
    current_user: User = Depends(require_any_permission(PERM_TASK_CREATE, PERM_TASK_EDIT)),
    db: Session = Depends(get_db),
):
    """关联账号候选列表（仅返回工号/姓名/科室，避免为录入任务开放 user.view）。

    说明：任务录入需要"选择系统内已存在的账号"，但给品牌部开放「用户管理」权限
    会连带看到账号状态、角色等管理信息，超出需要；这里单独提供一个最小字段的
    候选接口，权限点限定为 task.create / task.edit。
    """
    query = db.query(User).filter(User.is_active.is_(True))
    if keyword:
        like = f"%{keyword.strip()}%"
        query = query.filter((User.employee_id.like(like)) | (User.name.like(like)))
    users = query.order_by(User.employee_id.asc()).limit(limit).all()
    return [
        {
            "employee_id": u.employee_id,
            "name": u.name,
            "department": getattr(u, "department", None),
        }
        for u in users
    ]


@router.get("/owner-options")
def owner_options(
    keyword: str | None = Query(None, description="工号 / 姓名关键字"),
    limit: int = Query(200, ge=1, le=500),
    current_user: User = Depends(require_any_permission(PERM_TASK_CREATE, PERM_TASK_EDIT)),
    db: Session = Depends(get_db),
):
    """项目负责人候选：**全部启用账号**（不限角色）。

    [调整 2026-10-05] 原实现只返回「品牌部员工」角色的账号。实际使用中负责人可能
    是任何在岗人员（跨科室协作、院领导本人等），按角色限定会让"派活"变成
    "先改角色才能派活"。角色的职责是决定权限，不该决定谁能被指派。

    候选范围变大后前端改为服务端搜索（keyword），否则一次返回全院账号既慢又吵。
    与 /member-options 一样只暴露最小字段（工号 / 姓名 / 科室）。
    """
    query = db.query(User).filter(User.is_active.is_(True))
    if keyword:
        like = f"%{keyword.strip()}%"
        query = query.filter((User.employee_id.like(like)) | (User.name.like(like)))
    rows = query.order_by(User.employee_id.asc()).limit(limit).all()
    return [
        {
            "employee_id": item.employee_id,
            "name": item.name,
            "department": getattr(item, "department", None),
        }
        for item in rows
    ]


@router.get("/purchaser-options")
def purchaser_options(
    keyword: str | None = Query(None, description="工号 / 姓名关键字"),
    limit: int = Query(200, ge=1, le=500),
    current_user: User = Depends(require_any_permission(PERM_TASK_PURCHASE, PERM_TASK_EDIT)),
    db: Session = Depends(get_db),
):
    """采购负责人候选：**仅限拥有「采购职能」角色**的在岗账号。

    [新增 2026-10-17] 与项目负责人（全量账号）不同，采购负责人是明确岗位：
    需求进入采购环节后由该角色填写采购单与验收结算，因此候选范围由角色决定。
    一人可有多个角色，这里按 user_roles 判断，附加了采购职能的账号同样会出现。

    只暴露最小字段（工号 / 姓名 / 科室），避免把账号管理信息带出。
    """
    from app.dependencies import role_members_filter
    from app.services.role_initializer import PURCHASER_ROLE_NAME

    query = db.query(User).filter(
        User.is_active.is_(True),
        role_members_filter(db, PURCHASER_ROLE_NAME),
    )
    if keyword:
        like = f"%{keyword.strip()}%"
        query = query.filter((User.employee_id.like(like)) | (User.name.like(like)))
    rows = query.order_by(User.employee_id.asc()).limit(limit).all()
    return [
        {
            "employee_id": item.employee_id,
            "name": item.name,
            "department": getattr(item, "department", None),
        }
        for item in rows
    ]


@router.get("/report/monthly")
def monthly_report(
    year: int = Query(..., ge=2000, le=2100),
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """月度成本汇总（仅品牌部员工与超级管理员；金额列按 task.view_amount 决定是否返回）"""
    if not is_task_manager(current_user):
        raise HTTPException(status_code=403, detail="仅品牌部员工与超级管理员可查看月度汇总")
    include_amount = has_permission(current_user, PERM_TASK_VIEW_AMOUNT)
    return task_export_service.monthly_report(db, year, include_amount=include_amount)


@router.get("/report/monthly/export")
def export_monthly_report(
    year: int = Query(..., ge=2000, le=2100),
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """导出月度成本汇总表（仅品牌部员工与超级管理员）"""
    if not is_task_manager(current_user):
        raise HTTPException(status_code=403, detail="仅品牌部员工与超级管理员可导出月度汇总")
    include_amount = has_permission(current_user, PERM_TASK_VIEW_AMOUNT)
    stream = task_export_service.build_monthly_workbook(db, year, include_amount=include_amount)
    filename = f"协作需求月度汇总_{year}.xlsx"
    return StreamingResponse(
        stream,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
    )


@router.get("/export")
def export_tasks(
    status: str | None = Query(None),
    status_group: str | None = Query(None, description="状态分组：all / active / completed / cancelled"),
    urgency: str | None = Query(None),
    overdue: bool | None = Query(None),
    keyword: str | None = Query(None),
    task_type: str | None = Query(None, description="需求类型：signage / floorplan / photo / promotion"),
    applicant: str | None = Query(None, description="申请人账号"),
    owner: str | None = Query(None, description="项目负责人账号"),
    demand_from: str | None = Query(None, description="需求时间起（含当天）"),
    demand_to: str | None = Query(None, description="需求时间止（含当天）"),
    created_from: str | None = Query(None, description="生成时间起（北京时间，含当天）"),
    created_to: str | None = Query(None, description="生成时间止（北京时间，含当天）"),
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """导出任务清单（含采购 / 安装明细；金额列按权限决定是否包含）。

    [调整 2026-10-20] 导出入口由「协作需求列表页」迁至「数据管理 → 协作需求导出」，
    并补齐筛选条件：任务类型 / 申请人 / 负责人 / 需求时间区间 / 生成时间区间。
    """
    if status_group and status_group not in TASK_STATUS_GROUPS:
        raise HTTPException(status_code=400, detail=f"未知状态分组: {status_group}")
    tasks = task_service.fetch_tasks(
        db, current_user, status=status, status_group=status_group,
        urgency=urgency, overdue=overdue,
        keyword=keyword, task_type=task_type, applicant=applicant, owner=owner,
        demand_from=demand_from, demand_to=demand_to,
        created_from=created_from, created_to=created_to,
    )
    include_amount = has_permission(current_user, PERM_TASK_VIEW_AMOUNT)
    stream = task_export_service.build_tasks_workbook(db, tasks, include_amount=include_amount)
    filename = "协作需求清单.xlsx"
    return StreamingResponse(
        stream,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
    )


@router.get("/{task_id}")
def get_task(
    task_id: int,
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """任务详情（含时间线、关联人、采购与安装明细、附件）"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    stats = collect_stats(db)
    seq_map = _queue_seq_map(db)
    data = task_service.task_to_dict(
        db, task, seq=seq_map.get(task.id), stats=stats,
        include_amount=has_permission(current_user, PERM_TASK_VIEW_AMOUNT),
        include_detail=True,
    )
    # [新增 2026-10-20] 详情页同样展示前方排队数（排队号由 task_to_dict 直接输出）
    data.update(_queue_fields(task, seq_map))
    return data


@router.post("")
def create_task(
    payload: TaskCreateIn,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_CREATE)),
    db: Session = Depends(get_db),
):
    """新增需求"""
    task = task_service.create_task(db, payload, current_user, get_client_ip(request))
    db.commit()
    db.refresh(task)
    return {"id": task.id, "oa_no": task.oa_no, "message": "需求已提交并生成排期"}


@router.put("/{task_id}")
def update_task(
    task_id: int,
    payload: TaskUpdateIn,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_EDIT)),
    db: Session = Depends(get_db),
):
    """编辑需求基础信息"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    task_service.update_task(db, task, payload, current_user, get_client_ip(request))
    db.commit()
    return {"message": "已保存"}


@router.post("/{task_id}/status")
def change_status(
    task_id: int,
    payload: TaskStatusIn,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """状态流转（跳步 / 回退 / 作废 / 恢复）。

    [调整 2026-12-11] 开一条受控例外：**申请人**在需求处于「审核中」时，
    可以直接审核通过 / 退回（无需 task.status 权限），由 service 层再按申请人身份
    应用简化规则（免审核附件、免逐份判定）。其余流转仍要求 PERM_TASK_STATUS。
    """
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    if not has_permission(current_user, PERM_TASK_STATUS):
        is_applicant = (task.applicant_user_id or "") == current_user.employee_id
        if not (is_applicant and task.status == task_service.STATUS_REVIEWING):
            raise HTTPException(status_code=403, detail="无状态流转权限")
    task_service.change_status(db, task, payload, current_user, get_client_ip(request))
    db.commit()
    return {"message": f"状态已更新为「{STATUS_LABELS.get(task.status, task.status)}」"}


@router.put("/{task_id}/purchase")
def save_purchase(
    task_id: int,
    payload: PurchaseIn,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_PURCHASE)),
    db: Session = Depends(get_db),
):
    """[调整 2026-11-04] 采购信息禁止单独保存。

    现场规则：采购信息只允许在两个流转动作中填写——
      「提交采购单」（待下采购订单 → 采购处理中）
      「采购完成」（采购处理中 → 待验收）
    详情页不再提供编辑入口，这里同步拒绝，避免绕过流程改单价/明细/供应商。
    保留路由（而非直接删除）是为了让旧前端 / 调用方得到明确提示，而不是 404。
    """
    task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    raise HTTPException(
        status_code=400,
        detail="采购信息只能在「提交采购单」或「采购完成」时填写，不支持单独修改",
    )


@router.put("/{task_id}/install")
def save_install(
    task_id: int,
    payload: InstallIn,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_INSTALL)),
    db: Session = Depends(get_db),
):
    """单独保存安装结算明细（不改变状态）"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    task_service.save_install(db, task, payload, current_user, get_client_ip(request))
    db.commit()
    return {"message": "安装结算已保存"}


def _require_file_library_access(user: User) -> None:
    """关联文件库文件的前置校验。

    关联是一种"从文件库里挑文件"的动作，因此要求：
      - 具备文件库查看权限（file.view），或者
      - 属于品牌部（拥有任一任务管理权限）。
    说明：能"看到"关联（任务可见性即可）与能"下载"是两件事 ——
    下载走文件库自己的鉴权接口（file.view），无权限者点下载会被拒绝并提示。
    """
    if has_permission(user, PERM_FILE_VIEW) or is_task_manager(user):
        return
    raise HTTPException(
        status_code=403,
        detail="缺少文件库查看权限（file.view），无法关联设计文件；请联系管理员授予后重试",
    )


@router.post("/{task_id}/file-refs")
def add_task_file_refs(
    task_id: int,
    payload: TaskFileRefIn,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """关联文件库已有文件（附件来源之一：上传新文件 / 关联已有文件）"""
    _require_file_library_access(current_user)
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    added = task_service.add_file_refs(
        db, task, payload.file_ids, current_user, get_client_ip(request), payload.note,
    )
    db.commit()
    if added == 0:
        return {"message": "所选文件已全部关联，无需重复操作", "added": 0}
    return {"message": f"已关联 {added} 个文件", "added": added}


@router.delete("/{task_id}/file-refs/{ref_id}")
def delete_task_file_ref(
    task_id: int,
    ref_id: int,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """解除文件关联（不影响文件库中的文件本身）"""
    _require_file_library_access(current_user)
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    task_service.delete_file_ref(db, task, ref_id, current_user, get_client_ip(request))
    db.commit()
    return {"message": "已解除关联"}


@router.post("/{task_id}/attachments")
def upload_attachment(
    task_id: int,
    file: UploadFile = File(...),
    # [新增 2026-10-20] 用途：attachment 普通附件（默认）/ review_shot 审核聊天截图
    purpose: str = Form("attachment"),
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """上传附件（品牌部与任务关联人均可上传）。

    [调整 2026-10-20] 支持 purpose=review_shot 上传「审核聊天截图」（可选），
    与普通附件共用同一套落盘与鉴权，仅用途字段不同。
    """
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    record = task_service.save_attachment(db, task, file, current_user, purpose=purpose)
    db.commit()
    purpose_msg = {
        "review_shot": "审核截图已上传",
        "design_file": "设计文件已上传",
        "acceptance_image": "验收图片已上传",
    }.get(record.purpose, "附件已上传")
    return {
        "id": record.id, "file_name": record.file_name, "file_path": record.file_path,
        "purpose": record.purpose,
        "message": purpose_msg,
    }


# ── [新增 2026-11-04] 任务附件分片上传（断点续传 + 进度） ─────────────────
# 现场问题：大附件（设计源文件 / 视频）走一次性直传，网络抖动即整包重传。
# 方案：复用 UploadSession 表存会话，分片落 _chunks/{upload_id}/，complete 时按序合并。
TASK_ATTACHMENT_CHUNK_SIZE = 2 * 1024 * 1024  # 2MB / 片


def _task_attachment_chunks_dir(upload_id: str) -> str:
    from app.services.upload_service import UPLOAD_ROOT
    return os.path.join(UPLOAD_ROOT, "_chunks", upload_id)


def _get_task_upload_session(db: Session, task_id: int, upload_id: str):
    """取本任务的活跃上传会话（会话与任务绑定，防止跨任务续传）。"""
    from app.models.upload_session import UploadSession
    return (
        db.query(UploadSession)
        .filter(
            UploadSession.upload_id == upload_id,
            UploadSession.entity_type == "task",
            UploadSession.entity_id == str(task_id),
        )
        .first()
    )


@router.post("/{task_id}/attachments/init")
def init_attachment_chunked(
    task_id: int,
    file_name: str = Form(...),
    file_size: int = Form(...),
    purpose: str = Form("attachment"),
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """初始化分片上传会话（返回 upload_id / chunk_size / 已收分片）。"""
    from app.config import settings
    from app.models.upload_session import UploadSession
    from app.services.task_service import (
        ATTACHMENT_PURPOSES, ATTACHMENT_PURPOSE_REVIEW_SHOT,
        ACCEPTANCE_IMAGE_EXTENSIONS, REVIEW_SHOT_EXTENSIONS, TASK_ATTACHMENT_EXTENSIONS,
    )

    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    if purpose not in ATTACHMENT_PURPOSES:
        raise HTTPException(status_code=400, detail=f"未知的附件用途: {purpose}")
    # [新增 2026-11-04] 初始化即校验阶段与角色，避免传完才被拒（口径与 save_attachment_bytes 一致）
    task_service.assert_attachment_allowed(task, current_user, purpose)
    if file_size <= 0:
        raise HTTPException(status_code=400, detail="文件大小必须大于 0")
    # [调整 2026-11-04] 设计文件单独放宽到 300MB；其余附件沿用全局 20MB
    limit_mb = (
        settings.task_design_file_max_size_mb
        if purpose == "design_file"
        else settings.upload_max_size_mb
    )
    max_bytes = limit_mb * 1024 * 1024
    if file_size > max_bytes:
        raise HTTPException(
            status_code=400,
            detail=f"文件超过大小上限（{limit_mb}MB）",
        )
    ext = os.path.splitext(file_name)[1].lower()
    if ext not in TASK_ATTACHMENT_EXTENSIONS:
        allowed = "、".join(sorted(e.lstrip(".") for e in TASK_ATTACHMENT_EXTENSIONS))
        raise HTTPException(status_code=400, detail=f"不支持的文件类型，仅允许：{allowed}")
    if purpose == ATTACHMENT_PURPOSE_REVIEW_SHOT and ext not in REVIEW_SHOT_EXTENSIONS:
        raise HTTPException(status_code=400, detail="审核聊天截图仅支持 JPG / PNG / WebP 图片")
    if purpose == "acceptance_image" and ext not in ACCEPTANCE_IMAGE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="验收图片仅支持 JPG / PNG / WebP 图片")

    upload_id = str(uuid.uuid4())
    total_chunks = (file_size + TASK_ATTACHMENT_CHUNK_SIZE - 1) // TASK_ATTACHMENT_CHUNK_SIZE
    session = UploadSession(
        upload_id=upload_id,
        entity_type="task",
        entity_id=str(task_id),
        photo_type=purpose,
        original_filename=file_name[:255],
        file_size=file_size,
        chunk_size=TASK_ATTACHMENT_CHUNK_SIZE,
        total_chunks=total_chunks,
        received_chunks="[]",
        status="active",
    )
    db.add(session)
    db.commit()
    os.makedirs(_task_attachment_chunks_dir(upload_id), exist_ok=True)
    logger.info(
        "[task-attachment] init task=%s upload=%s size=%s chunks=%s purpose=%s",
        task.id, upload_id, file_size, total_chunks, purpose,
    )
    return {
        "upload_id": upload_id,
        "chunk_size": TASK_ATTACHMENT_CHUNK_SIZE,
        "total_chunks": total_chunks,
        "received_chunks": [],
    }


@router.get("/{task_id}/attachments/upload/{upload_id}")
def attachment_chunked_status(
    task_id: int,
    upload_id: str,
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """查询上传进度（断点续传用：返回已收分片索引）。"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    session = _get_task_upload_session(db, task.id, upload_id)
    if session is None:
        raise HTTPException(status_code=404, detail="上传会话不存在或已过期")
    received = session.get_received()
    return {
        "upload_id": session.upload_id,
        "chunk_size": session.chunk_size,
        "total_chunks": session.total_chunks,
        "received_chunks": received,
        "progress": int(len(received) / session.total_chunks * 100) if session.total_chunks else 0,
        "status": session.status,
    }


@router.post("/{task_id}/attachments/upload/{upload_id}/chunk/{chunk_index}")
async def upload_attachment_chunk(
    task_id: int,
    upload_id: str,
    chunk_index: int,
    file: UploadFile = File(...),
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """上传单个分片；已存在则跳过（幂等，支持断点续传）。"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    session = _get_task_upload_session(db, task.id, upload_id)
    if session is None or session.status != "active":
        raise HTTPException(status_code=404, detail="上传会话不存在或已结束")
    if chunk_index < 0 or chunk_index >= session.total_chunks:
        raise HTTPException(
            status_code=400,
            detail=f"分片索引 {chunk_index} 无效，范围 0-{session.total_chunks - 1}",
        )
    received = session.get_received()
    if chunk_index in received:
        return {
            "chunk_index": chunk_index, "status": "skipped",
            "received_chunks": received,
            "progress": int(len(received) / session.total_chunks * 100),
        }

    content = await file.read()
    directory = _task_attachment_chunks_dir(upload_id)
    os.makedirs(directory, exist_ok=True)
    with open(os.path.join(directory, f"{chunk_index:08d}.part"), "wb") as handle:
        handle.write(content)

    session.add_received(chunk_index)
    db.commit()
    received = session.get_received()
    return {
        "chunk_index": chunk_index, "status": "ok",
        "received_chunks": received,
        "progress": int(len(received) / session.total_chunks * 100),
    }


@router.post("/{task_id}/attachments/upload/{upload_id}/complete")
def complete_attachment_chunked(
    task_id: int,
    upload_id: str,
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """合并分片并落库为任务附件（设计文件同时登记文件库）。"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    session = _get_task_upload_session(db, task.id, upload_id)
    if session is None:
        raise HTTPException(status_code=404, detail="上传会话不存在或已过期")
    received = set(session.get_received())
    missing = [i for i in range(session.total_chunks) if i not in received]
    if missing:
        raise HTTPException(
            status_code=400,
            detail=f"仍有 {len(missing)} 个分片未上传（首个缺失：{missing[0]}）",
        )

    directory = _task_attachment_chunks_dir(upload_id)
    merged_path = os.path.join(directory, "__merged__.tmp")
    try:
        with open(merged_path, "wb") as target:
            for index in range(session.total_chunks):
                part = os.path.join(directory, f"{index:08d}.part")
                if not os.path.isfile(part):
                    raise HTTPException(status_code=400, detail=f"分片 {index} 缺失，请重新上传")
                with open(part, "rb") as source:
                    shutil.copyfileobj(source, target)
        with open(merged_path, "rb") as handle:
            content = handle.read()
    finally:
        shutil.rmtree(directory, ignore_errors=True)

    record = task_service.save_attachment_bytes(
        db, task, content, session.original_filename, None,
        current_user, purpose=session.photo_type,
    )
    session.status = "completed"
    db.commit()
    purpose_msg = {
        "review_shot": "审核截图已上传",
        "design_file": "设计文件已上传",
        "acceptance_image": "验收图片已上传",
    }.get(record.purpose, "附件已上传")
    logger.info(
        "[task-attachment] complete task=%s upload=%s size=%s",
        task.id, upload_id, len(content),
    )
    return {
        "id": record.id, "file_name": record.file_name, "file_path": record.file_path,
        "purpose": record.purpose, "message": purpose_msg,
    }


# [移除 2026-11-30] PATCH /{task_id}/external-visible 与
# PATCH /{task_id}/attachments/{attachment_id}/external-visible：
# 「MFRP 共享」标记随外网协作站下线一并移除。表字段 external_visible 保留（不删列），
# 仅不再有写入入口。


@router.delete("/{task_id}/attachments/{attachment_id}")
def delete_attachment(
    task_id: int,
    attachment_id: int,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_VIEW)),
    db: Session = Depends(get_db),
):
    """删除附件（上传人本人或品牌部）"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    record = next((a for a in task.attachments if a.id == attachment_id), None)
    if record is None:
        raise HTTPException(status_code=404, detail="附件不存在")
    if record.uploader_id != current_user.employee_id and not is_task_manager(current_user):
        raise HTTPException(status_code=403, detail="仅上传人本人或品牌部可删除附件")
    task_service.delete_attachment(db, task, attachment_id, current_user)
    db.commit()
    return {"message": "附件已删除"}


@router.delete("/{task_id}")
def delete_task(
    task_id: int,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_DELETE)),
    db: Session = Depends(get_db),
):
    """删除任务（仅限排队中且未产生流转的录入错误任务）"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    task_service.delete_task(db, task, current_user, get_client_ip(request))
    db.commit()
    return {"message": "需求已删除"}
