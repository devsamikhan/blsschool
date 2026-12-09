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
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from PIL import Image, ImageDraw, ImageFont, ImageOps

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
    ("SCHOOL COPY", "#1B5E20", "#E8F5E9"),
    ("ACCOUNTS COPY", "#0D47A1", "#E3F2FD"),
    ("STUDENT / PARENT COPY", "#B71C1C", "#FFEBEE"),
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


def _resolve_challan_numbers(payload: Dict[str, Any]) -> Dict[str, Any]:
    is_bulk_shape = (
        "totalWithinDue" in payload
        or "grossMonthly" in payload
        or "annualAndOther" in payload
        or "arrearsAmount" in payload
    )

    concession_raw = payload.get("concessionAmount")
    if concession_raw is None:
        concession_raw = payload.get("discountAmount")
    if concession_raw is None:
        concession_raw = payload.get("concession")
    concession = _safe_num(concession_raw, 0.0)

    annual_and_other = _safe_num(payload.get("annualAndOther"), 0.0)
    arrears_amount = _safe_num(payload.get("arrearsAmount"), 0.0)
    unpaid_months_count = int(max(0.0, _safe_num(payload.get("unpaidMonthsCount"), 0.0)))

    if is_bulk_shape and payload.get("totalFee") is None:
        base_raw = payload.get("baseFee")
        if base_raw is None:
            base_raw = payload.get("grossMonthly")
        base_fee = _safe_num(base_raw, 0.0)

        applied_late = _safe_num(payload.get("appliedLateFine"), 0.0)
        standard_late = _safe_num(
            payload.get("standardLateFine")
            if payload.get("standardLateFine") is not None
            else payload.get("lateFine"),
            300.0,
        )
        computed_within_due = max(0.0, base_fee - concession) + annual_and_other + arrears_amount
        total_within_due = _safe_num(payload.get("totalWithinDue"), computed_within_due)
        total_fee = total_within_due
        paid = _safe_num(payload.get("paid") or payload.get("paidAmount"), 0.0)
        if "balance" in payload and payload.get("balance") is not None:
            balance = max(0.0, _safe_num(payload.get("balance"), 0.0))
        else:
            balance = max(0.0, total_fee - paid)
        payable_by_due = max(0.0, total_within_due - paid) if paid > 0 else total_within_due
        payable_after_due = _safe_num(
            payload.get("totalAfterDue"), payable_by_due + standard_late
        )
        status = _safe_str(payload.get("status"), "pending").lower()
        is_overdue = status == "overdue" or applied_late > 0
        primary_payable = _safe_num(
            payload.get("primaryPayableAmount"),
            balance if (balance > 0 and is_overdue) else payable_by_due,
        )
    else:
        applied_late = _safe_num(
            payload.get("appliedLateFine")
            if payload.get("appliedLateFine") is not None
            else payload.get("lateFine"),
            0.0,
        )
        total_fee = _safe_num(payload.get("totalFee"), 0.0)
        base_fee_raw = payload.get("baseFee")
        if base_fee_raw is None:
            base_fee_raw = payload.get("grossMonthly")
        if base_fee_raw is not None:
            base_fee = _safe_num(base_fee_raw, 0.0)
        else:
            base_fee = max(0.0, total_fee + concession - applied_late)

        paid = _safe_num(payload.get("paid") or payload.get("paidAmount"), 0.0)
        if "balance" in payload and payload.get("balance") is not None:
            balance = max(0.0, _safe_num(payload.get("balance"), 0.0))
        else:
            balance = max(0.0, total_fee - paid)

        standard_late = _safe_num(
            payload.get("standardLateFine"),
            applied_late if applied_late > 0 else 300.0,
        )
        printable_amount = balance if balance > 0 else total_fee
        payable_by_due = max(0.0, printable_amount - applied_late)
        payable_after_due = payable_by_due + standard_late

        status = _safe_str(payload.get("status"), "pending").lower()
        is_overdue = status == "overdue" or applied_late > 0
        if balance > 0:
            primary_payable = printable_amount if is_overdue else payable_by_due
        else:
            primary_payable = printable_amount

    return {
        "is_bulk_shape": is_bulk_shape,
        "base_fee": base_fee,
        "concession": concession,
        "annual_and_other": annual_and_other,
        "arrears_amount": arrears_amount,
        "unpaid_months_count": unpaid_months_count,
        "applied_late": applied_late,
        "standard_late": standard_late,
        "paid": paid,
        "balance": balance,
        "total_fee": total_fee,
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


def _render_single_challan_page(item_data: Dict[str, Any]) -> Image.Image:
    """Render one Landscape A4 3-part institutional fee challan page."""
    data = item_data if isinstance(item_data, dict) else {}
    img = Image.new("RGB", A4_LANDSCAPE_SIZE, WHITE)
    draw = ImageDraw.Draw(img)

    w, h = A4_LANDSCAPE_SIZE
    outer_pad = 30
    col_gap = 28
    col_w = (w - outer_pad * 2 - col_gap * 2) // 3
    card_top = 26
    card_bottom = h - 26

    school_name = _safe_str(data.get("schoolName") or data.get("institutionName"), "BLS School System")
    school_sub = _safe_str(data.get("schoolSubtitle"), "Esakhel Campus • Official Fee Challan")
    voucher_no = _safe_str(data.get("voucherNo") or data.get("challanNo"), "CH-0001")
    student_name = _safe_str(data.get("studentName"), "Student Name")
    reg_no = _safe_str(data.get("regNo") or data.get("schoolId"), "N/A")
    father_name = _safe_str(data.get("fatherName"), "Guardian")
    class_name = _safe_str(data.get("className"), "Class")
    cycle_month = _safe_str(data.get("month"), "")
    cycle_year = _safe_str(data.get("year"), "")
    cycle_label = _safe_str(
        data.get("billingCycle") or data.get("monthYear"),
        f"{cycle_month} {cycle_year}".strip() or "Current Cycle",
    )
    fee_type = _safe_str(data.get("feeType"), "Tuition")
    concession_type = _safe_str(
        data.get("concessionType") or data.get("discountPolicy"), "Policy"
    )
    due_date = _resolve_challan_due_label(data)
    contact_str = _format_pk_phone_py(
        data.get("contact") or data.get("whatsappPhone") or data.get("phone")
    )
    currency = _safe_str(data.get("currency"), "Rs")
    logo_path = _safe_str(data.get("logoPath"), "") or None

    nums = _resolve_challan_numbers(data)
    audit = _extract_audit_info(data)
    is_paid_or_collected = nums["status"] == "paid" or nums["paid"] > 0 or bool(audit["receivedBy"])

    custom_heads = data.get("feeHeads") if isinstance(data.get("feeHeads"), list) else None
    if custom_heads and len(custom_heads) >= 1:
        heads: List[Tuple[str, str, str]] = []
        for item in custom_heads[:4]:
            if isinstance(item, dict):
                lbl = _safe_str(item.get("label") or item.get("name"), "Fee Head")
                amt = _safe_num(item.get("amount"), 0.0)
                tone = _safe_str(item.get("color"), SLATE_800)
                prefix = _safe_str(item.get("prefix"), "")
                val_str = f"{prefix}{_fmt_money(amt, currency)}".strip()
                heads.append((lbl, val_str, tone))
    elif nums["is_bulk_shape"] or nums["annual_and_other"] > 0 or nums["arrears_amount"] > 0:
        arrears_lbl = (
            f"4. Previous Arrears ({nums['unpaid_months_count']}m)"
            if nums["unpaid_months_count"] > 0
            else "4. Previous Arrears"
        )
        disc_lbl = (
            f"2. Discount ({concession_type})"
            if concession_type.lower() != "none"
            else "2. Discount / Concession"
        )
        heads = [
            (f"1. Monthly {fee_type} Fee", _fmt_money(nums["base_fee"], currency), SLATE_900),
            (
                disc_lbl,
                f"- {_fmt_money(nums['concession'], currency)}" if nums["concession"] > 0 else _fmt_money(0, currency),
                "#047857" if nums["concession"] > 0 else SLATE_500,
            ),
            (
                "3. Annual & Other Charges",
                f"+ {_fmt_money(nums['annual_and_other'], currency)}" if nums["annual_and_other"] > 0 else _fmt_money(0, currency),
                "#0D47A1" if nums["annual_and_other"] > 0 else SLATE_500,
            ),
            (
                arrears_lbl,
                f"+ {_fmt_money(nums['arrears_amount'], currency)}" if nums["arrears_amount"] > 0 else _fmt_money(0, currency),
                "#B91C1C" if nums["arrears_amount"] > 0 else SLATE_500,
            ),
        ]
    else:
        heads = [
            (f"1. Gross {fee_type} Fee", _fmt_money(nums["base_fee"], currency), SLATE_900),
            (
                f"2. Concession ({concession_type})",
                f"- {_fmt_money(nums['concession'], currency)}" if nums["concession"] > 0 else _fmt_money(0, currency),
                "#047857" if nums["concession"] > 0 else SLATE_500,
            ),
            (
                "3. Late Fee / Arrears Fine",
                f"+ {_fmt_money(nums['applied_late'], currency)}" if nums["applied_late"] > 0 else _fmt_money(0, currency),
                "#B91C1C" if nums["applied_late"] > 0 else SLATE_500,
            ),
            (
                "4. Paid Till Date",
                f"- {_fmt_money(nums['paid'], currency)}" if nums["paid"] > 0 else _fmt_money(0, currency),
                "#0D47A1" if nums["paid"] > 0 else SLATE_500,
            ),
        ]

    amount_words = _safe_str(data.get("amountInWords"), number_to_words(nums["primary_payable"]))
    payments = data.get("payments") if isinstance(data.get("payments"), list) else []

    # Fonts
    f_badge = _load_font(15, bold=True)
    f_school = _load_font(21, bold=True)
    f_sub = _load_font(12, bold=True)
    f_label = _load_font(11, bold=True)
    f_val = _load_font(14, bold=True)
    f_val_sm = _load_font(13, bold=False)
    f_mono = _load_font(15, bold=True, mono=True)
    f_head_title = _load_font(14, bold=True)
    f_head_amt = _load_font(14, bold=True, mono=True)
    f_total_lbl = _load_font(16, bold=True)
    f_total_amt = _load_font(20, bold=True, mono=True)
    f_words = _load_font(12, italic=True)
    f_footer = _load_font(11, bold=False)
    f_footer_b = _load_font(11, bold=True)

    for idx, (copy_label, accent_hex, tint_hex) in enumerate(CHALLAN_COPIES):
        x0 = outer_pad + idx * (col_w + col_gap)
        x1 = x0 + col_w
        pad = 22
        ix0 = x0 + pad
        ix1 = x1 - pad
        inner_w = ix1 - ix0

        # Draw vertical cut separator before columns 2 and 3
        if idx > 0:
            cut_x = x0 - col_gap // 2
            _draw_dashed_vline(draw, cut_x, card_top + 10, card_bottom - 10, color=SLATE_400, dash=12, gap=9, width=2)
            cut_font = _load_font(10, bold=True)
            draw.text((cut_x - 10, card_top + 14), "CUT", fill=SLATE_400, font=cut_font)

        # Outer card frame
        draw.rounded_rectangle(
            [x0, card_top, x1, card_bottom],
            radius=14,
            fill=WHITE,
            outline=accent_hex,
            width=3,
        )

        # Top colored banner strip
        banner_h = 46
        draw.rounded_rectangle(
            [x0, card_top, x1, card_top + banner_h],
            radius=14,
            fill=accent_hex,
        )
        draw.rectangle([x0, card_top + 22, x1, card_top + banner_h], fill=accent_hex)

        draw.text((ix0, card_top + 13), copy_label, fill=WHITE, font=f_badge)
        v_txt = f"VOUCHER: {voucher_no}"
        vw = _text_width(draw, v_txt, f_mono)
        draw.text((ix1 - vw, card_top + 14), v_txt, fill=WHITE, font=f_mono)

        y = card_top + banner_h + 18

        # School branding header
        _paste_school_logo(img, draw, ix0, y, 54, accent_hex, logo_path=logo_path)
        title_x = ix0 + 66
        title_max_w = ix1 - title_x
        draw.text(
            (title_x, y + 4),
            _truncate_text(draw, school_name, f_school, title_max_w),
            fill=SLATE_900,
            font=f_school,
        )
        draw.text(
            (title_x, y + 31),
            _truncate_text(draw, school_sub.upper(), f_sub, title_max_w),
            fill=SLATE_500,
            font=f_sub,
        )
        y += 68

        # Status & Cycle strip
        draw.rounded_rectangle([ix0, y, ix1, y + 44], radius=8, fill=tint_hex, outline=accent_hex, width=1)
        status_text = f"STATUS: {nums['status'].upper()}"
        draw.text((ix0 + 12, y + 13), status_text, fill=accent_hex, font=f_badge)
        cycle_disp = _truncate_text(draw, f"CYCLE: {cycle_label.upper()}", f_label, inner_w * 0.55)
        cw = _text_width(draw, cycle_disp, f_label)
        draw.text((ix1 - cw - 12, y + 14), cycle_disp, fill=SLATE_800, font=f_label)
        y += 58

        # Student Details Box
        box_h = 166
        draw.rounded_rectangle([ix0, y, ix1, y + box_h], radius=10, fill=SLATE_50, outline=SLATE_200, width=2)
        sy = y + 12
        draw.text((ix0 + 14, sy), "STUDENT & GUARDIAN DETAILS", fill=accent_hex, font=f_label)
        sy += 22
        draw.text(
            (ix0 + 14, sy),
            _truncate_text(draw, student_name.upper(), _load_font(17, bold=True), inner_w - 28),
            fill=SLATE_900,
            font=_load_font(17, bold=True),
        )
        sy += 27

        detail_rows = [
            ("Reg / ID:", reg_no, "Class:", class_name),
            ("Guardian:", father_name, "Due Date:", due_date),
        ]
        mid_x = ix0 + int(inner_w * 0.54)
        for lbl1, val1, lbl2, val2 in detail_rows:
            draw.text((ix0 + 14, sy), lbl1, fill=SLATE_500, font=f_label)
            draw.text(
                (ix0 + 82, sy - 1),
                _truncate_text(draw, val1, f_val, mid_x - (ix0 + 90)),
                fill=SLATE_800,
                font=f_val,
            )
            draw.text((mid_x, sy), lbl2, fill=SLATE_500, font=f_label)
            draw.text(
                (mid_x + 70, sy - 1),
                _truncate_text(draw, val2, f_val, ix1 - (mid_x + 78)),
                fill="#B91C1C" if "Due" in lbl2 else SLATE_800,
                font=f_val,
            )
            sy += 26

        # Fee Category + Contact row inside box
        draw.text((ix0 + 14, sy + 2), "Category:", fill=SLATE_500, font=f_label)
        draw.text(
            (ix0 + 82, sy + 1),
            _truncate_text(draw, f"{fee_type.upper()} FEE", f_val_sm, mid_x - (ix0 + 90)),
            fill=SLATE_700,
            font=f_val_sm,
        )
        draw.text((mid_x, sy + 2), "Contact:", fill=SLATE_500, font=f_label)
        draw.text(
            (mid_x + 70, sy + 1),
            _truncate_text(draw, contact_str, f_val_sm, ix1 - (mid_x + 78)),
            fill=SLATE_800,
            font=f_val_sm,
        )
        y += box_h + 18

        # 4-Head Breakdown Table
        draw.text((ix0, y), "4-HEAD FEE BREAKDOWN", fill=SLATE_700, font=f_label)
        y += 22
        table_top = y
        row_h = 44
        table_h = row_h * len(heads) + 36
        draw.rounded_rectangle([ix0, table_top, ix1, table_top + table_h], radius=10, fill=WHITE, outline=SLATE_300, width=2)

        # Table header
        draw.rounded_rectangle([ix0, table_top, ix1, table_top + 36], radius=10, fill=SLATE_100)
        draw.rectangle([ix0, table_top + 20, ix1, table_top + 36], fill=SLATE_100)
        draw.line([(ix0, table_top + 36), (ix1, table_top + 36)], fill=SLATE_300, width=1)
        draw.text((ix0 + 12, table_top + 10), "FEE HEAD / PARTICULARS", fill=SLATE_600, font=f_label)
        amt_hdr = "AMOUNT"
        draw.text((ix1 - _text_width(draw, amt_hdr, f_label) - 12, table_top + 10), amt_hdr, fill=SLATE_600, font=f_label)

        ry = table_top + 36
        for h_idx, (h_label, h_amount, h_color) in enumerate(heads):
            if h_idx % 2 == 1:
                draw.rectangle([ix0 + 2, ry, ix1 - 2, ry + row_h - 1], fill=SLATE_50)
            draw.text(
                (ix0 + 12, ry + 12),
                _truncate_text(draw, h_label, f_head_title, inner_w - 150),
                fill=SLATE_800,
                font=f_head_title,
            )
            aw = _text_width(draw, h_amount, f_head_amt)
            draw.text((ix1 - aw - 12, ry + 12), h_amount, fill=h_color, font=f_head_amt)
            if h_idx < len(heads) - 1:
                draw.line([(ix0 + 10, ry + row_h), (ix1 - 10, ry + row_h)], fill=SLATE_200, width=1)
            ry += row_h

        y = table_top + table_h + 18

        # Payable Totals Card
        totals_h = 132
        draw.rounded_rectangle([ix0, y, ix1, y + totals_h], radius=10, fill=tint_hex, outline=accent_hex, width=2)
        primary_label = (
            "TOTAL SETTLED"
            if nums["balance"] <= 0
            else ("PAYABLE NOW (OVERDUE)" if nums["is_overdue"] else "PAYABLE BY DUE DATE")
        )
        draw.text((ix0 + 14, y + 14), primary_label, fill=accent_hex, font=f_total_lbl)
        p_amt_str = _fmt_money(nums["primary_payable"], currency)
        pw = _text_width(draw, p_amt_str, f_total_amt)
        draw.text((ix1 - pw - 14, y + 10), p_amt_str, fill=SLATE_900, font=f_total_amt)

        draw.line([(ix0 + 12, y + 48), (ix1 - 12, y + 48)], fill=SLATE_300, width=1)

        if nums["balance"] > 0:
            after_lbl = f"Payable After Due Date (+{_fmt_money(nums['standard_late'], currency)} Fine):"
            after_val = _fmt_money(nums["payable_after_due"], currency)
        else:
            after_lbl = "Remaining Balance:"
            after_val = _fmt_money(0, currency)
        draw.text((ix0 + 14, y + 58), _truncate_text(draw, after_lbl, f_val_sm, inner_w - 140), fill="#B91C1C" if nums["balance"] > 0 else "#047857", font=f_val_sm)
        avw = _text_width(draw, after_val, f_head_amt)
        draw.text((ix1 - avw - 14, y + 57), after_val, fill="#B91C1C" if nums["balance"] > 0 else "#047857", font=f_head_amt)

        word_lines = _wrap_text(draw, f"In Words: {amount_words}", f_words, inner_w - 28, max_lines=2)
        wy = y + 86
        for wline in word_lines:
            draw.text((ix0 + 14, wy), wline, fill=SLATE_700, font=f_words)
            wy += 17

        y += totals_h + 16

        # Payment history mini-box (or payment instructions if unpaid)
        hist_h = 104
        draw.rounded_rectangle([ix0, y, ix1, y + hist_h], radius=8, fill=SLATE_50, outline=SLATE_200, width=1)
        if payments:
            draw.text((ix0 + 12, y + 10), f"PAYMENT INSTALLMENT LOG ({len(payments)})", fill=SLATE_600, font=f_label)
            py = y + 30
            for p_item in payments[-3:]:
                if not isinstance(p_item, dict):
                    continue
                rec_no = _safe_str(p_item.get("receiptNo"), "REC")
                p_date = _fmt_date(p_item.get("date"), "-")
                p_mode = _safe_str(p_item.get("method"), "CASH").upper()
                p_amt = _fmt_money(p_item.get("amount"), currency)
                left_txt = _truncate_text(draw, f"{rec_no} | {p_date} | {p_mode}", f_footer, inner_w - 130)
                draw.text((ix0 + 12, py), left_txt, fill=SLATE_700, font=f_footer)
                draw.text((ix1 - _text_width(draw, p_amt, f_footer_b) - 12, py), p_amt, fill=SLATE_900, font=f_footer_b)
                py += 21
        else:
            draw.text((ix0 + 12, y + 10), "PAYMENT INSTRUCTIONS & BANKING TERMS", fill=SLATE_600, font=f_label)
            instr_lines = [
                "1. Please pay fee on or before the due date to avoid late fee surcharge.",
                "2. Retain the Student/Parent copy with official cashier stamp for records.",
                "3. Cheque/Online payments are subject to bank clearance verification.",
            ]
            iy = y + 32
            for line in instr_lines:
                draw.text((ix0 + 12, iy), _truncate_text(draw, line, f_footer, inner_w - 24), fill=SLATE_600, font=f_footer)
                iy += 20

        # Signature & Audit Stamp Footer pinned neatly at bottom of column
        audit_top = card_bottom - 190
        _draw_dashed_hline(draw, ix0, ix1, audit_top - 12, color=SLATE_300)

        # Signatures row
        sig_w = (inner_w - 24) // 2
        sig_y = audit_top + 42
        draw.line([(ix0, sig_y), (ix0 + sig_w, sig_y)], fill=SLATE_400, width=2)
        draw.line([(ix1 - sig_w, sig_y), (ix1, sig_y)], fill=SLATE_400, width=2)
        s1 = "Accounts / Cashier Sign"
        s2 = "Bank / Depositor Stamp"
        draw.text((ix0 + (sig_w - _text_width(draw, s1, f_footer_b)) / 2, sig_y + 6), s1, fill=SLATE_600, font=f_footer_b)
        draw.text((ix1 - sig_w + (sig_w - _text_width(draw, s2, f_footer_b)) / 2, sig_y + 6), s2, fill=SLATE_600, font=f_footer_b)

        # Audit stamp card (Printed By + Received By when paid/collected)
        stamp_y = sig_y + 34
        stamp_h = card_bottom - 18 - stamp_y
        draw.rounded_rectangle([ix0, stamp_y, ix1, stamp_y + stamp_h], radius=8, fill=SLATE_100, outline=SLATE_300, width=1)
        ay = stamp_y + 10
        printed_line = f"Printed By: {audit['printedStamp']}"
        draw.text((ix0 + 10, ay), _truncate_text(draw, printed_line, f_footer_b, inner_w - 20), fill=SLATE_800, font=f_footer_b)
        ay += 19
        draw.text((ix0 + 10, ay), f"Printed At: {audit['printedAt']}", fill=SLATE_600, font=f_footer)
        ay += 21

        if is_paid_or_collected:
            recv_stamp = audit["receivedStamp"] or audit["printedStamp"]
            recv_line = f"Received By: {recv_stamp}"
            draw.text((ix0 + 10, ay), _truncate_text(draw, recv_line, f_footer_b, inner_w - 20), fill="#1B5E20", font=f_footer_b)
            ay += 19
            draw.text((ix0 + 10, ay), f"Received At: {audit['receivedAt']}", fill="#1B5E20", font=f_footer)
        else:
            draw.text((ix0 + 10, ay), "Received By: ___________________________ (Pending Collection)", fill=SLATE_500, font=f_footer)

    return img


def generate_a4_3part_challan_pdf(payload: Dict[str, Any]) -> bytes:
    """Generate Landscape A4 3-part institutional fee challan PDF.

    Supports both single-challan payloads and bulk `challans[]` batch payloads
    (1 Landscape A4 3-part page per student).

    Columns:
    1. SCHOOL COPY (#1B5E20)
    2. ACCOUNTS COPY (#0D47A1)
    3. STUDENT / PARENT COPY (#B71C1C)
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
    father_name = _safe_str(data.get("fatherName"), "Guardian")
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

    y += sum_h + 26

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


def _draw_verification_matrix(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    size: int,
    seed_text: str,
    fg_color: str,
) -> None:
    """Draw a crisp deterministic 15x15 QR-style verification matrix."""
    draw.rounded_rectangle([x, y, x + size, y + size], radius=6, fill=WHITE, outline=SLATE_300, width=1)
    pad = 5
    grid_n = 15
    cell = max(2, (size - pad * 2) // grid_n)
    ox = x + (size - cell * grid_n) // 2
    oy = y + (size - cell * grid_n) // 2

    digest = hashlib.sha256(seed_text.encode("utf-8")).digest()

    def in_finder(r: int, c: int) -> Optional[bool]:
        corners = ((0, 0), (0, grid_n - 5), (grid_n - 5, 0))
        for cr, cc in corners:
            if cr <= r < cr + 5 and cc <= c < cc + 5:
                dr, dc = r - cr, c - cc
                if dr in (0, 4) or dc in (0, 4):
                    return True
                if dr == 2 and dc == 2:
                    return True
                return False
        # Quiet separator around finder
        if (r == 5 and c <= 5) or (c == 5 and r <= 5):
            return False
        if (r == 5 and c >= grid_n - 6) or (c == grid_n - 6 and r <= 5):
            return False
        if (r == grid_n - 6 and c <= 5) or (c == 5 and r >= grid_n - 6):
            return False
        return None

    bit_idx = 0
    for r in range(grid_n):
        for c in range(grid_n):
            finder_val = in_finder(r, c)
            if finder_val is not None:
                filled = finder_val
            else:
                byte_val = digest[(bit_idx // 8) % len(digest)]
                filled = bool((byte_val >> (bit_idx % 8)) & 1)
                bit_idx += 1
            if filled:
                cx0 = ox + c * cell
                cy0 = oy + r * cell
                draw.rectangle([cx0, cy0, cx0 + cell - 1, cy0 + cell - 1], fill=fg_color)


def generate_a4_id_cards_pdf(payload: Dict[str, Any]) -> bytes:
    """Generate Portrait A4 sheet(s) with 8 CR80-proportioned ID cards per page (2 cols x 4 rows)."""
    data = payload if isinstance(payload, dict) else {}
    w, h = A4_PORTRAIT_SIZE  # 1240 x 1754 @ 150 DPI
    school_name = _safe_str(data.get("schoolName") or data.get("institutionName"), "BLS School System")
    school_sub = _safe_str(data.get("schoolSubtitle"), "Esakhel Campus • Official Identity Card")
    academic_year = _safe_str(data.get("academicYear"), "2026-2027")
    logo_path = _safe_str(data.get("logoPath"), "") or None
    audit = _extract_audit_info(data)
    printed_by_stamp = _format_printed_by_stamp(data, audit)

    raw_cards = data.get("cards") if isinstance(data.get("cards"), list) else []
    if not raw_cards and isinstance(data.get("users"), list):
        raw_cards = data["users"]
    cards: List[Dict[str, Any]] = [c for c in raw_cards if isinstance(c, dict)]
    if len(cards) > MAX_PDF_ITEMS:
        raise ValueError(f"ID cards batch exceeds maximum limit of {MAX_PDF_ITEMS} cards.")

    # Exact CR80 ISO/IEC 7810 ID-1 proportions (85.6mm x 53.98mm -> 506 x 319 px @ 150 DPI)
    cols = 2
    rows_per_page = 4
    per_page = cols * rows_per_page
    card_w = 506
    card_h = 319
    col_gap = 60
    row_gap = 36
    outer_x = (w - (cols * card_w + col_gap)) // 2
    grid_top = 132

    chunks: List[List[Dict[str, Any]]] = (
        [cards[i : i + per_page] for i in range(0, len(cards), per_page)]
        if cards
        else [[]]
    )

    # Fonts
    f_sheet_title = _load_font(20, bold=True)
    f_sheet_sub = _load_font(12, bold=False)
    f_card_school = _load_font(13, bold=True)
    f_card_sub = _load_font(9, bold=False)
    f_role_badge = _load_font(10, bold=True)
    f_name = _load_font(18, bold=True)
    f_label = _load_font(10, bold=True)
    f_val = _load_font(12, bold=True)
    f_mono = _load_font(12, bold=True, mono=True)
    f_qr_lbl = _load_font(8, bold=True)
    f_footer = _load_font(11, bold=False)
    f_footer_b = _load_font(12, bold=True)

    pages: List[Image.Image] = []
    total_pages = len(chunks)

    for page_idx, chunk in enumerate(chunks, start=1):
        page = Image.new("RGB", A4_PORTRAIT_SIZE, WHITE)
        d = ImageDraw.Draw(page)

        # Sheet Header
        _paste_school_logo(page, d, outer_x, 38, 56, SLATE_900, logo_path=logo_path)
        d.text(
            (outer_x + 72, 40),
            _truncate_text(d, f"{school_name} — Official Photo ID Cards", f_sheet_title, w - outer_x * 2 - 220),
            fill=SLATE_900,
            font=f_sheet_title,
        )
        d.text(
            (outer_x + 72, 68),
            f"CR80 ISO/IEC 7810 Layout (8 Cards/Page)  •  Session {academic_year}  •  Total Cards: {len(cards)}",
            fill=SLATE_500,
            font=f_sheet_sub,
        )
        d.line([(outer_x, 108), (w - outer_x, 108)], fill=SLATE_300, width=2)

        # Cut Guides across grid
        center_cut_x = outer_x + card_w + col_gap // 2
        grid_bottom = grid_top + rows_per_page * card_h + (rows_per_page - 1) * row_gap
        _draw_dashed_vline(d, center_cut_x, grid_top - 10, grid_bottom + 10, color=SLATE_300, dash=10, gap=8, width=1)
        for r_sep in range(1, rows_per_page):
            cut_y = grid_top + r_sep * card_h + (r_sep - 1) * row_gap + row_gap // 2
            _draw_dashed_hline(d, outer_x - 16, w - outer_x + 16, cut_y, color=SLATE_300, dash=10, gap=8, width=1)

        if not chunk:
            d.text((outer_x, grid_top + 40), "No user records provided for ID card generation.", fill=SLATE_500, font=f_sheet_title)

        for idx, card in enumerate(chunk):
            col = idx % cols
            row = idx // cols
            cx0 = outer_x + col * (card_w + col_gap)
            cy0 = grid_top + row * (card_h + row_gap)
            cx1 = cx0 + card_w
            cy1 = cy0 + card_h

            role_key = _safe_str(card.get("role"), "student").lower()
            accent_hex, soft_hex, role_label = _ID_CARD_ROLE_THEMES.get(
                role_key, ("#0D47A1", "#EFF6FF", role_key.upper() or "MEMBER")
            )

            # Outer CR80 card frame
            d.rounded_rectangle([cx0, cy0, cx1, cy1], radius=14, fill=WHITE, outline=SLATE_300, width=2)

            # Top accent header bar
            hdr_h = 58
            d.rounded_rectangle([cx0, cy0, cx1, cy0 + hdr_h], radius=14, fill=accent_hex)
            d.rectangle([cx0, cy0 + 28, cx1, cy0 + hdr_h], fill=accent_hex)

            _paste_school_logo(page, d, cx0 + 14, cy0 + 10, 38, SLATE_900, logo_path=logo_path)
            d.text(
                (cx0 + 62, cy0 + 11),
                _truncate_text(d, school_name.upper(), f_card_school, card_w - 190),
                fill=WHITE,
                font=f_card_school,
            )
            d.text(
                (cx0 + 62, cy0 + 31),
                _truncate_text(d, school_sub, f_card_sub, card_w - 190),
                fill="#E2E8F0",
                font=f_card_sub,
            )

            # Role badge pill on header right
            badge_w = int(_text_width(d, role_label, f_role_badge)) + 20
            bx0 = cx1 - badge_w - 14
            by0 = cy0 + 15
            d.rounded_rectangle([bx0, by0, cx1 - 14, by0 + 26], radius=13, fill=soft_hex)
            d.text((bx0 + 10, by0 + 6), role_label, fill=accent_hex, font=f_role_badge)

            # Body Area
            body_y = cy0 + hdr_h + 16
            avatar_x = cx0 + 16
            avatar_w, avatar_h = 98, 118
            full_name = _safe_str(card.get("name"), "Campus Member")
            avatar_img = _decode_avatar_image(
                card.get("profilePic") or card.get("avatar") or card.get("photo"),
                (avatar_w, avatar_h),
            )
            _paste_rounded_avatar(
                page,
                d,
                avatar_x,
                body_y,
                avatar_w,
                avatar_h,
                avatar_img,
                _initials_from_name(full_name),
                accent_hex,
                soft_hex,
            )

            # Right Details Column
            info_x = avatar_x + avatar_w + 16
            qr_size = 76
            qr_x = cx1 - qr_size - 16
            info_max_w = qr_x - info_x - 10

            d.text(
                (info_x, body_y),
                _truncate_text(d, full_name, f_name, cx1 - info_x - 16),
                fill=SLATE_900,
                font=f_name,
            )

            school_id = _safe_str(card.get("schoolId"), "N/A")
            reg_no = _safe_str(card.get("regNo"), "")
            id_line = f"{school_id}  •  {reg_no}" if reg_no and reg_no != school_id else school_id

            class_or_desig_label = "CLASS / SECTION" if role_key in ("student", "parent") else "DESIGNATION"
            class_or_desig_val = _safe_str(
                card.get("classLabel")
                or card.get("className")
                or card.get("designation")
                or ("Campus Student" if role_key == "student" else role_label.title()),
                role_label.title(),
            )
            emergency_phone = _format_pk_phone_py(
                card.get("emergencyPhone") or card.get("whatsappPhone") or card.get("phone")
            )

            dy = body_y + 30
            d.text((info_x, dy), "SCHOOL ID / REG NO", fill=SLATE_500, font=f_label)
            d.text((info_x, dy + 14), _truncate_text(d, id_line, f_mono, info_max_w), fill=accent_hex, font=f_mono)

            dy += 40
            d.text((info_x, dy), class_or_desig_label, fill=SLATE_500, font=f_label)
            d.text((info_x, dy + 14), _truncate_text(d, class_or_desig_val, f_val, info_max_w), fill=SLATE_800, font=f_val)

            dy += 40
            d.text((info_x, dy), "EMERGENCY PHONE", fill=SLATE_500, font=f_label)
            d.text((info_x, dy + 14), _truncate_text(d, emergency_phone, f_mono, info_max_w), fill=SLATE_900, font=f_mono)

            # Verification QR Matrix on right
            qr_y = body_y + 32
            seed_str = f"{school_id}|{reg_no}|{full_name}|{role_key}"
            _draw_verification_matrix(d, qr_x, qr_y, qr_size, seed_str, accent_hex)
            d.text((qr_x + 11, qr_y + qr_size + 4), "SCAN VERIFY", fill=SLATE_500, font=f_qr_lbl)

            # Card Bottom Strip
            strip_y = cy1 - 44
            d.rounded_rectangle([cx0 + 2, strip_y, cx1 - 2, cy1 - 2], radius=12, fill=soft_hex)
            d.rectangle([cx0 + 2, strip_y, cx1 - 2, strip_y + 16], fill=soft_hex)
            d.line([(cx0 + 2, strip_y), (cx1 - 2, strip_y)], fill=SLATE_200, width=1)
            father_or_valid = (
                f"S/D of: {_safe_str(card.get('fatherName'), 'Guardian')}"
                if role_key == "student" and _safe_str(card.get("fatherName"))
                else f"Valid Session: {academic_year}"
            )
            d.text(
                (cx0 + 16, strip_y + 13),
                _truncate_text(d, father_or_valid, f_card_sub, card_w // 2),
                fill=SLATE_700,
                font=f_card_sub,
            )
            auth_txt = "Authorized Campus ID"
            aw = _text_width(d, auth_txt, f_role_badge)
            d.text((cx1 - aw - 16, strip_y + 12), auth_txt, fill=accent_hex, font=f_role_badge)

        # Sheet Footer
        fy = h - 78
        d.line([(outer_x, fy - 12), (w - outer_x, fy - 12)], fill=SLATE_300, width=1)
        d.text(
            (outer_x, fy),
            _truncate_text(d, f"Printed By: {printed_by_stamp}  •  Generated: {audit['printedAt']}", f_footer_b, w - outer_x * 2 - 140),
            fill=SLATE_700,
            font=f_footer_b,
        )
        d.text(
            (outer_x, fy + 20),
            f"{school_name} • Cut along dashed guides • CR80 Standard ID Cards",
            fill=SLATE_400,
            font=f_footer,
        )
        page_lbl = f"Page {page_idx} of {total_pages}"
        pw = _text_width(d, page_lbl, f_footer_b)
        d.text((w - outer_x - pw, fy + 8), page_lbl, fill=SLATE_800, font=f_footer_b)

        pages.append(page)

    return _pages_to_pdf_bytes(pages)
