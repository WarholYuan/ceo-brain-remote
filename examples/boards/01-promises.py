#!/usr/bin/env python3
"""
注册制看板插件 01：个人承诺防漏 & 委派追责（0 Token 只读）
扫描近 14 天本人发出的承诺句与委派句，自动检查后续是否已有跟进，把仍悬空的条目推上看板。
"""

import json
import re
import sqlite3
import time
from datetime import datetime
from pathlib import Path

ARCHIVE_DB = Path.home() / ".wechat-cli" / "archive" / "wechat_archive.db"
PROMISE_RE = re.compile(r"(我晚点|晚点看|晚点回|明天发|回头给|回头看|我问下|我查下|我发你|我安排|包在我身上|稍后发|等下发|晚上给你)")
DELEGATE_RE = re.compile(r"(@[^\s]{1,16}.*(盯|弄|搞|发|查|确认|处理|安排|跟进))|(你(先|帮我|明天|今天).*(盯|弄|搞|发|查|确认|处理|跟进))")


def redact(text: str) -> str:
    t = re.sub(r"\s+", " ", text or "").strip()
    t = re.sub(r"\b1[3-9]\d{9}\b", "[手机号]", t)
    t = re.sub(r"\b\d{15,19}\b", "[卡号/证件]", t)
    return t


def main():
    if not ARCHIVE_DB.exists():
        print(json.dumps({"id": "wx-promises", "disabled": True}))
        return

    since_ts = int(time.time()) - 14 * 86400
    try:
        conn = sqlite3.connect(f"file:{ARCHIVE_DB}?mode=ro&immutable=1", uri=True)
    except Exception:
        conn = sqlite3.connect(str(ARCHIVE_DB))
    cur = conn.cursor()

    cur.execute(
        """
        SELECT m.chat_hash, c.display_name, c.is_group, m.create_time, m.content
        FROM messages m
        JOIN conversations c ON c.chat_hash = m.chat_hash
        WHERE m.create_time >= ?
          AND m.is_self = 1
          AND COALESCE(c.is_excluded, 0) = 0
          AND m.content IS NOT NULL AND length(m.content) >= 4
        ORDER BY m.create_time DESC
        LIMIT 1200
        """,
        (since_ts,),
    )
    rows = cur.fetchall()

    items = []
    seen_chats = set()
    for chat_hash, cname, is_grp, ts, content in rows:
        txt = redact(content)
        if not txt or len(txt) > 220:
            continue
        kind = None
        if PROMISE_RE.search(txt):
            kind = "本人承诺"
        elif DELEGATE_RE.search(txt):
            kind = "委派跟进"
        if not kind:
            continue
        key = (chat_hash, kind)
        if key in seen_chats:
            continue
        seen_chats.add(key)

        # Check if there was a follow-up message after this one in the same chat
        cur.execute(
            "SELECT COUNT(*) FROM messages WHERE chat_hash = ? AND create_time > ?",
            (chat_hash, ts),
        )
        after_cnt = cur.fetchone()[0] or 0
        tstr = datetime.fromtimestamp(ts).strftime("%m-%d %H:%M")
        status_hint = "后续无新消息 · 优先核销" if after_cnt == 0 else f"后续有 {after_cnt} 条互动 · 待确认闭环"

        items.append({
            "title": f"[{kind}] {cname}",
            "meta": f"{tstr} · {status_hint}",
            "detail": txt[:90] + ("…" if len(txt) > 90 else ""),
            "prompt": f"帮我核实一下 {tstr} 在微信「{cname}」里这句「{txt[:60]}」后续到底闭环没有，没闭环就给我拟一条简短跟进消息。",
            "tone": "bad" if after_cnt == 0 else "warn",
        })
        if len(items) >= 10:
            break

    conn.close()
    open_cnt = sum(1 for i in items if i["tone"] == "bad")
    print(json.dumps({
        "id": "wx-promises",
        "order": 12,
        "icon": "check",
        "title": "承诺防漏与追责",
        "subtitle": f"近 14 天检出 {len(items)} 条（{open_cnt} 条无后续跟进）",
        "value": str(len(items)),
        "tone": "bad" if open_cnt > 0 else ("warn" if items else "good"),
        "kpi": {
            "label": "待核销承诺",
            "value": str(len(items)),
            "sub": f"{open_cnt} 条无后续" if open_cnt else "近 14 天已清",
            "tone": "bad" if open_cnt > 0 else ("warn" if items else "good"),
        },
        "items": items,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
