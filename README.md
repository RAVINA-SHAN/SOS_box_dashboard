# RESQ-UAV COMMAND CENTER

**RENESAS RA6E2 · SOS COMMUNICATION & RESCUE MONITORING (VLSI Design Contest 2027)**

A clean, dark-navy monitoring dashboard with left sidebar view navigation for the RESQ-UAV wireless SOS system. All connection badges, RF wave animations, packet telemetry, motor statuses, and firmware console logs reflect **genuine hardware events only** — when hardware is unavailable, the UI clearly displays `DISCONNECTED` or `N/A`.

---

## Sidebar Navigation & Sections

- **Overview:** Fits the Header (`RESQ-UAV COMMAND CENTER` + `LIVE SYSTEM` indicator), the 3 link status cards (`TRANSMITTER`, `WIRELESS LINK`, `RECEIVER`), **Live SOS Communication**, and **RA6E2 Debug & Motor Status** cleanly on a single non-scrolling desktop workspace (`100vh`).
- **Live SOS:** Focused view of `SOS BOX / Arduino UNO` ↔ event-driven wireless signal waves ↔ `Renesas RA6E2` with `LAST MESSAGE`, `Message code`, `Packet validity`, and `ACK status`.
- **Debug & Motors:** **RA6E2 DEBUG STATUS** (`RX FIFO`, `Packet processed`, `Validation status`) and **MOTOR CONTROLLER** (`4 ESC CHANNELS` `M1`–`M4`, `Default: TEST DISABLED`).
- **Console:** Dedicated dark **RENESAS DEBUG CONSOLE** displaying color-coded logs (`SUCCESS` green, `INFO` cyan, `ERROR` red) such as `[BOOT] RA6E2 INITIALIZED`, `[NRF24] RECEIVER READY`, `[NRF24] PACKET RECEIVED`, `[RX] CODE: 0`, `[SOS] EMERGENCY`, and `[VALIDATION] PASS`.

---

## Quick Start (Local Serial / TCP Bridge)

```powershell
cd D:\SOS_box_dashboard
pip install flask pyserial simple-websocket
python backend/server.py --http-host 0.0.0.0 --http-port 8080 --hw-port 5000
```

- **Laptop:** http://127.0.0.1:8080
- **Mobile (same Wi-Fi):** http://\<LAPTOP_IP\>:8080
- Click **Hardware Link** (sidebar bottom) or **LIVE SYSTEM** (top right) to scan and connect USB serial ports (`--serial-port COMx`), attach an e² studio debug log (`--log-file`), or save a backend URL when viewing via GitHub Pages.

Existing Renesas RA6E2 firmware, Arduino UNO transmitter code, NRF24 configuration (`NODE1`, Channel `100`, `250 KBPS`, `1 byte`), and hardware pin assignments are preserved unchanged.
