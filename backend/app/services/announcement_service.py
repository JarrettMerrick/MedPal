# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""系统公告业务逻辑（登录弹窗 / 历史查阅 / 管理员维护）。

[新增 2026-10-20] 关键规则：
1. 登录弹窗只取**最新一条**公告（多条未读也只弹最新一条）；
2. 已读（read_at 非空）不再弹出；
3. 勾选「下次不再显示」后，按正文指纹判断：内容未变不再弹出，内容更新后重新弹出；
4. 编辑/删除公告**不改** published_at，也不产生任何站内信/提醒；
5. 新建公告正常写入发布时间。

[调整 2026-10-21] 需求变更：移除公告「版本号」字段（不再生成、不再返回）。
"""

import hashlib

from sqlalchemy.orm import Session

from app.models.announcement import Announcement, AnnouncementRead
from app.models.user import User
from app.utils import to_iso_utc, utc_now


def _fingerprint(a: Announcement) -> str:
    """正文指纹：标题 + 正文，用于「内容是否更新」的判定（与版本号无关）。"""
    raw = f"{a.title or ''}\x1f{a.content or ''}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _read_row(db: Session, announcement_id: int, employee_id: str) -> AnnouncementRead | None:
    return (
        db.query(AnnouncementRead)
        .filter(
            AnnouncementRead.announcement_id == announcement_id,
            AnnouncementRead.employee_id == employee_id,
        )
        .first()
    )


def _serialize(a: Announcement, read: AnnouncementRead | None, *, with_content: bool = True) -> dict:
    data = {
        "id": a.id,
        "title": a.title,
        "published_at": to_iso_utc(a.published_at),
        "is_read": bool(read and read.read_at),
        "is_muted": bool(read and read.muted),
        "created_by": a.created_by,
        "updated_by": a.updated_by,
        "updated_at": to_iso_utc(a.updated_at),
    }
    if with_content:
        data["content"] = a.content
    return data


def serialize(a: Announcement, read: AnnouncementRead | None = None, *, with_content: bool = True) -> dict:
    """对外序列化（供路由层复用）。"""
    return _serialize(a, read, with_content=with_content)


def latest(db: Session) -> Announcement | None:
    return (
        db.query(Announcement)
        .order_by(Announcement.published_at.desc(), Announcement.id.desc())
        .first()
    )


def popup_state(db: Session, user: User) -> tuple[Announcement | None, bool]:
    """返回 (最新公告, 是否需要弹窗)。

    只判断**最新一条**：更早的未读公告不会在登录时打扰用户，
    但仍会在历史公告列表中显示为未读（加粗）。
    """
    a = latest(db)
    if a is None:
        return None, False
    read = _read_row(db, a.id, user.employee_id)
    fp = _fingerprint(a)
    # 已确认过「当前内容」→ 不弹；内容被管理员更新后指纹变化 → 重新弹出
    if read and read.read_fingerprint == fp:
        return a, False
    # 勾选过「下次不再显示」且内容未变 → 不弹
    if read and read.muted and read.muted_fingerprint == fp:
        return a, False
    return a, True


def list_announcements(db: Session, user: User) -> list[dict]:
    """全部公告（按发布时间倒序），带当前用户的已读状态（列表不带正文）。"""
    rows = db.query(Announcement).order_by(Announcement.published_at.desc(), Announcement.id.desc()).all()
    if not rows:
        return []
    read_map = {
        r.announcement_id: r
        for r in db.query(AnnouncementRead)
        .filter(
            AnnouncementRead.employee_id == user.employee_id,
            AnnouncementRead.announcement_id.in_([a.id for a in rows]),
        )
        .all()
    }
    return [_serialize(a, read_map.get(a.id), with_content=False) for a in rows]


def get_announcement(db: Session, user: User, announcement_id: int) -> dict:
    a = db.query(Announcement).filter(Announcement.id == announcement_id).first()
    if not a:
        raise LookupError("公告不存在")
    return _serialize(a, _read_row(db, a.id, user.employee_id))


def mark_read(db: Session, user: User, announcement_id: int, mute: bool) -> dict:
    """「我已阅读」：写已读时间；勾选不再显示时记录当前正文指纹。幂等。"""
    a = db.query(Announcement).filter(Announcement.id == announcement_id).first()
    if not a:
        raise LookupError("公告不存在")

    row = _read_row(db, a.id, user.employee_id)
    if row is None:
        row = AnnouncementRead(announcement_id=a.id, employee_id=user.employee_id)
        db.add(row)
    if row.read_at is None:
        row.read_at = utc_now()
    # 记录本次确认的正文指纹：内容未再变化前不再弹出
    row.read_fingerprint = _fingerprint(a)
    if mute:
        row.muted = True
        row.muted_fingerprint = row.read_fingerprint
    db.commit()
    return {"message": "已记录阅读状态", "announcement_id": a.id}


def create_announcement(db: Session, user: User, title: str, content: str) -> Announcement:
    """超级管理员发布公告：写入发布时间（不再生成版本号）。"""
    now = utc_now()
    a = Announcement(
        title=title.strip(),
        content=content or "",
        published_at=now,
        created_by=user.employee_id,
        updated_by=user.employee_id,
        created_at=now,
        updated_at=now,
    )
    db.add(a)
    db.commit()
    db.refresh(a)
    return a


def update_announcement(db: Session, user: User, announcement_id: int, title: str, content: str) -> Announcement:
    """超级管理员修改公告：仅更新标题/正文与修改人、修改时间。

    刻意不动 published_at（需求：编辑不改变发布时间），也不发送任何站内信/提醒。
    """
    a = db.query(Announcement).filter(Announcement.id == announcement_id).first()
    if not a:
        raise LookupError("公告不存在")
    a.title = title.strip()
    a.content = content or ""
    a.updated_by = user.employee_id
    a.updated_at = utc_now()
    db.commit()
    db.refresh(a)
    return a


def delete_announcement(db: Session, announcement_id: int) -> None:
    """超级管理员删除公告：直接删除（阅读记录级联删除），不影响其它公告。"""
    a = db.query(Announcement).filter(Announcement.id == announcement_id).first()
    if not a:
        raise LookupError("公告不存在")
    db.delete(a)
    db.commit()


def to_dict_for_admin(a: Announcement) -> dict:
    """管理员创建/修改后的响应（含正文，不带用户态）。"""
    return _serialize(a, None)
