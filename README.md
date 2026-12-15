# UAV Patient SOS & Rescue Communication Dashboard

Responsive web dashboard for dispatching patient SOS requests (**EMERGENCY**, **MEDICINE**, **BASIC NEEDS**) over Wi-Fi to a **DA16600MOD** module and **Renesas FPB-RA6E2 v2** flight controller, with strict end-to-end application-level acknowledgement verification.

---

## 1. Communication Architecture

```text
Mobile / Laptop Browser
  └──► GitHub Pages Static Frontend (HTML / CSS / JS)
         └──► HTTPS/HTTP Backend Bridge (POST /api/sos, GET /api/status)
                └──► DA16600MOD Wi-Fi Module
                       └──► UART SCI9 (TX=P109, RX=P110, RST=P005)
                              └──► Renesas FPB-RA6E2 v2 Application
                                     └──► Genuine RA6E2 JSON ACK
```

### Strict 5-Stage Status Tracking
The dashboard never treats an HTTP `200` or Wi-Fi connection as proof that the RA6E2 received the SOS. Each request tracks five separate stages:
1. **Button Clicked** — Operator pressed SOS (`0`, `1`, or `2`) and generated a unique `request_id`.
2. **HTTP Request Sent** — `POST /api/sos` transmitted to the configured backend endpoint.
3. **DA16600MOD Received** — Bridge confirmed delivery to the DA16600MOD hardware link.
4. **RA6E2 Received** — Payload delivered over `SCI9` UART to the Renesas RA6E2.
5. **RA6E2 App ACK** — Validated response matching `request_id`, `status: "received"`, and `device: "RA6E2"`.

---

## 2. Preserved Hardware Configuration

| Subsystem | Interface / Pins | Notes |
| :--- | :--- | :--- |
| **Main Controller** | Renesas `FPB-RA6E2 v2` (`R7FA6E2BB3CFM`) | Watchdog & safety locks active |
| **DA16600MOD (PMOD1)** | `SCI9` — `TX=P109`, `RX=P110`, `RST=P005` @ `115200 8N1` | Wi-Fi/UART bridge |
| **nRF24L01+ (SW-SPI)** | `CE=P403 (D9)`, `CSN=P006 (D8)`, `SCK=P008 (D7)`, `MOSI=P105 (D2)`, `MISO=P500 (D4)` | Preserved (`Ch 100`, `250 kbps`, `"NODE1"`) |
| **Arduino SOS Box** | 3 push buttons + nRF24L01+ | Existing RF link unchanged |
| **MPU6050 IMU** | `IICB0` — `SCL=P100`, `SDA=P101` (`0x68`) | Real telemetry only; no fake values |
| **Motors & ESCs** | 4× `A2212/8T 1800KV` + 4× `30A SimonK` (`P409`, `P408`, `P113`, `P301`) | **Disarmed by default** (`ENABLE_ESC_OUTPUTS = 0`) |

---

## 3. Configuration Instructions (No Secrets in Source)

The repository contains **zero Wi-Fi passwords, API keys, or private tokens**.

1. Open the dashboard in your browser.
2. Click **Endpoint Setup** in the top header (or **Configure** in the `NOT CONNECTED` banner).
3. Enter:
   - **Backend Base URL**: e.g. `https://uav-bridge.yourdomain.com` (or `http://127.0.0.1:8080` for local laptop testing).
   - **Optional API Bearer Token**: stored only in your browser's `localStorage` and sent via `Authorization: Bearer <token>`.
   - **SOS Timeout (ms)** and **Status Poll Interval (ms)**.
4. Click **Save & Connect**.
5. Leave the URL blank (or click **Disconnect / Clear**) to return cleanly to the `NOT CONNECTED` state.

---

## 4. GitHub Pages Deployment Instructions

1. Create a GitHub repository and push the contents of `D:\SOS_box_dashboard` (excluding `.env` / local secrets, already ignored by `.gitignore`):
   ```powershell
   cd D:\SOS_box_dashboard
   git init
   git add index.html css js backend README.md .gitignore .nojekyll
   git commit -m "Initial UAV Patient SOS dashboard"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
2. On GitHub, open **Settings → Pages**.
3. Under **Build and deployment**, select:
   - **Source**: `Deploy from a branch`
   - **Branch**: `main` / `/ (root)`
4. Click **Save**. GitHub Pages will publish at `https://<your-username>.github.io/<your-repo>/`.

---

## 5. Backend Integration Contract

Your backend must expose two JSON endpoints with CORS enabled for your GitHub Pages origin.

### `POST /api/sos`
Request sent by the dashboard:
```json
{
  "request_id": "SOS-7F9A2C1B4E08",
  "message_code": 0,
  "message_type": "EMERGENCY",
  "source": "MOBILE_DASHBOARD"
}
```
Allowed `message_code` values:
- `0` → `EMERGENCY`
- `1` → `MEDICINE`
- `2` → `BASIC NEEDS`

