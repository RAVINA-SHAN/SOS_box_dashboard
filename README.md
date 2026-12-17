# RESQ-UAV | Intelligent SOS Rescue Command Center

**VLSI Design Contest 2027 — Renesas RA6E2 Embedded Control & Real-Time Communication Monitor**

An industrial rescue-monitoring and embedded-debugging command center for the **RESQ-UAV** wireless SOS system. All telemetry, debug logs, RF counters, GPS coordinates, and motor diagnostics strictly reflect **real hardware events** — if no serial, TCP, or log source is connected, the UI explicitly reports `DISCONNECTED`, `NO GPS FIX`, or `N/A` with zero simulated data.

---

## 1. Hardware Architecture

- **SOS Transmitter (Box Side):** Arduino UNO + 3 Push Buttons (`0 = EMERGENCY`, `1 = MEDICINE`, `2 = FOOD`) + NRF24L01
- **UAV Receiver (Drone Side):** Renesas `BGK-RA6E2` evaluation board + NRF24L01 + GPS NEO module + HW-290 IMU/Sensor module (`IICB0` P100/P101) + DC-DC Buck Converter + 4× A2212/8T 1800KV Brushless Motors + 4× 30A ESCs

### Preserved Firmware Pin Map & RF Config

| Subsystem | Configuration / Pins |
|---|---|
| **NRF24L01 RF** | Address `NODE1`, Channel `100`, `250 KBPS`, `16-bit CRC`, `1 byte` payload, Auto-ACK ON |
| **NRF24L01 Pins (RA6E2)** | `CE = P403/D9`, `CSN = P006/D8`, `SCK = P008/D7`, `MOSI = P105/D2`, `MISO = P500/D4` |
| **HW-290 I2C (RA6E2)** | `IICB0 (P100/P101)` — MPU6050 (`0x68`/`0x69`), HMC5883L/QMC5883L, BMP180/BMP280 |
| **Motor GPT PWM (50 Hz)** | `M1 (FL) = P301/D10 (GPT4B)`, `M2 (FR) = P409/D5 (GPT1A)`, `M3 (RR) = P408/D3 (GPT1B)`, `M4 (RL) = P113/D6 (GPT2A)` |

> Existing Renesas RA6E2 firmware, Arduino UNO transmitter code, NRF24 configuration, and hardware pin assignments are preserved unchanged.

---

## 2. Dashboard Sections

1. **Section A – Live SOS Communication:** `EMERGENCY (0)`, `MEDICINE (1)`, `FOOD (2)` buttons, Arduino UNO ↔ RA6E2 event-triggered RF bridge, 4-stage pipeline (`Transmission Attempted`, `Hardware ACK Received`, `Packet Received by RA6E2`, `Payload Successfully Decoded`).
2. **Section B – Renesas Debug Console:** Live color-coded firmware logs (`INFO` cyan, `SUCCESS` green, `WARNING` amber, `ERROR` red), filter pills (`All`, `NRF24`, `RX`, `SOS`, `GPS`, `MOTOR`, `ERROR`), Pause/Clear, and real serial command input (`STATUS`, `CHECK_RF`, `READ_IMU`, `MOTOR_STATUS`, etc.).
3. **Section C – RF Communication Analysis:** Displays locked `NODE1` RF configuration and live packet counters (`N/A` until reported by firmware).
4. **Section D – GPS Rescue Tracking:** Displays `NO GPS FIX` unless valid GPS fix coordinates arrive; renders an OpenStreetMap marker frame only on a real fix.
5. **Section E – Four-Motor ESC Monitoring:** Separate cards for `M1`–`M4` with 30-second bench timers, explicit `Propellers Removed` unlock requirement, and an always-active `EMERGENCY STOP` button. Never infers physical motor rotation from PWM output alone.
6. **Section F – System Health & Section G – Event History:** Live controller/radio/sensor health summary and timestamped event log table.
7. **Presentation Mode:** Full-screen judging showcase banner highlighting all 7 architecture pillars.

---

## 3. Running Locally (Python Backend + Dashboard)

```powershell
cd D:\SOS_box_dashboard
pip install flask pyserial simple-websocket
python backend/server.py --http-host 0.0.0.0 --http-port 8080 --hw-port 5000
```

- **Laptop UI:** `http://127.0.0.1:8080`
- **Mobile UI (same Wi-Fi):** `http://<YOUR_LAPTOP_IP>:8080`
- **Optional Startup Flags:**
  - `--serial-port COM5 --serial-baud 115200` (auto-connect USB-UART or J-Link VCOM)
  - `--log-file C:\path\to\renesas_rtt.log` (tail e² studio RTT/Semihosting log file)

Click **Hardware Link** in the top bar to scan/connect COM ports, attach a debug log file, or configure a remote backend URL when viewing via GitHub Pages.

---

## 4. Structured Firmware JSON Schema

Both serial/TCP streams and `POST /api/ingest` accept line-delimited JSON events matching the RA6E2 firmware schema:

```json
{
  "type": "RX",
  "source": "RENESAS_RA6E2",
  "message": "EMERGENCY",
  "code": 0,
  "status": "RECEIVED",
  "valid": true,
  "count": 1
}
```

Raw debug lines (`[BOOT]`, `[PASS]`, `[INFO]`, `[WARN]`, `[ERROR]`, `[FIX]`) are also parsed into the Debug Console automatically.

---

## 5. GitHub Pages & Safety Notes

- Static files (`index.html`, `css/styles.css`, `js/api-client.js`, `js/app.js`) deploy directly on GitHub Pages without exposing credentials or secrets.
- When opened on `github.io` without a local backend configured, the dashboard remains cleanly `DISCONNECTED` instead of attempting invalid WebSocket loops.
- **Safety:** `ENABLE_ESC_OUTPUTS = 0` remains intact in firmware. Never test motors with propellers attached.
