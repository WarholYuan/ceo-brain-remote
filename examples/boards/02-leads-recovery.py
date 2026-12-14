#!/usr/bin/env python3
"""
注册制看板插件 02：问价未成交 & 死数据捞单（0 Token 只读）
扫描近 30 天私聊里出现报价/合作/费用关键词且超过 24 小时静默的会话，按优先级排出捞单表。
"""

import json
import re
import sqlite3
import time
from datetime import datetime
from pathlib import Path

ARCHIVE_DB = Path.home() / ".wechat-cli" / "archive" / "wechat_archive.db"
LEAD_RE = re.compile(r"(多少钱|报价|费用|收费|合作|方案|合同|预算|套餐|怎么算|分润|代理|买一个|下单|报价单)")


def redact(text: str) -> str:
    t = re.sub(r"\s+", " ", text or "").strip()
    t = re.sub(r"\b1[3-9]\d{9}\b", "[手机号]", t)
    t = re.sub(r"\b\d{15,19}\b", "[卡号/证件]", t)
    return t


def main():
    if not ARCHIVE_DB.exists():
        print(json.dumps({"id": "wx-leads", "disabled": True}))
        return

    now = int(time.time())
    since_ts = now - 30 * 86400
    stale_cutoff = now - 24 * 3600

    try:
        conn = sqlite3.connect(f"file:{ARCHIVE_DB}?mode=ro&immutable=1", uri=True)
    except Exception:
        conn = sqlite3.connect(str(ARCHIVE_DB))
    cur = conn.cursor()

    cur.execute(
        """
        SELECT m.chat_hash, c.display_name, m.create_time, m.is_self, m.content, c.last_ts
        FROM messages m
        JOIN conversations c ON c.chat_hash = m.chat_hash
        WHERE m.create_time >= ?
          AND c.is_group = 0
          AND COALESCE(c.is_excluded, 0) = 0
          AND c.display_name IS NOT NULL AND c.display_name != ''
          AND m.content IS NOT NULL AND length(m.content) >= 4
        ORDER BY m.create_time DESC
        LIMIT 2500
        """,
        (since_ts,),
    )
    rows = cur.fetchall()
    conn.close()

    items = []
    seen = set()
    for chat_hash, cname, ts, is_self, content, last_ts in rows:
        if chat_hash in seen:
            continue
        txt = redact(content)
        if not LEAD_RE.search(txt):
            continue
        seen.add(chat_hash)
        days_quiet = max(0, int((now - (last_ts or ts)) / 86400))
        is_stale = (last_ts or ts) < stale_cutoff
        stage = f"已静默 {days_quiet} 天 · 可捞单" if is_stale else "24h 内热聊中"
        tstr = datetime.fromtimestamp(ts).strftime("%m-%d %H:%M")

        items.append({
            "title": str(cname),
            "meta": f"{stage} · 触发于 {tstr}",
            "detail": txt[:90] + ("…" if len(txt) > 90 else ""),
            "prompt": f"帮我把微信私聊「{cname}」近 30 天的沟通理一遍，标出对方的核心意向、卡点、报价记录，并顺着他最后一句拟一条不推销的跟进草稿。",
            "tone": "warn" if is_stale else "good",
        })
        if len(items) >= 10:
            break

    stale_cnt = sum(1 for i in items if i["tone"] == "warn")
    print(json.dumps({
        "id": "wx-leads",
        "order": 14,
        "icon": "briefcase",
        "title": "高潜商机",
        "subtitle": f"近 30 日捕获 {len(items)} 位意向客户（{stale_cnt} 位超 24h 待承接）",
        "value": f"{stale_cnt} 待捞" if stale_cnt else f"{len(items)} 活跃",
        "tone": "warn" if stale_cnt > 0 else "good",
        "items": items,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
