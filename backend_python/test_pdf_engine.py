"""Comprehensive security, functional, and performance tests for backend_python."""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.client
import io
import json
import os
import struct
import threading
import time
import unittest
import zlib
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import patch

from PIL import Image, ImageDraw

import sys

_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import a4_pdf_engine as engine  # noqa: E402
import server as pdf_server  # noqa: E402


def _make_png_data_uri(width: int = 32, height: int = 32, color: tuple[int, int, int] = (20, 90, 160)) -> str:
    img = Image.new("RGB", (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _make_png_bomb_header_data_uri(width: int = 12000, height: int = 12000) -> str:
    """Create a minimal valid PNG IHDR+IDAT+IEND header claiming huge dimensions without huge payload."""
    sig = b"\x89PNG\r\n\x1a\n"
    ihdr_data = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    ihdr = struct.pack(">I", len(ihdr_data)) + b"IHDR" + ihdr_data + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr_data) & 0xFFFFFFFF)
    iend = struct.pack(">I", 0) + b"IEND" + struct.pack(">I", zlib.crc32(b"IEND") & 0xFFFFFFFF)
    b64 = base64.b64encode(sig + ihdr + iend).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _make_hs256_jwt(payload: Dict[str, Any], secret: str) -> str:
    header = base64.urlsafe_b64encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()).rstrip(b"=").decode()
    body = base64.urlsafe_b64encode(json.dumps(payload).encode()).rstrip(b"=").decode()
    signing_input = f"{header}.{body}".encode("ascii")
    sig = base64.urlsafe_b64encode(hmac.new(secret.encode(), signing_input, hashlib.sha256).digest()).rstrip(b"=").decode()
    return f"{header}.{body}.{sig}"


