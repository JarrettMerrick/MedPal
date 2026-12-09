# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""协作需求导出与月度成本汇总

[新增 2026-09-30]
- `build_tasks_workbook`：任务清单 + 采购明细 + 安装明细（三个工作表）
- `build_monthly_workbook` / `monthly_report`：按月汇总安装完成情况与成本

金额口径（已与需求确认）：
- 采购明细按原始需求不含金额；因此月度成本汇总以**安装结算金额**为口径；
- 无 task.view_amount 权限时，导出的金额列会被整体剔除（表头与数据都不出现），
  而不是导出空列 —— 避免"看起来有金额字段但全是空"的误读。
"""

import io
import logging
from collections import defaultdict
from datetime import datetime

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from sqlalchemy.orm import Session

from app.models.task import (
    STATUS_LABELS, TASK_TYPE_LABELS, DesignTask, DesignTaskInstallItem,
    DesignTaskPurchaseItem,
)
from app.services.task_schedule import (
    URGENCY_LABELS, collect_stats, compute_urgency, estimate_finish, is_overdue,
    queue_sort_key, workdays_left,
)
from app.services.task_service import _user_names, round2

logger = logging.getLogger(__name__)

HEADER_FILL = PatternFill("solid", fgColor="DCE6F1")
HEADER_FONT = Font(bold=True)
CENTER = Alignment(horizontal="center", vertical="center")


def _write_header(ws, headers: list[str]) -> None:
    ws.append(headers)
    for index, _ in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=index)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = CENTER
    ws.freeze_panes = "A2"


def _autofit(ws, max_width: int = 40) -> None:
    for column in ws.columns:
        length = max(len(str(cell.value or "")) for cell in column)
        ws.column_dimensions[get_column_letter(column[0].column)].width = min(
            max(10, length + 2), max_width,
        )


def _task_rows(db: Session, tasks: list[DesignTask], stats: dict, include_amount: bool):
    """任务清单行（含排期序号、紧急度、预计完成日期；金额按权限决定是否输出）"""
    order = {}
    queued = sorted((t for t in tasks if t.status == "queued"), key=queue_sort_key)
    for index, task in enumerate(queued, start=1):
        order[task.id] = index

    ids = {t.applicant_user_id for t in tasks} | {t.purchase_owner for t in tasks}
    ids |= {t.creator_user_id for t in tasks} | {t.owner_user_id for t in tasks}
    names = _user_names(db, [i for i in ids if i])

    rows = sorted(
        tasks,
        key=lambda t: (
            t.status == "cancelled",      # 作废的排最后
            t.status == "installed",      # 已完成次之
            queue_sort_key(t),
        ),
    )

    headers = [
        "排期序号", "需求编号", "需求类型", "需求标题", "状态", "紧急度", "需求时间", "剩余工作日",
        "是否逾期", "项目负责人", "申请人", "录入人", "采购单号", "采购负责人",
        "计划完成日期", "预计完成日期", "预计来源", "生成时间", "备注",
    ]
    if include_amount:
        headers.append("安装总价")

    data = []
    for task in rows:
        seq = order.get(task.id)
        estimate_date, estimated = estimate_finish(task, seq, stats)
        urgency = compute_urgency(task.created_at, task.demand_date)
        left = workdays_left(task)
        row = [
            seq or "",
            task.oa_no,
            # [新增 2026-10-05] 类型与项目负责人独立成列
            TASK_TYPE_LABELS.get(task.task_type or "", "未指定"),
            task.title,
            STATUS_LABELS.get(task.status, task.status),
            URGENCY_LABELS.get(urgency, urgency),
            task.demand_date.strftime("%Y-%m-%d") if task.demand_date else "无",
            left if left is not None else "",
            "是" if is_overdue(task) else "",
            names.get(task.owner_user_id or "", task.owner_user_id or ""),
            names.get(task.applicant_user_id or "", task.applicant_user_id or ""),
            names.get(task.creator_user_id or "", task.creator_user_id or ""),
            # [调整 2026-11-03] 导出优先物资需求单号，兼容历史采购单号
            task.material_req_no or task.purchase_no or "",
            names.get(task.purchase_owner or "", task.purchase_owner or ""),
            task.planned_finish_date.strftime("%Y-%m-%d") if task.planned_finish_date else "",
            estimate_date.strftime("%Y-%m-%d") if estimate_date else "",
            "系统估算" if estimated else ("手工填写" if estimate_date else ""),
            task.created_at.strftime("%Y-%m-%d %H:%M") if task.created_at else "",
            task.remark or "",
        ]
        if include_amount:
            row.append(round2(task.install_total) if task.install_total is not None else "")
        data.append(row)
    return headers, data


def build_tasks_workbook(
    db: Session, tasks: list[DesignTask], *, include_amount: bool,
) -> io.BytesIO:
    """任务清单 + 采购明细 + 安装明细 三个工作表"""
    stats = collect_stats(db)

    wb = Workbook()
    ws = wb.active
    ws.title = "任务清单"
    headers, rows = _task_rows(db, tasks, stats, include_amount)
    _write_header(ws, headers)
    for row in rows:
        ws.append(row)
    _autofit(ws)

    # 采购明细
    ws_purchase = wb.create_sheet("采购明细")
    _write_header(ws_purchase, ["需求编号", "需求标题", "采购单号", "采购负责人", "采购项目", "规格", "工艺", "数量", "备注"])
    task_ids = [t.id for t in tasks]
    if task_ids:
        owner_ids = {t.purchase_owner for t in tasks if t.purchase_owner}
        names = _user_names(db, list(owner_ids))
        by_id = {t.id: t for t in tasks}
        rows = (
            db.query(DesignTaskPurchaseItem)
            .filter(DesignTaskPurchaseItem.task_id.in_(task_ids))
            .order_by(DesignTaskPurchaseItem.task_id, DesignTaskPurchaseItem.sort_order)
            .all()
        )
        for item in rows:
            task = by_id.get(item.task_id)
            if task is None:
                continue
            ws_purchase.append([
                task.oa_no, task.title, task.material_req_no or task.purchase_no or "",
                names.get(task.purchase_owner or "", task.purchase_owner or ""),
                item.item_name, item.spec or "", item.craft or "",
                item.quantity if item.quantity is not None else "", item.remark or "",
            ])
    _autofit(ws_purchase)

    # 安装明细
    ws_install = wb.create_sheet("安装明细")
    install_headers = ["需求编号", "需求标题", "安装项目", "数量", "备注"]
    if include_amount:
        install_headers[3:3] = ["单价", "金额"]
    _write_header(ws_install, install_headers)
    if task_ids:
        by_id = {t.id: t for t in tasks}
        rows = (
            db.query(DesignTaskInstallItem)
            .filter(DesignTaskInstallItem.task_id.in_(task_ids))
            .order_by(DesignTaskInstallItem.task_id, DesignTaskInstallItem.sort_order)
            .all()
        )
        for item in rows:
            task = by_id.get(item.task_id)
            if task is None:
                continue
            row = [task.oa_no, task.title]
            if include_amount:
                row += [round2(item.unit_price), round2(item.amount)]
            row += [item.quantity if item.quantity is not None else "", item.remark or ""]
            ws_install.append(row)
    _autofit(ws_install)

    stream = io.BytesIO()
    wb.save(stream)
    stream.seek(0)
    return stream


def monthly_report(db: Session, year: int, *, include_amount: bool) -> dict:
    """按月汇总安装完成情况（JSON，供页面表格与 Excel 共用）。

    统计口径：以「已安装完成」任务的 installed_at 所在月份归集 —— 未完成的任务
    不计入成本（采购/安装可能跨月，落在此处的金额才代表当月实际发生）。
    """
    start = datetime(year, 1, 1)
    end = datetime(year + 1, 1, 1)
    tasks = (
        db.query(DesignTask)
        .filter(
            DesignTask.status == "installed",
            DesignTask.installed_at >= start,
            DesignTask.installed_at < end,
        )
        .all()
    )

    months: dict[int, dict] = {
        m: {"month": m, "task_count": 0, "item_count": 0, "install_total": 0.0}
        for m in range(1, 13)
    }
    item_summary: dict[str, dict] = defaultdict(lambda: {"quantity": 0.0, "amount": 0.0, "task_count": 0})

    task_ids = [t.id for t in tasks]
    items = []
    if task_ids:
        items = (
            db.query(DesignTaskInstallItem)
            .filter(DesignTaskInstallItem.task_id.in_(task_ids))
            .all()
        )
    items_by_task: dict[int, list] = defaultdict(list)
    for item in items:
        items_by_task[item.task_id].append(item)

    for task in tasks:
        month = task.installed_at.month
        months[month]["task_count"] += 1
        task_rows = items_by_task.get(task.id, [])
        months[month]["item_count"] += len(task_rows)
        if include_amount:
            months[month]["install_total"] += float(task.install_total or 0)
        for item in task_rows:
            entry = item_summary[item.item_name]
            entry["quantity"] += float(item.quantity or 0)
            if include_amount:
                entry["amount"] += float(item.amount or 0)
            entry["task_count"] += 1

    month_list = []
    for month in range(1, 13):
        row = dict(months[month])
        row["install_total"] = round2(row["install_total"]) if include_amount else None
        month_list.append(row)

    total = {
        "task_count": sum(m["task_count"] for m in month_list),
        "item_count": sum(m["item_count"] for m in month_list),
        "install_total": (
            round2(sum(float(m["install_total"] or 0) for m in month_list)) if include_amount else None
        ),
    }
    items_out = [
        {
            "item_name": name,
            "quantity": round(float(value["quantity"]), 2),
            "amount": round2(value["amount"]) if include_amount else None,
            "count": value["task_count"],
        }
        for name, value in sorted(item_summary.items(), key=lambda kv: -kv[1]["amount"])
    ]
    return {
        "year": year,
        "months": month_list,
        "total": total,
        "items": items_out,
        "amount_visible": include_amount,
    }


def build_monthly_workbook(db: Session, year: int, *, include_amount: bool) -> io.BytesIO:
    """月度成本汇总表（两个工作表：按月汇总 / 按安装项目汇总）"""
    report = monthly_report(db, year, include_amount=include_amount)

    wb = Workbook()
    ws = wb.active
    ws.title = "按月汇总"
    headers = [f"{year} 年月份", "完成安装任务数", "安装明细行数"]
    if include_amount:
        headers.append("安装金额合计")
    _write_header(ws, headers)
    for row in report["months"]:
        line = [f"{row['month']} 月", row["task_count"], row["item_count"]]
        if include_amount:
            line.append(row["install_total"])
        ws.append(line)
    tail = ["合计", report["total"]["task_count"], report["total"]["item_count"]]
    if include_amount:
        tail.append(report["total"]["install_total"])
    ws.append(tail)
    _autofit(ws)

    ws_items = wb.create_sheet("按安装项目汇总")
    item_headers = ["安装项目", "出现次数", "数量合计"]
    if include_amount:
        item_headers.append("金额合计")
    _write_header(ws_items, item_headers)
    for row in report["items"]:
        line = [row["item_name"], row["count"], row["quantity"]]
        if include_amount:
            line.append(row["amount"])
        ws_items.append(line)
    _autofit(ws_items)

    stream = io.BytesIO()
    wb.save(stream)
    stream.seek(0)
    return stream
