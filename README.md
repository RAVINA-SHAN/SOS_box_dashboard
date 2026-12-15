# UAV SOS Rescue Digital Twin & Wi-Fi Ground Control Station (GCS)

Complete unified **UAV SOS Rescue Digital Twin and Wi-Fi Ground Control Station** for the **Renesas FPB-RA6E2 v2 + DA16600 + NRF24L01 + MPU6050 F450 Quadcopter** VLSI Design Contest project.

---

## 1. System Architecture

```text
LAPTOP / MOBILE BROWSER (http://127.0.0.1:8080 or http://<LAPTOP_IP>:8080)
        |  Wi-Fi: HTTP REST + WebSocket (/ws) + PWA
        v
PYTHON FLASK + WEBSOCKET BACKEND (backend/server.py on 0.0.0.0:8080)
        |  TCP Socket (Port 5000, newline-delimited JSON)
        v
DA16600 WI-FI MODULE (PMOD1 SCI9: TX=P109, RX=P110, RST=P005 @ 115200 8N1)
        |
        v
RENESAS FPB-RA6E2 (R7FA6E2BB3CFM)
        |
        +------------------------------+
        |                              |
        v                              v
   MPU6050 IMU (IICB0 P100/P101)  NRF24L01 (SW-SPI Ch100 250kbps "NODE1")
        |                              |
        v                              v
  Flight Control & Safety         Arduino UNO SOS Box (3 Buttons)
        |
        v
  4x 30A SimonK ESCs + A2212/8T 1800KV Motors (Disarmed by Default)
```

---

## 2. Dashboard Pages (4 Views)

1. **FLIGHT CONTROL** — Exclusive Laptop/Mobile control ownership (`Request`, `Handover`, `Release`), `ARM`/`DISARM`/`TAKEOFF`/`LAND`/`RETURN TO HOME`/`EMERGENCY STOP`, Directional Control Pad (`FORWARD`, `LEFT`, `HOVER`, `RIGHT`, `BACKWARD`, `ASCEND`, `DESCEND`), live parameters (`N/A` if unsupported), and command lifecycle/ACK viewer.
2. **DIGITAL TWIN** — Interactive Three.js F450 quadcopter with 10 selectable components (Frame, Motors, ESCs, Propellers, RA6E2, DA16600, NRF24L01, MPU6050, 3S LiPo Battery, Antennas), camera presets (`Front`, `Side`, `Top`, `Reset`), zoom/rotate, component connection inspector, and clear separation between simulated rotor preview and actual MPU6050 attitude.
3. **SOS RESCUE** — Dedicated SOS dispatch (`EMERGENCY`, `MEDICINE`, `BASIC AMENITIES`), 6-stage lifecycle (`Submitted`, `Sent to controller`, `Acknowledged`, `Rescue in progress`, `Completed`, `Failed`), NRF24L01 SOS Box reception status, and full SOS history table.
4. **SYSTEM STATUS** — RA6E2, DA16600, NRF24L01, MPU6050 raw + attitude telemetry, Wi-Fi/TCP port 5000 status, battery status, and live diagnostics log stream.

---

## 3. Bidirectional TCP Command & Telemetry Protocol (Port 5000)

All messages over TCP port `5000` (bridged by DA16600 `AT+TRTC` / `+TRDTC` / `\x1BS1` over `SCI9`) use **newline-delimited JSON** (`\n`).

### A. Flight Command (`Backend -> RA6E2`)
```json
{
  "message_type": "FLIGHT_COMMAND",
  "command_id": "CMD-0001",
  "command": "HOVER",
  "source": "LAPTOP",
  "sequence_number": 1
}
```
### B. Command Acknowledgement (`RA6E2 -> Backend`)
```json
{
  "message_type": "COMMAND_ACK",
  "command_id": "CMD-0001",
  "status": "REJECTED",
  "controller_status": "CONNECTED",
  "reason": "MOTORS_DISARMED"
}
```
Supported ACK `status` values: `ACCEPTED`, `EXECUTED`, `REJECTED`, `TIMED_OUT` (backend timeout if RA6E2 does not respond).

