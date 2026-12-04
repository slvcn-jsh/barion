from __future__ import annotations

import hashlib
import json
import re
from typing import Any

TOKEN = re.compile(r"[a-z0-9]+(?:['-][a-z0-9]+)?", re.I)
STOP = frozenset(
    "a across after all along also an and are as at be been before between both by can did do does "
    "during each for from had has have how in into involve involves is it its keep keeps of on or such that "
    "the their this through to was were what when where which while who why with within".split()
)


def stem_token(token: str) -> str:
    t = token.lower()
    if t == "loss":
        return "los"
    for suffix in ("ing", "tion", "ment", "es", "ed", "s", "e"):
        if t.endswith(suffix) and len(t) - len(suffix) >= 3:
            return t[:-len(suffix)]
    return t


def tokens(text: str) -> list[str]:
    return [token.lower() for token in TOKEN.findall(text) if len(token) > 2 and token.lower() not in STOP]


def sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
