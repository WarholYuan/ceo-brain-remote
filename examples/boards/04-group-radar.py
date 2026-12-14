#!/usr/bin/env python3
"""
注册制看板插件 04：免打扰大群关键词盯盘 & 付费需求雷达（0 Token 只读）
扫描近 7 天非黑名单群聊里的异常风险词与商业需求句式，命中即带出处推送。
"""

import json
import re
import sqlite3
import time
from datetime import datetime
from pathlib import Path

ARCHIVE_DB = Path.home() / ".wechat-cli" / "archive" / "wechat_archive.db"
ALERT_RE = re.compile(r"(退款|投诉|报错|延期|紧急|违约|打不开|失联|扣款)")
DEMAND_RE = re.compile(r"(求推荐|有没有.*工具|找人做|花钱找|有没有现成|每次手弄太慢|付费.*解决|谁能做)")


def redact(text: str) -> str:
    t = re.sub(r"\s+", " ", text or "").strip()
    t = re.sub(r"\b1[3-9]\d{9}\b", "[手机号]", t)
    t = re.sub(r"\b\d{15,19}\b", "[卡号/证件]", t)
    return t


def main():
    if not ARCHIVE_DB.exists():
        print(json.dumps({"id": "wx-group-radar", "disabled": True}))
        return

    since_ts = int(time.time()) - 7 * 86400
    try:
        conn = sqlite3.connect(f"file:{ARCHIVE_DB}?mode=ro&immutable=1", uri=True)
    except Exception:
        conn = sqlite3.connect(str(ARCHIVE_DB))
    cur = conn.cursor()

    cur.execute(
        """
        SELECT c.display_name, m.sender_name, m.create_time, m.content
        FROM messages m
        JOIN conversations c ON c.chat_hash = m.chat_hash
        WHERE m.create_time >= ?
          AND c.is_group = 1
          AND COALESCE(c.is_excluded, 0) = 0
          AND m.is_self = 0
          AND m.content IS NOT NULL AND length(m.content) >= 6
        ORDER BY m.create_time DESC
        LIMIT 3000
        """,
        (since_ts,),
    )
    rows = cur.fetchall()
    conn.close()

    alerts = []
    demands = []
    for gname, sender, ts, content in rows:
        txt = redact(content)
        if len(txt) > 260:
            continue
        tstr = datetime.fromtimestamp(ts).strftime("%m-%d %H:%M")
        who = sender or "群友"
        if ALERT_RE.search(txt) and len(alerts) < 5:
            alerts.append({
                "title": f"[风险] {gname}",
                "meta": f"{who} · {tstr}",
                "detail": txt[:90] + ("…" if len(txt) > 90 else ""),
                "prompt": f"帮我拉取微信群「{gname}」在 {tstr} 前后 20 条上下文，分析这条风险消息的来龙去脉并给处理建议。",
                "tone": "bad",
            })
        elif DEMAND_RE.search(txt) and len(demands) < 6:
            demands.append({
                "title": f"[需求] {gname}",
                "meta": f"{who} · {tstr}",
                "detail": txt[:90] + ("…" if len(txt) > 90 else ""),
                "prompt": f"帮我拉取微信群「{gname}」在 {tstr} 前后 20 条上下文，评估这条商业需求有没有付费潜力、能不能做成产品或服务。",
                "tone": "warn",
            })
        if len(alerts) >= 5 and len(demands) >= 6:
            break

    items = alerts + demands
    print(json.dumps({
        "id": "wx-group-radar",
        "order": 18,
        "icon": "folder",
        "title": "群聊风险与需求雷达",
        "subtitle": f"近 7 天捕获 {len(alerts)} 条风险 · {len(demands)} 条需求线索",
        "value": f"{len(items)} 线索",
        "tone": "bad" if alerts else ("warn" if demands else "good"),
        "items": items,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