### C. SOS Request & Acknowledgement
- `Backend -> RA6E2`: `{"message_type":"SOS_REQUEST","request_id":"SOS-...","message_code":0,"sos_type":"EMERGENCY","source":"MOBILE_DASHBOARD"}`
- `RA6E2 -> Backend`: `{"request_id":"SOS-...","status":"received","device":"RA6E2","message_type":"EMERGENCY","message_code":0,"source":"PHONE"}`

### D. Live Telemetry (`RA6E2 -> Backend`, 1 Hz + on events)
```json
{
  "message_type": "TELEMETRY",
  "mission": "STANDBY_NO_ACTIVE_SOS",
  "hardware": {"da16600_wifi": true, "da16600_uart": true, "ra6e2_connected": true, "nrf24_initialized": true, "nrf24_packet_received": false, "nrf24_last_msg": "NONE", "wifi_ip": "192.168.1.45"},
  "mpu6050": {"connected": true, "ax_g": 0.01, "ay_g": -0.01, "az_g": 1.00, "gx_dps": 0.1, "gy_dps": -0.1, "gz_dps": 0.0, "roll_deg": 0.4, "pitch_deg": -0.2},
  "uav": {"esc_status": "DISABLED_SAFETY_LOCK", "armed": false, "flight_mode": "DISARMED", "battery_voltage": null}
}
```

---

## 4. Installation, Running & Laptop/Mobile Access

### Requirements
- Python 3.10+ with `flask` and `simple-websocket` installed.
- Renesas e2 studio / ARM GCC toolchain for `D:\Renesas\RA\e2studio_v2026-07_fsp_v6.6.0\eclipse\wifi`.

### Start Backend + Unified GCS Server
```powershell
# Optional operator token (recommended on shared Wi-Fi)
$env:UAV_API_TOKEN = "choose-a-strong-token"
python D:\SOS_box_dashboard\backend\server.py --http-host 0.0.0.0 --http-port 8080 --hw-port 5000
```

### Laptop & Mobile Access
1. Connect laptop, mobile phone, and DA16600MOD to the **same 2.4 GHz Wi-Fi network**.
2. On **Laptop**, open `http://127.0.0.1:8080`.
3. Find your laptop's LAN IP (`ipconfig`), then on **Mobile**, open `http://<LAPTOP_IP>:8080`. (Install as a PWA via **Add to Home Screen** if desired.)
4. If `UAV_API_TOKEN` is set, click **Auth & Device** in the top bar on each device and enter the token + device role (`LAPTOP` / `MOBILE`).
5. **Windows Firewall:** Allow inbound TCP ports `8080` (HTTP/WebSocket) and `5000` (DA16600MOD TCP client).
6. **Firmware Wi-Fi Config:** Set `WIFI_CFG_AP_SSID`, `WIFI_CFG_AP_PASSPHRASE`, and `WIFI_CFG_DASH_TCP_HOST` (your `<LAPTOP_IP>`) locally in `wifi_driver.h` before flashing RA6E2 — **never commit credentials to git**.

---

## 5. Safety Validation Checklist & Testing Procedure

