"""Real-time Chinese streaming sentence splitter with leading [mood:xxx] protection.

Inspired by Open-LLM-VTuber's sentence segmentation pipeline:
- Strips leading `[mood:idle|towel|soft]` tags before any text or TTS sees them.
- Segments streaming tokens into natural spoken Chinese sentences on strong punctuation
  (。！？!?；;\n) and on comma pauses (，,、) once a chunk is long enough, minimizing TTFA.
- Provides Chinese semantic fallback mood inference aligned with `src/adapters/deepseekText.js`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from .protocol import VALID_MOODS

LEADING_MOOD_TAG_RE = re.compile(r"^\s*\[mood:\s*(idle|towel|soft)\s*\][ \t\r\n]*", re.IGNORECASE)
MAX_MOOD_PREFIX_BUFFER = 24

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


def parse_leading_mood_tag(raw_text: str) -> tuple[str | None, str]:
    """Parse an optional leading `[mood:idle|towel|soft]` tag. Returns (mood, clean_text)."""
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


def _could_be_mood_tag_prefix(trimmed_start: str) -> bool:
    if not trimmed_start:
        return True
    if not trimmed_start.startswith("["):
        return False

    lower = trimmed_start.lower()
    base_prefix = "[mood:"
    if len(lower) <= len(base_prefix):
        return base_prefix.startswith(lower)
    if not lower.startswith(base_prefix):
        return False

    after_colon = lower[len(base_prefix) :].lstrip()
    if not after_colon:
        return True

    for valid_mood in VALID_MOODS:
        if valid_mood.startswith(after_colon):
            return True
        if after_colon.startswith(valid_mood) and after_colon[len(valid_mood) :].strip() == "":
            return True
    return False


class MoodTagStreamParser:
    """Streaming parser that buffers only potential leading `[mood:xxx]` prefixes."""

    def __init__(self) -> None:
        self._settled = False
        self._buffer = ""
        self._detected_mood: str | None = None
        self._trim_next_leading_ws = False

    @property
    def mood(self) -> str | None:
        return self._detected_mood

    def _apply_post_tag_trim(self, text: str) -> str:
        if not self._trim_next_leading_ws or not text:
            return text
        stripped = text.lstrip(" \t\r\n")
        if stripped:
            self._trim_next_leading_ws = False
        return stripped

    def push(self, chunk: str) -> tuple[str, str | None]:
        """Push a streaming text chunk. Returns (clean_text_delta, newly_detected_mood)."""
        if not isinstance(chunk, str) or not chunk:
            return "", None

        if self._settled:
            return self._apply_post_tag_trim(chunk), None

        self._buffer += chunk
        trimmed_start = self._buffer.lstrip()

        if not trimmed_start:
            if len(self._buffer) >= MAX_MOOD_PREFIX_BUFFER:
                self._settled = True
                out = self._buffer
                self._buffer = ""
                return out, None
            return "", None

        if trimmed_start[0] != "[":
            self._settled = True
            out = self._buffer
            self._buffer = ""
            return out, None

        if "]" in self._buffer:
            self._settled = True
            mood, clean_text = parse_leading_mood_tag(self._buffer)
            self._buffer = ""
            if mood:
                self._detected_mood = mood
                if not clean_text:
                    self._trim_next_leading_ws = True
                return clean_text, mood
            return clean_text, None

        if not _could_be_mood_tag_prefix(trimmed_start) or len(self._buffer) >= MAX_MOOD_PREFIX_BUFFER:
            self._settled = True
            out = self._buffer
            self._buffer = ""
            return out, None

        return "", None

    def flush(self) -> tuple[str, str | None]:
        """Flush any buffered characters at end-of-stream."""
        if self._settled:
            self._trim_next_leading_ws = False
            return "", None
        self._settled = True
        self._trim_next_leading_ws = False
        if not self._buffer:
            return "", None
        mood, clean_text = parse_leading_mood_tag(self._buffer)
        self._buffer = ""
        if mood:
            self._detected_mood = mood
            return clean_text, mood
        return clean_text, None


@dataclass
class SplitResult:
    mood: str | None = None
    text_delta: str = ""
    sentences: list[str] = field(default_factory=list)


class StreamingSentenceSplitter:
    """Streaming Chinese sentence splitter with integrated leading mood tag protection."""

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

    @property
    def full_text(self) -> str:
        return self._full_text

    @property
    def detected_mood(self) -> str | None:
        return self._mood_parser.mood

    def push(self, chunk: str) -> SplitResult:
        """Consume a raw LLM token chunk and emit clean text delta + any completed sentences."""
        clean_delta, mood = self._mood_parser.push(chunk)
        sentences: list[str] = []
        if clean_delta:
            self._full_text += clean_delta
            self._sentence_buf += clean_delta
            sentences = self._extract_ready_sentences()
        return SplitResult(mood=mood, text_delta=clean_delta, sentences=sentences)

    def flush(self) -> SplitResult:
        """Flush remaining mood buffer and trailing incomplete sentence at end-of-stream."""
        clean_delta, mood = self._mood_parser.flush()
        sentences: list[str] = []
        if clean_delta:
            self._full_text += clean_delta
            self._sentence_buf += clean_delta
            sentences.extend(self._extract_ready_sentences())

        tail = self._sentence_buf.strip()
        self._sentence_buf = ""
        if tail and not PURE_PUNCT_RE.match(tail):
            sentences.append(tail)

        return SplitResult(mood=mood, text_delta=clean_delta, sentences=sentences)

    def _extract_ready_sentences(self) -> list[str]:
        ready: list[str] = []
        while self._sentence_buf:
            split_idx = self._find_split_index(self._sentence_buf)
            if split_idx is None:
                break
            candidate = self._sentence_buf[:split_idx].strip()
            self._sentence_buf = self._sentence_buf[split_idx:].lstrip(" \t")
            if candidate and not PURE_PUNCT_RE.match(candidate):
                ready.append(candidate)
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
