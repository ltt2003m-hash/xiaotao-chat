"""Real-time Chinese streaming sentence splitter with inline multi-mood & micro-expression protection.

Inspired by Open-LLM-VTuber's sentence segmentation pipeline:
- Strips `[mood:idle|towel|soft]` and `[mood:xxx,expr:yyy]` tags at ANY position in streaming text
  (leading or mid-sentence transitions) before any display text or TTS sees them.
- Tracks `current_mood` and `current_expr`; when an inline mood transition occurs mid-sentence,
  flushes any buffered clause under the previous mood before switching to the new mood.
- Emits `SentenceUnit` (a `str` subclass with `.text`, `.mood`, `.expr` attributes) so each
  sentence carries its own mood instruction for CosyVoice 3 / Qwen3-TTS while staying 100%
  backward-compatible with string consumers.
- Segments streaming tokens into natural spoken Chinese sentences on strong punctuation
  (。！？!?；;\n) and on comma pauses (，,、) once a chunk is long enough, minimizing TTFA.
- Provides Chinese semantic fallback mood inference aligned with `src/adapters/deepseekText.js`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from .protocol import VALID_MOODS

LEADING_MOOD_TAG_RE = re.compile(
    r"^\s*\[mood:\s*(idle|towel|soft)(?:\s*,\s*expr\s*:\s*([a-z0-9_-]{1,24}))?\s*\][ \t\r\n]*",
    re.IGNORECASE,
)
INLINE_MOOD_TAG_EXACT_RE = re.compile(
    r"^\[mood:\s*(idle|towel|soft)(?:\s*,\s*expr\s*:\s*([a-z0-9_-]{1,24}))?\s*\]$",
    re.IGNORECASE,
)
EXPR_PREFIX_RE = re.compile(r"^[a-z0-9_-]{1,24}\s*$")
MAX_MOOD_TAG_BUFFER = 48

SOFT_MOOD_RE = re.compile(
    r"(别难过|委屈|受气|过来靠|想哭|放低|轻声|我在|慢点说|抱抱|心疼|累坏|红了眼|别怕)"
)
TOWEL_MOOD_RE = re.compile(
    r"(毛巾|姜汤|排骨|热汤|拖鞋|擦干|端来|牛奶|被角|围裙|洗碗|厨房|吹风机|外套|热水|换鞋)"
)

STRONG_END_CHARS = frozenset("。！？!?；;\n")
SOFT_PAUSE_CHARS = frozenset("，,、")
CLOSING_TRAIL_CHARS = frozenset('”’」』）)]》】"')
PURE_PUNCT_RE = re.compile(r'^[\s。！？!?；;，,、…\.—\-~～"“”\'‘’（）()\[\]【】《》]+$')


@dataclass(frozen=True)
class MoodEvent:
    """An inline mood / micro-expression transition parsed from the token stream."""

    mood: str
    expr: str | None = None
    sentence_seq: int = 1


class SentenceUnit(str):
    """Spoken sentence unit that is a `str` subclass carrying `.text`, `.mood`, and `.expr`."""

    text: str
    mood: str | None
    expr: str | None

    def __new__(
        cls,
        text: str,
        *,
        mood: str | None = None,
        expr: str | None = None,
    ) -> SentenceUnit:
        obj = super().__new__(cls, text)
        obj.text = str(text)
        obj.mood = mood
        obj.expr = expr
        return obj


def parse_inline_mood_tag(tag_token: str) -> tuple[str, str | None] | None:
    """Parse an exact `[mood:idle|towel|soft]` or `[mood:soft,expr:blush]` tag."""
    if not isinstance(tag_token, str):
        return None
    match = INLINE_MOOD_TAG_EXACT_RE.match(tag_token)
    if not match:
        return None
    mood = match.group(1).lower()
    expr = match.group(2).lower() if match.group(2) else None
    return mood, expr


def parse_leading_mood_tag(raw_text: str) -> tuple[str | None, str]:
    """Parse an optional leading `[mood:idle|towel|soft(,expr:xxx)]` tag. Returns (mood, clean_text)."""
    if not isinstance(raw_text, str):
        return None, ""
    match = LEADING_MOOD_TAG_RE.match(raw_text)
    if not match:
        return None, raw_text
    return match.group(1).lower(), raw_text[match.end() :]


def infer_fallback_mood(text: str) -> str | None:
    """Chinese semantic fallback mood inference aligned with `src/adapters/deepseekText.js`."""
    if not isinstance(text, str) or not text.strip():
        return None
    if SOFT_MOOD_RE.search(text):
        return "soft"
    if TOWEL_MOOD_RE.search(text):
        return "towel"
    return "idle"


def _could_be_mood_tag_prefix(candidate: str) -> bool:
    if not candidate or candidate[0] != "[":
        return False
    if len(candidate) > MAX_MOOD_TAG_BUFFER:
        return False

    lower = candidate.lower()
    base_prefix = "[mood:"
    if len(lower) <= len(base_prefix):
        return base_prefix.startswith(lower)
    if not lower.startswith(base_prefix):
        return False

    after_colon = lower[len(base_prefix) :].lstrip()
    if not after_colon:
        return True

    matched_mood: str | None = None
    for valid_mood in VALID_MOODS:
        if valid_mood.startswith(after_colon):
            return True
        if after_colon.startswith(valid_mood):
            matched_mood = valid_mood
            break
    if matched_mood is None:
        return False

    after_mood = after_colon[len(matched_mood) :].lstrip()
    if not after_mood:
        return True

    if not after_mood.startswith(","):
        return False

    after_comma = after_mood[1:].lstrip()
    if not after_comma:
        return True

    if len(after_comma) <= 4:
        return "expr".startswith(after_comma)
    if not after_comma.startswith("expr"):
        return False

    after_expr = after_comma[4:].lstrip()
    if not after_expr:
        return True

    if not after_expr.startswith(":"):
        return False

    after_expr_colon = after_expr[1:].lstrip()
    if not after_expr_colon:
        return True

    return bool(EXPR_PREFIX_RE.match(after_expr_colon))


class MoodTagStreamParser:
    """Inline streaming parser for `[mood:idle|towel|soft(,expr:yyy)]` tags at any position."""

    def __init__(self) -> None:
        self._has_emitted_text = False
        self._leading_ws_buffer = ""
        self._tag_buffer = ""
        self._trim_next_leading_ws = False
        self._trim_next_inline_space = False
        self._detected_mood: str | None = None
        self._detected_expr: str | None = None

    @property
    def mood(self) -> str | None:
        return self._detected_mood

    @property
    def expr(self) -> str | None:
        return self._detected_expr

    def push_segments(self, chunk: str) -> list[tuple[str, str | MoodEvent]]:
        """Push a raw streaming chunk and return ordered `("text", str)` / `("mood", MoodEvent)` segments."""
        if not isinstance(chunk, str) or not chunk:
            return []

        segments: list[tuple[str, str | MoodEvent]] = []

        def emit_plain(text: str) -> None:
            if not text:
                return
            combined = text
            if self._leading_ws_buffer:
                combined = self._leading_ws_buffer + combined
                self._leading_ws_buffer = ""
            if segments and segments[-1][0] == "text":
                segments[-1] = ("text", str(segments[-1][1]) + combined)
            else:
                segments.append(("text", combined))
            self._has_emitted_text = True

        def flush_invalid_tag_buffer() -> None:
            invalid = self._tag_buffer
            self._tag_buffer = ""
            next_bracket = invalid.find("[", 1)
            if next_bracket != -1:
                emit_plain(invalid[:next_bracket])
                tail_candidate = invalid[next_bracket:]
                if _could_be_mood_tag_prefix(tail_candidate):
                    self._tag_buffer = tail_candidate
                else:
                    emit_plain(tail_candidate)
            else:
                emit_plain(invalid)

        i = 0
        n = len(chunk)

        while i < n:
            ch = chunk[i]

            if self._tag_buffer:
                self._tag_buffer += ch
                i += 1

                if ch == "]":
                    parsed = parse_inline_mood_tag(self._tag_buffer)
                    if parsed is not None:
                        mood, expr = parsed
                        self._detected_mood = mood
                        self._detected_expr = expr
                        self._tag_buffer = ""
                        segments.append(("mood", MoodEvent(mood=mood, expr=expr)))
                        if not self._has_emitted_text:
                            self._leading_ws_buffer = ""
                            self._trim_next_leading_ws = True
                        else:
                            self._trim_next_inline_space = True
                    else:
                        flush_invalid_tag_buffer()
                    continue

                if not _could_be_mood_tag_prefix(self._tag_buffer):
                    flush_invalid_tag_buffer()
                continue

            if self._trim_next_leading_ws:
                if ch in (" ", "\t", "\r", "\n"):
                    i += 1
                    continue
                self._trim_next_leading_ws = False

            if self._trim_next_inline_space:
                if ch in (" ", "\t"):
                    i += 1
                    continue
                self._trim_next_inline_space = False

            if not self._has_emitted_text and ch in (" ", "\t", "\r", "\n"):
                self._leading_ws_buffer += ch
                i += 1
                if len(self._leading_ws_buffer) >= MAX_MOOD_TAG_BUFFER:
                    ws = self._leading_ws_buffer
                    self._leading_ws_buffer = ""
                    if segments and segments[-1][0] == "text":
                        segments[-1] = ("text", str(segments[-1][1]) + ws)
                    else:
                        segments.append(("text", ws))
                    self._has_emitted_text = True
                continue

            if ch == "[":
                self._tag_buffer = "["
                i += 1
                continue

            next_bracket = chunk.find("[", i)
            if next_bracket == -1:
                emit_plain(chunk[i:])
                i = n
            else:
                emit_plain(chunk[i:next_bracket])
                i = next_bracket

        return segments

    def flush_segments(self) -> list[tuple[str, str | MoodEvent]]:
        """Flush any buffered characters at end-of-stream."""
        self._trim_next_leading_ws = False
        self._trim_next_inline_space = False
        out = ""
        if self._leading_ws_buffer:
            out += self._leading_ws_buffer
            self._leading_ws_buffer = ""
        if self._tag_buffer:
            out += self._tag_buffer
            self._tag_buffer = ""
        if out:
            self._has_emitted_text = True
            return [("text", out)]
        return []

    def push(self, chunk: str) -> tuple[str, str | None]:
        """Push a streaming text chunk. Returns (clean_text_delta, latest_newly_detected_mood)."""
        segments = self.push_segments(chunk)
        text_parts: list[str] = []
        latest_mood: str | None = None
        for kind, val in segments:
            if kind == "text":
                text_parts.append(str(val))
            elif kind == "mood" and isinstance(val, MoodEvent):
                latest_mood = val.mood
        return "".join(text_parts), latest_mood

    def flush(self) -> tuple[str, str | None]:
        """Flush any buffered characters at end-of-stream."""
        segments = self.flush_segments()
        text = "".join(str(val) for kind, val in segments if kind == "text")
        return text, None


@dataclass
class SplitResult:
    mood: str | None = None
    expr: str | None = None
    mood_events: list[MoodEvent] = field(default_factory=list)
    text_delta: str = ""
    sentences: list[SentenceUnit] = field(default_factory=list)


class StreamingSentenceSplitter:
    """Streaming Chinese sentence splitter with inline multi-mood tag protection."""

    def __init__(
        self,
        *,
        min_sentence_chars: int = 4,
        comma_split_threshold: int = 18,
        max_sentence_chars: int = 80,
    ) -> None:
        self._min_sentence_chars = max(1, min_sentence_chars)
        self._comma_split_threshold = max(self._min_sentence_chars, comma_split_threshold)
        self._max_sentence_chars = max(self._comma_split_threshold, max_sentence_chars)
        self._mood_parser = MoodTagStreamParser()
        self._sentence_buf = ""
        self._full_text = ""
        self._current_mood: str | None = None
        self._current_expr: str | None = None
        self._emitted_sentence_count = 0

    @property
    def full_text(self) -> str:
        return self._full_text

    @property
    def detected_mood(self) -> str | None:
        return self._current_mood or self._mood_parser.mood

    @property
    def detected_expr(self) -> str | None:
        return self._current_expr

    @property
    def current_mood(self) -> str | None:
        return self._current_mood

    @property
    def current_expr(self) -> str | None:
        return self._current_expr

    def _make_sentence_unit(self, text: str) -> SentenceUnit:
        self._emitted_sentence_count += 1
        return SentenceUnit(text, mood=self._current_mood, expr=self._current_expr)

    def _flush_pending_before_mood_switch(self) -> SentenceUnit | None:
        candidate = self._sentence_buf.strip()
        if candidate and not PURE_PUNCT_RE.match(candidate):
            self._sentence_buf = ""
            return self._make_sentence_unit(candidate)
        return None

    def push(self, chunk: str) -> SplitResult:
        """Consume a raw LLM token chunk and emit clean text delta, mood transitions, and sentences."""
        segments = self._mood_parser.push_segments(chunk)
        text_parts: list[str] = []
        sentences: list[SentenceUnit] = []
        mood_events: list[MoodEvent] = []

        for kind, val in segments:
            if kind == "text":
                piece = str(val)
                if piece:
                    text_parts.append(piece)
                    self._full_text += piece
                    self._sentence_buf += piece
                    sentences.extend(self._extract_ready_sentences())
            elif kind == "mood" and isinstance(val, MoodEvent):
                # Flush any spoken clause accumulated under the previous mood before switching
                pre_switch = self._flush_pending_before_mood_switch()
                if pre_switch is not None:
                    sentences.append(pre_switch)
                self._current_mood = val.mood
                self._current_expr = val.expr
                mood_events.append(
                    MoodEvent(
                        mood=val.mood,
                        expr=val.expr,
                        sentence_seq=self._emitted_sentence_count + 1,
                    )
                )

        latest = mood_events[-1] if mood_events else None
        return SplitResult(
            mood=latest.mood if latest else None,
            expr=latest.expr if latest else None,
            mood_events=mood_events,
            text_delta="".join(text_parts),
            sentences=sentences,
        )

    def flush(self) -> SplitResult:
        """Flush remaining mood buffer and trailing incomplete sentence at end-of-stream."""
        segments = self._mood_parser.flush_segments()
        text_parts: list[str] = []
        sentences: list[SentenceUnit] = []

        for kind, val in segments:
            if kind == "text":
                piece = str(val)
                if piece:
                    text_parts.append(piece)
                    self._full_text += piece
                    self._sentence_buf += piece
                    sentences.extend(self._extract_ready_sentences())

        tail = self._sentence_buf.strip()
        self._sentence_buf = ""
        if tail and not PURE_PUNCT_RE.match(tail):
            sentences.append(self._make_sentence_unit(tail))

        return SplitResult(
            mood=None,
            expr=None,
            mood_events=[],
            text_delta="".join(text_parts),
            sentences=sentences,
        )

    def _extract_ready_sentences(self) -> list[SentenceUnit]:
        ready: list[SentenceUnit] = []
        while self._sentence_buf:
            split_idx = self._find_split_index(self._sentence_buf)
            if split_idx is None:
                break
            candidate = self._sentence_buf[:split_idx].strip()
            self._sentence_buf = self._sentence_buf[split_idx:].lstrip(" \t")
            if candidate and not PURE_PUNCT_RE.match(candidate):
                ready.append(self._make_sentence_unit(candidate))
        return ready

    def _find_split_index(self, buf: str) -> int | None:
        n = len(buf)
        for i, ch in enumerate(buf):
            if ch in STRONG_END_CHARS:
                end = i + 1
                # Keep consecutive punctuation or closing quotes attached to the same sentence
                while end < n and (buf[end] in STRONG_END_CHARS or buf[end] in CLOSING_TRAIL_CHARS):
                    end += 1
                candidate = buf[:end].strip()
                if len(candidate) >= self._min_sentence_chars or ch == "\n":
                    return end

            if ch in SOFT_PAUSE_CHARS and (i + 1) >= self._comma_split_threshold:
                end = i + 1
                while end < n and buf[end] in CLOSING_TRAIL_CHARS:
                    end += 1
                return end

        if n >= self._max_sentence_chars:
            # Prefer breaking at the last whitespace or punctuation if present
            for j in range(self._max_sentence_chars - 1, self._comma_split_threshold, -1):
                if buf[j] in SOFT_PAUSE_CHARS or buf[j].isspace():
                    return j + 1
            return self._max_sentence_chars

        return None
