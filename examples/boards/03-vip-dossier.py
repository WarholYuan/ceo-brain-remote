#!/usr/bin/env python3
"""
注册制看板插件 03：高频合作方脉络 & 会前底牌卡（0 Token 只读）
统计近 7 天最活跃的私聊与核心群，点击右侧「问外脑」一键生成 4 栏会前底牌卡。
"""

import json
import sqlite3
import time
from datetime import datetime
from pathlib import Path

ARCHIVE_DB = Path.home() / ".wechat-cli" / "archive" / "wechat_archive.db"


def main():
    if not ARCHIVE_DB.exists():
        print(json.dumps({"id": "wx-vip-dossier", "disabled": True}))
        return

    since_ts = int(time.time()) - 7 * 86400
    try:
        conn = sqlite3.connect(f"file:{ARCHIVE_DB}?mode=ro&immutable=1", uri=True)
    except Exception:
        conn = sqlite3.connect(str(ARCHIVE_DB))
    cur = conn.cursor()

    cur.execute(
        """
        SELECT c.display_name, c.is_group, COUNT(*) as cnt, MAX(m.create_time) as last_ts
        FROM messages m
        JOIN conversations c ON c.chat_hash = m.chat_hash
        WHERE m.create_time >= ?
          AND COALESCE(c.is_excluded, 0) = 0
          AND c.display_name IS NOT NULL AND c.display_name != ''
        GROUP BY m.chat_hash
        ORDER BY c.is_group ASC, cnt DESC
        LIMIT 10
        """,
        (since_ts,),
    )
    top_chats = cur.fetchall()

    cur.execute(
        """
        SELECT COUNT(*), MAX(m.create_time)
        FROM messages m
        JOIN conversations c ON c.chat_hash = m.chat_hash
        WHERE m.create_time >= ? AND COALESCE(c.is_excluded, 0) = 0
        """,
        (since_ts,),
    )
    total_7d, latest_ts = cur.fetchone()
    conn.close()

    latest_str = datetime.fromtimestamp(latest_ts).strftime("%m-%d %H:%M") if latest_ts else ""
    items = []
    for cname, is_grp, cnt, lts in top_chats:
        tstr = datetime.fromtimestamp(lts).strftime("%m-%d %H:%M") if lts else ""
        tag = "群聊" if is_grp else "私聊"
        items.append({
            "title": str(cname),
            "meta": f"{tag} · 近 7 天 {cnt} 条 · 最新 {tstr}",
            "detail": f"一键生成「{cname}」会前 4 栏底牌卡：诉求底线 / 上次进度 / 未兑现承诺 / 必问 3 题。",
            "prompt": f"帮我基于微信历史记录，给「{cname}」出一页会前底牌卡，固定 4 栏：1) 对方核心诉求与底线 2) 上次聊到哪一步 3) 双方尚未兑现的历史约定 4) 下次沟通必须敲定的 3 个问题。",
            "tone": "neutral",
        })

    print(json.dumps({
        "id": "wx-vip-dossier",
        "order": 16,
        "icon": "chat",
        "title": "高频人脉与会前底牌",
        "subtitle": f"近 7 天 {total_7d or 0} 条 · 私聊优先 Top {len(items)}",
        "value": f"{len(items)} 活跃",
        "tone": "good" if total_7d else "neutral",
        "sync": {
            "name": "微信归档库",
            "statusText": f"最新 {latest_str}" if latest_str else "已就绪",
            "tone": "good" if latest_str else "neutral",
        },
        "items": items,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
