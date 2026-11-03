# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""排队号月度计数器。

[新增 2026-10-20] 排队号（YYMM + 三位序号，如 2610041）需要**永久稳定**：
一旦发给申请人，就不能因为其它任务被删除而改号，也不能出现重号。

因此不能每次现算（删除任务会让后面的号前移），而是用一张按月累加的计数器表：
    每次建单 → `INSERT .. ON CONFLICT DO UPDATE last_seq = last_seq + 1 RETURNING`
    → 拿到严格单调递增的序号，删除任何任务都不会回收号码。

prefix：月份前缀 YYMM（如 2610）；last_seq：该月已分配到的最大序号。
"""

from sqlalchemy import Column, Integer, String

from app.database import Base


class QueueNoCounter(Base):
    """排队号月度计数器（一个月份一行）"""

    __tablename__ = "queue_no_counters"

    prefix = Column(String(4), primary_key=True, comment="月份前缀 YYMM，如 2610")
    last_seq = Column(Integer, nullable=False, default=0, comment="该月已分配到的最大序号")