class TestPdfSecurityAndLimits(unittest.TestCase):
    def test_logo_path_traversal_rejected(self) -> None:
        self.assertIsNone(engine._resolve_safe_logo_path("/etc/passwd"))
        self.assertIsNone(engine._resolve_safe_logo_path(r"C:\Windows\System32\drivers\etc\hosts"))
        self.assertIsNone(engine._resolve_safe_logo_path(r"C:\Windows\win.ini"))
        self.assertIsNone(engine._resolve_safe_logo_path("../../backend/.env"))
        self.assertIsNone(engine._resolve_safe_logo_path("public/assets/../../backend/package.json"))
        self.assertIsNone(engine._resolve_safe_logo_path("https://evil.example/logo.png"))
        self.assertIsNone(engine._resolve_safe_logo_path("logo.png\x00.txt"))

        safe = engine._resolve_safe_logo_path("public/assets/logo.png")
        self.assertIsNotNone(safe)
        self.assertTrue(safe.is_file())

        # Rendering challan with traversal logoPath still succeeds via safe monogram fallback
        pdf_bytes = engine.generate_a4_3part_challan_pdf(
            {"studentName": "Amina Khan", "logoPath": "/etc/passwd", "totalFee": 5000}
        )
        self.assertTrue(pdf_bytes.startswith(b"%PDF-1."))

    def test_avatar_decoding_rejects_local_paths_svg_oversized_and_bombs(self) -> None:
        # Local filesystem paths must be rejected (even existing asset files!)
        self.assertIsNone(engine._decode_avatar_image("/etc/passwd", (98, 118)))
        self.assertIsNone(engine._decode_avatar_image(r"C:\Windows\win.ini", (98, 118)))
        self.assertIsNone(engine._decode_avatar_image("public/assets/logo.png", (98, 118)))
        self.assertIsNone(engine._decode_avatar_image("https://example.com/avatar.png", (98, 118)))

        # SVG data URIs must be rejected
        svg_uri = "data:image/svg+xml;base64," + base64.b64encode(b"<svg></svg>").decode()
        self.assertIsNone(engine._decode_avatar_image(svg_uri, (98, 118)))

        # Oversized > 2 MB decoded payload must be rejected
        oversized_b64 = base64.b64encode(b"A" * (2 * 1024 * 1024 + 1024)).decode("ascii")
        self.assertIsNone(engine._decode_avatar_image(f"data:image/png;base64,{oversized_b64}", (98, 118)))

        # Decompression bomb image dimensions must be rejected
        bomb_uri = _make_png_bomb_header_data_uri(12000, 12000)
        self.assertIsNone(engine._decode_avatar_image(bomb_uri, (98, 118)))

        # Valid bounded PNG data URI succeeds
        valid_uri = _make_png_data_uri(64, 64)
        avatar = engine._decode_avatar_image(valid_uri, (98, 118))
        self.assertIsNotNone(avatar)
        self.assertEqual(avatar.size, (98, 118))
        self.assertEqual(avatar.mode, "RGB")

    def test_max_pdf_items_and_page_limit_guards(self) -> None:
        with self.assertRaises(ValueError):
            engine.generate_a4_3part_challan_pdf({"challans": [{"studentName": f"S{i}"} for i in range(61)]})

        with self.assertRaises(ValueError):
            engine.generate_a4_id_cards_pdf({"cards": [{"name": f"User {i}"} for i in range(engine.MAX_ID_CARD_ITEMS + 1)]})

        # Verify fold_pair vs duplex_sheet layouts render cleanly on valid batch
        fold_pdf = engine.generate_a4_id_cards_pdf({
            "schoolName": "BLS Model School",
            "printLayoutMode": "fold_pair",
            "cards": [{"id": "s1", "name": "Ayesha", "role": "student", "regNo": "BLS-001", "emergencyPhone": "03001234567"}],
        })
        self.assertTrue(fold_pdf.startswith(b"%PDF-"))
        duplex_pdf = engine.generate_a4_id_cards_pdf({
            "schoolName": "BLS Model School",
            "printLayoutMode": "duplex_sheet",
            "cards": [{"id": "s1", "name": "Ayesha", "role": "student", "regNo": "BLS-001", "emergencyPhone": "03001234567"}],
        })
        self.assertTrue(duplex_pdf.startswith(b"%PDF-"))

        with self.assertRaises(ValueError):
            engine.generate_a4_receipt_pdf(
                {"items": [{"description": f"Line {i}", "amount": 100} for i in range(61)]}
            )

        with self.assertRaises(ValueError):
            engine.generate_a4_report_pdf(
                {
                    "title": "Huge Report",
                    "columns": ["Col1", "Col2"],
                    "rows": [[f"Row {i}", str(i)] for i in range(3000)],
                }
            )


