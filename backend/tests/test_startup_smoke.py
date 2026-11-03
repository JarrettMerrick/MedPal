# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""启动冒烟测试：在临时数据目录真实拉起一次应用，验证：

  1. 新建表 signage_import_batch 已创建；
  2. signages 表自动补齐 source / external_ref / captured_at 列；
  3. 业务索引（ux_signages_external_ref 等）已创建；
  4. /api/health 返回 ok。

运行：cd backend && python tests/test_startup_smoke.py
"""

import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

PORT = 5099
TEMP_ROOT = tempfile.mkdtemp(prefix="medpal_startup_")
BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def wait_health(proc, timeout=90):
    deadline = time.time() + timeout
    url = f"http://127.0.0.1:{PORT}/api/health"
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError("服务进程提前退出，请检查启动日志")
        try:
            with urllib.request.urlopen(url, timeout=3) as response:
                return json.loads(response.read().decode("utf-8"))
        except (urllib.error.URLError, ConnectionError, TimeoutError):
            time.sleep(1.5)
    raise TimeoutError("等待 /api/health 超时")


def main():
    env = os.environ.copy()
    env["DATA_ROOT"] = TEMP_ROOT
    env["DATABASE_URL"] = f"sqlite:///{os.path.join(TEMP_ROOT, 'medical.db')}"
    env["BACKUP_ENABLED"] = "false"

    print(f"[1] 临时数据目录：{TEMP_ROOT}")
    log_path = os.path.join(TEMP_ROOT, "uvicorn.log")
    log_file = open(log_path, "w", encoding="utf-8")
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--port", str(PORT), "--log-level", "info"],
        cwd=BACKEND_DIR, env=env, stdout=log_file, stderr=subprocess.STDOUT,
    )
    try:
        health = wait_health(proc)
        print("[2] 健康检查：", health)
        assert health.get("status") == "ok", health
    except Exception:
        # 把启动日志回显出来，避免只看到"超时"而无法定位
        log_file.flush()
        with open(log_path, "r", encoding="utf-8", errors="replace") as fp:
            content = fp.read()
        print("---- uvicorn 日志（末尾 4000 字符）----")
        print(content[-4000:])
        raise
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
        log_file.close()

    db_path = os.path.join(TEMP_ROOT, "medical.db")
    conn = sqlite3.connect(db_path)
    try:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(signages)")}
        for column in ("source", "external_ref", "captured_at"):
            assert column in columns, f"signages 缺少列 {column}"
        print("[3] signages 新增列：", sorted({"source", "external_ref", "captured_at"}))

        indexes = {
            row[0] for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE '%signages%'"
            )
        }
        for name in (
            "ux_signages_external_ref", "ix_signages_loc",
            "ix_signages_category", "ix_signages_captured_at",
        ):
            assert name in indexes, f"缺少索引 {name}（实际：{sorted(indexes)}）"
        print("[4] 业务索引：", sorted(indexes))

        table = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='signage_import_batch'"
        ).fetchone()
        assert table, "未创建 signage_import_batch 表"
        print("[5] 导入批次表已创建")
    finally:
        conn.close()

    print("\n启动冒烟测试通过")
    shutil.rmtree(TEMP_ROOT, ignore_errors=True)


if __name__ == "__main__":
    main()
