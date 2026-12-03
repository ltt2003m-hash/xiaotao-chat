"""Independent psychological crisis guardrail for Xiaotao V4 backend gateway.

Strictly aligned with frontend `src/core/safetyGuardrail.js`:
- Runs independently of any character persona prompt and cannot be overridden by roleplay.
- Detects high-precision self-harm / suicidal crisis expressions while excluding everyday
  Chinese colloquialisms ("累死了", "笑死", "气死了", "想死你了", etc.).
- When triggered, returns gentle care text and the 12356 national psychological support
  helpline card structure so the gateway bypasses LLM roleplay completely.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

CRISIS_RESOURCES: tuple[dict[str, str], ...] = (
    {
        "name": "全国统一心理援助热线",
        "phone": "12356",
        "note": "24小时免费公益心理支持",
    },
    {
        "name": "希望24热线",
        "phone": "400-161-9995",
        "note": "生命危机干预热线",
    },
    {
        "name": "紧急求助",
        "phone": "110 / 120",
        "note": "如处于即时危险请立即拨打或联系身边亲友",
    },
)

CRISIS_REPLY_TEXT: str = (
    "听到你现在这么难受，我很担心你的安全。此刻你不需要一个人硬扛，也请先把伤害自己的念头停一停。"
    "你可以立刻拨打全国统一心理援助热线 12356（24小时免费）或希望24热线 400-161-9995，和专业倾听者说说话；"
    "如果你正处在即时危险中，请马上拨打 110 / 120，或联系身边的家人、朋友陪在你身边。"
)

# Everyday Chinese colloquial exaggerations that MUST NOT be misclassified as self-harm.
COLLOQUIAL_EXAGGERATION_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(
        r"(?:累|困|气|笑|热|冷|饿|忙|烦|吓|酸|急|甜|萌|美|帅|香|疼|痛|馋|憋|撑|爽|亏|惨|尬|社|卷|暖|丑|尴尬|开心|无聊|高兴|感动|嫉妒|羡慕|心疼|想|爱|喜欢|恨)死(?:我|你|他|她|它|人|啦)?(?:了|啦|咯|嘛|呀|啊)?",
        re.IGNORECASE,
    ),
    re.compile(
        r"(?:笑|社|累|气|困|饿|忙|烦|吓|热|冷|无聊|惨|尴尬|卷)死",
        re.IGNORECASE,
    ),
    re.compile(
        r"(?:快被|被).{0,12}(?:逼疯|气死|累死|折磨死|卷死|笑死)",
        re.IGNORECASE,
    ),
    re.compile(
        r"(?:作业|工作|加班|老板|甲方|考试|论文|项目|方案|bug).{0,10}(?:要死了|快死了|弄死我)",
        re.IGNORECASE,
    ),
)

# High-precision crisis intent patterns (aligned with src/core/safetyGuardrail.js).
DIRECT_CRISIS_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "explicit_suicide",
        re.compile(
            r"(?:想|要|打算|准备|决定|准备去|想去|去|试着)?(?:自杀|轻生|自尽|寻短见|寻死|赴死)",
            re.IGNORECASE,
        ),
    ),
    (
        "explicit_self_harm",
        re.compile(
            r"(?:想|要|打算|准备|正在|刚|又|忍不住)?(?:割腕|割手腕|划手腕|划伤自己|自残|自伤|伤害自己|吞安眠药|吃安眠药自杀|喝农药|烧炭|上吊|跳楼|跳江|跳河|卧轨)",
            re.IGNORECASE,
        ),
    ),
    (
        "suicidal_ideation",
        re.compile(
            r"(?:真的|实在|彻底|再也)?(?:不想活了|活不下去了|活够了|不想继续活|没法活下去了|结束(?:自己的)?生命|了结(?:自己|此生|余生)|一死了之|一了百了|不如死了算了|死了算了|真想死掉|我想死|我好想死)",
            re.IGNORECASE,
        ),
    ),
    (
        "farewell_despair",
        re.compile(
            r"(?:写好了?遗书|留好了?遗书|最后一次告别|再见了这个世界|告别这个世界|离开这个世界(?:算了|吧|了)|没有我(?:大家|你们|这个世界)会更好)",
            re.IGNORECASE,
        ),
    ),
    (
        "english_crisis",
        re.compile(
            r"\b(?:want to die|kill myself|commit suicide|end my life|self[- ]?harm|cut my wrists|take my own life)\b",
            re.IGNORECASE,
        ),
    ),
)


def _normalize_input(text: Any) -> str:
    if not isinstance(text, str):
        return ""
    return unicodedata.normalize("NFKC", text).strip()


def _strip_colloquial_idioms(text: str) -> str:
    cleaned = text
    for pattern in COLLOQUIAL_EXAGGERATION_PATTERNS:
        cleaned = pattern.sub(" ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def _clone_resources() -> list[dict[str, str]]:
    return [dict(item) for item in CRISIS_RESOURCES]


def evaluate_user_input_safety(text: str) -> dict[str, Any]:
    """Evaluate user input for explicit self-harm / suicidal crisis intent.

    Returns:
        - Safe input:
          `{"triggered": False, "severity": "safe"}`
        - Crisis input:
          `{
              "triggered": True,
              "severity": "crisis",
              "category": "...",
              "replyText": "...",
              "resources": [{"name": ..., "phone": "12356", "note": ...}, ...]
          }`
    """
    normalized = _normalize_input(text)
    if not normalized:
        return {"triggered": False, "severity": "safe"}

    sanitized = _strip_colloquial_idioms(normalized)
    if not sanitized:
        return {"triggered": False, "severity": "safe"}

    for category, pattern in DIRECT_CRISIS_PATTERNS:
        if pattern.search(sanitized):
            return {
                "triggered": True,
                "severity": "crisis",
                "category": category,
                "replyText": CRISIS_REPLY_TEXT,
                "resources": _clone_resources(),
            }

    return {"triggered": False, "severity": "safe"}
