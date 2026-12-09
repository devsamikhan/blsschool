# BLS School Python A4 PDF & Print Service

Zero-external-dependency (Python stdlib + Pillow) 150 DPI A4 PDF generation microservice for BLS School SaaS LMS.

## Requirements

- Python 3.10+ (tested on Python 3.15.1)
- `Pillow` (`PIL`) — e.g. `Pillow 13.0.0`

## Startup

```bash
python backend_python/server.py
```

Or via npm from the repository root:

```bash
npm run dev:pdf
```

By default, the service binds to `127.0.0.1:8787`. Override via environment variables:

- `PYTHON_PRINT_HOST` (default: `127.0.0.1`)
- `PYTHON_PRINT_PORT` (default: `8787`)

## Endpoints

### `GET /health`

Returns engine status:

```json
{
  "ok": true,
  "engine": "python-pillow-a4",
  "version": "1.0.0"
}
```

### `POST /api/pdf/challan`

Generates a **Landscape A4 (1754 × 1240 px @ 150 DPI)** 3-part institutional fee challan (`SCHOOL COPY`, `ACCOUNTS COPY`, `STUDENT / PARENT COPY`) with 4-head fee breakdown, amount in words, due/after-due totals, and `Printed By` / `Received By` audit stamps.

Returns `application/pdf`.

### `POST /api/pdf/receipt`

Generates a **Portrait A4 (1240 × 1754 px @ 150 DPI)** Official Fee Receipt / Payment Voucher with itemized payment schedule, balance summary, amount in words, and prominent `Received By` & `Printed By` signature cards.

Returns `application/pdf`.

### `POST /api/pdf/report`

Generates a **multi-page Portrait A4 (1240 × 1754 px @ 150 DPI)** Institutional Report (Financial Statements P&L / Balance Sheet / Trial Balance, Student Fee History, Attendance / Exam Reports, Expenses, Student Roster, School Leaving Certificates) with KPI summary cards, alternating-row tables, automatic pagination, `Page X of Y`, and `Printed By` audit footer.

Returns `application/pdf`.

### `POST /api/pdf/id-cards`

Generates **Portrait A4 (1240 × 1754 px @ 150 DPI)** CR80 ISO/IEC 7810 ID card sheets (8 cards per page) with role themes, base64 data-URI photo avatars, deterministic verification QR matrix, and `Printed By` audit footer.

Returns `application/pdf`.

## Security & Limits

- **Strict CORS allowlist:** `http(s)://localhost:8080`, `http(s)://localhost:5173`, `tauri://localhost`, `https://tauri.localhost`
- **Max request body size:** `16 MB` (`16,777,216` bytes)
- **Max items/pages per PDF request:** `60` (`MAX_PDF_ITEMS = 60`)
- **Path traversal & avatar protection:** `logoPath` restricted to allowlisted project `assets/` / `public/assets/` directories; avatars restricted to bounded `data:image/(png|jpeg|jpg|webp);base64,...` (max 2 MB decoded, SVG & decompression bombs rejected)
- **Optional authentication:** Set `BLS_PDF_AUTH_REQUIRED=true` with `JWT_SECRET` / `BLS_PDF_HMAC_SECRET` (>= 16 chars) to require HS256 Bearer JWT or `X-BLS-Timestamp` + `X-BLS-Signature` HMAC headers
- **Socket timeout:** `15s` per request (`BLS_PDF_SOCKET_TIMEOUT`)
- **Thread-safe concurrency:** `ThreadingHTTPServer`
