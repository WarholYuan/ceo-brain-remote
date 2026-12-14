#!/usr/bin/env python3
"""
注册制看板插件示例：「首日微信大礼包」（0 Token 本地只读统计）
放到 <CEO_WORKSPACE>/scripts/boards/wechat-first-day.py 即可热更新生效。
读取 ~/.wechat-cli/archive/wechat_archive.db（离线全量归档库），
自动统计近 7 天高频沟通对象与最近动态，供老板打开手机 App 第一眼直出体感。
"""

import json
import os
import sqlite3
import time
from datetime import datetime
from pathlib import Path

ARCHIVE_DB = Path.home() / ".wechat-cli" / "archive" / "wechat_archive.db"


def main():
    if not ARCHIVE_DB.exists():
        print(json.dumps({
            "id": "wechat-pulse",
            "order": 15,
            "icon": "chat",
            "title": "近 7 天微信脉络",
            "subtitle": "接入微信离线归档后自动生成老板首日体检",
            "value": "待接",
            "tone": "neutral",
            "items": [
                {
                    "title": "接入微信离线只读通道",
                    "meta": "阶段 2",
                    "detail": "完成微信离线同步后，这里会自动展示近 7 天高频合作方与未回私聊摘要。",
                    "prompt": "帮我检查微信离线同步是否已就绪，并列出今天最新的 5 条重点私聊。"
                }
            ]
        }, ensure_ascii=False))
        return

    since_ts = int(time.time()) - 7 * 86400
    try:
        conn = sqlite3.connect(f"file:{ARCHIVE_DB}?mode=ro&immutable=1", uri=True)
    except Exception:
        conn = sqlite3.connect(str(ARCHIVE_DB))
    cur = conn.cursor()

    # Check schema columns dynamically so it stays resilient
    cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
    tables = {r[0] for r in cur.fetchall()}
    if "messages" not in tables:
        conn.close()
        print(json.dumps({"id": "wechat-pulse", "disabled": True}))
        return

    cur.execute("PRAGMA table_info(messages)")
    cols = {r[1] for r in cur.fetchall()}
    chat_col = "chat_name" if "chat_name" in cols else ("chat" if "chat" in cols else None)
    ts_col = "create_time" if "create_time" in cols else ("timestamp" if "timestamp" in cols else None)
    sender_col = "sender_name" if "sender_name" in cols else ("sender" if "sender" in cols else None)
    if not chat_col or not ts_col:
        conn.close()
        print(json.dumps({"id": "wechat-pulse", "disabled": True}))
        return

    cur.execute(
        f"""
        SELECT {chat_col}, COUNT(*) as cnt, MAX({ts_col}) as last_ts
        FROM messages
        WHERE {ts_col} >= ? AND {chat_col} IS NOT NULL AND {chat_col} != ''
        GROUP BY {chat_col}
        ORDER BY cnt DESC
        LIMIT 8
        """,
        (since_ts,),
    )
    top_chats = cur.fetchall()

    cur.execute(f"SELECT COUNT(*), MAX({ts_col}) FROM messages WHERE {ts_col} >= ?", (since_ts,))
    total_7d, latest_ts = cur.fetchone()
    conn.close()

    latest_str = datetime.fromtimestamp(latest_ts).strftime("%m-%d %H:%M") if latest_ts else ""
    items = []
    for cname, cnt, lts in top_chats:
        tstr = datetime.fromtimestamp(lts).strftime("%m-%d %H:%M") if lts else ""
        items.append({
            "title": str(cname),
            "meta": f"近 7 天 {cnt} 条 · 最新 {tstr}",
            "detail": f"点右侧「问外脑」可一键提炼与「{cname}」近 7 天的核心约定与待办。",
            "prompt": f"帮我查一下最近 7 天微信里「{cname}」的聊天记录，提炼出：1) 关键约定与变化 2) 还没闭环的承诺 3) 需要我回复或拍板的事。"
        })

    print(json.dumps({
        "id": "wechat-pulse",
        "order": 15,
        "icon": "chat",
        "title": "近 7 天微信脉络",
        "subtitle": f"近 7 天共 {total_7d or 0} 条 · 高频 {len(items)} 个会话",
        "value": f"{len(items)} 活跃",
        "tone": "good" if total_7d else "neutral",
        "sync": {
            "name": "微信归档库",
            "statusText": f"最新 {latest_str}" if latest_str else "已就绪",
            "tone": "good" if latest_str else "neutral"
        },
        "items": items
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