class TestPdfDocumentsAndRoleStamps(unittest.TestCase):
    def _capture_drawn_texts(self, fn, payload: Dict[str, Any]) -> tuple[bytes, List[str]]:
        drawn: List[str] = []
        orig_text = ImageDraw.ImageDraw.text

        def spy_text(draw_self: ImageDraw.ImageDraw, xy: Any, text: str, *args: Any, **kwargs: Any) -> Any:
            drawn.append(str(text))
            return orig_text(draw_self, xy, text, *args, **kwargs)

        with patch.object(ImageDraw.ImageDraw, "text", spy_text):
            pdf_bytes = fn(payload)
        return pdf_bytes, drawn

    def test_all_six_document_types_pdf_header_and_role_stamps(self) -> None:
        # 1. Fee Voucher (2-part A5 BLS Cash Record 11-field Challan)
        challan_pdf, challan_texts = self._capture_drawn_texts(
            engine.generate_a4_3part_challan_pdf,
            {
                "voucherNo": "CH-2026-001",
                "regNo": "BLS-26-0001",
                "issueDate": "21/12/2026",
                "studentName": "Hamza Tariq",
                "fatherName": "Tariq Mahmood",
                "className": "Grade 8-A",
                "tuitionFee": 3500,
                "annualCharges": 700,
                "otherCharges": 300,
                "totalPayable": 4500,
                "receivedAmount": 4500,
                "balance": 0,
                "status": "paid",
                "printedByName": "Zainab Bibi",
                "printedByRole": "Accountant",
                "receivedByName": "Bilal Ahmed",
                "receivedByRole": "Cashier",
            },
        )
        self.assertTrue(challan_pdf.startswith(b"%PDF-1."))
        self.assertIn(b"%%EOF", challan_pdf)
        self.assertTrue(any("SCHOOL COPY (A5)" in t for t in challan_texts))
        self.assertTrue(any("STUDENT / PARENT COPY (A5)" in t for t in challan_texts))
        self.assertFalse(any("BANK COPY" in t.upper() for t in challan_texts))
        self.assertFalse(any("ACCOUNTS COPY" in t.upper() for t in challan_texts))
        self.assertTrue(any("Printed By: Zainab Bibi (Accountant)" in t for t in challan_texts))
        self.assertFalse(any("BLS CASH RECORD" in t.upper() for t in challan_texts))
        self.assertFalse(any("IN WORDS" in t.upper() for t in challan_texts))
        self.assertTrue(any("BLS HELPLINE" in t.upper() for t in challan_texts))
        self.assertTrue(any("PAYMENT HISTORY (LAST 5)" in t.upper() for t in challan_texts))

        # Verify exact 1-to-11 field order inside the first A5 copy
        expected_order = [
            "Reg No",
            "Date",
            "Name",
            "Father Name",
            "Class",
            "Tuition Fee",
            "Annual Charges",
            "Other",
            "Total",
            "Received",
            "Balance",
        ]
        cursor = -1
        for field_label in expected_order:
            found_idx = -1
            for i in range(cursor + 1, len(challan_texts)):
                if challan_texts[i].strip() == field_label:
                    found_idx = i
                    break
            self.assertGreater(found_idx, cursor, f"Missing or out-of-order field: {field_label}")
            cursor = found_idx

        # 2. Receipt
        receipt_pdf, receipt_texts = self._capture_drawn_texts(
            engine.generate_a4_receipt_pdf,
            {
                "receiptNo": "REC-9012",
                "studentName": "Ayesha Noor",
                "totalFee": 6000,
                "amountPaid": 6000,
                "balance": 0,
                "status": "paid",
                "printedByName": "Sanaullah",
                "printedByRole": "Admin",
                "receivedByName": "Kamran Khan",
                "receivedByRole": "Accounts",
            },
        )
        self.assertTrue(receipt_pdf.startswith(b"%PDF-1."))
        self.assertTrue(any("Sanaullah (Admin)" in t for t in receipt_texts))
        self.assertTrue(any("Kamran Khan (Accounts)" in t for t in receipt_texts))

        # 3. Student Roster
        roster_pdf, roster_texts = self._capture_drawn_texts(
            engine.generate_a4_report_pdf,
            {
                "reportType": "STUDENT ROSTER",
                "title": "Grade 9-A Student Roster",
                "printedBy": "Dr. Tariq (Principal)",
                "columns": ["School ID", "Student Name", "Father Name", "Status"],
                "rows": [
                    ["STU-001", "Ali Raza", "Muhammad Raza", "Active"],
                    ["STU-002", "Fatima Zahra", "Hassan Ali", "Active"],
                ],
            },
        )
        self.assertTrue(roster_pdf.startswith(b"%PDF-1."))
        self.assertTrue(any("Printed By: Dr. Tariq (Principal)" in t for t in roster_texts))

        # 4. School Leaving Certificate (SLC)
        slc_pdf, slc_texts = self._capture_drawn_texts(
            engine.generate_a4_report_pdf,
            {
                "reportType": "SCHOOL LEAVING CERTIFICATE",
                "title": "Official School Leaving Certificate (SLC)",
                "docRef": "SLC-2026-088",
                "printedByName": "Usman Ghani",
                "printedByRole": "Principal",
                "columns": ["Particulars", "Verified Record"],
                "rows": [
                    ["Student Name", "Usama Khan"],
                    ["Class Left", "Grade 10-A"],
                    ["Conduct", "Exemplary"],
                ],
            },
        )
        self.assertTrue(slc_pdf.startswith(b"%PDF-1."))
        self.assertTrue(any("Printed By: Usman Ghani (Principal)" in t for t in slc_texts))

        # 5. ID Cards (with valid PNG avatar)
        avatar_uri = _make_png_data_uri(80, 80)
        id_pdf, id_texts = self._capture_drawn_texts(
            engine.generate_a4_id_cards_pdf,
            {
                "printedByName": "Admin Desk",
                "printedByRole": "Superadmin",
                "cards": [
                    {
                        "name": "Hira Malik",
                        "role": "student",
                        "schoolId": "STU-2026-101",
                        "className": "Grade 7-B",
                        "phone": "03001234567",
                        "profilePic": avatar_uri,
                    },
                    {
                        "name": "Imran Qureshi",
                        "role": "teacher",
                        "schoolId": "TCH-2026-014",
                        "designation": "Senior Physics",
                        "phone": "03119876543",
                    },
                ],
            },
        )
        self.assertTrue(id_pdf.startswith(b"%PDF-1."))
        self.assertTrue(any("Printed By: Admin Desk (Superadmin)" in t for t in id_texts))

        # 6. Financial Audit Report
        audit_pdf, audit_texts = self._capture_drawn_texts(
            engine.generate_a4_report_pdf,
            {
                "reportType": "FINANCIAL AUDIT",
                "title": "Annual Financial Audit & Trial Balance",
                "orientation": "landscape",
                "printedByName": "Farhan Siddiqui",
                "printedByRole": "Accountant",
                "kpis": [
                    {"label": "Total Revenue", "value": "Rs 1,250,000"},
                    {"label": "Total Expenses", "value": "Rs 780,000"},
                    {"label": "Net Surplus", "value": "Rs 470,000"},
                ],
                "columns": ["Account Head", "Debit", "Credit", "Net Balance"],
                "rows": [
                    ["Tuition Fee Collection", "0", "1,250,000", "1,250,000"],
                    ["Staff Salaries", "620,000", "0", "-620,000"],
                ],
                "totalsRow": ["TOTAL", "620,000", "1,250,000", "630,000"],
            },
        )
        self.assertTrue(audit_pdf.startswith(b"%PDF-1."))
        self.assertTrue(any("Printed By: Farhan Siddiqui (Accountant)" in t for t in audit_texts))

    def test_father_name_never_falls_back_to_guardian_placeholder(self) -> None:
        _, challan_texts = self._capture_drawn_texts(
            engine.generate_a4_3part_challan_pdf,
            {"studentName": "Ali Hassan", "fatherName": "Guardian", "className": "PG (A)", "totalFee": 4000},
        )
        self.assertFalse(any(t.strip() == "Guardian" for t in challan_texts))
        self.assertTrue(any(t.strip() == "—" for t in challan_texts))

        _, receipt_texts = self._capture_drawn_texts(
            engine.generate_a4_receipt_pdf,
            {"studentName": "Ali Hassan", "father_name": "Haseeb Arshad Hashmi", "totalFee": 4000},
        )
        self.assertTrue(any("Haseeb Arshad Hashmi" in t for t in receipt_texts))
        self.assertFalse(any(t.strip() == "Guardian" for t in receipt_texts))


