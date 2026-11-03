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
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import (
    PERM_FILE_VIEW, PERM_TASK_CREATE, PERM_TASK_DELETE, PERM_TASK_EDIT, PERM_TASK_INSTALL,
    PERM_TASK_PURCHASE, PERM_TASK_STATUS, PERM_TASK_VIEW, PERM_TASK_VIEW_AMOUNT,
    TASK_MANAGER_PERMS, get_current_user, has_permission, is_task_manager,
    require_any_permission, require_feature_enabled, require_permission,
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
        None, description="任务类型：signage 标识 / floorplan 平面 / photo 拍摄 / promotion 宣传",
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
    current_user: User = Depends(require_any_permission(*TASK_MANAGER_PERMS)),
    db: Session = Depends(get_db),
):
    """月度成本汇总（金额列按 task.view_amount 权限决定是否返回）"""
    include_amount = has_permission(current_user, PERM_TASK_VIEW_AMOUNT)
    return task_export_service.monthly_report(db, year, include_amount=include_amount)


@router.get("/report/monthly/export")
def export_monthly_report(
    year: int = Query(..., ge=2000, le=2100),
    current_user: User = Depends(require_any_permission(*TASK_MANAGER_PERMS)),
    db: Session = Depends(get_db),
):
    """导出月度成本汇总表（Excel）"""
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
    task_type: str | None = Query(None, description="任务类型：signage / floorplan / photo / promotion"),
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
    current_user: User = Depends(require_permission(PERM_TASK_STATUS)),
    db: Session = Depends(get_db),
):
    """状态流转（跳步 / 回退 / 作废 / 恢复）"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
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
    """单独保存采购信息（不改变状态）"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    task_service.save_purchase(db, task, payload, current_user, get_client_ip(request))
    db.commit()
    return {"message": "采购信息已保存"}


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
    return {
        "id": record.id, "file_name": record.file_name, "file_path": record.file_path,
        "purpose": record.purpose,
        "message": "审核截图已上传" if record.purpose == "review_shot" else "附件已上传",
    }


# [调整 2026-11-03] 挂 MFRP 功能开关：开关关闭时该接口与「外网同步」入口一起失效（403）
@router.patch("/{task_id}/external-visible", dependencies=[Depends(require_feature_enabled("mfrp"))])
def set_task_external_visible(
    task_id: int,
    payload: dict,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_EDIT)),
    db: Session = Depends(get_db),
):
    """[新增 2026-10-30] 设置需求是否随 baseline 共享到外网。"""
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    task.external_visible = bool(payload.get("visible"))
    db.commit()
    try:
        from app.services.audit_service import record_audit
        record_audit(
            db, "task_external_visible", current_user.employee_id,
            detail=f"task={task.oa_no}, visible={task.external_visible}",
            target=str(task.id), ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略）", exc_info=True)
    return {"id": task.id, "external_visible": bool(task.external_visible)}


# [调整 2026-11-03] 同上：附件级共享标记同样归 MFRP 开关管
@router.patch("/{task_id}/attachments/{attachment_id}/external-visible", dependencies=[Depends(require_feature_enabled("mfrp"))])
def set_attachment_external_visible(
    task_id: int,
    attachment_id: int,
    payload: dict,
    request: Request,
    current_user: User = Depends(require_permission(PERM_TASK_EDIT)),
    db: Session = Depends(get_db),
):
    """[新增 2026-10-30] 设置附件是否允许随 baseline 下发到外网。

    只有普通附件（purpose=attachment）可外发；审核聊天截图永不下发。
    """
    task = task_service.require_task_access(
        db, current_user, db.query(DesignTask).filter(DesignTask.id == task_id).first(),
    )
    item = next((row for row in task.attachments if row.id == attachment_id), None)
    if not item:
        raise HTTPException(status_code=404, detail="附件不存在")
    if (item.purpose or "attachment") != "attachment":
        raise HTTPException(status_code=400, detail="审核截图不允许外发")
    item.external_visible = bool(payload.get("visible"))
    db.commit()
    try:
        from app.services.audit_service import record_audit
        record_audit(
            db, "task_attachment_external_visible", current_user.employee_id,
            detail=f"task={task.oa_no}, attachment={item.file_name}, visible={item.external_visible}",
            target=str(task.id), ip_address=get_client_ip(request),
        )
        db.commit()
    except Exception:
        logger.warning("旁路操作失败（已忽略）", exc_info=True)
    return {"id": item.id, "external_visible": bool(item.external_visible)}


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
