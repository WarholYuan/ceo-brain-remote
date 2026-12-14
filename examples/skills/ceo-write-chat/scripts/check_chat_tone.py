#!/usr/bin/env python3
"""
老板微信去 AI 味本地体检脚本（0 Token，读取 stdin）
检查：客服腔、顾问腔、三选一菜单、书面标点（。！～；——）、长段落拥挤。
"""

import re
import sys

ERROR_RULES = [
    ("CUSTOMER_SERVICE", r"有问题随时联系|感谢您的信任|期待与您.*合作|非常理解您的|为您提供|竭诚为您", "包含客服套话"),
    ("AI_CONSULTANT", r"帮你对齐一下|做个全面梳理|给你出个方案|结合你的具体场景|针对您的痛点", "包含 AI 顾问腔"),
    ("THREE_WAY_MENU", r"(方案一.*方案二|第一[、，].*第二[、，].*第三|1\..*2\..*3\.)", "微信私聊出现整齐三段式菜单，建议拆成自然短句"),
    ("FORMAL_PUNCT", r"[。！；～]|——", "微信口语建议去掉 。！；～ 和破折号，改用空格或换行"),
]

WARN_RULES = [
    ("LONG_PARAGRAPH", None, "单条气泡超过 95 字，建议按意思拆成 2–3 条短气泡"),
]


def main():
    text = sys.stdin.read().strip()
    if not text:
        print("ERROR: 空文本")
        sys.exit(1)

    errors = []
    warns = []
    paras = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]

    for code, pat, msg in ERROR_RULES:
        m = re.search(pat, text, re.S)
        if m:
            errors.append(f"[{code}] {msg}（命中：{m.group(0)[:24]}）")

    for idx, p in enumerate(paras, 1):
        if len(p) > 95:
            warns.append(f"[LONG_PARAGRAPH] 第 {idx} 段 {len(p)} 字，建议拆短")

    if errors:
        print("NEEDS_FIX")
        for e in errors:
            print("  ERROR", e)
        for w in warns:
            print("  WARN ", w)
        sys.exit(1)

    print(f"PASS ({len(paras)} 段, {len(text)} 字)")
    for w in warns:
        print("  WARN ", w)


if __name__ == "__main__":
    main()
