# Companion Backend Bridge (`server.py`)

This Python bridge connects the browser dashboard (`POST /api/sos`, `GET /api/status`) to your **DA16600MOD ↔ SCI9 ↔ Renesas RA6E2** hardware link over TCP port `5000`.

## Security & Integrity Behavior

- **No simulated hardware responses:** If the DA16600MOD / RA6E2 is not connected over TCP, `POST /api/sos` returns `503 Service Unavailable`.
- **Genuine ACK enforcement:** `POST /api/sos` blocks until the RA6E2 returns a matching JSON acknowledgement (`{"request_id": "...", "status": "received", "device": "RA6E2", ...}`). If none arrives before `--ack-timeout`, it returns `504 Gateway Timeout`.
- **Auth guard:** Binding to `0.0.0.0` requires setting `UAV_API_TOKEN` unless `--allow-unauthenticated` is explicitly passed on an isolated LAN.

## Running Locally

```powershell
# PowerShell (authenticated)
$env:UAV_API_TOKEN = "choose-a-strong-secret-token"
$env:UAV_CORS_ORIGIN = "https://<your-github-username>.github.io"
python D:\SOS_box_dashboard\backend\server.py --http-host 0.0.0.0 --http-port 8080 --hw-port 5000
```

For local-only testing on `127.0.0.1`:

```powershell
python D:\SOS_box_dashboard\backend\server.py
```
