"""Lightweight multi-threaded A4 PDF HTTP service using Python stdlib + Pillow."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import signal
import sys
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Dict, Optional

# Allow running both `python backend_python/server.py` and `python -m backend_python.server`
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

from a4_pdf_engine import (  # noqa: E402
    MAX_ID_CARD_ITEMS,
    MAX_PDF_ITEMS,
    generate_a4_3part_challan_pdf,
    generate_a4_id_cards_pdf,
    generate_a4_receipt_pdf,
    generate_a4_report_pdf,
)

ENGINE_NAME = "python-pillow-a4"
ENGINE_VERSION = "1.0.0"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8787
MAX_BODY_BYTES = 16 * 1024 * 1024  # 16 MB
SOCKET_TIMEOUT_SECONDS = 15.0

ALLOWED_ORIGINS = frozenset(
    {
        "http://localhost",
        "https://localhost",
        "http://localhost:8080",
        "https://localhost:8080",
        "http://localhost:5173",
        "https://localhost:5173",
        "http://127.0.0.1:8080",
        "https://127.0.0.1:8080",
        "http://127.0.0.1:5173",
        "https://127.0.0.1:5173",
        "tauri://localhost",
        "https://tauri.localhost",
        "capacitor://localhost",
        "app://localhost",
    }
)

_LOCAL_ORIGIN_RE = re.compile(
    r"^https?://(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$", re.IGNORECASE
)

_FILENAME_SAFE_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _sanitize_filename(raw: str, fallback: str) -> str:
    cleaned = _FILENAME_SAFE_RE.sub("_", raw.strip()).strip("._-")
    return f"{cleaned}.pdf" if cleaned else fallback


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def _verify_hs256_jwt(token: str, secret: str) -> bool:
    parts = token.split(".")
    if len(parts) != 3:
        return False
    hdr_b64, pay_b64, sig_b64 = parts
    signing_input = f"{hdr_b64}.{pay_b64}".encode("ascii")
    expected_sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    try:
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(actual_sig, expected_sig):
            return False
        header = json.loads(_b64url_decode(hdr_b64).decode("utf-8"))
        if not isinstance(header, dict) or header.get("alg") != "HS256":
            return False
        payload = json.loads(_b64url_decode(pay_b64).decode("utf-8"))
        if not isinstance(payload, dict):
            return False
        exp = payload.get("exp")
        if exp is not None and float(exp) <= time.time():
            return False
        return bool(payload.get("id") or payload.get("sub"))
    except Exception:
        return False


def _verify_hmac_headers(timestamp_raw: str, signature_hex: str, path: str, secret: str) -> bool:
    try:
        ts = float(timestamp_raw)
    except (TypeError, ValueError):
        return False
    if abs(time.time() - ts) > 300:
        return False
    msg = f"{timestamp_raw}:{path}".encode("utf-8")
    expected = hmac.new(secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()
    return hmac.compare_digest(signature_hex.strip().lower(), expected)


class A4PdfRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "BLSPythonPDF/1.0"
    timeout = SOCKET_TIMEOUT_SECONDS

    def setup(self) -> None:
        timeout_sec = float(os.environ.get("BLS_PDF_SOCKET_TIMEOUT", str(SOCKET_TIMEOUT_SECONDS)))
        self.timeout = timeout_sec
        try:
            self.request.settimeout(timeout_sec)
        except Exception:
            pass
        super().setup()

    def _check_optional_auth(self, path: str) -> bool:
        required = os.environ.get("BLS_PDF_AUTH_REQUIRED", "").strip().lower() in ("1", "true", "yes")
        if not required:
            return True
        secret = os.environ.get("BLS_PDF_HMAC_SECRET") or os.environ.get("JWT_SECRET") or ""
        if len(secret) < 16:
            return False
        auth_header = self.headers.get("Authorization") or ""
        if auth_header.startswith("Bearer "):
            token = auth_header[7:].strip()
            if _verify_hs256_jwt(token, secret):
                return True
        ts_hdr = self.headers.get("X-BLS-Timestamp") or ""
        sig_hdr = self.headers.get("X-BLS-Signature") or ""
        if ts_hdr and sig_hdr and _verify_hmac_headers(ts_hdr, sig_hdr, path, secret):
            return True
        return False

    def log_message(self, format: str, *args: Any) -> None:
        # Concise structured stdout logging
        sys.stdout.write(f"[pdf-service] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()

    def _validate_origin(self) -> tuple[bool, Optional[str]]:
        origin = self.headers.get("Origin")
        if not origin:
            return True, None
        normalized = origin.strip().rstrip("/")
        if normalized in ALLOWED_ORIGINS or _LOCAL_ORIGIN_RE.match(normalized):
            return True, normalized
        return False, normalized

    def _send_cors_headers(self, origin: Optional[str]) -> None:
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-BLS-Timestamp, X-BLS-Signature")
            self.send_header("Access-Control-Max-Age", "600")

    def _send_json(
        self,
        status: HTTPStatus,
        body: Dict[str, Any],
        origin: Optional[str] = None,
    ) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        if status.value >= 400:
            self.close_connection = True
        self.send_response(status.value)
        self._send_cors_headers(origin)
        if self.close_connection:
            self.send_header("Connection", "close")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _send_pdf(
        self,
        pdf_bytes: bytes,
        filename: str,
        origin: Optional[str] = None,
    ) -> None:
        self.send_response(HTTPStatus.OK.value)
        self._send_cors_headers(origin)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Content-Disposition", f'inline; filename="{filename}"')
        self.send_header("Content-Length", str(len(pdf_bytes)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(pdf_bytes)

    def _read_json_body(self) -> Dict[str, Any]:
        content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type and content_type != "application/json":
            raise ValueError("UNSUPPORTED_MEDIA_TYPE")

        raw_len = self.headers.get("Content-Length")
        if raw_len is None:
            raise ValueError("MISSING_CONTENT_LENGTH")
        try:
            content_length = int(raw_len)
        except ValueError as exc:
            raise ValueError("INVALID_CONTENT_LENGTH") from exc

        if content_length < 0:
            raise ValueError("INVALID_CONTENT_LENGTH")
        if content_length > MAX_BODY_BYTES:
            raise ValueError("PAYLOAD_TOO_LARGE")

        raw_bytes = self.rfile.read(content_length) if content_length > 0 else b"{}"
        if len(raw_bytes) > MAX_BODY_BYTES:
            raise ValueError("PAYLOAD_TOO_LARGE")

        try:
            parsed = json.loads(raw_bytes.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("INVALID_JSON") from exc

        if not isinstance(parsed, dict):
            raise ValueError("INVALID_JSON_OBJECT")
        return parsed

    def do_OPTIONS(self) -> None:
        allowed, origin = self._validate_origin()
        if not allowed:
            self._send_json(
                HTTPStatus.FORBIDDEN,
                {"ok": False, "error": f"Origin '{origin}' is not allowed by CORS policy."},
            )
            return
        self.send_response(HTTPStatus.NO_CONTENT.value)
        self._send_cors_headers(origin)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        allowed, origin = self._validate_origin()
        if not allowed:
            self._send_json(
                HTTPStatus.FORBIDDEN,
                {"ok": False, "error": f"Origin '{origin}' is not allowed by CORS policy."},
            )
            return

        path = self.path.split("?", 1)[0]
        if path == "/health":
            self._send_json(
                HTTPStatus.OK,
                {"ok": True, "engine": ENGINE_NAME, "version": ENGINE_VERSION},
                origin=origin,
            )
            return

        self._send_json(
            HTTPStatus.NOT_FOUND,
            {"ok": False, "error": f"Route '{path}' not found."},
            origin=origin,
        )

    def do_POST(self) -> None:
        allowed, origin = self._validate_origin()
        if not allowed:
            self._send_json(
                HTTPStatus.FORBIDDEN,
                {"ok": False, "error": f"Origin '{origin}' is not allowed by CORS policy."},
            )
            return

        path = self.path.split("?", 1)[0]
        routes: Dict[str, tuple[Callable[[Dict[str, Any]], bytes], str]] = {
            "/api/pdf/challan": (generate_a4_3part_challan_pdf, "challan-a4.pdf"),
            "/pdf/challan": (generate_a4_3part_challan_pdf, "challan-a4.pdf"),
            "/challan": (generate_a4_3part_challan_pdf, "challan-a4.pdf"),
            "/api/pdf/challans": (generate_a4_3part_challan_pdf, "challans-a4.pdf"),
            "/pdf/challans": (generate_a4_3part_challan_pdf, "challans-a4.pdf"),
            "/challans": (generate_a4_3part_challan_pdf, "challans-a4.pdf"),
            "/api/pdf/receipt": (generate_a4_receipt_pdf, "receipt-a4.pdf"),
            "/pdf/receipt": (generate_a4_receipt_pdf, "receipt-a4.pdf"),
            "/receipt": (generate_a4_receipt_pdf, "receipt-a4.pdf"),
            "/api/pdf/report": (generate_a4_report_pdf, "report-a4.pdf"),
            "/pdf/report": (generate_a4_report_pdf, "report-a4.pdf"),
            "/report": (generate_a4_report_pdf, "report-a4.pdf"),
            "/api/pdf/id-cards": (generate_a4_id_cards_pdf, "id-cards-a4.pdf"),
            "/pdf/id-cards": (generate_a4_id_cards_pdf, "id-cards-a4.pdf"),
            "/id-cards": (generate_a4_id_cards_pdf, "id-cards-a4.pdf"),
        }

        if path not in routes:
            self._send_json(
                HTTPStatus.NOT_FOUND,
                {"ok": False, "error": f"Route '{path}' not found."},
                origin=origin,
            )
            return

        if not self._check_optional_auth(path):
            self._send_json(
                HTTPStatus.UNAUTHORIZED,
                {"ok": False, "error": "Unauthorized: valid Bearer token or HMAC signature required."},
                origin=origin,
            )
            return

        try:
            payload = self._read_json_body()
        except ValueError as err:
            code = str(err)
            if code == "PAYLOAD_TOO_LARGE":
                self._send_json(
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                    {"ok": False, "error": f"Request body exceeds {MAX_BODY_BYTES} bytes limit."},
                    origin=origin,
                )
            elif code == "UNSUPPORTED_MEDIA_TYPE":
                self._send_json(
                    HTTPStatus.UNSUPPORTED_MEDIA_TYPE,
                    {"ok": False, "error": "Content-Type must be application/json."},
                    origin=origin,
                )
            else:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": f"Invalid JSON request body ({code})."},
                    origin=origin,
                )
            return

        for list_key in ("challans", "cards", "users", "items", "sections"):
            list_val = payload.get(list_key)
            item_limit = (
                MAX_ID_CARD_ITEMS
                if path in ("/api/pdf/id-cards", "/pdf/id-cards", "/id-cards") and list_key in ("cards", "users")
                else MAX_PDF_ITEMS
            )
            if isinstance(list_val, list) and len(list_val) > item_limit:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"ok": False, "error": f"Field '{list_key}' exceeds maximum limit of {item_limit} items."},
                    origin=origin,
                )
                return

        generator, default_name = routes[path]
        try:
            pdf_bytes = generator(payload)
        except ValueError as exc:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": str(exc)},
                origin=origin,
            )
            return
        except Exception as exc:
            sys.stderr.write(f"[pdf-service] Render error on {path}: {type(exc).__name__}: {exc}\n")
            sys.stderr.flush()
            self._send_json(
                HTTPStatus.INTERNAL_SERVER_ERROR,
                {"ok": False, "error": "Internal PDF rendering error."},
                origin=origin,
            )
            return

        custom_name = str(
            payload.get("filename")
            or payload.get("voucherNo")
            or payload.get("receiptNo")
            or payload.get("title")
            or ""
        )
        filename = _sanitize_filename(custom_name, default_name) if custom_name else default_name
        self._send_pdf(pdf_bytes, filename, origin=origin)


def run_server() -> None:
    host = os.environ.get("PYTHON_PRINT_HOST", DEFAULT_HOST).strip() or DEFAULT_HOST
    raw_port = os.environ.get("PYTHON_PRINT_PORT", str(DEFAULT_PORT)).strip()
    try:
        port = int(raw_port)
    except ValueError:
        port = DEFAULT_PORT

    server = ThreadingHTTPServer((host, port), A4PdfRequestHandler)
    server.daemon_threads = True

    def _shutdown(_signum: int, _frame: Any) -> None:
        sys.stdout.write("\n[pdf-service] Shutting down...\n")
        sys.stdout.flush()
        server.shutdown()
        server.server_close()
        sys.exit(0)

    signal.signal(signal.SIGINT, _shutdown)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)

    sys.stdout.write(
        f"[pdf-service] {ENGINE_NAME} v{ENGINE_VERSION} listening on http://{host}:{port}\n"
    )
    sys.stdout.flush()
    server.serve_forever()


if __name__ == "__main__":
    run_server()
