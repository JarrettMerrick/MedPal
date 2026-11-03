# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""工作日计算（全系统唯一实现）

[新增 2026-09-30] 协作需求排期
==============================
排期系统里有 5 处地方需要"工作日"口径，必须共用同一份实现，否则各处
口径漂移会导致「展示的紧急度」与「提醒触发的时机」对不上：

    1. 紧急度判定        workdays_between(生成日, 需求日)
    2. 队列排序（按需求时间由近到远，天数不直接参与排序，但展示"还剩 N 个工作日"）
    3. 预计完成日期估算  add_workdays(今天, ceil(队列位置 / 日均产能))
    4. 「停留排队中满 15 个工作日」提醒  workdays_between(创建日, 今天)
    5. 提醒节流          workdays_between(上次提醒日, 今天) >= 7

口径（按需求确认）：
- 只跳过周六、周日，**不扣法定节假日**（节假日需每年人工维护，容易遗忘）；
- 区间计数 `workdays_between(a, b)` 采用「不包含起点、包含终点」的半开口径：
    周一 → 周三 = 2 个工作日（周二、周三）
  这样"生成当天"不算在自己的交付窗口内，与直觉一致；
- b < a 时返回负数（用于识别"需求时间早于任务生成时间"的补录/催办场景）；
- `add_workdays(d, n)`：从 d 起往后数 n 个工作日（d 本身不计入），n<=0 时原样返回 d。
"""

from datetime import date, datetime, timedelta

__all__ = [
    "is_workday",
    "add_workdays",
    "workdays_between",
    "to_date",
]


def to_date(value) -> date:
    """把 date / datetime / ISO 字符串统一转成 date（无法识别时抛 ValueError）"""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        text = value.strip()
        if not text:
            raise ValueError("空字符串无法解析为日期")
        # 兼容 "2026-09-30" 与 "2026-09-30T08:00:00" 两种来源（前端与数据库）
        return datetime.fromisoformat(text.replace("Z", "")).date()
    raise ValueError(f"无法解析为日期: {value!r}")


def is_workday(value) -> bool:
    """周一~周五为工作日（weekday(): 周一=0 … 周日=6）"""
    return to_date(value).weekday() < 5


def add_workdays(value, n: int) -> date:
    """从 value 起往后数 n 个工作日（value 本身不计入）。

    n <= 0 时原样返回 value 对应的日期（调用方自行判断是否需要处理）。
    """
    current = to_date(value)
    if n <= 0:
        return current

    remaining = n
    while remaining > 0:
        current += timedelta(days=1)
        if current.weekday() < 5:
            remaining -= 1
    return current


def workdays_between(start, end) -> int:
    """计算 (start, end] 区间内的工作日数量（不含起点、含终点）。

    - 同日 → 0
    - 终点早于起点 → 返回负数（绝对值等于反向区间的工作日数）
    - 区间跨度通常为几天到几个月，逐日计数足够快且可读性最好；
      若将来出现跨年调用，可换成按整周折算，但当前无此需要。
    """
    start_d = to_date(start)
    end_d = to_date(end)
    if start_d == end_d:
        return 0

    sign = 1
    cursor, target = start_d, end_d
    if end_d < start_d:
        # 反向：交换首尾并把结果取负，保证两个方向的工作日数对称
        sign = -1
        cursor, target = end_d, start_d

    count = 0
    while cursor < target:
        cursor += timedelta(days=1)
        if cursor.weekday() < 5:
            count += 1
    return sign * count
