# RESQ-UAV Command Center Backend (`server.py`)

Bridges the browser dashboard (HTTP + WebSocket `/ws` on port `8080`) to your real **Renesas RA6E2** and **Arduino UNO** hardware via:
1. **USB Serial (`pyserial`)** — connect directly to COM ports via UI or `--serial-port COMx`.
2. **Hardware TCP Socket (port `5000`)** — receives `TELEMETRY`, `RX`, and `SOS_ACK` JSON from DA16600MOD / RA6E2.
3. **Debug Log Tail (`--log-file` or UI)** — streams captured J-Link / e2 studio console logs live.

```powershell
python D:\SOS_box_dashboard\backend\server.py --http-host 0.0.0.0 --http-port 8080 --hw-port 5000
```
