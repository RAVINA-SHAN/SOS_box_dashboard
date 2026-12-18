# RESQ-UAV COMMAND CENTER

**RENESAS RA6E2 · SOS COMMUNICATION & RESCUE MONITORING (VLSI Design Contest 2027)**

A clean, minimal, real-time monitoring dashboard for the RESQ-UAV wireless SOS system. All connection badges, RF wave animations, packet telemetry, motor statuses, and firmware console logs reflect **genuine hardware events only** — when hardware is unavailable, the UI clearly displays `DISCONNECTED` or `N/A`.

---

## Dashboard Structure (5 Sections)

1. **Header:** Displays `RESQ-UAV COMMAND CENTER`, `RENESAS RA6E2 · SOS COMMUNICATION & RESCUE MONITORING`, and the clickable `LIVE SYSTEM` status badge to configure serial COM / log / backend connections.
2. **Three Small Status Cards:** Horizontal link status for `TRANSMITTER (Arduino UNO)`, `WIRELESS LINK (NRF24L01)`, and `RECEIVER (Renesas RA6E2)`.
3. **Live SOS Communication:** `SOS BOX / Arduino UNO` ↔ event-driven wireless signal waves (animated only on real RX/TX events) ↔ `Renesas RA6E2`, plus `LAST MESSAGE` (`EMERGENCY SOS` / `MEDICINE` / `FOOD`), `Message code`, `Packet validity`, and `ACK status`.
4. **RA6E2 Debug & Motor Status:**
   - **RA6E2 DEBUG STATUS:** `RX FIFO`, `Packet processed`, `Validation status`.
   - **MOTOR CONTROLLER:** `4 ESC CHANNELS` (`M1`–`M4`), defaulting to `TEST DISABLED` (`DISARMED`).
5. **Renesas Debug Console:** Live color-coded firmware terminal (`SUCCESS` green, `INFO` cyan, `ERROR` red) streaming real logs such as `[BOOT] RA6E2 INITIALIZED`, `[NRF24] RECEIVER READY`, `[NRF24] PACKET RECEIVED`, `[RX] CODE: 0`, `[SOS] EMERGENCY`, and `[VALIDATION] PASS`.

---

## Quick Start (Local Serial / TCP Bridge)

```powershell
cd D:\SOS_box_dashboard
pip install flask pyserial simple-websocket
python backend/server.py --http-host 0.0.0.0 --http-port 8080 --hw-port 5000
```

- **Laptop:** http://127.0.0.1:8080
- **Mobile (same Wi-Fi):** http://\<LAPTOP_IP\>:8080
- Click the top-right **LIVE SYSTEM** badge to scan and connect USB serial ports (`--serial-port COMx`), attach an e² studio debug log (`--log-file`), or save a backend URL when viewing via GitHub Pages.

Existing Renesas RA6E2 firmware, Arduino UNO transmitter code, NRF24 configuration (`NODE1`, Channel `100`, `250 KBPS`, `1 byte`), and hardware pin assignments are preserved unchanged.