class TestPdfHttpServerAndBenchmark(unittest.TestCase):
    server: ThreadingHTTPServer
    thread: threading.Thread
    port: int

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), pdf_server.A4PdfRequestHandler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def _request(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: Dict[str, str] | None = None,
    ) -> tuple[int, bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            hdrs = dict(headers or {})
            if body is not None and "Content-Type" not in hdrs:
                hdrs["Content-Type"] = "application/json"
            conn.request(method, path, body=body, headers=hdrs)
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, data
        finally:
            conn.close()

    def test_http_endpoints_and_limits(self) -> None:
        status, data = self._request("GET", "/health")
        self.assertEqual(status, 200)
        parsed = json.loads(data.decode("utf-8"))
        self.assertTrue(parsed["ok"])

        # Oversized item count rejected with 400
        bad_payload = json.dumps({"challans": [{"studentName": "X"} for _ in range(61)]}).encode("utf-8")
        status, data = self._request("POST", "/api/pdf/challan", body=bad_payload)
        self.assertEqual(status, 400)
        self.assertIn("exceeds maximum limit", json.loads(data.decode("utf-8"))["error"])

        # Oversized Content-Length rejected with 413
        status, _ = self._request(
            "POST",
            "/api/pdf/receipt",
            body=b"{}",
            headers={"Content-Type": "application/json", "Content-Length": str(pdf_server.MAX_BODY_BYTES + 1)},
        )
        self.assertEqual(status, 413)

        # Sanitized 500 error (no raw exception message leaked)
        with patch.object(pdf_server, "generate_a4_receipt_pdf", side_effect=RuntimeError("SECRET_INTERNAL_TRACE")):
            status, data = self._request("POST", "/api/pdf/receipt", body=b'{"studentName":"Test"}')
            self.assertEqual(status, 500)
            err_msg = json.loads(data.decode("utf-8"))["error"]
            self.assertNotIn("SECRET_INTERNAL_TRACE", err_msg)
            self.assertEqual(err_msg, "Internal PDF rendering error.")

    def test_optional_auth_mode_jwt_and_hmac(self) -> None:
        secret = "bls-pdf-test-secret-key-minimum-32-chars!"
        with patch.dict(
            os.environ,
            {"BLS_PDF_AUTH_REQUIRED": "true", "BLS_PDF_HMAC_SECRET": secret},
        ):
            payload = json.dumps({"studentName": "Auth Student", "totalFee": 2000}).encode("utf-8")

            # Missing auth -> 401
            status, _ = self._request("POST", "/api/pdf/challan", body=payload)
            self.assertEqual(status, 401)

            # Valid HS256 JWT -> 200
            token = _make_hs256_jwt({"id": "usr-1", "role": "accountant", "exp": int(time.time()) + 300}, secret)
            status, pdf_bytes = self._request(
                "POST",
                "/api/pdf/challan",
                body=payload,
                headers={"Authorization": f"Bearer {token}"},
            )
            self.assertEqual(status, 200)
            self.assertTrue(pdf_bytes.startswith(b"%PDF-1."))

            # Expired JWT -> 401
            expired = _make_hs256_jwt({"id": "usr-1", "role": "accountant", "exp": int(time.time()) - 10}, secret)
            status, _ = self._request(
                "POST",
                "/api/pdf/challan",
                body=payload,
                headers={"Authorization": f"Bearer {expired}"},
            )
            self.assertEqual(status, 401)

            # Valid HMAC headers -> 200
            ts = str(int(time.time()))
            sig = hmac.new(secret.encode(), f"{ts}:/api/pdf/challan".encode(), hashlib.sha256).hexdigest()
            status, pdf_bytes = self._request(
                "POST",
                "/api/pdf/challan",
                body=payload,
                headers={"X-BLS-Timestamp": ts, "X-BLS-Signature": sig},
            )
            self.assertEqual(status, 200)
            self.assertTrue(pdf_bytes.startswith(b"%PDF-1."))

    def test_benchmark_and_cache_hits(self) -> None:
        engine._get_cached_white_logo.cache_clear()
        engine._get_rounded_avatar_mask.cache_clear()

        avatar_uri = _make_png_data_uri(64, 64)
        cards = [
            {
                "name": f"Student {i}",
                "role": "student",
                "schoolId": f"STU-{i:03d}",
                "className": "Grade 8-A",
                "profilePic": avatar_uri,
            }
            for i in range(8)
        ]

        t0 = time.perf_counter()
        id_pdf = engine.generate_a4_id_cards_pdf({"cards": cards})
        challan_pdf = engine.generate_a4_3part_challan_pdf({"studentName": "Bench Student", "totalFee": 3000})
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        self.assertTrue(id_pdf.startswith(b"%PDF-1."))
        self.assertTrue(challan_pdf.startswith(b"%PDF-1."))
        self.assertGreater(engine._get_rounded_avatar_mask.cache_info().hits, 0)
        print(f"\n[Benchmark] 8-card ID sheet + 3-part Challan rendered in {elapsed_ms:.1f} ms")


if __name__ == "__main__":
    unittest.main(verbosity=2)
