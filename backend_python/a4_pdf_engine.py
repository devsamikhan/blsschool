"""Zero-external-dependency A4 PDF generation engine using Python stdlib + Pillow.

Renders crisp 150 DPI A4 pages:
- Portrait A4:  1240 x 1754 px (210mm x 297mm @ 150 DPI)
- Landscape A4: 1754 x 1240 px (297mm x 210mm @ 150 DPI)
"""

from __future__ import annotations

import base64
import hashlib
import io
import os
import re
import threading
from collections import OrderedDict
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import qrcode
from PIL import Image, ImageDraw, ImageFont, ImageOps
from qrcode.constants import ERROR_CORRECT_M

# 150 DPI A4 dimensions
A4_PORTRAIT_SIZE: Tuple[int, int] = (1240, 1754)
A4_LANDSCAPE_SIZE: Tuple[int, int] = (1754, 1240)
PDF_DPI: float = 150.0

# Palette constants
WHITE = "#FFFFFF"
SLATE_50 = "#F8FAFC"
SLATE_100 = "#F1F5F9"
SLATE_200 = "#E2E8F0"
SLATE_300 = "#CBD5E1"
SLATE_400 = "#94A3B8"
SLATE_500 = "#64748B"
SLATE_600 = "#475569"
SLATE_700 = "#334155"
SLATE_800 = "#1E293B"
SLATE_900 = "#0F172A"

CHALLAN_COPIES: Tuple[Tuple[str, str, str], ...] = (
    ("SCHOOL COPY (A5)", "#1B5E20", "#E8F5E9"),
    ("STUDENT / PARENT COPY (A5)", "#B71C1C", "#FFEBEE"),
)

_FONT_DIR = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
_PROJECT_ROOT = Path(__file__).resolve().parent.parent
_ALLOWED_LOGO_DIRS: Tuple[Path, ...] = (
    (_PROJECT_ROOT / "public" / "assets").resolve(),
    (_PROJECT_ROOT / "assets").resolve(),
)
_ALLOWED_IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".webp"})
_DEFAULT_LOGO_PATH = (_PROJECT_ROOT / "public" / "assets" / "logo.png").resolve()

MAX_PDF_ITEMS: int = 60
MAX_ID_CARD_ITEMS: int = 250
MAX_AVATAR_BYTES: int = 2 * 1024 * 1024  # 2 MB decoded
MAX_AVATAR_DIM: int = 4096
MAX_AVATAR_PIXELS: int = 4096 * 4096
Image.MAX_IMAGE_PIXELS = 25_000_000


