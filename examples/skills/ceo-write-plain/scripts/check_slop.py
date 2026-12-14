#!/usr/bin/env python3
"""
书面文档去 AI Slop 本地扫描脚本（0 Token）
支持文件路径参数或 stdin 输入。
"""

import re
import sys
from pathlib import Path

SLOP_WORDS = [
    "赋能", "抓手", "闭环", "底层逻辑", "全链路", "生态矩阵", "深度洞察",
    "全方位", "降维打击", "价值重构", "心智占领", "组合拳", "范式转移",
    "痛点直击", "一文读懂", "干货满满", "重磅来袭", "颠覆性",
]

SLOP_PATTERNS = [
    ("FLIP_TONE", r"不是.{1,20}而是|真正的.{1,15}从来不是|你以为.{1,20}其实", "包含翻案腔句式"),
    ("HOOK_BAIT", r"\d+%\s*的人都忽略了|看懂这.{1,6}就够了", "包含营销钩子"),
    ("EMPTY_ENDING", r"展望未来|任重道远|让我们拭目以待|开启全新篇章", "包含空洞升华结尾"),
]


def main():
    if len(sys.argv) > 1 and sys.argv[1] != "-":
        text = Path(sys.argv[1]).read_text(encoding="utf-8")
    else:
        text = sys.stdin.read()

    if not text.strip():
        print("ERROR: 空文本")
        sys.exit(1)

    hits = []
    for w in SLOP_WORDS:
        cnt = text.count(w)
        if cnt:
            hits.append(f"[BUZZWORD] 「{w}」出现 {cnt} 次 -> 请替换为具体动作或数字")

    for code, pat, msg in SLOP_PATTERNS:
        for m in re.finditer(pat, text):
            hits.append(f"[{code}] {msg}（命中：{m.group(0)[:28]}）")

    if hits:
        print(f"NEEDS_CLEAN ({len(hits)} 处 AI slop)")
        for h in hits:
            print(" ", h)
        sys.exit(1)

    print(f"CLEAN ({len(text)} 字, 0 AI slop)")


if __name__ == "__main__":
    main()