Expected response **only after the RA6E2 application processes the message**:
```json
{
  "request_id": "SOS-7F9A2C1B4E08",
  "status": "received",
  "device": "RA6E2",
  "message_type": "EMERGENCY",
  "da16600_received": true,
  "ra6e2_received": true
}
```
If the DA16600MOD or RA6E2 does not respond, return HTTP `503` or `504` with `"error"` so the dashboard displays the true failure/timeout.

### `GET /api/status`
Returns real hardware, MPU6050, and UAV state. Omit or set fields to `null` when unavailable—the dashboard displays `Unknown` or `Unavailable` rather than fabricating telemetry:
```json
{
  "hardware": {
    "da16600_wifi": true,
    "da16600_uart": true,
    "ra6e2_connected": true,
    "nrf24_initialized": true,
    "nrf24_packet_received": false
  },
  "mpu6050": {
    "connected": true,
    "ax_g": 0.012,
    "ay_g": -0.004,
    "az_g": 0.998,
    "gx_dps": 0.15,
    "gy_dps": -0.08,
    "gz_dps": 0.02,
    "roll_deg": null,
    "pitch_deg": null,
    "yaw_deg": null
  },
  "uav": {
    "motors": ["Disarmed", "Disarmed", "Disarmed", "Disarmed"],
    "esc_status": "Disabled (Safety Lock)",
    "armed": false,
    "battery_voltage": null,
    "wifi_status": "Associated"
  }
}
```

A ready-to-run Python companion bridge is included in [`backend/server.py`](backend/server.py).

---

## 6. Mobile Access Instructions (Important HTTPS Note)

- GitHub Pages always loads over **`https://`**.
- Mobile browsers block `https://` pages from making `fetch()` calls to insecure `http://192.168.x.x` LAN addresses (**Mixed Content** security policy).
- To access your local laptop bridge from a mobile phone on GitHub Pages:
  1. Start `backend/server.py` on your laptop with `UAV_API_TOKEN` set.
  2. Expose port `8080` over **HTTPS** using a secure tunnel (e.g., Cloudflare Tunnel `cloudflared tunnel --url http://127.0.0.1:8080`, Tailscale Funnel, or an HTTPS reverse proxy on your LAN).
  3. Open your GitHub Pages URL on your mobile phone, tap **Endpoint Setup**, paste the `https://...` tunnel URL and your Bearer token, and save.
  4. Alternatively, if testing offline on a local Wi-Fi network without internet, serve this folder locally over HTTP on your laptop (`python -m http.server 8000` inside `D:\SOS_box_dashboard`) and open `http://<laptop-lan-ip>:8000` on your phone with `http://<laptop-lan-ip>:8080` as the backend endpoint.

---

## 7. Connecting DA16600MOD & Renesas RA6E2

1. Verify physical wiring on **FPB-RA6E2 PMOD1**: `SCI9 TX=P109`, `RX=P110`, `RESET=P005`, `3.3V` (≥ 400 mA supply), and `GND`.
2. Ensure the RA6E2 firmware connects the DA16600MOD to the same Wi-Fi LAN as your backend host and opens a TCP client (or MQTT link) to `<laptop-ip>:5000`.
3. In the RA6E2 firmware, parse incoming SOS JSON lines (`request_id`, `message_code`, `message_type`), validate `message_code` ∈ `{0, 1, 2}`, keep motors disarmed, and write back the application ACK JSON line (`{"request_id":"...","status":"received","device":"RA6E2","message_type":"..."}`) over `SCI9` → DA16600MOD.


## 8. New Digital Twin Dashboard (added)

The interactive responsive UAV digital-twin view is available in `digital-twin/`:

- Open `digital-twin/index.html` from the repository, or deploy the repository root with GitHub Pages and visit `/digital-twin/`.
- Three.js F450-style 3D model with orbit/zoom interaction.
- Uses the existing `GET /api/status` and `POST /api/sos` backend routes.
- Does not replace the original root SOS dashboard.

### Important: Wi-Fi flight control is not enabled yet

The existing bridge currently implements SOS dispatch and status telemetry. It does not provide a flight-command API, exclusive control lease, command acknowledgement routing, or RA6E2 flight-command parser. Therefore the new Flight Control UI is intentionally locked and sends no motor or flight commands. Real UAV control requires those backend and firmware features plus tested MCU-side failsafes. Do not enable ESC outputs or attach propellers during development.

### Publish the Digital Twin page

In GitHub, open **Settings → Pages** and ensure the source is **Deploy from a branch**, branch **main**, folder **/(root)**. After GitHub Pages reports the site as published, the Digital Twin URL is:

`https://ravina-shan.github.io/SOS_box_dashboard/digital-twin/`

GitHub Pages hosts only the static frontend. The laptop/Python hardware bridge must still run separately and be reachable over an authenticated HTTPS endpoint when the page is loaded over HTTPS.
