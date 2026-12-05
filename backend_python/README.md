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

Generates a **multi-page Portrait A4 (1240 × 1754 px @ 150 DPI)** Institutional Report (Financial Statements P&L / Balance Sheet / Trial Balance, Student Fee History, Attendance / Exam Reports, Expenses) with KPI summary cards, alternating-row tables, automatic pagination, `Page X of Y`, and `Printed By` audit footer.

Returns `application/pdf`.

## Security & Limits

- **Strict CORS allowlist:** `http(s)://localhost:8080`, `http(s)://localhost:5173`, `tauri://localhost`, `https://tauri.localhost`
- **Max request body size:** `2 MB` (`2,097,152` bytes)
- **Thread-safe concurrency:** `ThreadingHTTPServer`