- [x] `ENABLE_ESC_OUTPUTS = 0` in `board_init.h` (GPT ESC timers remain unopened by default).
- [x] `MOTOR_OUTPUT_TEST_MODE = 1` in `motor_control.h` (hardware PWM clamped to `1000 us`).
- [x] `ARM` rejected by RA6E2 while `ENABLE_ESC_OUTPUTS == 0` (`ESC_OUTPUTS_DISABLED_SAFETY_LOCK`).
- [x] `TAKEOFF`, `LAND`, `RETURN_TO_HOME` rejected by RA6E2 (`AUTONOMOUS_GPS_BARO_NOT_IMPLEMENTED`).
- [x] `ASCEND`, `DESCEND`, `FORWARD`, `BACKWARD`, `LEFT`, `RIGHT`, `HOVER` rejected while disarmed (`MOTORS_DISARMED`).
- [x] `EMERGENCY_STOP` bypasses ownership lock, disarms motors, latches `emergency_stop`, and sets `MISSION_FAILSAFE_LOCKED`.
- [x] MCU communication-loss failsafe (`WIFI_COMMS_FAILSAFE_MS = 3000 ms`) triggers `motor_control_emergency_stop()` if armed & link drops.
- [x] Watchdog (`r_wdt` ~2.68 s) active and fed safely around AT calls.
- [ ] **Bench Test (Propellers Removed):** Verify `DA16600` AP association, TCP port `5000` connection, 1 Hz telemetry on WebSocket, SOS codes `0/1/2` ACK, NRF24L01 Arduino UNO SOS Box RX, and `EMERGENCY_STOP` / `REJECTED` flight command ACKs.

---

## 6. Implementation Status Table

| Feature / Subsystem | Status | Notes |
| :--- | :--- | :--- |
| **5-Page White/Navy Responsive Dashboard & PWA** | **Newly Implemented** | [index.html](index.html), [css/styles.css](css/styles.css), [manifest.webmanifest](manifest.webmanifest), [sw.js](sw.js) |
| **Three.js 3D F450 Digital Twin (10 Selectable Parts)** | **Newly Implemented** | [js/digital-twin.js](js/digital-twin.js) with offline `three.min.js` |
| **Python Flask + WebSocket + TCP 5000 Backend** | **Modified / Extended** | [backend/server.py](backend/server.py) preserves `/api/status`, `/api/sos`, adds `/ws`, `/api/flight/command`, `/api/control/*` |
| **Laptop & Mobile Exclusive Control Ownership** | **Newly Implemented** | Request / Handover / Release + server-side `403`/`409` conflict enforcement |
| **DA16600 Baremetal TCP Client (Port 5000)** | **Already Implemented (Stage 3B)** | Verified FSP `AT+TRTC` / `\x1BS1` / `+TRDTC` / `+TRXTC` / `AT+TRTRM=1` |
| **SOS Wi-Fi & NRF24L01 Protocol (`0/1/2`)** | **Preserved & Extended** | `nrf24l01.c/.h` untouched; genuine RA6E2 ACK required |
| **RA6E2 `FLIGHT_COMMAND` Parser, Safety Lock & Failsafe** | **Modified / Extended** | [hardware_monitor.c](file:///D:/Renesas/RA/e2studio_v2026-07_fsp_v6.6.0/eclipse/wifi/src/hardware_monitor.c), [dashboard_comm.c](file:///D:/Renesas/RA/e2studio_v2026-07_fsp_v6.6.0/eclipse/wifi/src/dashboard_comm.c), [hal_entry.c](file:///D:/Renesas/RA/e2studio_v2026-07_fsp_v6.6.0/eclipse/wifi/src/hal_entry.c) |
| **MPU6050 50 Hz Sampling & Roll/Pitch Complementary Filter** | **Already Implemented** | Real readings streamed at 1 Hz; Yaw angle remains `N/A` (no magnetometer) |
| **3S LiPo Battery Voltage Sensor (`AN000 / P000`)** | **Not Yet Supported by Hardware/Firmware** | `BATTERY_MONITOR_ENABLED = 0`; reports `N/A` until resistor divider + ADC driver are wired |
| **Autonomous `TAKEOFF` / `LAND` / `RTH` / Altitude Hold** | **Not Yet Supported by Firmware** | No GPS or barometer installed; safely rejected by RA6E2 |
| **Hardware-in-the-Loop Bench Validation** | **Requires Hardware Testing** | Flash `ROVER_UAV.srec` with Wi-Fi SSID/host set and test with propellers removed |