@lru_cache(maxsize=64)
def _load_font(size: int, bold: bool = False, italic: bool = False, mono: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Load a crisp TrueType font from Windows Fonts (or local paths) with safe fallback."""
    if mono:
        candidates = ["consolab.ttf", "consola.ttf"] if bold else ["consola.ttf", "cour.ttf"]
    elif bold and italic:
        candidates = ["segoeuiz.ttf", "arialbi.ttf", "calibriz.ttf"]
    elif bold:
        candidates = ["segoeuib.ttf", "arialbd.ttf", "calibrib.ttf"]
    elif italic:
        candidates = ["segoeuii.ttf", "ariali.ttf", "calibrii.ttf"]
    else:
        candidates = ["segoeui.ttf", "arial.ttf", "calibri.ttf"]

    for name in candidates:
        font_path = _FONT_DIR / name
        if font_path.exists():
            try:
                return ImageFont.truetype(str(font_path), size=size)
            except OSError:
                continue
        # Also try system font resolution by filename (Linux/macOS/Windows)
        try:
            return ImageFont.truetype(name, size=size)
        except OSError:
            continue

    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


_PLACEHOLDER_FATHER_NAMES = {
    "guardian",
    "n/a",
    "na",
    "none",
    "null",
    "undefined",
    "unknown",
    "-",
    "—",
    "--",
    "not recorded",
    "not registered",
    "awaiting link",
    "parent",
    "father",
    "guardian on record",
    "respected parent",
}


def _resolve_father_name(data: Dict[str, Any], default: str = "—") -> str:
    for key in ("fatherName", "father_name", "guardianName", "guardian_name", "parentName", "parent_name"):
        raw = data.get(key)
        if not isinstance(raw, str):
            continue
        cleaned = re.sub(r"\s*\(parent\)\s*$", "", raw.strip(), flags=re.IGNORECASE).strip()
        if not cleaned:
            continue
        if re.sub(r"\s+", " ", cleaned).lower() in _PLACEHOLDER_FATHER_NAMES:
            continue
        return cleaned
    return default


def _safe_str(value: Any, default: str = "") -> str:
    if value is None:
        return default
    text = str(value).strip()
    return text if text else default


def _safe_num(value: Any, default: float = 0.0) -> float:
    if value is None or isinstance(value, bool):
        return default
    try:
        num = float(value)
        if num != num or num in (float("inf"), float("-inf")):
            return default
        return num
    except (TypeError, ValueError):
        return default


def _fmt_money(amount: Any, currency: str = "Rs") -> str:
    num = round(_safe_num(amount, 0.0), 2)
    if abs(num - int(num)) < 1e-9:
        formatted = f"{int(num):,}"
    else:
        formatted = f"{num:,.2f}"
    return f"{currency} {formatted}" if currency else formatted


def _fmt_date(value: Any, fallback: str = "") -> str:
    if not value:
        return fallback
    raw = str(value).strip()
    if not raw:
        return fallback
    try:
        cleaned = raw.replace("Z", "+00:00")
        dt = datetime.fromisoformat(cleaned)
        return dt.strftime("%d %b %Y")
    except ValueError:
        return raw[:32]


def _fmt_timestamp(value: Any = None) -> str:
    if value:
        raw = str(value).strip()
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            return dt.strftime("%d %b %Y %I:%M %p")
        except ValueError:
            return raw[:40]
    return datetime.now().strftime("%d %b %Y %I:%M %p")


_ONES = (
    "",
    "One",
    "Two",
    "Three",
    "Four",
    "Five",
    "Six",
    "Seven",
    "Eight",
    "Nine",
    "Ten",
    "Eleven",
    "Twelve",
    "Thirteen",
    "Fourteen",
    "Fifteen",
    "Sixteen",
    "Seventeen",
    "Eighteen",
    "Nineteen",
)
_TENS = ("", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety")


def _under_thousand_words(n: int) -> str:
    parts: List[str] = []
    if n >= 100:
        parts.append(f"{_ONES[n // 100]} Hundred")
        n %= 100
    if n >= 20:
        ten_word = _TENS[n // 10]
        one_word = _ONES[n % 10]
        parts.append(f"{ten_word} {one_word}".strip())
    elif n > 0:
        parts.append(_ONES[n])
    return " ".join(parts)


def number_to_words(amount: Any, currency_name: str = "Rupees") -> str:
    """Convert non-negative monetary amount into readable English words."""
    val = int(round(max(0.0, _safe_num(amount, 0.0))))
    if val == 0:
        return f"Zero {currency_name} Only"

    scales = (
        (1_000_000_000, "Billion"),
        (1_000_000, "Million"),
        (1_000, "Thousand"),
        (1, ""),
    )
    words: List[str] = []
    rem = val
    for divisor, label in scales:
        chunk = rem // divisor
        if chunk:
            chunk_words = _under_thousand_words(chunk)
            words.append(f"{chunk_words} {label}".strip())
            rem %= divisor
    return f"{' '.join(words)} {currency_name} Only"


def _text_width(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.ImageFont) -> float:
    if not text:
        return 0.0
    bbox = draw.textbbox((0, 0), text, font=font)
    return float(bbox[2] - bbox[0])


def _truncate_text(
    draw: ImageDraw.ImageDraw, text: str, font: ImageFont.ImageFont, max_width: float
) -> str:
    if max_width <= 8:
        return ""
    if _text_width(draw, text, font) <= max_width:
        return text
    ellipsis = "..."
    lo, hi = 0, len(text)
    best = ellipsis
    while lo <= hi:
        mid = (lo + hi) // 2
        candidate = text[:mid].rstrip() + ellipsis
        if _text_width(draw, candidate, font) <= max_width:
            best = candidate
            lo = mid + 1
        else:
            hi = mid - 1
    return best


def _wrap_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.ImageFont,
    max_width: float,
    max_lines: int = 4,
) -> List[str]:
    cleaned = " ".join(_safe_str(text).split())
    if not cleaned:
        return []
    words = cleaned.split(" ")
    lines: List[str] = []
    current = ""
    for word in words:
        trial = f"{current} {word}".strip()
        if _text_width(draw, trial, font) <= max_width:
            current = trial
        else:
            if current:
                lines.append(current)
                current = word
            else:
                lines.append(_truncate_text(draw, word, font, max_width))
                current = ""
        if len(lines) >= max_lines:
            break
    if current and len(lines) < max_lines:
        lines.append(current)
    elif current and lines:
        lines[-1] = _truncate_text(draw, f"{lines[-1]} {current}", font, max_width)
    return lines[:max_lines]


def _draw_dashed_vline(
    draw: ImageDraw.ImageDraw,
    x: int,
    y_start: int,
    y_end: int,
    color: str = SLATE_300,
    dash: int = 10,
    gap: int = 8,
    width: int = 2,
) -> None:
    y = y_start
    while y < y_end:
        y2 = min(y + dash, y_end)
        draw.line([(x, y), (x, y2)], fill=color, width=width)
        y += dash + gap


def _draw_dashed_hline(
    draw: ImageDraw.ImageDraw,
    x_start: int,
    x_end: int,
    y: int,
    color: str = SLATE_300,
    dash: int = 8,
    gap: int = 6,
    width: int = 1,
) -> None:
    x = x_start
    while x < x_end:
        x2 = min(x + dash, x_end)
        draw.line([(x, y), (x2, y)], fill=color, width=width)
        x += dash + gap


def _resolve_safe_logo_path(logo_path: Optional[str]) -> Optional[Path]:
    """Resolve logoPath strictly inside allowlisted project assets directories."""
    if not logo_path:
        if _DEFAULT_LOGO_PATH.is_file() and any(
            _DEFAULT_LOGO_PATH.is_relative_to(d) for d in _ALLOWED_LOGO_DIRS
        ):
            return _DEFAULT_LOGO_PATH
        return None

    raw = str(logo_path).strip()
    if not raw or "\x00" in raw:
        return None
    if raw.lower().startswith(("http://", "https://", "data:", "file://")):
        return None

    candidates: List[Path] = []
    p = Path(raw)
    if p.is_absolute():
        candidates.append(p)
    else:
        cleaned = raw.lstrip("/\\")
        candidates.append(_PROJECT_ROOT / cleaned)
        candidates.append(_PROJECT_ROOT / "public" / cleaned)
        candidates.append(_PROJECT_ROOT / "public" / "assets" / cleaned)

    for cand in candidates:
        try:
            resolved = cand.resolve(strict=True)
        except (OSError, RuntimeError, ValueError):
            continue
        if (
            resolved.is_file()
            and resolved.suffix.lower() in _ALLOWED_IMAGE_EXTENSIONS
            and any(resolved.is_relative_to(d) for d in _ALLOWED_LOGO_DIRS)
        ):
            return resolved
    return None


@lru_cache(maxsize=32)
def _get_cached_white_logo(resolved_path_str: str, target_size: int) -> Optional[Image.Image]:
    """Pre-render and cache white-masked school logo emblem for dark badge headers."""
    try:
        with Image.open(resolved_path_str) as raw_logo:
            if (
                raw_logo.width <= 0
                or raw_logo.height <= 0
                or raw_logo.width > MAX_AVATAR_DIM
                or raw_logo.height > MAX_AVATAR_DIM
                or (raw_logo.width * raw_logo.height) > MAX_AVATAR_PIXELS
            ):
                return None
            logo = raw_logo.convert("RGBA")
            logo.thumbnail((target_size, target_size), Image.Resampling.LANCZOS)
            _, _, _, alpha = logo.split()
            white_channel = Image.new("L", logo.size, 255)
            return Image.merge(
                "RGBA",
                (white_channel, white_channel, white_channel, alpha),
            )
    except Exception:
        return None


def _paste_school_logo(
    canvas: Image.Image,
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    size: int,
    accent: str,
    logo_path: Optional[str] = None,
) -> None:
    """Paste school logo inside a clean rounded badge, or draw crisp geometric crest."""
    draw.rounded_rectangle([x, y, x + size, y + size], radius=10, fill=accent)
    candidate = _resolve_safe_logo_path(logo_path)
    if candidate is not None:
        pad = max(4, size // 8)
        target = max(12, size - pad * 2)
        white_logo = _get_cached_white_logo(str(candidate), target)
        if white_logo is not None:
            ox = x + (size - white_logo.width) // 2
            oy = y + (size - white_logo.height) // 2
            canvas.paste(white_logo, (ox, oy), white_logo)
            return

    # Fallback geometric monogram crest
    crest_font = _load_font(max(12, size // 2), bold=True)
    text = "BLS"
    tw = _text_width(draw, text, crest_font)
    draw.text((x + (size - tw) / 2, y + size * 0.24), text, fill=WHITE, font=crest_font)


_COLOR_LOGO_CACHE: "OrderedDict[Tuple[str, int], Optional[Image.Image]]" = OrderedDict()
_COLOR_LOGO_CACHE_MAX = 32
_COLOR_LOGO_CACHE_LOCK = threading.Lock()


def _get_cached_color_logo(logo_source_or_data_url: str, target_size: int) -> Optional[Image.Image]:
    """Pre-render and cache full-color school logo alpha-flattened onto #FFFFFF.

    Keyed strictly by SHA-256 hex digest + target size so multi-MB base64 data URIs
    are never retained as cache dictionary keys.

    Supports strict base64 image data URIs (`png`/`jpeg`/`jpg`/`webp`) or allowlisted
    local asset paths (never `http(s)://`, `file://`, or SVG).
    """
    src = _safe_str(logo_source_or_data_url, "")
    cache_key = (hashlib.sha256(src.encode("utf-8")).hexdigest(), int(target_size))
    with _COLOR_LOGO_CACHE_LOCK:
        if cache_key in _COLOR_LOGO_CACHE:
            _COLOR_LOGO_CACHE.move_to_end(cache_key)
            return _COLOR_LOGO_CACHE[cache_key]

    result: Optional[Image.Image] = None
    raw_img: Optional[Image.Image] = None
    try:
        if src.startswith("data:image/"):
            header, sep, b64_data = src.partition(",")
            if not sep or not b64_data or not _DATA_URI_IMAGE_RE.match(header.strip()):
                return None
            if len(b64_data) > (MAX_AVATAR_BYTES * 4 // 3) + 16:
                return None
            raw_bytes = base64.b64decode(b64_data, validate=True)
            if len(raw_bytes) > MAX_AVATAR_BYTES:
                return None
            with Image.open(io.BytesIO(raw_bytes)) as opened:
                if opened.format not in ("PNG", "JPEG", "WEBP"):
                    return None
                w_px, h_px = opened.size
                if (
                    w_px <= 0
                    or h_px <= 0
                    or w_px > MAX_AVATAR_DIM
                    or h_px > MAX_AVATAR_DIM
                    or (w_px * h_px) > MAX_AVATAR_PIXELS
                ):
                    return None
                rgba = opened.convert("RGBA")
                bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                raw_img = Image.alpha_composite(bg, rgba).convert("RGB")
        else:
            candidate = _resolve_safe_logo_path(src or None)
            if candidate is None:
                return None
            with Image.open(str(candidate)) as opened:
                w_px, h_px = opened.size
                if (
                    w_px <= 0
                    or h_px <= 0
                    or w_px > MAX_AVATAR_DIM
                    or h_px > MAX_AVATAR_DIM
                    or (w_px * h_px) > MAX_AVATAR_PIXELS
                ):
                    return None
                rgba = opened.convert("RGBA")
                bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                raw_img = Image.alpha_composite(bg, rgba).convert("RGB")

        if raw_img is None:
            return None
        result = ImageOps.contain(raw_img, (target_size, target_size), method=Image.Resampling.LANCZOS)
    except Exception:
        result = None

    with _COLOR_LOGO_CACHE_LOCK:
        _COLOR_LOGO_CACHE[cache_key] = result
        _COLOR_LOGO_CACHE.move_to_end(cache_key)
        while len(_COLOR_LOGO_CACHE) > _COLOR_LOGO_CACHE_MAX:
            _COLOR_LOGO_CACHE.popitem(last=False)
    return result


def _paste_color_school_logo(
    canvas: Image.Image,
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    size: int,
    accent: str,
    logo_data_url: Optional[str] = None,
    logo_path: Optional[str] = None,
) -> None:
    """Paste full-color school logo inside a crisp #FFFFFF rounded badge (zero white masking)."""
    draw.rounded_rectangle([x, y, x + size, y + size], radius=8, fill=WHITE, outline=SLATE_200, width=1)
    pad = max(3, size // 10)
    target = max(12, size - pad * 2)

    color_logo: Optional[Image.Image] = None
    if logo_data_url:
        color_logo = _get_cached_color_logo(logo_data_url, target)
    if color_logo is None:
        color_logo = _get_cached_color_logo(logo_path or "", target)

    if color_logo is not None:
        ox = x + (size - color_logo.width) // 2
        oy = y + (size - color_logo.height) // 2
        canvas.paste(color_logo, (ox, oy))
        return

    crest_font = _load_font(max(11, size // 3), bold=True)
    text = "BLS"
    tw = _text_width(draw, text, crest_font)
    draw.text((x + (size - tw) / 2, y + size * 0.30), text, fill=accent, font=crest_font)


def _pages_to_pdf_bytes(pages: Sequence[Image.Image]) -> bytes:
    if not pages:
        raise ValueError("At least one page is required to build a PDF")
    rgb_pages = [p if p.mode == "RGB" else p.convert("RGB") for p in pages]
    buf = io.BytesIO()
    rgb_pages[0].save(
        buf,
        format="PDF",
        resolution=PDF_DPI,
        save_all=True,
        append_images=rgb_pages[1:] if len(rgb_pages) > 1 else [],
    )
    return buf.getvalue()


def _format_pk_phone_py(raw: Any) -> str:
    text = _safe_str(raw, "")
    if not text:
        return "N/A"
    cleaned = re.sub(r"[\s\-()]+", "", text)
    digits = re.sub(r"\D", "", cleaned)
    if not digits:
        return text
    if digits.startswith("03") and len(digits) == 11:
        return f"+92{digits[1:]}"
    if digits.startswith("009203") and len(digits) == 15:
        return f"+92{digits[5:]}"
    if digits.startswith("00923") and len(digits) >= 13:
        return f"+92{digits[4:]}"
    if digits.startswith("9203") and len(digits) == 13:
        return f"+92{digits[3:]}"
    if digits.startswith("923") and len(digits) == 12:
        return f"+{digits}"
    if digits.startswith("3") and len(digits) == 10:
        return f"+92{digits}"
    return cleaned


_ACTOR_SUFFIX_RE = re.compile(r"^(.*?)\s*\(([^()]+)\)\s*$")


def _split_actor_name_role(
    raw_name: Any,
    raw_role: Any = "",
    default_name: str = "",
    default_role: str = "Staff",
) -> Tuple[str, str]:
    """Extract clean (name, role) without duplicating embedded '(Role)' suffixes."""
    name_str = _safe_str(raw_name, "")
    role_str = _safe_str(raw_role, "")

    embedded_role = ""
    if name_str:
        match = _ACTOR_SUFFIX_RE.match(name_str)
        if match:
            base = match.group(1).strip()
            embedded_role = match.group(2).strip()
            if base:
                name_str = base

    if not name_str:
        name_str = default_name

    if not name_str:
        return "", ""

    resolved_role = role_str or embedded_role or default_role
    return name_str, resolved_role


def _format_actor_stamp(
    name: Any,
    role: Any = "",
    default_role: str = "Staff",
) -> str:
    """Format '<Name> (<Role>)' cleanly without double '(Role) (Role)' suffixes."""
    clean_name, clean_role = _split_actor_name_role(
        name, role, default_name="", default_role=default_role
    )
    if not clean_name:
        return ""
    if not clean_role:
        return clean_name
    return f"{clean_name} ({clean_role})"


def _extract_audit_info(payload: Dict[str, Any]) -> Dict[str, str]:
    raw_printed_name = _safe_str(
        payload.get("printedByName") or payload.get("printedBy"), "System User"
    )
    raw_printed_role = _safe_str(
        payload.get("printedByRole") or payload.get("printedRole"), ""
    )
    printed_by, printed_role = _split_actor_name_role(
        raw_printed_name,
        raw_printed_role,
        default_name="System User",
        default_role="Staff",
    )
    printed_stamp = _format_actor_stamp(printed_by, printed_role, default_role="Staff")
    printed_at = _fmt_timestamp(payload.get("printedAt") or payload.get("generatedAt"))

    raw_received_name = _safe_str(
        payload.get("receivedByName") or payload.get("receivedBy"), ""
    )
    raw_received_role = _safe_str(
        payload.get("receivedByRole") or payload.get("receivedRole"), ""
    )
    received_by, received_role = _split_actor_name_role(
        raw_received_name,
        raw_received_role,
        default_name="",
        default_role="Accounts",
    )
    received_stamp = _format_actor_stamp(
        received_by, received_role, default_role="Accounts"
    )
    received_at = _fmt_timestamp(
        payload.get("receivedAt") or payload.get("paidAt") or payload.get("paymentDate")
    )
    return {
        "printedBy": printed_by,
        "printedRole": printed_role,
        "printedStamp": printed_stamp,
        "printedAt": printed_at,
        "receivedBy": received_by,
        "receivedRole": received_role,
        "receivedStamp": received_stamp,
        "receivedAt": received_at,
    }


def _normalize_month_list(raw: Any) -> List[str]:
    if not isinstance(raw, list):
        return []
    out: List[str] = []
    for item in raw:
        txt = _safe_str(item, "")
        if txt:
            out.append(txt)
    return out


def _format_unpaid_months_summary(months: Sequence[str]) -> str:
    clean = [m for m in (_safe_str(x, "") for x in months) if m]
    if not clean:
        return ""
    if len(clean) <= 3:
        return ", ".join(clean)
    return f"{', '.join(clean[:2])} +{len(clean) - 2} more"


def _resolve_challan_numbers(payload: Dict[str, Any]) -> Dict[str, Any]:
    is_bulk_shape = (
        "totalWithinDue" in payload
        or "totalPayable" in payload
        or "grossMonthly" in payload
        or "annualAndOther" in payload
        or "annualCharges" in payload
        or "otherCharges" in payload
        or "arrearsAmount" in payload
    )

    concession_raw = payload.get("concessionAmount")
    if concession_raw is None:
        concession_raw = payload.get("discountAmount")
    if concession_raw is None:
        concession_raw = payload.get("concession")
    concession = max(0.0, _safe_num(concession_raw, 0.0))

    has_explicit_annual = payload.get("annualCharges") is not None
    has_explicit_other = payload.get("otherCharges") is not None
    if has_explicit_annual or has_explicit_other:
        annual_charges = max(0.0, _safe_num(payload.get("annualCharges"), 0.0)) if has_explicit_annual else 0.0
        other_charges = max(0.0, _safe_num(payload.get("otherCharges"), 0.0)) if has_explicit_other else 0.0
        annual_and_other = annual_charges + other_charges
    else:
        annual_and_other = max(0.0, _safe_num(payload.get("annualAndOther"), 0.0))
        annual_charges = 0.0
        other_charges = annual_and_other

    arrears_amount = max(0.0, _safe_num(payload.get("arrearsAmount"), 0.0))
    raw_unpaid_months = (
        payload.get("unpaidMonths")
        if payload.get("unpaidMonths") is not None
        else payload.get("unpaid_months")
    )
    unpaid_months = _normalize_month_list(raw_unpaid_months)
    raw_unpaid_count = (
        payload.get("unpaidMonthsCount")
        if payload.get("unpaidMonthsCount") is not None
        else payload.get("unpaid_months_count")
    )
    unpaid_months_count = max(len(unpaid_months), int(max(0.0, _safe_num(raw_unpaid_count, 0.0))))

    raw_prev_arrears = (
        payload.get("prevArrearsAmount")
        if payload.get("prevArrearsAmount") is not None
        else payload.get("prev_arrears_amount")
    )
    prev_arrears_amount = max(0.0, _safe_num(raw_prev_arrears, 0.0))
    raw_prev_months = (
        payload.get("prevUnpaidMonths")
        if payload.get("prevUnpaidMonths") is not None
        else payload.get("prev_unpaid_months")
    )
    prev_unpaid_months = _normalize_month_list(raw_prev_months)

    paid_raw = payload.get("receivedAmount")
    if paid_raw is None:
        paid_raw = payload.get("paid")
    if paid_raw is None:
        paid_raw = payload.get("paidAmount")
    paid = max(0.0, _safe_num(paid_raw, 0.0))

    if is_bulk_shape and payload.get("totalFee") is None:
        base_raw = payload.get("baseFee")
        if base_raw is None:
            base_raw = payload.get("grossMonthly")
        base_fee = max(0.0, _safe_num(base_raw, 0.0))
        tuition_fee = (
            max(0.0, _safe_num(payload.get("tuitionFee"), 0.0))
            if payload.get("tuitionFee") is not None
            else max(0.0, base_fee - concession)
        )

        applied_late = max(0.0, _safe_num(payload.get("appliedLateFine"), 0.0))
        standard_late = max(
            0.0,
            _safe_num(
                payload.get("standardLateFine")
                if payload.get("standardLateFine") is not None
                else payload.get("lateFine"),
                300.0,
            ),
        )
        computed_total = tuition_fee + annual_charges + other_charges + arrears_amount + applied_late
        total_within_due = _safe_num(
            payload.get("totalPayable")
            if payload.get("totalPayable") is not None
            else payload.get("totalWithinDue"),
            computed_total,
        )
        total_fee = total_within_due
        if "balance" in payload and payload.get("balance") is not None:
            balance = max(0.0, _safe_num(payload.get("balance"), 0.0))
        else:
            balance = max(0.0, total_fee - paid)
        payable_by_due = max(0.0, total_within_due - paid) if paid > 0 else total_within_due
        payable_after_due = _safe_num(
            payload.get("totalAfterDue"),
            total_fee + standard_late if (balance > 0 and applied_late == 0) else total_fee,
        )
        status = _safe_str(payload.get("status"), "pending").lower()
        is_overdue = status == "overdue" or applied_late > 0
        primary_payable = _safe_num(
            payload.get("primaryPayableAmount"),
            total_fee,
        )
    else:
        applied_late = max(
            0.0,
            _safe_num(
                payload.get("appliedLateFine")
                if payload.get("appliedLateFine") is not None
                else payload.get("lateFine"),
                0.0,
            ),
        )
        total_fee = max(0.0, _safe_num(payload.get("totalFee"), 0.0))
        base_fee_raw = payload.get("baseFee")
        if base_fee_raw is None:
            base_fee_raw = payload.get("grossMonthly")
        if base_fee_raw is not None:
            base_fee = max(0.0, _safe_num(base_fee_raw, 0.0))
        else:
            base_fee = max(0.0, total_fee + concession - applied_late)

        tuition_fee = (
            max(0.0, _safe_num(payload.get("tuitionFee"), 0.0))
            if payload.get("tuitionFee") is not None
            else max(0.0, base_fee - concession - annual_charges - other_charges)
            if (has_explicit_annual or has_explicit_other)
            and abs(max(0.0, base_fee - concession) + applied_late - total_fee) <= 1.0
            else max(0.0, base_fee - concession)
        )
        if total_fee <= 0:
            total_fee = tuition_fee + annual_charges + other_charges + arrears_amount + applied_late

        if "balance" in payload and payload.get("balance") is not None:
            balance = max(0.0, _safe_num(payload.get("balance"), 0.0))
        else:
            balance = max(0.0, total_fee - paid)

        standard_late = max(
            0.0,
            _safe_num(
                payload.get("standardLateFine"),
                applied_late if applied_late > 0 else 300.0,
            ),
        )
        payable_by_due = max(0.0, total_fee - applied_late)
        payable_after_due = _safe_num(
            payload.get("totalAfterDue") or payload.get("payableAfterDueDate"),
            total_fee + standard_late if (balance > 0 and applied_late == 0) else total_fee,
        )

        status = _safe_str(payload.get("status"), "pending").lower()
        is_overdue = status == "overdue" or applied_late > 0
        primary_payable = total_fee

    current_due_for_combo = (
        balance if balance > 0 else (0.0 if status == "paid" else primary_payable)
    )
    raw_combined = (
        payload.get("combinedWithArrears")
        if payload.get("combinedWithArrears") is not None
        else payload.get("combined_with_arrears")
    )
    combined_with_arrears = _safe_num(
        raw_combined,
        current_due_for_combo + prev_arrears_amount if prev_arrears_amount > 0 else current_due_for_combo,
    )

    return {
        "is_bulk_shape": is_bulk_shape,
        "base_fee": base_fee,
        "tuition_fee": tuition_fee,
        "concession": concession,
        "annual_charges": annual_charges,
        "other_charges": other_charges,
        "annual_and_other": annual_and_other,
        "arrears_amount": arrears_amount,
        "unpaid_months": unpaid_months,
        "unpaid_months_count": unpaid_months_count,
        "prev_arrears_amount": prev_arrears_amount,
        "prev_unpaid_months": prev_unpaid_months,
        "combined_with_arrears": combined_with_arrears,
        "applied_late": applied_late,
        "standard_late": standard_late,
        "paid": paid,
        "received_amount": paid,
        "balance": balance,
        "total_fee": total_fee,
        "total_payable": primary_payable,
        "payable_by_due": payable_by_due,
        "payable_after_due": payable_after_due,
        "primary_payable": primary_payable,
        "status": status,
        "is_overdue": is_overdue,
    }


def _resolve_challan_due_label(data: Dict[str, Any]) -> str:
    raw_due = data.get("dueDate")
    if raw_due:
        return _fmt_date(raw_due, "08th of Month")
    month_year = _safe_str(data.get("monthYear") or data.get("billingCycle"), "")
    due_ord = _safe_str(data.get("dueDayOrdinal"), "")
    if not due_ord and data.get("dueDayOfMonth") is not None:
        day_num = max(1, min(31, int(_safe_num(data.get("dueDayOfMonth"), 8))))
        if 11 <= (day_num % 100) <= 13:
            suffix = "th"
        else:
            suffix = {1: "st", 2: "nd", 3: "rd"}.get(day_num % 10, "th")
        due_ord = f"{day_num:02d}{suffix}"
    if due_ord:
        return f"{due_ord} {month_year}".strip() if month_year else f"{due_ord} of Month"
    return "08th of Month"


def _extract_last_five_payments(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    raw_list = data.get("paymentHistory")
    if not isinstance(raw_list, list) or len(raw_list) == 0:
        raw_list = data.get("payments")
    if not isinstance(raw_list, list) or len(raw_list) == 0:
        return []

    seen: set[str] = set()
    collected: List[Tuple[float, int, Dict[str, Any]]] = []
    for order, item in enumerate(raw_list):
        if not isinstance(item, dict):
            continue
        amt = _safe_num(item.get("amount"), 0.0)
        date_raw = _safe_str(item.get("date"), "")
        rec_no = _safe_str(item.get("receiptNo"), "REC")
        p_id = _safe_str(item.get("id"), "")
        method = _safe_str(item.get("method"), "CASH").upper()
        dedupe_key = f"{p_id}|{rec_no}|{date_raw}|{round(amt, 2)}"
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)

        ts = 0.0
        if date_raw:
            try:
                ts = datetime.fromisoformat(date_raw.replace("Z", "+00:00")).timestamp()
            except ValueError:
                ts = 0.0
        collected.append(
            (
                ts,
                order,
                {
                    "date": _fmt_date(date_raw, "-"),
                    "method": method,
                    "receiptNo": rec_no,
                    "amount": amt,
                },
            )
        )

    collected.sort(key=lambda t: (t[0], t[1]), reverse=True)
    return [entry for _, _, entry in collected[:5]]


def _format_challan_payment_method_badge(method: Any) -> str:
    norm = _safe_str(method, "").lower()
    if not norm:
        return ""
    if norm == "cash":
        return "CASH"
    if norm == "bank":
        return "BANK DEPOSIT"
    if norm == "online":
        return "ONLINE PAY"
    if norm == "cheque":
        return "CHEQUE"
    return norm.upper()


def _get_challan_status_note(status_lower: str, explicit: Any = None) -> str:
    exp = _safe_str(explicit, "")
    if exp:
        return exp
    if status_lower == "paid":
        return "Official payment proof - please keep this copy."
    if status_lower == "overdue":
        return "Please clear dues immediately at school office or bank."
    if status_lower == "partial":
        return "Please clear the remaining balance before the due date."
    return "Please deposit fees by the due date to avoid late fine."


def _compute_days_overdue_py(due_date_raw: Any) -> int:
    raw = _safe_str(due_date_raw, "")
    if not raw:
        return 0
    try:
        m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", raw)
        if m:
            due_dt = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date()
        else:
            due_dt = datetime.fromisoformat(raw.replace("Z", "+00:00")).date()
        diff = (datetime.now().date() - due_dt).days
        return diff if diff > 0 else 0
    except ValueError:
        return 0


def _get_challan_status_style(status_lower: str) -> Dict[str, Any]:
    if status_lower == "paid":
        return {
            "pill_bg": "#047857",
            "note_color": "#047857",
            "wm_text": "PAID",
            "wm_rgba": (4, 120, 87, 16),
        }
    if status_lower == "overdue":
        return {
            "pill_bg": "#BE123C",
            "note_color": "#BE123C",
            "wm_text": "OVERDUE",
            "wm_rgba": (190, 18, 60, 18),
        }
    if status_lower == "partial":
        return {
            "pill_bg": "#B45309",
            "note_color": "#B45309",
            "wm_text": "PARTIAL",
            "wm_rgba": (180, 83, 9, 16),
        }
    return {
        "pill_bg": SLATE_900,
        "note_color": SLATE_700,
        "wm_text": "",
        "wm_rgba": (0, 0, 0, 0),
    }


def _composite_diagonal_watermark(
    base_img: Image.Image,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    text: str,
    rgba_color: Tuple[int, int, int, int],
) -> None:
    """Composite a subtle rotated semi-transparent watermark onto a region of base_img."""
    if not text or rgba_color[3] <= 0:
        return
    region_w = max(1, x1 - x0)
    region_h = max(1, y1 - y0)
    font_size = 112 if len(text) >= 7 else 138
    wm_font = _load_font(font_size, bold=True)

    # Render text onto a generously padded transparent RGBA tile and rotate cleanly
    tmp = Image.new("RGBA", (10, 10), (0, 0, 0, 0))
    tmp_draw = ImageDraw.Draw(tmp)
    tb = tmp_draw.textbbox((0, 0), text, font=wm_font)
    tw = max(10, tb[2] - tb[0])
    th = max(10, tb[3] - tb[1])
    pad = 40
    txt_layer = Image.new("RGBA", (tw + pad * 2, th + pad * 2), (0, 0, 0, 0))
    txt_draw = ImageDraw.Draw(txt_layer)
    txt_draw.text((pad - tb[0], pad - tb[1]), text, fill=rgba_color, font=wm_font)
    rotated = txt_layer.rotate(30, resample=Image.Resampling.BICUBIC, expand=True)

    # Scale down slightly only if rotated text exceeds box width
    max_w = int(region_w * 0.92)
    max_h = int(region_h * 0.92)
    if rotated.width > max_w or rotated.height > max_h:
        scale = min(max_w / max(1, rotated.width), max_h / max(1, rotated.height))
        new_sz = (max(1, int(rotated.width * scale)), max(1, int(rotated.height * scale)))
        rotated = rotated.resize(new_sz, Image.Resampling.LANCZOS)

    overlay = Image.new("RGBA", (region_w, region_h), (0, 0, 0, 0))
    px = (region_w - rotated.width) // 2
    py = (region_h - rotated.height) // 2
    overlay.paste(rotated, (px, py), rotated)

    base_crop = base_img.crop((x0, y0, x1, y1)).convert("RGBA")
    composited = Image.alpha_composite(base_crop, overlay).convert("RGB")
    base_img.paste(composited, (x0, y0))


def _render_single_challan_page(item_data: Dict[str, Any]) -> Image.Image:
    """Render one Landscape A4 2-part (2 x A5 Portrait) modern 11-field Fee Challan page."""
    data = item_data if isinstance(item_data, dict) else {}
    img = Image.new("RGB", A4_LANDSCAPE_SIZE, WHITE)
    draw = ImageDraw.Draw(img)

    w, h = A4_LANDSCAPE_SIZE
    outer_pad = 26
    col_gap = 38
    col_w = (w - outer_pad * 2 - col_gap) // 2
    card_top = 22
    card_bottom = h - 22

    school_name = _safe_str(data.get("schoolName") or data.get("institutionName"), "BLS School System")
    raw_school_phone = _safe_str(data.get("schoolPhone") or data.get("helpline"), "")
    school_phone = _format_pk_phone_py(raw_school_phone) if raw_school_phone else "N/A"
    voucher_no = _safe_str(data.get("voucherNo") or data.get("challanNo"), "CH-0001")
    issue_date = _safe_str(data.get("issueDate"), datetime.now().strftime("%d/%m/%Y"))
    student_name = _safe_str(data.get("studentName"), "Student Name")
    reg_no = _safe_str(data.get("regNo") or data.get("schoolId"), "N/A")
    father_name = _resolve_father_name(data, "—")
    class_name = _safe_str(data.get("className"), "Class")
    cycle_month = _safe_str(data.get("month"), "")
    cycle_year = _safe_str(data.get("year"), "")
    cycle_label = _safe_str(
        data.get("billingCycle") or data.get("monthYear"),
        f"{cycle_month} {cycle_year}".strip() or "Current Cycle",
    )
    concession_type = _safe_str(
        data.get("concessionType") or data.get("discountPolicy"), "Policy"
    )
    due_date = _resolve_challan_due_label(data)
    currency = _safe_str(data.get("currency"), "Rs")
    logo_path = _safe_str(data.get("logoPath"), "") or None
    logo_data_url = _safe_str(data.get("schoolLogoDataUrl") or data.get("logoDataUrl"), "") or None

    nums = _resolve_challan_numbers(data)
    audit = _extract_audit_info(data)
    is_paid = nums["received_amount"] > 0
    status_lower = nums["status"].lower()
    is_status_paid = status_lower == "paid"
    status_style = _get_challan_status_style(status_lower)

    payment_history = _extract_last_five_payments(data)

    raw_days_overdue = data.get("daysOverdue")
    if is_status_paid:
        days_overdue = 0
    elif raw_days_overdue is not None and not isinstance(raw_days_overdue, bool):
        days_overdue = max(0, int(_safe_num(raw_days_overdue, 0)))
    else:
        days_overdue = _compute_days_overdue_py(data.get("dueDate"))

    latest_hist = payment_history[0] if payment_history else None
    paid_method_label = ""
    paid_date_label = ""
    if is_status_paid:
        paid_method_label = _safe_str(data.get("paidMethodLabel"), "") or _format_challan_payment_method_badge(
            data.get("paymentMode") or (latest_hist["method"] if latest_hist else "")
        )
        paid_date_label = _safe_str(data.get("paidDateLabel"), "") or _fmt_date(
            data.get("paidAt") or (latest_hist["date"] if latest_hist else ""), ""
        )
    paid_badge_text = " | ".join(p for p in (paid_method_label, paid_date_label) if p)
    status_note = _get_challan_status_note(status_lower, data.get("statusNote"))
    bank_info = _safe_str(data.get("bankInfo"), "")

    raw_signed = data.get("signedBalance")
    if raw_signed is not None and not isinstance(raw_signed, bool):
        try:
            signed_balance = round(float(raw_signed), 2)
        except (TypeError, ValueError):
            signed_balance = round(nums["received_amount"] - nums["total_payable"], 2)
    else:
        signed_balance = round(nums["received_amount"] - nums["total_payable"], 2)

    abs_bal = abs(signed_balance)
    if signed_balance > 0:
        bal_display = f"+ {_fmt_money(abs_bal, currency)}"
        bal_tag = "CREDIT"
        bal_color = "#047857"
        bal_bg = "#ECFDF5"
    elif signed_balance < 0:
        bal_display = f"- {_fmt_money(abs_bal, currency)}"
        bal_tag = "DUE"
        bal_color = "#BE123C"
        bal_bg = "#FFF1F2"
    else:
        bal_display = _fmt_money(0, currency)
        bal_tag = "SETTLED"
        bal_color = "#047857"
        bal_bg = "#F1F5F9"

    has_discount = nums["concession"] > 0 and nums["tuition_fee"] > 0
    unpaid_months_summary = (
        _format_unpaid_months_summary(nums["unpaid_months"])
        or f"{nums['unpaid_months_count'] or 1}m"
    )
    prev_unpaid_summary = _format_unpaid_months_summary(nums["prev_unpaid_months"])
    total_helpers: List[str] = []
    if nums["arrears_amount"] > 0:
        total_helpers.append(
            f"Prev. Arrears ({unpaid_months_summary}): {_fmt_money(nums['arrears_amount'], currency)}"
        )
    if nums["applied_late"] > 0:
        total_helpers.append(f"Incl. Late Fine: {_fmt_money(nums['applied_late'], currency)}")
    total_helper_str = " • ".join(total_helpers)

    # Fonts
    f_badge = _load_font(15, bold=True)
    f_sub = _load_font(13, bold=True)
    f_label = _load_font(12, bold=True)
    f_pill_sm = _load_font(11, bold=True)
    f_idx = _load_font(13, bold=True)
    f_fld_lbl = _load_font(15, bold=True)
    f_fld_val = _load_font(15, bold=False)
    f_fld_val_b = _load_font(16, bold=True)
    f_mono = _load_font(15, bold=True, mono=True)
    f_mono_b = _load_font(16, bold=True, mono=True)
    f_note = _load_font(11, bold=True)
    f_total_lbl = _load_font(17, bold=True)
    f_total_amt = _load_font(20, bold=True, mono=True)
    f_bal_amt = _load_font(19, bold=True, mono=True)
    f_bal_after = _load_font(12, bold=True)
    f_bal_note = _load_font(11, bold=True)
    f_tag = _load_font(10, bold=True)
    f_helpline_lbl = _load_font(12, bold=True)
    f_helpline_num = _load_font(16, bold=True, mono=True)
    f_ph_title = _load_font(12, bold=True)
    f_ph_hdr = _load_font(11, bold=True)
    f_ph_row = _load_font(12, bold=False)
    f_ph_row_mono = _load_font(12, bold=True, mono=True)
    f_ph_amt = _load_font(13, bold=True, mono=True)
    f_footer = _load_font(11, bold=False)
    f_footer_b = _load_font(11, bold=True)

    for idx, (copy_label, accent_hex, tint_hex) in enumerate(CHALLAN_COPIES):
        x0 = outer_pad + idx * (col_w + col_gap)
        x1 = x0 + col_w
        pad = 20
        ix0 = x0 + pad
        ix1 = x1 - pad
        inner_w = ix1 - ix0

        # Vertical center cut separator between left A5 and right A5 copies
        if idx > 0:
            cut_x = x0 - col_gap // 2
            _draw_dashed_vline(draw, cut_x, card_top + 10, card_bottom - 10, color=SLATE_400, dash=12, gap=9, width=2)
            cut_font = _load_font(10, bold=True)
            cut_lbl = "CUT A5"
            cw = _text_width(draw, cut_lbl, cut_font)
            pill_hw = int(cw / 2) + 4
            pill_y = card_top + 124
            draw.rounded_rectangle(
                [cut_x - pill_hw, pill_y, cut_x + pill_hw, pill_y + 18],
                radius=4,
                fill=WHITE,
                outline=SLATE_300,
                width=1,
            )
            draw.text((cut_x - cw / 2, pill_y + 3), cut_lbl, fill=SLATE_500, font=cut_font)

        # Outer card frame
        draw.rounded_rectangle(
            [x0, card_top, x1, card_bottom],
            radius=14,
            fill=WHITE,
            outline=SLATE_300,
            width=2,
        )

        # Top colored banner with crisp white-framed full-color BLS logo + LARGE BOLD school name
        banner_h = 104
        draw.rounded_rectangle(
            [x0, card_top, x1, card_top + banner_h],
            radius=14,
            fill=accent_hex,
        )
        draw.rectangle([x0, card_top + 28, x1, card_top + banner_h], fill=accent_hex)

        logo_size = 76
        logo_y = card_top + (banner_h - logo_size) // 2
        _paste_color_school_logo(
            img,
            draw,
            ix0,
            logo_y,
            logo_size,
            accent_hex,
            logo_data_url=logo_data_url,
            logo_path=logo_path,
        )

        title_x = ix0 + logo_size + 18
        title_max_w = ix1 - title_x
        school_font_sz = 36
        f_school = _load_font(school_font_sz, bold=True)
        while school_font_sz > 20 and _text_width(draw, school_name, f_school) > title_max_w:
            school_font_sz -= 2
            f_school = _load_font(school_font_sz, bold=True)
        draw.text(
            (title_x, card_top + 18),
            _truncate_text(draw, school_name, f_school, title_max_w),
            fill=WHITE,
            font=f_school,
        )
        draw.text(
            (title_x, card_top + 66),
            _truncate_text(draw, f"FEE CHALLAN  |  {cycle_label}".upper(), f_sub, title_max_w),
            fill=WHITE,
            font=f_sub,
        )

        y = card_top + banner_h + 12

        # Copy badge + color-matched Status pill row
        status_text = nums["status"].upper() if nums["status"] else ""
        badge_h = 36
        if status_text:
            pill_w = max(96, int(_text_width(draw, status_text, f_label) + 28))
            badge_w = inner_w - pill_w - 10
            draw.rounded_rectangle([ix1 - pill_w, y, ix1, y + badge_h], radius=7, fill=status_style["pill_bg"])
            st_w = _text_width(draw, status_text, f_label)
            draw.text((ix1 - pill_w + (pill_w - st_w) / 2, y + 10), status_text, fill=WHITE, font=f_label)
        else:
            badge_w = inner_w

        draw.rounded_rectangle([ix0, y, ix0 + badge_w, y + badge_h], radius=7, fill=tint_hex, outline=accent_hex, width=1)
        cb_w = _text_width(draw, copy_label, f_badge)
        draw.text((ix0 + (badge_w - cb_w) / 2, y + 8), copy_label, fill=accent_hex, font=f_badge)
        y += badge_h + 10

        # Sub-meta strip (Challan #, Due Date, and status-specific compact pill)
        draw.text((ix0 + 2, y), f"Challan #: {voucher_no}", fill=SLATE_700, font=f_label)
        show_overdue_pill = status_lower == "overdue" and days_overdue > 0
        show_paid_pill = is_status_paid and bool(paid_badge_text)
        meta_pill_text = (
            f"{days_overdue}d OVERDUE"
            if show_overdue_pill
            else paid_badge_text
            if show_paid_pill
            else ""
        )
        right_edge = ix1 - 2
        if meta_pill_text:
            mp_w = min(260, int(_text_width(draw, meta_pill_text, f_pill_sm) + 16))
            mp_x0 = ix1 - mp_w
            mp_bg = "#FFF1F2" if show_overdue_pill else "#ECFDF5"
            mp_border = "#FECDD3" if show_overdue_pill else "#A7F3D0"
            mp_fg = "#BE123C" if show_overdue_pill else "#047857"
            draw.rounded_rectangle(
                [mp_x0, y - 3, ix1, y + 20],
                radius=5,
                fill=mp_bg,
                outline=mp_border,
                width=1,
            )
            mp_drawn = _truncate_text(draw, meta_pill_text, f_pill_sm, mp_w - 10)
            mp_tw = _text_width(draw, mp_drawn, f_pill_sm)
            draw.text((mp_x0 + (mp_w - mp_tw) / 2, y + 2), mp_drawn, fill=mp_fg, font=f_pill_sm)
            right_edge = mp_x0 - 8

        max_due_w = max(120, right_edge - (ix0 + inner_w * 0.36))
        due_disp = _truncate_text(draw, f"DUE: {due_date}", f_label, max_due_w)
        dw = _text_width(draw, due_disp, f_label)
        draw.text((right_edge - dw, y), due_disp, fill="#B91C1C", font=f_label)
        y += 28

        show_after_due = (
            not is_status_paid
            and nums["balance"] > 0
            and nums["applied_late"] == 0
            and nums["standard_late"] > 0
        )

        # Exact 11-Field Table (Row 11 = signed Balance + / -, After Due & 1-line status note)
        rows_11: List[Dict[str, Any]] = [
            {
                "idx": "1.",
                "label": "Reg No",
                "value": reg_no,
                "h": 44,
                "bg": tint_hex,
                "val_color": accent_hex,
                "val_font": f_mono_b,
                "align": "left",
            },
            {
                "idx": "2.",
                "label": "Date",
                "value": issue_date,
                "h": 42,
                "val_color": SLATE_900,
                "val_font": f_mono,
                "align": "left",
            },
            {
                "idx": "3.",
                "label": "Name",
                "value": student_name.upper(),
                "h": 44,
                "val_color": SLATE_900,
                "val_font": f_fld_val_b,
                "align": "left",
            },
            {
                "idx": "4.",
                "label": "Father Name",
                "value": father_name,
                "h": 42,
                "val_color": SLATE_800,
                "val_font": f_fld_val,
                "align": "left",
            },
            {
                "idx": "5.",
                "label": "Class",
                "value": class_name,
                "h": 44,
                "val_color": SLATE_900,
                "val_font": f_fld_val_b,
                "align": "left",
                "sep_bottom": SLATE_400,
            },
            {
                "idx": "6.",
                "label": "Tuition Fee",
                "sub": f"(- {_fmt_money(nums['concession'], currency)} Discount: {concession_type})" if has_discount else "",
                "sub_color": "#047857",
                "value": _fmt_money(nums["tuition_fee"], currency),
                "h": 54 if has_discount else 43,
                "val_color": SLATE_900,
                "val_font": f_mono,
                "align": "right",
            },
            {
                "idx": "7.",
                "label": "Annual Charges",
                "value": _fmt_money(nums["annual_charges"], currency),
                "h": 42,
                "val_color": SLATE_900,
                "val_font": f_mono,
                "align": "right",
            },
            {
                "idx": "8.",
                "label": "Other",
                "value": _fmt_money(nums["other_charges"], currency),
                "h": 42,
                "val_color": SLATE_900,
                "val_font": f_mono,
                "align": "right",
            },
            {
                "idx": "9.",
                "label": "Total",
                "sub": total_helper_str,
                "sub_color": SLATE_700,
                "value": _fmt_money(nums["total_payable"], currency),
                "h": 62 if total_helper_str else 52,
                "bg": tint_hex,
                "border_top": accent_hex,
                "border_bottom": accent_hex,
                "lbl_color": accent_hex,
                "lbl_font": f_total_lbl,
                "val_color": accent_hex,
                "val_font": f_total_amt,
                "align": "right",
            },
            {
                "idx": "10.",
                "label": "Received",
                "value": _fmt_money(nums["received_amount"], currency),
                "h": 44,
                "bg": "#ECFDF5" if is_paid else WHITE,
                "val_color": "#047857" if is_paid else SLATE_500,
                "val_font": f_mono_b if is_paid else f_mono,
                "align": "right",
            },
            {
                "idx": "11.",
                "label": "Balance",
                "tag": bal_tag,
                "value": bal_display,
                "h": 90 if show_after_due else 72,
                "bg": bal_bg,
                "lbl_color": bal_color,
                "lbl_font": f_fld_val_b,
                "val_color": bal_color,
                "val_font": f_bal_amt,
                "align": "right",
                "is_balance_row": True,
            },
        ]

        table_top = y
        total_table_h = sum(r["h"] for r in rows_11)
        draw.rounded_rectangle(
            [ix0, table_top, ix1, table_top + total_table_h],
            radius=10,
            fill=WHITE,
            outline=SLATE_300,
            width=2,
        )

        idx_col_x = ix0 + 38
        lbl_col_x = ix0 + 46
        val_col_x = ix0 + int(inner_w * 0.46)
        lbl_max_w = val_col_x - lbl_col_x - 8
        val_max_w = ix1 - val_col_x - 14

        # Pass 1: Draw row background fills FIRST
        bg_y = table_top
        for row in rows_11:
            rh = row["h"]
            bg_fill = row.get("bg")
            if bg_fill and bg_fill != WHITE:
                draw.rectangle([ix0 + 2, bg_y + 1, ix1 - 2, bg_y + rh - 1], fill=bg_fill)
            bg_y += rh

        # Pass 2: Composite subtle diagonal RGBA watermark strictly BEHIND text & borders
        if status_style["wm_text"]:
            _composite_diagonal_watermark(
                img,
                ix0 + 2,
                table_top + 2,
                ix1 - 2,
                table_top + total_table_h - 2,
                status_style["wm_text"],
                status_style["wm_rgba"],
            )
            # Re-bind draw after paste for consistent drawing state
            draw = ImageDraw.Draw(img)

        # Pass 3: Draw crisp borders, rules, labels, tags & amounts ON TOP of watermark
        ry = table_top
        for r_idx, row in enumerate(rows_11):
            rh = row["h"]
            if row.get("border_top"):
                draw.line([(ix0, ry), (ix1, ry)], fill=row["border_top"], width=3)

            sub_txt = row.get("sub") or ""
            idx_font = f_idx
            lbl_font = row.get("lbl_font", f_fld_lbl)
            lbl_color = row.get("lbl_color", SLATE_700)
            val_font = row.get("val_font", f_fld_val)
            val_color = row.get("val_color", SLATE_900)

            if row.get("is_balance_row"):
                ly = ry + 10
                idx_w = _text_width(draw, row["idx"], idx_font)
                draw.text((idx_col_x - idx_w, ly + 1), row["idx"], fill=lbl_color, font=idx_font)
                lbl_drawn = _truncate_text(draw, row["label"], lbl_font, lbl_max_w)
                draw.text((lbl_col_x, ly), lbl_drawn, fill=lbl_color, font=lbl_font)

                tag_txt = row.get("tag")
                if tag_txt:
                    lbl_w_px = _text_width(draw, lbl_drawn, lbl_font)
                    tag_x = int(lbl_col_x + lbl_w_px + 10)
                    tag_w = int(_text_width(draw, tag_txt, f_tag) + 14)
                    tag_y = ry + 10
                    draw.rounded_rectangle([tag_x, tag_y, tag_x + tag_w, tag_y + 20], radius=5, fill=WHITE, outline=lbl_color, width=1)
                    draw.text((tag_x + 7, tag_y + 4), tag_txt, fill=lbl_color, font=f_tag)

                val_text = _truncate_text(draw, row["value"], val_font, val_max_w)
                vw_px = _text_width(draw, val_text, val_font)
                draw.text((ix1 - vw_px - 14, ry + 8), val_text, fill=val_color, font=val_font)

                _draw_dashed_hline(draw, lbl_col_x, ix1 - 14, ry + 36, color=SLATE_300, dash=5, gap=4, width=1)
                meta_max_w = ix1 - lbl_col_x - 14
                if show_after_due:
                    after_lbl = f"After Due (+{_fmt_money(nums['standard_late'], currency)} Fine):"
                    after_val = _fmt_money(nums["payable_after_due"], currency)
                    draw.text(
                        (lbl_col_x, ry + 43),
                        _truncate_text(draw, after_lbl, f_bal_after, meta_max_w - 130),
                        fill="#BE123C",
                        font=f_bal_after,
                    )
                    draw.text(
                        (ix1 - _text_width(draw, after_val, f_bal_after) - 14, ry + 43),
                        after_val,
                        fill="#BE123C",
                        font=f_bal_after,
                    )
                    note_drawn = _truncate_text(draw, status_note, f_bal_note, meta_max_w)
                    draw.text((lbl_col_x, ry + 64), note_drawn, fill=status_style["note_color"], font=f_bal_note)
                else:
                    note_drawn = _truncate_text(draw, status_note, f_bal_note, meta_max_w)
                    draw.text((lbl_col_x, ry + 46), note_drawn, fill=status_style["note_color"], font=f_bal_note)
            else:
                ly = ry + (8 if sub_txt else (rh - 18) // 2)
                idx_w = _text_width(draw, row["idx"], idx_font)
                draw.text((idx_col_x - idx_w, ly + 1), row["idx"], fill=lbl_color if row.get("lbl_color") else SLATE_500, font=idx_font)
                lbl_drawn = _truncate_text(draw, row["label"], lbl_font, lbl_max_w)
                draw.text((lbl_col_x, ly), lbl_drawn, fill=lbl_color, font=lbl_font)

                tag_txt = row.get("tag")
                if tag_txt:
                    lbl_w_px = _text_width(draw, lbl_drawn, lbl_font)
                    tag_x = int(lbl_col_x + lbl_w_px + 10)
                    tag_w = int(_text_width(draw, tag_txt, f_tag) + 14)
                    tag_y = ry + (rh - 20) // 2
                    draw.rounded_rectangle([tag_x, tag_y, tag_x + tag_w, tag_y + 20], radius=5, fill=WHITE, outline=lbl_color, width=1)
                    draw.text((tag_x + 7, tag_y + 4), tag_txt, fill=lbl_color, font=f_tag)

                if sub_txt:
                    draw.text(
                        (lbl_col_x, ry + rh - 20),
                        _truncate_text(draw, sub_txt, f_note, inner_w - 220),
                        fill=row.get("sub_color", SLATE_600),
                        font=f_note,
                    )

                val_text = _truncate_text(draw, row["value"], val_font, val_max_w)
                vy = ry + (rh - (24 if val_font in (f_total_amt, f_bal_amt) else 18)) // 2
                if row.get("align") == "right":
                    vw_px = _text_width(draw, val_text, val_font)
                    draw.text((ix1 - vw_px - 14, vy), val_text, fill=val_color, font=val_font)
                else:
                    draw.text((val_col_x, vy), val_text, fill=val_color, font=val_font)

            ry += rh
            if row.get("border_bottom"):
                draw.line([(ix0, ry), (ix1, ry)], fill=row["border_bottom"], width=3)
            elif r_idx < len(rows_11) - 1:
                sep_col = row.get("sep_bottom", SLATE_200)
                sep_w = 2 if row.get("sep_bottom") else 1
                draw.line([(ix0 + 2, ry), (ix1 - 2, ry)], fill=sep_col, width=sep_w)

        draw.rounded_rectangle(
            [ix0, table_top, ix1, table_top + total_table_h],
            radius=10,
            outline=SLATE_300,
            width=2,
        )

        y = table_top + total_table_h + 12

        # Explicit unpaid previous month notice / single-voucher memo strip
        if nums["arrears_amount"] > 0 or nums["prev_arrears_amount"] > 0:
            is_bulk_notice = nums["arrears_amount"] > 0
            notice_text = (
                f"Previous Fee Unpaid: {unpaid_months_summary} ({_fmt_money(nums['arrears_amount'], currency)}) — please clear with this challan."
                if is_bulk_notice
                else f"Previous Unpaid Fee: {prev_unpaid_summary or 'Prior Month(s)'} ({_fmt_money(nums['prev_arrears_amount'], currency)}) • Total w/ Arrears: {_fmt_money(nums['combined_with_arrears'], currency)}"
            )
            f_notice = _load_font(12, bold=True)
            notice_lines = _wrap_text(draw, notice_text, f_notice, inner_w - 30, max_lines=2)
            notice_h = 42 if len(notice_lines) > 1 else 30
            fill_bg = "#FFF1F2" if is_bulk_notice else "#FFFBEB"
            border_c = "#FECDD3" if is_bulk_notice else "#FCD34D"
            accent_c = "#BE123C" if is_bulk_notice else "#D97706"
            text_c = "#9F1239" if is_bulk_notice else "#92400E"
            draw.rounded_rectangle([ix0, y, ix1, y + notice_h], radius=7, fill=fill_bg, outline=border_c, width=1)
            draw.rectangle([ix0, y, ix0 + 6, y + notice_h], fill=accent_c)
            ny = y + 8
            for nl in notice_lines:
                draw.text((ix0 + 16, ny), nl, fill=text_c, font=f_notice)
                ny += 16
            y += notice_h + 10

        # Compact Left-Aligned BLS Helpline Strip + optional bankInfo
        hl_lbl = "BLS HELPLINE:"
        hl_lbl_w = _text_width(draw, hl_lbl, f_helpline_lbl)
        phone_x = ix0 + 18 + int(hl_lbl_w) + 8
        phone_drawn = _truncate_text(draw, school_phone, f_helpline_num, inner_w * 0.48)
        ph_w = _text_width(draw, phone_drawn, f_helpline_num)
        right_avail = (ix1 - 14) - (phone_x + ph_w + 16)
        bank_inline = (
            bool(bank_info)
            and right_avail >= 120
            and _text_width(draw, bank_info, f_footer) <= right_avail
        )
        helpline_h = 42 if (not bank_info or bank_inline) else 60

        draw.rounded_rectangle([ix0, y, ix1, y + helpline_h], radius=8, fill=SLATE_50, outline=SLATE_300, width=1)
        draw.rectangle([ix0, y, ix0 + 7, y + helpline_h], fill=accent_hex)
        draw.text((ix0 + 18, y + 14), hl_lbl, fill=SLATE_500, font=f_helpline_lbl)
        draw.text((phone_x, y + 11), phone_drawn, fill=SLATE_900, font=f_helpline_num)
        if bank_info:
            if bank_inline:
                bw = _text_width(draw, bank_info, f_footer)
                draw.text((ix1 - bw - 14, y + 15), bank_info, fill=SLATE_700, font=f_footer)
            else:
                bank_drawn = _truncate_text(draw, bank_info, f_footer, inner_w - 34)
                draw.text((ix0 + 18, y + 36), bank_drawn, fill=SLATE_700, font=f_footer)
        y += helpline_h + 12

        # Compact Payment History (Last 5) mini-table
        audit_top = card_bottom - 108
        ph_title_h = 28
        ph_col_h = 24
        ph_row_h = 27
        ph_body_h = (len(payment_history) * ph_row_h) if payment_history else 36
        desired_ph_h = ph_title_h + ph_col_h + ph_body_h
        max_ph_h = max(84, audit_top - y - 10)
        ph_h = min(desired_ph_h, max_ph_h)

        draw.rounded_rectangle([ix0, y, ix1, y + ph_h], radius=8, fill=WHITE, outline=SLATE_300, width=1)
        draw.rectangle([ix0 + 1, y + 1, ix1 - 1, y + ph_title_h], fill=SLATE_100)
        draw.line([(ix0, y + ph_title_h), (ix1, y + ph_title_h)], fill=SLATE_300, width=1)
        draw.text((ix0 + 14, y + 7), "PAYMENT HISTORY (LAST 5)", fill=SLATE_700, font=f_ph_title)

        py_pos = y + ph_title_h
        draw.rectangle([ix0 + 1, py_pos, ix1 - 1, py_pos + ph_col_h], fill=SLATE_50)
        draw.line([(ix0, py_pos + ph_col_h), (ix1, py_pos + ph_col_h)], fill=SLATE_200, width=1)
        c_date_x = ix0 + 14
        c_method_x = ix0 + 150
        draw.text((c_date_x, py_pos + 6), "DATE", fill=SLATE_500, font=f_ph_hdr)
        draw.text((c_method_x, py_pos + 6), "METHOD / RECEIPT", fill=SLATE_500, font=f_ph_hdr)
        amt_hdr_w = _text_width(draw, "AMOUNT", f_ph_hdr)
        draw.text((ix1 - amt_hdr_w - 14, py_pos + 6), "AMOUNT", fill=SLATE_500, font=f_ph_hdr)
        py_pos += ph_col_h

        if not payment_history:
            empty_txt = "No previous payments"
            ew = _text_width(draw, empty_txt, f_ph_row)
            draw.text((ix0 + (inner_w - ew) / 2, py_pos + 10), empty_txt, fill=SLATE_400, font=f_ph_row)
        else:
            for r_i, p_item in enumerate(payment_history):
                if py_pos + ph_row_h > y + ph_h + 2:
                    break
                draw.text((c_date_x, py_pos + 6), p_item["date"], fill=SLATE_700, font=f_ph_row_mono)
                m_txt = _truncate_text(
                    draw,
                    f"{p_item['method']}  {p_item['receiptNo']}",
                    f_ph_row,
                    inner_w - 300,
                )
                draw.text((c_method_x, py_pos + 6), m_txt, fill=SLATE_700, font=f_ph_row)
                a_txt = _fmt_money(p_item["amount"], currency)
                draw.text((ix1 - _text_width(draw, a_txt, f_ph_amt) - 14, py_pos + 6), a_txt, fill="#047857", font=f_ph_amt)
                py_pos += ph_row_h
                if r_i < len(payment_history) - 1:
                    draw.line([(ix0 + 8, py_pos), (ix1 - 8, py_pos)], fill=SLATE_100, width=1)

        # Signatures & Tiny Printed By Audit Strip pinned at bottom
        _draw_dashed_hline(draw, ix0, ix1, audit_top - 6, color=SLATE_300)
        sig_w = (inner_w - 24) // 2
        sig_y = audit_top + 32
        draw.line([(ix0, sig_y), (ix0 + sig_w, sig_y)], fill=SLATE_400, width=2)
        draw.line([(ix1 - sig_w, sig_y), (ix1, sig_y)], fill=SLATE_400, width=2)
        s1 = "Accounts / Office Signature"
        s2 = "Cashier Stamp"
        draw.text((ix0 + (sig_w - _text_width(draw, s1, f_footer_b)) / 2, sig_y + 6), s1, fill=SLATE_600, font=f_footer_b)
        draw.text((ix1 - sig_w + (sig_w - _text_width(draw, s2, f_footer_b)) / 2, sig_y + 6), s2, fill=SLATE_600, font=f_footer_b)

        stamp_y = sig_y + 30
        stamp_h = card_bottom - 12 - stamp_y
        draw.rounded_rectangle([ix0, stamp_y, ix1, stamp_y + stamp_h], radius=6, fill=SLATE_100, outline=SLATE_300, width=1)
        printed_line = f"Printed By: {audit['printedStamp']}"
        draw.text((ix0 + 10, stamp_y + 7), _truncate_text(draw, printed_line, f_footer_b, inner_w * 0.62), fill=SLATE_800, font=f_footer_b)
        at_str = f"Printed: {audit['printedAt']}"
        draw.text((ix1 - _text_width(draw, at_str, f_footer) - 10, stamp_y + 8), at_str, fill=SLATE_500, font=f_footer)

    return img


def generate_a4_3part_challan_pdf(payload: Dict[str, Any]) -> bytes:
    """Generate Landscape A4 2-part (2 × A5 Portrait) institutional fee challan PDF.

    Cutting the Landscape A4 sheet down the center yields two exact A5 Portrait slips:
    1. SCHOOL COPY (A5) (#1B5E20)
    2. STUDENT / PARENT COPY (A5) (#B71C1C)

    Supports both single-challan payloads and bulk `challans[]` batch payloads
    (1 Landscape A4 sheet = 2 × A5 copies per student).
    """
    data = payload if isinstance(payload, dict) else {}
    raw_challans = data.get("challans")
    if isinstance(raw_challans, list) and len(raw_challans) > 0:
        if len(raw_challans) > MAX_PDF_ITEMS:
            raise ValueError(f"Batch size exceeds maximum limit of {MAX_PDF_ITEMS} challans.")
        parent_defaults = {
            k: v for k, v in data.items() if k != "challans" and v is not None
        }
        pages: List[Image.Image] = []
        for item in raw_challans:
            if not isinstance(item, dict):
                continue
            merged = dict(parent_defaults)
            for k, v in item.items():
                if v is not None:
                    merged[k] = v
            pages.append(_render_single_challan_page(merged))
        if pages:
            return _pages_to_pdf_bytes(pages)

    return _pages_to_pdf_bytes([_render_single_challan_page(data)])


def generate_a4_receipt_pdf(payload: Dict[str, Any]) -> bytes:
    """Generate Portrait A4 Official Fee Receipt / Payment Voucher PDF."""
    data = payload if isinstance(payload, dict) else {}
    img = Image.new("RGB", A4_PORTRAIT_SIZE, WHITE)
    draw = ImageDraw.Draw(img)

    w, h = A4_PORTRAIT_SIZE
    margin = 64
    x0, x1 = margin, w - margin
    inner_w = x1 - x0

    school_name = _safe_str(data.get("schoolName") or data.get("institutionName"), "BLS School System")
    school_sub = _safe_str(data.get("schoolSubtitle"), "Esakhel Institutional Finance & Accounts Department")
    receipt_no = _safe_str(data.get("receiptNo") or data.get("voucherNo"), "REC-0001")
    voucher_no = _safe_str(data.get("voucherNo") or data.get("challanNo"), receipt_no)
    student_name = _safe_str(data.get("studentName"), "Student Name")
    reg_no = _safe_str(data.get("regNo") or data.get("schoolId"), "N/A")
    father_name = _resolve_father_name(data, "—")
    class_name = _safe_str(data.get("className"), "Class")
    cycle_month = _safe_str(data.get("month"), "")
    cycle_year = _safe_str(data.get("year"), "")
    cycle_label = _safe_str(data.get("billingCycle"), f"{cycle_month} {cycle_year}".strip() or "Current Cycle")
    fee_type = _safe_str(data.get("feeType"), "Tuition Fee")
    payment_method = _safe_str(data.get("paymentMethod") or data.get("paymentMode") or data.get("method"), "Cash").upper()
    payment_ref = _safe_str(
        data.get("referenceNo") or data.get("transactionId") or data.get("reference"), "-"
    )
    remarks = _safe_str(data.get("remarks") or data.get("notes"), "Official institutional fee collection acknowledged.")
    currency = _safe_str(data.get("currency"), "Rs")
    logo_path = _safe_str(data.get("logoPath"), "") or None

    nums = _resolve_challan_numbers(data)
    amount_paid_now = _safe_num(
        data.get("amountPaid")
        or data.get("paymentAmount")
        or data.get("amount")
        or nums["paid"]
        or nums["total_fee"],
        0.0,
    )
    if amount_paid_now <= 0 and nums["total_fee"] > 0:
        amount_paid_now = nums["total_fee"]
    amount_words = _safe_str(data.get("amountInWords"), number_to_words(amount_paid_now))

    audit = _extract_audit_info(data)
    received_stamp = audit["receivedStamp"] or audit["printedStamp"]

    # Fonts
    f_title = _load_font(32, bold=True)
    f_sub = _load_font(15, bold=True)
    f_doc_type = _load_font(24, bold=True)
    f_sec = _load_font(14, bold=True)
    f_lbl = _load_font(14, bold=True)
    f_val = _load_font(17, bold=True)
    f_body = _load_font(16, bold=False)
    f_mono = _load_font(17, bold=True, mono=True)
    f_big_amt = _load_font(30, bold=True, mono=True)
    f_words = _load_font(15, italic=True)
    f_small = _load_font(13, bold=False)
    f_small_b = _load_font(13, bold=True)

    # Outer border frame
    draw.rounded_rectangle([34, 34, w - 34, h - 34], radius=16, fill=WHITE, outline=SLATE_300, width=2)

    # Top Accent Header
    y = 64
    _paste_school_logo(img, draw, x0, y, 82, SLATE_900, logo_path=logo_path)
    draw.text((x0 + 102, y + 6), _truncate_text(draw, school_name, f_title, inner_w - 360), fill=SLATE_900, font=f_title)
    draw.text((x0 + 102, y + 48), _truncate_text(draw, school_sub.upper(), f_sub, inner_w - 360), fill=SLATE_500, font=f_sub)

    # Right side Receipt Number Badge
    badge_w = 270
    draw.rounded_rectangle([x1 - badge_w, y, x1, y + 84], radius=12, fill="#0F172A")
    draw.text((x1 - badge_w + 18, y + 12), "RECEIPT / VOUCHER NO", fill=SLATE_300, font=_load_font(12, bold=True))
    draw.text((x1 - badge_w + 18, y + 36), _truncate_text(draw, receipt_no, _load_font(22, bold=True, mono=True), badge_w - 36), fill=WHITE, font=_load_font(22, bold=True, mono=True))

    y += 110
    draw.line([(x0, y), (x1, y)], fill=SLATE_900, width=3)
    y += 22

    # Document Title + Status Pill
    draw.text((x0, y), "OFFICIAL FEE RECEIPT & PAYMENT VOUCHER", fill=SLATE_900, font=f_doc_type)
    status_label = "PAID IN FULL" if nums["balance"] <= 0 else f"PARTIAL ({nums['status'].upper()})"
    status_bg = "#E8F5E9" if nums["balance"] <= 0 else "#FEF3C7"
    status_fg = "#1B5E20" if nums["balance"] <= 0 else "#B45309"
    pill_w = int(_text_width(draw, status_label, f_sec) + 34)
    draw.rounded_rectangle([x1 - pill_w, y, x1, y + 34], radius=17, fill=status_bg, outline=status_fg, width=2)
    draw.text((x1 - pill_w + 17, y + 8), status_label, fill=status_fg, font=f_sec)
    y += 58

    # Metadata & Student Info Grid (2 Cards side by side)
    card_gap = 24
    half_w = (inner_w - card_gap) // 2
    card_h = 210
    # Left Card: Student Details
    draw.rounded_rectangle([x0, y, x0 + half_w, y + card_h], radius=12, fill=SLATE_50, outline=SLATE_200, width=2)
    cy = y + 18
    draw.text((x0 + 20, cy), "PAYEE / STUDENT INFORMATION", fill="#0D47A1", font=f_sec)
    cy += 28
    draw.text((x0 + 20, cy), _truncate_text(draw, student_name.upper(), _load_font(21, bold=True), half_w - 40), fill=SLATE_900, font=_load_font(21, bold=True))
    cy += 34
    for lbl, val in [
        ("Reg / School ID:", reg_no),
        ("Father / Guardian:", father_name),
        ("Class & Section:", class_name),
        ("Academic Cycle:", cycle_label),
    ]:
        draw.text((x0 + 20, cy), lbl, fill=SLATE_500, font=f_lbl)
        draw.text((x0 + 175, cy - 1), _truncate_text(draw, val, f_val, half_w - 195), fill=SLATE_800, font=f_val)
        cy += 29

    # Right Card: Transaction Metadata
    rx0 = x0 + half_w + card_gap
    draw.rounded_rectangle([rx0, y, x1, y + card_h], radius=12, fill=SLATE_50, outline=SLATE_200, width=2)
    cy = y + 18
    draw.text((rx0 + 20, cy), "VOUCHER & PAYMENT METADATA", fill="#0D47A1", font=f_sec)
    cy += 30
    for lbl, val in [
        ("Challan / Ref #:", voucher_no),
        ("Payment Date:", audit["receivedAt"]),
        ("Payment Mode:", payment_method),
        ("Transaction Ref:", payment_ref),
        ("Fee Category:", fee_type.upper()),
    ]:
        draw.text((rx0 + 20, cy), lbl, fill=SLATE_500, font=f_lbl)
        draw.text((rx0 + 175, cy - 1), _truncate_text(draw, val, f_val, half_w - 195), fill=SLATE_800, font=f_val)
        cy += 29

    y += card_h + 32

    # Itemized Payment Table
    draw.text((x0, y), "ITEMIZED PAYMENT SCHEDULE", fill=SLATE_700, font=f_sec)
    y += 26

    line_items = data.get("items") if isinstance(data.get("items"), list) and data.get("items") else None
    if line_items and len(line_items) > MAX_PDF_ITEMS:
        raise ValueError(f"Receipt exceeds maximum limit of {MAX_PDF_ITEMS} line items.")
    if line_items:
        rows: List[Tuple[str, str, str, str]] = []
        for idx_i, item in enumerate(line_items, start=1):
            if not isinstance(item, dict):
                continue
            desc = _safe_str(item.get("description") or item.get("label"), f"Item {idx_i}")
            cat = _safe_str(item.get("category"), fee_type)
            note = _safe_str(item.get("note"), "-")
            amt = _fmt_money(item.get("amount"), currency)
            rows.append((str(idx_i), desc, f"{cat} ({note})" if note != "-" else cat, amt))
    else:
        rows = [
            ("1", f"Gross {fee_type} Assessment ({cycle_label})", "Base Fee Charge", _fmt_money(nums["base_fee"], currency)),
            ("2", f"Approved Concession ({_safe_str(data.get('concessionType'), 'Policy')})", "Discount / Relief", f"- {_fmt_money(nums['concession'], currency)}"),
            ("3", "Late Fee / Surcharge Applied", "Cutoff Adjustment", f"+ {_fmt_money(nums['applied_late'], currency)}"),
            ("4", "Net Assessed Payable", "Total Invoice Value", _fmt_money(nums["total_fee"], currency)),
            ("5", "Amount Received (This Voucher)", f"Mode: {payment_method}", _fmt_money(amount_paid_now, currency)),
        ]

    col_widths = [64, 520, 290, inner_w - 64 - 520 - 290]
    hdr_h = 46
    row_h = 48
    tbl_h = hdr_h + row_h * len(rows)
    draw.rounded_rectangle([x0, y, x1, y + tbl_h], radius=12, fill=WHITE, outline=SLATE_300, width=2)
    draw.rounded_rectangle([x0, y, x1, y + hdr_h], radius=12, fill=SLATE_900)
    draw.rectangle([x0, y + 24, x1, y + hdr_h], fill=SLATE_900)

    headers = ["#", "PARTICULARS / FEE HEAD", "CATEGORY / NOTE", "AMOUNT"]
    cx = x0
    for c_idx, (h_txt, cw) in enumerate(zip(headers, col_widths)):
        if c_idx == 3:
            tw = _text_width(draw, h_txt, f_sec)
            draw.text((cx + cw - tw - 18, y + 14), h_txt, fill=WHITE, font=f_sec)
        else:
            draw.text((cx + 16, y + 14), h_txt, fill=WHITE, font=f_sec)
        cx += cw

    ry = y + hdr_h
    for r_idx, row_vals in enumerate(rows):
        is_highlight = r_idx == len(rows) - 1
        if is_highlight:
            draw.rectangle([x0 + 2, ry, x1 - 2, ry + row_h - 1], fill="#EFF6FF")
        elif r_idx % 2 == 1:
            draw.rectangle([x0 + 2, ry, x1 - 2, ry + row_h - 1], fill=SLATE_50)

        cx = x0
        for c_idx, (cell_txt, cw) in enumerate(zip(row_vals, col_widths)):
            font_use = f_val if is_highlight else f_body
            if c_idx == 3:
                font_use = f_mono
                tw = _text_width(draw, cell_txt, font_use)
                draw.text((cx + cw - tw - 18, ry + 14), cell_txt, fill="#0D47A1" if is_highlight else SLATE_900, font=font_use)
            else:
                draw.text((cx + 16, ry + 14), _truncate_text(draw, cell_txt, font_use, cw - 28), fill=SLATE_900 if is_highlight else SLATE_700, font=font_use)
            cx += cw

        if r_idx < len(rows) - 1:
            draw.line([(x0 + 10, ry + row_h), (x1 - 10, ry + row_h)], fill=SLATE_200, width=1)
        ry += row_h

    y += tbl_h + 28

    # Highlighted Summary Banner (Received Amount + Balance + Words)
    sum_h = 152
    draw.rounded_rectangle([x0, y, x1, y + sum_h], radius=12, fill="#E8F5E9", outline="#1B5E20", width=2)
    draw.text((x0 + 24, y + 20), "AMOUNT RECEIVED / ACKNOWLEDGED", fill="#1B5E20", font=f_sec)
    amt_str = _fmt_money(amount_paid_now, currency)
    draw.text((x1 - _text_width(draw, amt_str, f_big_amt) - 24, y + 16), amt_str, fill="#1B5E20", font=f_big_amt)

    draw.line([(x0 + 20, y + 66), (x1 - 20, y + 66)], fill="#A5D6A7", width=1)
    bal_txt = f"Remaining Balance After This Payment: {_fmt_money(nums['balance'], currency)}"
    draw.text((x0 + 24, y + 78), bal_txt, fill=SLATE_800, font=f_val)
    words_lines = _wrap_text(draw, f"Amount in Words: {amount_words}", f_words, inner_w - 48, max_lines=2)
    wy = y + 108
    for wl in words_lines:
        draw.text((x0 + 24, wy), wl, fill=SLATE_700, font=f_words)
        wy += 20

    y += sum_h + 18

    # Optional single-voucher memo strip for prior unpaid monthly invoices
    if nums["prev_arrears_amount"] > 0:
        prev_lbl = _format_unpaid_months_summary(nums["prev_unpaid_months"]) or "Prior Month(s)"
        memo_text = (
            f"Previous Unpaid Fee: {prev_lbl} ({_fmt_money(nums['prev_arrears_amount'], currency)})"
            f" • Total w/ Arrears: {_fmt_money(nums['combined_with_arrears'], currency)}"
        )
        memo_h = 52
        draw.rounded_rectangle([x0, y, x1, y + memo_h], radius=8, fill="#FFFBEB", outline="#FCD34D", width=2)
        draw.rectangle([x0, y, x0 + 8, y + memo_h], fill="#D97706")
        draw.text(
            (x0 + 20, y + 16),
            _truncate_text(draw, memo_text, f_val, inner_w - 36),
            fill="#92400E",
            font=f_val,
        )
        y += memo_h + 16
    else:
        y += 8

    # Remarks box
    rem_h = 74
    draw.rounded_rectangle([x0, y, x1, y + rem_h], radius=10, fill=SLATE_50, outline=SLATE_200, width=1)
    draw.text((x0 + 18, y + 12), "ACCOUNTING REMARKS & VERIFICATION NOTE", fill=SLATE_500, font=_load_font(12, bold=True))
    rem_lines = _wrap_text(draw, remarks, f_body, inner_w - 36, max_lines=2)
    rmy = y + 32
    for rl in rem_lines:
        draw.text((x0 + 18, rmy), rl, fill=SLATE_700, font=f_body)
        rmy += 20

    # Prominent Received By & Printed By Audit + Signature Section at bottom
    sig_section_top = h - 340
    _draw_dashed_hline(draw, x0, x1, sig_section_top, color=SLATE_300)

    box_gap = 28
    box_w = (inner_w - box_gap) // 2
    box_y = sig_section_top + 24
    box_h = 190

    # Card 1: Received By (Collector / Cashier)
    draw.rounded_rectangle([x0, box_y, x0 + box_w, box_y + box_h], radius=12, fill="#F0FDF4", outline="#1B5E20", width=2)
    draw.text((x0 + 20, box_y + 16), "PAYMENT RECEIVED BY (COLLECTOR / CASHIER)", fill="#1B5E20", font=_load_font(13, bold=True))
    draw.text((x0 + 20, box_y + 44), _truncate_text(draw, received_stamp, _load_font(19, bold=True), box_w - 40), fill=SLATE_900, font=_load_font(19, bold=True))
    draw.text((x0 + 20, box_y + 74), f"Received Timestamp: {audit['receivedAt']}", fill=SLATE_600, font=f_small)
    draw.line([(x0 + 24, box_y + 146), (x0 + box_w - 24, box_y + 146)], fill=SLATE_500, width=2)
    draw.text((x0 + 24, box_y + 154), "Authorized Signature & Official Stamp", fill=SLATE_600, font=f_small_b)

    # Card 2: Printed By (Audit Trail)
    px0 = x0 + box_w + box_gap
    draw.rounded_rectangle([px0, box_y, x1, box_y + box_h], radius=12, fill=SLATE_50, outline=SLATE_300, width=2)
    draw.text((px0 + 20, box_y + 16), "DOCUMENT PRINTED BY (SYSTEM AUDIT)", fill="#0D47A1", font=_load_font(13, bold=True))
    draw.text((px0 + 20, box_y + 44), _truncate_text(draw, audit["printedStamp"], _load_font(19, bold=True), box_w - 40), fill=SLATE_900, font=_load_font(19, bold=True))
    draw.text((px0 + 20, box_y + 74), f"Printed Timestamp: {audit['printedAt']}", fill=SLATE_600, font=f_small)
    draw.line([(px0 + 24, box_y + 146), (x1 - 24, box_y + 146)], fill=SLATE_500, width=2)
    draw.text((px0 + 24, box_y + 154), "Parent / Student / Accounts Verification", fill=SLATE_600, font=f_small_b)

    # Bottom verification line
    footer_y = h - 82
    draw.text((x0, footer_y), f"System-generated A4 Receipt • {school_name} • Ref: {receipt_no}", fill=SLATE_400, font=f_small)
    p_right = "Page 1 of 1"
    draw.text((x1 - _text_width(draw, p_right, f_small_b), footer_y), p_right, fill=SLATE_500, font=f_small_b)

    return _pages_to_pdf_bytes([img])


def _normalize_report_sections(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Normalize top-level columns/headers/rows or multi-section payloads into a uniform list."""
    raw_sections = data.get("sections")
    if isinstance(raw_sections, list) and raw_sections:
        normalized: List[Dict[str, Any]] = []
        for idx, sec in enumerate(raw_sections):
            if not isinstance(sec, dict):
                continue
            cols = (
                sec.get("columns")
                if isinstance(sec.get("columns"), list)
                else (sec.get("headers") if isinstance(sec.get("headers"), list) else [])
            )
            rows = sec.get("rows") if isinstance(sec.get("rows"), list) else []
            sec_summary = sec.get("summary") if isinstance(sec.get("summary"), list) else []
            normalized.append(
                {
                    "title": _safe_str(sec.get("title") or sec.get("heading"), f"Section {idx + 1}"),
                    "columns": cols,
                    "rows": rows,
                    "totalsRow": sec.get("totalsRow") if isinstance(sec.get("totalsRow"), list) else None,
                    "summary": sec_summary,
                }
            )
        if normalized:
            return normalized

    cols = (
        data.get("columns")
        if isinstance(data.get("columns"), list)
        else (data.get("headers") if isinstance(data.get("headers"), list) else [])
    )
    rows = data.get("rows") if isinstance(data.get("rows"), list) else []
    totals_row = data.get("totalsRow") if isinstance(data.get("totalsRow"), list) else None
    if cols or rows:
        return [
            {
                "title": _safe_str(
                    data.get("tableTitle") or data.get("heading"),
                    "Institutional Report Details",
                ),
                "columns": cols,
                "rows": rows,
                "totalsRow": totals_row,
                "summary": [],
            }
        ]
    return [
        {
            "title": "Report Summary",
            "columns": [{"label": "Item", "align": "left"}, {"label": "Value", "align": "right"}],
            "rows": [["No tabular rows supplied in payload", "-"]],
            "totalsRow": None,
            "summary": [],
        }
    ]


_RIGHT_ALIGN_COL_RE = re.compile(
    r"\b(amount|total|balance|fee|paid|debit|credit|dr|cr|pct|score|allocated|advance|net)\b"
)


def _resolve_column_specs(
    raw_cols: List[Any], sample_rows: List[Any], total_width: int
) -> List[Dict[str, Any]]:
    """Normalize column definitions with smart proportional widths & alignment."""
    col_count = len(raw_cols)
    if col_count == 0 and sample_rows:
        first = sample_rows[0]
        if isinstance(first, dict):
            raw_cols = list(first.keys())
            col_count = len(raw_cols)
        elif isinstance(first, (list, tuple)):
            raw_cols = [f"Column {i + 1}" for i in range(len(first))]
            col_count = len(raw_cols)
    if col_count == 0:
        raw_cols = ["Description", "Amount / Value"]
        col_count = 2

    specs: List[Dict[str, Any]] = []
    weights: List[float] = []
    min_widths: List[int] = []
    sampled = sample_rows[:25]

    for col_idx, c in enumerate(raw_cols):
        if isinstance(c, dict):
            label = _safe_str(c.get("label") or c.get("header") or c.get("key"), "Col")
            key = _safe_str(c.get("key"), label)
            align = _safe_str(c.get("align"), "left").lower()
            explicit_w = c.get("width") or c.get("weight")
        else:
            label = _safe_str(c, "Col")
            key = label
            lower_lbl = label.lower()
            align = "right" if (_RIGHT_ALIGN_COL_RE.search(lower_lbl) or "%" in lower_lbl) else "left"
            explicit_w = None

        if explicit_w is not None:
            weight = max(0.3, _safe_num(explicit_w, 1.0))
        else:
            cell_lens: List[int] = []
            for r in sampled:
                val: Any = ""
                if isinstance(r, dict):
                    if isinstance(r.get("cells"), list) and col_idx < len(r["cells"]):
                        val = r["cells"][col_idx]
                    else:
                        val = r.get(key) or r.get(label) or ""
                elif isinstance(r, (list, tuple)) and col_idx < len(r):
                    val = r[col_idx]
                cell_lens.append(len(_safe_str(val, "")))
            cell_lens.sort()
            p85 = cell_lens[int(0.85 * (len(cell_lens) - 1))] if cell_lens else 0
            char_span = max(len(label), min(42, p85))
            weight = max(0.65, min(3.2, (char_span + 4) / 14.0))

        min_px = min(120, max(58, int(len(label) * 7.2) + 20))
        specs.append({"label": label, "key": key, "align": align})
        weights.append(weight)
        min_widths.append(min_px)

    # Ensure minimum widths never exceed total_width
    min_sum = sum(min_widths)
    if min_sum > total_width and min_sum > 0:
        scale = total_width / float(min_sum)
        min_widths = [max(36, int(mw * scale)) for mw in min_widths]

    sum_w = sum(weights) or 1.0
    widths = [max(mw, int(round(total_width * (w / sum_w)))) for w, mw in zip(weights, min_widths)]

    # Rebalance excess down to total_width while honoring min_widths
    diff = sum(widths) - total_width
    if diff > 0:
        flex_indices = sorted(range(len(widths)), key=lambda idx: widths[idx] - min_widths[idx], reverse=True)
        for idx in flex_indices:
            slack = widths[idx] - min_widths[idx]
            if slack <= 0 or diff <= 0:
                continue
            take = min(slack, diff)
            widths[idx] -= take
            diff -= take
    elif diff < 0:
        widths[0] += -diff

    # Final exact pixel sum guarantee
    widths[0] += total_width - sum(widths)
    for spec, cw in zip(specs, widths):
        spec["px_width"] = cw
    return specs


def _extract_row_cells(row: Any, specs: List[Dict[str, Any]]) -> Tuple[List[str], bool]:
    """Return (cell_strings, is_total_or_bold_row)."""
    is_bold = False
    if isinstance(row, dict):
        is_bold = bool(row.get("isTotal") or row.get("isSubtotal") or row.get("bold"))
        if isinstance(row.get("cells"), list):
            raw_cells = row["cells"]
            cells = [_safe_str(raw_cells[i] if i < len(raw_cells) else "", "-") for i in range(len(specs))]
            return (cells, is_bold)
        cells = [_safe_str(row.get(spec["key"]) or row.get(spec["label"]), "-") for spec in specs]
        return (cells, is_bold)
    if isinstance(row, (list, tuple)):
        cells = [_safe_str(row[i] if i < len(row) else "", "-") for i in range(len(specs))]
        first_upper = cells[0].strip().upper() if cells else ""
        if first_upper in ("TOTAL", "GRAND TOTAL") or first_upper.startswith(("TOTAL ", "NET SURPLUS")):
            is_bold = True
        return (cells, is_bold)
    return ([_safe_str(row, "-")] + [""] * (len(specs) - 1), is_bold)


def _draw_section_summary_pills(
    draw: ImageDraw.ImageDraw,
    summary_items: List[Any],
    x0: int,
    x1: int,
    y: int,
    lbl_font: ImageFont.ImageFont,
    val_font: ImageFont.ImageFont,
) -> int:
    """Render a compact pill bar of section-level summary items and return updated y."""
    cleaned: List[Tuple[str, str]] = []
    for item in summary_items:
        if isinstance(item, dict):
            lbl = _safe_str(item.get("label") or item.get("title"), "")
            val = _safe_str(item.get("value"), "")
            if lbl or val:
                cleaned.append((lbl or "Summary", val or "-"))
    if not cleaned:
        return y

    inner_w = x1 - x0
    per_row = min(4, len(cleaned))
    gap = 12
    pill_w = (inner_w - gap * (per_row - 1)) // per_row
    pill_h = 44

    for row_start in range(0, len(cleaned), per_row):
        row_items = cleaned[row_start : row_start + per_row]
        for idx, (lbl, val) in enumerate(row_items):
            px0 = x0 + idx * (pill_w + gap)
            px1 = px0 + pill_w
            draw.rounded_rectangle([px0, y, px1, y + pill_h], radius=8, fill=SLATE_100, outline=SLATE_300, width=1)
            lbl_txt = _truncate_text(draw, f"{lbl}:", lbl_font, int(pill_w * 0.48))
            draw.text((px0 + 12, y + 14), lbl_txt, fill=SLATE_600, font=lbl_font)
            val_txt = _truncate_text(draw, val, val_font, int(pill_w * 0.48))
            vw = _text_width(draw, val_txt, val_font)
            draw.text((px1 - vw - 12, y + 13), val_txt, fill=SLATE_900, font=val_font)
        y += pill_h + 10
    return y


def generate_a4_report_pdf(payload: Dict[str, Any]) -> bytes:
    """Generate multi-page Portrait or Landscape A4 Institutional Report PDF.

    Supports Financial Statements (P&L, Balance Sheet, Trial Balance),
    Student Fee History, Principal Attendance/Exam Reports, and Expenses.
    """
    data = payload if isinstance(payload, dict) else {}
    orientation = _safe_str(data.get("orientation"), "portrait").lower()
    page_size = A4_LANDSCAPE_SIZE if orientation == "landscape" else A4_PORTRAIT_SIZE
    w, h = page_size
    margin = 52 if orientation == "landscape" else 58
    x0, x1 = margin, w - margin
    inner_w = x1 - x0
    footer_y_limit = h - 108

    school_name = _safe_str(data.get("schoolName") or data.get("institutionName"), "BLS School System")
    report_type = _safe_str(data.get("reportType"), "INSTITUTIONAL REPORT").upper()
    doc_ref = _safe_str(data.get("docRef"), "")
    title = _safe_str(data.get("title") or data.get("reportTitle"), "Institutional Financial & Academic Report")
    subtitle = _safe_str(data.get("subtitle") or data.get("period"), "Official Statement & Audit Summary")
    filter_summary = _safe_str(data.get("filterSummary") or data.get("filters"), "")
    if doc_ref and doc_ref not in subtitle and doc_ref not in filter_summary:
        filter_summary = f"Ref: {doc_ref}  •  {filter_summary}" if filter_summary else f"Document Ref: {doc_ref}"
    logo_path = _safe_str(data.get("logoPath"), "") or None
    audit = _extract_audit_info(data)

    raw_kpis = data.get("kpis") or data.get("summaryCards") or data.get("summary") or []
    kpis: List[Dict[str, str]] = []
    if isinstance(raw_kpis, list):
        for item in raw_kpis[:4]:
            if isinstance(item, dict):
                kpis.append(
                    {
                        "label": _safe_str(item.get("label") or item.get("title"), "Metric"),
                        "value": _safe_str(item.get("value"), "0"),
                        "sub": _safe_str(item.get("subtitle") or item.get("sub"), ""),
                        "accent": _safe_str(item.get("accent") or item.get("color"), "#0D47A1"),
                    }
                )
    elif isinstance(raw_kpis, dict):
        for k, v in list(raw_kpis.items())[:4]:
            kpis.append({"label": _safe_str(k), "value": _safe_str(v), "sub": "", "accent": "#0D47A1"})

    sections = _normalize_report_sections(data)
    if len(sections) > MAX_PDF_ITEMS:
        raise ValueError(f"Report exceeds maximum limit of {MAX_PDF_ITEMS} sections.")

    # Fonts
    f_school = _load_font(26, bold=True)
    f_rtype = _load_font(12, bold=True)
    f_title = _load_font(22, bold=True)
    f_sub = _load_font(14, bold=False)
    f_sec_title = _load_font(16, bold=True)
    f_kpi_lbl = _load_font(12, bold=True)
    f_kpi_val = _load_font(22, bold=True, mono=True)
    f_kpi_sub = _load_font(11, bold=False)
    f_th_std = _load_font(13, bold=True)
    f_td_std = _load_font(13, bold=False)
    f_td_b_std = _load_font(13, bold=True)
    f_th_compact = _load_font(11, bold=True)
    f_td_compact = _load_font(11, bold=False)
    f_td_b_compact = _load_font(11, bold=True)
    f_pill_lbl = _load_font(11, bold=True)
    f_pill_val = _load_font(12, bold=True, mono=True)
    f_footer = _load_font(12, bold=False)
    f_footer_b = _load_font(12, bold=True)

    pages: List[Image.Image] = []

    def new_page(is_first: bool) -> Tuple[Image.Image, ImageDraw.ImageDraw, int]:
        page = Image.new("RGB", page_size, WHITE)
        d = ImageDraw.Draw(page)
        if is_first:
            y = 50
            _paste_school_logo(page, d, x0, y, 70, SLATE_900, logo_path=logo_path)
            d.text((x0 + 88, y + 4), _truncate_text(d, school_name, f_school, inner_w - 280), fill=SLATE_900, font=f_school)
            d.text((x0 + 88, y + 40), _truncate_text(d, f"{report_type} • {subtitle}", f_sub, inner_w - 280), fill=SLATE_500, font=f_sub)

            badge_w = 210
            badge_sub = doc_ref if doc_ref else report_type
            d.rounded_rectangle([x1 - badge_w, y + 4, x1, y + 64], radius=10, fill="#0D47A1")
            d.text((x1 - badge_w + 14, y + 14), "OFFICIAL REPORT", fill="#BFDBFE", font=_load_font(11, bold=True))
            d.text((x1 - badge_w + 14, y + 34), _truncate_text(d, badge_sub, f_rtype, badge_w - 28), fill=WHITE, font=f_rtype)

            y += 88
            d.line([(x0, y), (x1, y)], fill=SLATE_900, width=3)
            y += 18
            d.text((x0, y), _truncate_text(d, title, f_title, inner_w), fill=SLATE_900, font=f_title)
            y += 32
            if filter_summary:
                d.text((x0, y), _truncate_text(d, filter_summary, f_sub, inner_w), fill=SLATE_600, font=f_sub)
                y += 24
            else:
                y += 6
            return page, d, y

        # Continuation page compact running header
        y = 44
        d.text((x0, y), _truncate_text(d, f"{school_name} — {title}", f_sec_title, inner_w - 180), fill=SLATE_800, font=f_sec_title)
        cont = "(Continued)"
        d.text((x1 - _text_width(d, cont, f_sub), y + 2), cont, fill=SLATE_500, font=f_sub)
        y += 32
        d.line([(x0, y), (x1, y)], fill=SLATE_300, width=2)
        return page, d, y + 18

    def add_page(is_first: bool) -> Tuple[Image.Image, ImageDraw.ImageDraw, int]:
        if len(pages) >= MAX_PDF_ITEMS:
            raise ValueError(f"Report exceeds maximum limit of {MAX_PDF_ITEMS} pages.")
        p, d_ctx, next_y = new_page(is_first=is_first)
        pages.append(p)
        return p, d_ctx, next_y

    current_page, draw, y = add_page(is_first=True)

    # Render KPI Summary Boxes on Page 1
    if kpis:
        gap = 16
        count = len(kpis)
        card_w = (inner_w - gap * (count - 1)) // count
        card_h = 96
        for idx, kpi in enumerate(kpis):
            kx0 = x0 + idx * (card_w + gap)
            kx1 = kx0 + card_w
            accent = kpi["accent"] or "#0D47A1"
            draw.rounded_rectangle([kx0, y, kx1, y + card_h], radius=10, fill=SLATE_50, outline=SLATE_200, width=2)
            draw.rectangle([kx0, y + 10, kx0 + 5, y + card_h - 10], fill=accent)
            draw.text((kx0 + 16, y + 12), _truncate_text(draw, kpi["label"].upper(), f_kpi_lbl, card_w - 28), fill=SLATE_500, font=f_kpi_lbl)
            draw.text((kx0 + 16, y + 34), _truncate_text(draw, kpi["value"], f_kpi_val, card_w - 28), fill=SLATE_900, font=f_kpi_val)
            if kpi["sub"]:
                draw.text((kx0 + 16, y + 69), _truncate_text(draw, kpi["sub"], f_kpi_sub, card_w - 28), fill=SLATE_500, font=f_kpi_sub)
        y += card_h + 24

    def draw_table_header(
        d: ImageDraw.ImageDraw, specs: List[Dict[str, Any]], top_y: int, th_font: ImageFont.ImageFont
    ) -> int:
        hdr_h = 40
        d.rounded_rectangle([x0, top_y, x1, top_y + hdr_h], radius=8, fill=SLATE_900)
        d.rectangle([x0, top_y + 20, x1, top_y + hdr_h], fill=SLATE_900)
        cx = x0
        for spec in specs:
            cw = spec["px_width"]
            pad_x = 8 if len(specs) >= 7 else 12
            lbl = _truncate_text(d, spec["label"].upper(), th_font, cw - pad_x * 2)
            if spec["align"] == "right":
                tw = _text_width(d, lbl, th_font)
                d.text((cx + cw - tw - pad_x, top_y + 13), lbl, fill=WHITE, font=th_font)
            elif spec["align"] == "center":
                tw = _text_width(d, lbl, th_font)
                d.text((cx + (cw - tw) / 2, top_y + 13), lbl, fill=WHITE, font=th_font)
            else:
                d.text((cx + pad_x, top_y + 13), lbl, fill=WHITE, font=th_font)
            cx += cw
        return top_y + hdr_h

    base_row_h = 36
    for sec in sections:
        sec_title = sec["title"]
        raw_rows = list(sec["rows"])
        if sec.get("totalsRow"):
            raw_rows.append({"cells": sec["totalsRow"], "isTotal": True})

        specs = _resolve_column_specs(sec["columns"], raw_rows, inner_w)
        is_wide_table = len(specs) >= 7 and orientation != "landscape"
        th_font = f_th_compact if is_wide_table else f_th_std
        td_font = f_td_compact if is_wide_table else f_td_std
        td_b_font = f_td_b_compact if is_wide_table else f_td_b_std
        pad_x = 8 if is_wide_table else 12
        max_cell_lines = 3 if len(specs) <= 2 else 2
        line_step = 16 if is_wide_table else 18

        if not raw_rows:
            raw_rows = [[f"No {sec_title.lower()} records available"] + [""] * (len(specs) - 1)]

        # Ensure enough space for section title + header + at least 1 row
        if y + 32 + 40 + base_row_h > footer_y_limit:
            current_page, draw, y = add_page(is_first=False)

        draw.text((x0, y), _truncate_text(draw, sec_title.upper(), f_sec_title, inner_w), fill="#0D47A1", font=f_sec_title)
        y += 28
        y = draw_table_header(draw, specs, y, th_font)

        for r_idx, raw_row in enumerate(raw_rows):
            cells, is_total = _extract_row_cells(raw_row, specs)
            cell_font = td_b_font if is_total else td_font

            # Pre-wrap cell lines to compute exact row height cleanly
            wrapped_cells: List[List[str]] = []
            max_lines_in_row = 1
            for c_val, spec in zip(cells, specs):
                avail_w = max(16, spec["px_width"] - pad_x * 2)
                lines = _wrap_text(draw, c_val, cell_font, avail_w, max_lines=max_cell_lines)
                if not lines:
                    lines = [c_val if c_val == "" else "-"]
                wrapped_cells.append(lines)
                if len(lines) > max_lines_in_row:
                    max_lines_in_row = len(lines)

            this_row_h = base_row_h if max_lines_in_row == 1 else max(base_row_h, 16 + max_lines_in_row * line_step)

            if y + this_row_h > footer_y_limit:
                draw.line([(x0, y), (x1, y)], fill=SLATE_300, width=1)
                current_page, draw, y = add_page(is_first=False)
                draw.text((x0, y), _truncate_text(draw, f"{sec_title.upper()} (CONT.)", f_sec_title, inner_w), fill="#0D47A1", font=f_sec_title)
                y += 28
                y = draw_table_header(draw, specs, y, th_font)

            if is_total:
                draw.rectangle([x0, y, x1, y + this_row_h], fill="#EFF6FF")
                draw.line([(x0, y), (x1, y)], fill=SLATE_400, width=2)
            elif r_idx % 2 == 1:
                draw.rectangle([x0, y, x1, y + this_row_h], fill=SLATE_50)

            draw.line([(x0, y), (x0, y + this_row_h)], fill=SLATE_200, width=1)
            draw.line([(x1, y), (x1, y + this_row_h)], fill=SLATE_200, width=1)

            cx = x0
            text_color = SLATE_900 if is_total else SLATE_700
            for lines, spec in zip(wrapped_cells, specs):
                cw = spec["px_width"]
                ly = y + (10 if len(lines) == 1 else 8)
                for line_txt in lines:
                    if not line_txt:
                        ly += line_step
                        continue
                    if spec["align"] == "right":
                        tw = _text_width(draw, line_txt, cell_font)
                        draw.text((cx + cw - tw - pad_x, ly), line_txt, fill=text_color, font=cell_font)
                    elif spec["align"] == "center":
                        tw = _text_width(draw, line_txt, cell_font)
                        draw.text((cx + (cw - tw) / 2, ly), line_txt, fill=text_color, font=cell_font)
                    else:
                        draw.text((cx + pad_x, ly), line_txt, fill=text_color, font=cell_font)
                    ly += line_step
                cx += cw

            draw.line([(x0, y + this_row_h), (x1, y + this_row_h)], fill=SLATE_300 if is_total else SLATE_200, width=2 if is_total else 1)
            y += this_row_h

        sec_summary = sec.get("summary") or []
        if sec_summary:
            y += 12
            if y + 54 > footer_y_limit:
                current_page, draw, y = add_page(is_first=False)
            y = _draw_section_summary_pills(draw, sec_summary, x0, x1, y, f_pill_lbl, f_pill_val)

        y += 22

    # Stamp Page X of Y and Printed By footer on every page
    total_pages = len(pages)
    for page_idx, page in enumerate(pages, start=1):
        d = ImageDraw.Draw(page)
        fy = h - 76
        d.line([(x0, fy - 12), (x1, fy - 12)], fill=SLATE_300, width=1)
        printed_stamp = f"Printed By: {audit['printedStamp']}  •  Generated: {audit['printedAt']}"
        d.text((x0, fy), _truncate_text(d, printed_stamp, f_footer_b, inner_w - 150), fill=SLATE_700, font=f_footer_b)
        d.text((x0, fy + 20), f"{school_name} • Official Institutional Audit Copy", fill=SLATE_400, font=f_footer)
        page_label = f"Page {page_idx} of {total_pages}"
        pw = _text_width(d, page_label, f_footer_b)
        d.text((x1 - pw, fy + 8), page_label, fill=SLATE_800, font=f_footer_b)

    return _pages_to_pdf_bytes(pages)


_ID_CARD_ROLE_THEMES: Dict[str, Tuple[str, str, str]] = {
    "student": ("#0D47A1", "#EFF6FF", "STUDENT"),
    "teacher": ("#047857", "#ECFDF5", "TEACHER"),
    "principal": ("#6D28D9", "#F5F3FF", "PRINCIPAL"),
    "accountant": ("#B45309", "#FFFBEB", "ACCOUNTANT"),
    "admin": ("#0F172A", "#F1F5F9", "ADMIN"),
    "superadmin": ("#0F172A", "#F1F5F9", "SUPER ADMIN"),
    "parent": ("#0E7490", "#ECFEFF", "PARENT"),
}


def _format_printed_by_stamp(data: Dict[str, Any], audit: Dict[str, str]) -> str:
    if isinstance(data, dict) and (data.get("printedByName") or data.get("printedBy")):
        return _format_actor_stamp(
            data.get("printedByName") or data.get("printedBy"),
            data.get("printedByRole") or data.get("printedRole") or audit.get("printedRole", "Staff"),
            default_role="Staff",
        )
    return audit.get("printedStamp") or _format_actor_stamp(
        audit.get("printedBy", "System User"),
        audit.get("printedRole", "Staff"),
        default_role="Staff",
    )


def _initials_from_name(name: str) -> str:
    parts = [p for p in re.split(r"\s+", name.strip()) if p]
    if not parts:
        return "BL"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return f"{parts[0][0]}{parts[-1][0]}".upper()


_DATA_URI_IMAGE_RE = re.compile(
    r"^data:image/(png|jpeg|jpg|webp);base64$", re.IGNORECASE
)


def _decode_avatar_image(raw_src: Any, size: Tuple[int, int]) -> Optional[Image.Image]:
    src = _safe_str(raw_src, "")
    if not src or not src.startswith("data:image/"):
        return None
    header, sep, b64_data = src.partition(",")
    if not sep or not b64_data or not _DATA_URI_IMAGE_RE.match(header.strip()):
        return None
    if len(b64_data) > (MAX_AVATAR_BYTES * 4 // 3) + 16:
        return None
    try:
        raw_bytes = base64.b64decode(b64_data, validate=True)
        if len(raw_bytes) > MAX_AVATAR_BYTES:
            return None
        with Image.open(io.BytesIO(raw_bytes)) as img:
            if img.format not in ("PNG", "JPEG", "WEBP"):
                return None
            w_px, h_px = img.size
            if (
                w_px <= 0
                or h_px <= 0
                or w_px > MAX_AVATAR_DIM
                or h_px > MAX_AVATAR_DIM
                or (w_px * h_px) > MAX_AVATAR_PIXELS
            ):
                return None
            rgb = img.convert("RGB")
            return ImageOps.fit(rgb, size, method=Image.Resampling.LANCZOS)
    except Exception:
        return None


@lru_cache(maxsize=16)
def _get_rounded_avatar_mask(w: int, h: int, radius: int = 10) -> Image.Image:
    mask = Image.new("L", (w, h), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle([0, 0, w - 1, h - 1], radius=radius, fill=255)
    return mask


def _paste_rounded_avatar(
    canvas: Image.Image,
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    w: int,
    h: int,
    avatar_img: Optional[Image.Image],
    initials: str,
    accent_hex: str,
    soft_hex: str,
) -> None:
    if avatar_img is not None:
        try:
            mask = _get_rounded_avatar_mask(w, h, 10)
            canvas.paste(avatar_img, (x, y), mask)
            draw.rounded_rectangle([x, y, x + w, y + h], radius=10, outline=accent_hex, width=2)
            return
        except Exception:
            pass

    draw.rounded_rectangle([x, y, x + w, y + h], radius=10, fill=soft_hex, outline=accent_hex, width=2)
    f_init = _load_font(max(22, w // 3), bold=True)
    tw = _text_width(draw, initials, f_init)
    draw.text((x + (w - tw) / 2, y + h * 0.31), initials, fill=accent_hex, font=f_init)


def _draw_qr_matrix(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    size: int,
    seed_text: str,
    fg_color: str = SLATE_900,
    quiet: int = 4,
    draw_border: bool = False,
) -> None:
    """Draw a real scannable ISO-18004 QR Code with an integer-pixel module grid and 4-module quiet zone."""
    if draw_border:
        draw.rounded_rectangle([x, y, x + size, y + size], radius=6, fill=WHITE, outline=SLATE_300, width=1)
    else:
        draw.rectangle([x, y, x + size, y + size], fill=WHITE)

    qr_value = _safe_str(seed_text, "BLS")
    qr = qrcode.QRCode(
        version=None,
        error_correction=ERROR_CORRECT_M,
        box_size=1,
        border=0,
    )
    qr.add_data(qr_value)
    qr.make(fit=True)
    matrix = qr.get_matrix()
    grid_n = len(matrix)
    if grid_n <= 0:
        return

    safe_quiet = max(0, int(quiet))
    total_modules = grid_n + safe_quiet * 2
    pad = 4 if draw_border else 0
    inner_size = max(total_modules, size - pad * 2)
    cell = max(1, inner_size // total_modules)
    actual_px = cell * total_modules
    ox = x + (size - actual_px) // 2
    oy = y + (size - actual_px) // 2

    # Ensure crisp white quiet-zone canvas behind modules
    draw.rectangle([ox, oy, ox + actual_px - 1, oy + actual_px - 1], fill=WHITE)
    module_fill = fg_color or SLATE_900

    for r, row in enumerate(matrix):
        for c, is_dark in enumerate(row):
            if is_dark:
                cx0 = ox + (c + safe_quiet) * cell
                cy0 = oy + (r + safe_quiet) * cell
                draw.rectangle([cx0, cy0, cx0 + cell - 1, cy0 + cell - 1], fill=module_fill)


_draw_verification_matrix = _draw_qr_matrix


_DEFAULT_ID_SCHOOL_NAME = "BISMILLAH LOGICAL SCHOOL (BLS)"
_DEFAULT_ID_SCHOOL_SUBTITLE = "Official Identity Card"
_DEFAULT_ID_CLASS_FALLBACK = "Assigned Class"
_DEFAULT_ID_VALIDITY_LABEL = "Valid from 2026 - 2028"


def _draw_id_card_front(
    page: Image.Image,
    d: ImageDraw.ImageDraw,
    card: Dict[str, Any],
    cx0: int,
    cy0: int,
    card_w: int,
    card_h: int,
    card_radius: int,
    school_name: str,
    default_validity: str,
    logo_data_url: Optional[str],
    logo_path: Optional[str],
    fonts: Dict[str, ImageFont.FreeTypeFont | ImageFont.ImageFont],
    draw_outer_outline: bool = True,
    round_corners: bool = True,
) -> None:
    cx1 = cx0 + card_w
    cy1 = cy0 + card_h

    role_key = _safe_str(card.get("role"), "student").lower()
    accent_hex, soft_hex, role_label = _ID_CARD_ROLE_THEMES.get(
        role_key, ("#0D47A1", "#EFF6FF", role_key.upper() or "MEMBER")
    )
    class_or_desig_val = (
        _safe_str(card.get("classLabel"), "")
        or _safe_str(card.get("className"), "")
        or _safe_str(card.get("designation"), "")
        or (_DEFAULT_ID_CLASS_FALLBACK if role_key == "student" else role_label)
    )

    if round_corners:
        d.rounded_rectangle([cx0, cy0, cx1, cy1], radius=card_radius, fill=WHITE)
    else:
        d.rectangle([cx0, cy0, cx1, cy1], fill=WHITE)

    # Slim top header band (9.0mm = 53px @ 150 DPI)
    hdr_h = 53
    if round_corners:
        d.rounded_rectangle([cx0, cy0, cx1, cy0 + hdr_h], radius=card_radius, fill=accent_hex)
        d.rectangle([cx0, cy0 + 22, cx1, cy0 + hdr_h], fill=accent_hex)
    else:
        d.rectangle([cx0, cy0, cx1, cy0 + hdr_h], fill=accent_hex)

    # White role pill on right
    badge_w = int(_text_width(d, role_label, fonts["role"])) + 24
    bx0 = cx1 - badge_w - 16
    by0 = cy0 + 13
    d.rounded_rectangle([bx0, by0, cx1 - 16, by0 + 27], radius=13, fill=WHITE)
    d.text((bx0 + 12, by0 + 6), role_label, fill=accent_hex, font=fonts["role"])

    d.text(
        (cx0 + 18, cy0 + 16),
        _truncate_text(d, class_or_desig_val, fonts["header_class"], bx0 - (cx0 + 28)),
        fill=WHITE,
        font=fonts["header_class"],
    )

    # Prominent Bottom Brand Footer (12.5mm = 74px @ 150 DPI)
    ftr_h = 74
    strip_y = cy1 - ftr_h
    if round_corners:
        d.rounded_rectangle([cx0, strip_y, cx1, cy1], radius=card_radius, fill=soft_hex)
        d.rectangle([cx0, strip_y, cx1, strip_y + 20], fill=soft_hex)
    else:
        d.rectangle([cx0, strip_y, cx1, cy1], fill=soft_hex)
    d.line([(cx0, strip_y), (cx1, strip_y)], fill=SLATE_300, width=1)

    logo_size = 50  # 8.5mm @ 150 DPI
    logo_x = cx0 + 16
    logo_y = strip_y + (ftr_h - logo_size) // 2
    _paste_color_school_logo(
        page,
        d,
        logo_x,
        logo_y,
        logo_size,
        accent_hex,
        logo_data_url=logo_data_url,
        logo_path=logo_path,
    )

    auth_txt = "Official ID"
    aw = _text_width(d, auth_txt, fonts["role"])
    school_x = logo_x + logo_size + 14
    school_max_w = cx1 - aw - 28 - school_x
    d.text(
        (school_x, strip_y + 26),
        _truncate_text(d, school_name.upper(), fonts["footer_school"], school_max_w),
        fill=SLATE_900,
        font=fonts["footer_school"],
    )
    d.text((cx1 - aw - 16, strip_y + 29), auth_txt, fill=accent_hex, font=fonts["role"])

    # Center body (ZERO QR on Front!)
    body_top = cy0 + hdr_h
    body_h = strip_y - body_top
    avatar_w, avatar_h = 100, 124  # 17mm x 21mm @ 150 DPI
    avatar_x = cx0 + 18
    avatar_y = body_top + (body_h - avatar_h) // 2
    full_name = _safe_str(card.get("name"), "Campus Member")
    avatar_img = _decode_avatar_image(
        card.get("profilePic") or card.get("avatar") or card.get("photo"),
        (avatar_w, avatar_h),
    )
    _paste_rounded_avatar(
        page,
        d,
        avatar_x,
        avatar_y,
        avatar_w,
        avatar_h,
        avatar_img,
        _initials_from_name(full_name),
        accent_hex,
        soft_hex,
    )

    info_x = avatar_x + avatar_w + 18
    info_max_w = cx1 - 18 - info_x

    school_id = _safe_str(card.get("schoolId"), "")
    reg_no = _safe_str(card.get("regNo"), "")
    primary_reg = reg_no or school_id or _safe_str(card.get("id"), "N/A")

    father_raw = _safe_str(card.get("fatherName"), "")
    show_father = role_key == "student" or bool(father_raw)
    secondary_lbl = "FATHER NAME" if show_father else "DESIGNATION"
    secondary_val = (father_raw or "—") if show_father else (class_or_desig_val or "—")

    emergency_phone = _format_pk_phone_py(
        card.get("emergencyPhone") or card.get("whatsappPhone") or card.get("phone")
    )
    validity_label = _safe_str(card.get("validityLabel"), default_validity)

    dy = body_top + 14
    d.text(
        (info_x, dy),
        _truncate_text(d, full_name, fonts["name"], info_max_w),
        fill=SLATE_900,
        font=fonts["name"],
    )

    dy += 27
    reg_disp = _truncate_text(d, primary_reg, fonts["reg_chip"], info_max_w - 16)
    reg_chip_w = min(info_max_w, int(_text_width(d, reg_disp, fonts["reg_chip"])) + 18)
    d.rounded_rectangle([info_x, dy, info_x + reg_chip_w, dy + 22], radius=5, fill=soft_hex)
    d.text((info_x + 9, dy + 4), reg_disp, fill=accent_hex, font=fonts["reg_chip"])

    dy += 29
    d.text((info_x, dy), secondary_lbl, fill=SLATE_500, font=fonts["label"])
    d.text(
        (info_x, dy + 12),
        _truncate_text(d, secondary_val, fonts["val"], info_max_w),
        fill=SLATE_800,
        font=fonts["val"],
    )

    dy += 34
    d.text((info_x, dy), "CONTACT", fill=SLATE_500, font=fonts["label"])
    d.text(
        (info_x, dy + 12),
        _truncate_text(d, emergency_phone, fonts["mono"], info_max_w),
        fill=SLATE_900,
        font=fonts["mono"],
    )

    dy += 34
    val_disp = _truncate_text(d, validity_label, fonts["validity"], info_max_w - 16)
    val_pill_w = min(info_max_w, int(_text_width(d, val_disp, fonts["validity"])) + 20)
    d.rounded_rectangle([info_x, dy, info_x + val_pill_w, dy + 22], radius=5, fill=soft_hex)
    d.text((info_x + 10, dy + 4), val_disp, fill=accent_hex, font=fonts["validity"])

    if draw_outer_outline:
        d.rounded_rectangle([cx0, cy0, cx1, cy1], radius=card_radius, outline=SLATE_300, width=2)


def _draw_id_card_back(
    d: ImageDraw.ImageDraw,
    card: Dict[str, Any],
    cx0: int,
    cy0: int,
    card_w: int,
    card_h: int,
    card_radius: int,
    draw_outer_outline: bool = True,
    round_corners: bool = True,
) -> None:
    cx1 = cx0 + card_w
    cy1 = cy0 + card_h
    if round_corners:
        d.rounded_rectangle(
            [cx0, cy0, cx1, cy1],
            radius=card_radius,
            fill=WHITE,
            outline=SLATE_200 if draw_outer_outline else None,
            width=2 if draw_outer_outline else 0,
        )
    else:
        d.rectangle([cx0, cy0, cx1, cy1], fill=WHITE)

    qr_payload = (
        _safe_str(card.get("regNo"), "")
        or _safe_str(card.get("schoolId"), "")
        or _safe_str(card.get("id"), "")
        or "BLS"
    )
    qr_size = 236  # 40mm @ 150 DPI
    qx = cx0 + (card_w - qr_size) // 2
    qy = cy0 + (card_h - qr_size) // 2
    _draw_qr_matrix(d, qx, qy, qr_size, qr_payload, SLATE_900, quiet=4, draw_border=False)


def generate_a4_id_cards_pdf(payload: Dict[str, Any]) -> bytes:
    """Generate Portrait A4 both-sided CR80 (85.6mm x 53.98mm) Photo ID Cards PDF.

    Supports `printLayoutMode`:
    - `'fold_pair'` (default): 4 students/page with Front (left) + dashed FOLD guide + Pure White Big-QR Back (right)
    - `'duplex_sheet'`: 8 students per 2-page cycle (Fronts page + horizontally mirrored Backs page)
    """
    data = payload if isinstance(payload, dict) else {}
    w, h = A4_PORTRAIT_SIZE  # 1240 x 1754 @ 150 DPI
    school_name = _safe_str(data.get("schoolName") or data.get("institutionName"), _DEFAULT_ID_SCHOOL_NAME)
    _ = _safe_str(data.get("schoolSubtitle"), _DEFAULT_ID_SCHOOL_SUBTITLE)
    academic_year = _safe_str(data.get("academicYear"), "2026-2027")
    default_validity = _safe_str(data.get("validityLabel"), _DEFAULT_ID_VALIDITY_LABEL)
    layout_mode = _safe_str(data.get("printLayoutMode"), "fold_pair").lower()
    if layout_mode != "duplex_sheet":
        layout_mode = "fold_pair"

    logo_data_url = _safe_str(data.get("logoDataUrl"), "") or None
    logo_path = _safe_str(data.get("logoPath"), "") or None
    school_logo_url = _safe_str(data.get("schoolLogoUrl"), "") or None
    if not logo_data_url and school_logo_url and school_logo_url.startswith("data:image/"):
        logo_data_url = school_logo_url
    elif not logo_path and school_logo_url and not school_logo_url.startswith("data:"):
        logo_path = school_logo_url
    audit = _extract_audit_info(data)
    printed_by_stamp = _format_printed_by_stamp(data, audit)

    raw_cards = data.get("cards") if isinstance(data.get("cards"), list) else []
    if not raw_cards and isinstance(data.get("users"), list):
        raw_cards = data["users"]
    cards: List[Dict[str, Any]] = [c for c in raw_cards if isinstance(c, dict)]
    if len(cards) > MAX_ID_CARD_ITEMS:
        raise ValueError(f"ID cards batch exceeds maximum limit of {MAX_ID_CARD_ITEMS} cards.")

    # Exact CR80 ISO/IEC 7810 ID-1 proportions (85.6mm x 53.98mm -> 506 x 319 px @ 150 DPI)
    card_w = 506
    card_h = 319
    card_radius = 15  # 2.5mm @ 150 DPI

    sheet_plans: List[Tuple[str, List[Dict[str, Any]]]] = []
    if layout_mode == "duplex_sheet":
        if not cards:
            sheet_plans.append(("duplex_front", []))
        else:
            for i in range(0, len(cards), 8):
                chunk = cards[i : i + 8]
                sheet_plans.append(("duplex_front", chunk))
                sheet_plans.append(("duplex_back", chunk))
    else:
        if not cards:
            sheet_plans.append(("fold_pair", []))
        else:
            for i in range(0, len(cards), 4):
                sheet_plans.append(("fold_pair", cards[i : i + 4]))

    fonts: Dict[str, ImageFont.FreeTypeFont | ImageFont.ImageFont] = {
        "sheet_title": _load_font(20, bold=True),
        "sheet_sub": _load_font(12, bold=False),
        "header_class": _load_font(15, bold=True),
        "role": _load_font(11, bold=True),
        "name": _load_font(20, bold=True),
        "reg_chip": _load_font(13, bold=True, mono=True),
        "label": _load_font(10, bold=True),
        "val": _load_font(14, bold=True),
        "mono": _load_font(14, bold=True, mono=True),
        "validity": _load_font(12, bold=True),
        "footer_school": _load_font(16, bold=True),
        "fold": _load_font(9, bold=True),
        "footer": _load_font(11, bold=False),
        "footer_b": _load_font(12, bold=True),
    }

    pages: List[Image.Image] = []
    total_pages = len(sheet_plans)

    for page_idx, (plan_kind, chunk) in enumerate(sheet_plans, start=1):
        page = Image.new("RGB", A4_PORTRAIT_SIZE, WHITE)
        d = ImageDraw.Draw(page)
        header_x = 64

        if plan_kind == "duplex_front":
            subtitle_line = f"CR80 Duplex Fronts (8 Cards/Page)  •  Flip on Long Edge (2-Sided A4)  •  Session {academic_year}  •  Total: {len(cards)}"
        elif plan_kind == "duplex_back":
            subtitle_line = f"CR80 Duplex Mirrored Backs (8 Cards/Page)  •  Flip on Long Edge (2-Sided A4)  •  Session {academic_year}  •  Total: {len(cards)}"
        else:
            subtitle_line = f"CR80 Both-Sided Fold Pairs (4 Cards/Page)  •  Session {academic_year}  •  Total: {len(cards)}"

        # Sheet Header
        _paste_color_school_logo(
            page, d, header_x, 36, 56, SLATE_900, logo_data_url=logo_data_url, logo_path=logo_path
        )
        d.text(
            (header_x + 72, 38),
            _truncate_text(d, f"{school_name} — Official Photo ID Cards", fonts["sheet_title"], w - header_x * 2 - 80),
            fill=SLATE_900,
            font=fonts["sheet_title"],
        )
        d.text((header_x + 72, 66), subtitle_line, fill=SLATE_500, font=fonts["sheet_sub"])
        d.line([(header_x, 104), (w - header_x, 104)], fill=SLATE_300, width=2)

        if not chunk:
            d.text((header_x, 150), "No user records provided for ID card generation.", fill=SLATE_500, font=fonts["sheet_title"])
        elif plan_kind == "fold_pair":
            pair_w = card_w * 2
            pair_x = (w - pair_w) // 2
            row_gap = 40
            grid_top = 132

            for row_idx, card in enumerate(chunk):
                ry = grid_top + row_idx * (card_h + row_gap)
                front_x = pair_x
                back_x = pair_x + card_w

                _draw_id_card_front(
                    page,
                    d,
                    card,
                    front_x,
                    ry,
                    card_w,
                    card_h,
                    card_radius,
                    school_name,
                    default_validity,
                    logo_data_url,
                    logo_path,
                    fonts,
                    draw_outer_outline=False,
                    round_corners=False,
                )
                _draw_id_card_back(
                    d,
                    card,
                    back_x,
                    ry,
                    card_w,
                    card_h,
                    card_radius,
                    draw_outer_outline=False,
                    round_corners=False,
                )

                # Center vertical dashed FOLD guide
                _draw_dashed_vline(d, back_x, ry + 4, ry + card_h - 4, color=SLATE_500, dash=10, gap=7, width=2)
                d.rectangle([back_x - 18, ry + card_h // 2 - 9, back_x + 18, ry + card_h // 2 + 9], fill=WHITE)
                fold_txt = "FOLD"
                fw = _text_width(d, fold_txt, fonts["fold"])
                d.text((back_x - fw / 2, ry + card_h // 2 - 5), fold_txt, fill=SLATE_500, font=fonts["fold"])

                # Outer cut outline around joined pair
                _draw_dashed_hline(d, pair_x, pair_x + pair_w, ry, color=SLATE_400, dash=10, gap=7, width=2)
                _draw_dashed_hline(d, pair_x, pair_x + pair_w, ry + card_h, color=SLATE_400, dash=10, gap=7, width=2)
                _draw_dashed_vline(d, pair_x, ry, ry + card_h, color=SLATE_400, dash=10, gap=7, width=2)
                _draw_dashed_vline(d, pair_x + pair_w, ry, ry + card_h, color=SLATE_400, dash=10, gap=7, width=2)
        else:
            col_gap = 71   # 12mm @ 150 DPI
            row_gap = 59   # 10mm @ 150 DPI
            outer_x = (w - (2 * card_w + col_gap)) // 2
            grid_height = 4 * card_h + 3 * row_gap
            footer_sep_y = h - 90
            grid_top = 104 + ((footer_sep_y - 104) - grid_height) // 2

            if plan_kind == "duplex_front":
                center_cut_x = outer_x + card_w + col_gap // 2
                grid_bottom = grid_top + grid_height
                _draw_dashed_vline(d, center_cut_x, grid_top - 10, grid_bottom + 10, color=SLATE_300, dash=10, gap=8, width=1)
                for r_sep in range(1, 4):
                    cut_y = grid_top + r_sep * card_h + (r_sep - 1) * row_gap + row_gap // 2
                    _draw_dashed_hline(d, outer_x - 16, w - outer_x + 16, cut_y, color=SLATE_300, dash=10, gap=8, width=1)

            for idx, card in enumerate(chunk):
                raw_col = idx % 2
                col = (1 - raw_col) if plan_kind == "duplex_back" else raw_col
                row = idx // 2
                cx0 = outer_x + col * (card_w + col_gap)
                cy0 = grid_top + row * (card_h + row_gap)

                if plan_kind == "duplex_front":
                    _draw_id_card_front(
                        page,
                        d,
                        card,
                        cx0,
                        cy0,
                        card_w,
                        card_h,
                        card_radius,
                        school_name,
                        default_validity,
                        logo_data_url,
                        logo_path,
                        fonts,
                        draw_outer_outline=True,
                        round_corners=True,
                    )
                else:
                    _draw_id_card_back(
                        d,
                        card,
                        cx0,
                        cy0,
                        card_w,
                        card_h,
                        card_radius,
                        draw_outer_outline=True,
                        round_corners=True,
                    )

        # Sheet Footer
        fy = h - 78
        d.line([(header_x, fy - 12), (w - header_x, fy - 12)], fill=SLATE_300, width=1)
        d.text(
            (header_x, fy),
            _truncate_text(d, f"Printed By: {printed_by_stamp}  •  Generated: {audit['printedAt']}", fonts["footer_b"], w - header_x * 2 - 140),
            fill=SLATE_700,
            font=fonts["footer_b"],
        )
        d.text(
            (header_x, fy + 20),
            f"{school_name} • Cut along dashed guides • CR80 Standard ID Cards",
            fill=SLATE_400,
            font=fonts["footer"],
        )
        page_lbl = f"Page {page_idx} of {total_pages}"
        pw = _text_width(d, page_lbl, fonts["footer_b"])
        d.text((w - header_x - pw, fy + 8), page_lbl, fill=SLATE_800, font=fonts["footer_b"])

        pages.append(page)

    return _pages_to_pdf_bytes(pages)
