# UAV Rescue Digital Twin (prototype)

This folder adds a responsive F450-style 3D digital-twin view alongside the existing SOS dashboard. It is an additive frontend; it does not replace the existing root dashboard or backend.

## Open locally

Run the existing bridge from the repository root:

```powershell
$env:UAV_API_TOKEN = "choose-a-long-random-token"
python backend/server.py --http-host 0.0.0.0 --http-port 8080 --hw-host 0.0.0.0 --hw-port 5000
```

Serve the repository root (or use any static server) and open:

`http://127.0.0.1:8000/digital-twin/`

On a phone connected to the same Wi-Fi, open `http://<laptop-LAN-IP>:8000/digital-twin/`; configure the backend URL as `http://<laptop-LAN-IP>:8080`. Ensure appropriate Windows Firewall rules are in place. For the GitHub Pages HTTPS site, use an authenticated HTTPS tunnel/reverse proxy to the backend; a Pages site cannot call an insecure HTTP endpoint from an HTTPS page.

## Current capabilities

- Interactive Three.js conceptual F450 quadcopter model (rotate, zoom, select a component).
- Responsive overview and real status polling from the existing `GET /api/status`.
- Three SOS request buttons call the existing `POST /api/sos` contract.
- Displays acknowledged only when the API response includes the RA6E2 application acknowledgement.

## Wi-Fi flight control status

**Flight-control commands are intentionally disabled.** The current repository backend exposes `GET /api/status` and `POST /api/sos`; it does not implement a flight-command endpoint, device control lease, command ACK routing, or RA6E2 command parser. The firmware history available to this project confirms telemetry/SOS transport, not complete flight control.

To enable real control, separately implement and validate:
1. Authenticated `POST /api/flight/command` with command IDs, sequence numbers, bounds and allow-listed commands.
2. Single-device control lease/handover and audit log in the backend.
3. Bidirectional TCP command forwarding and matched RA6E2 command acknowledgements.
4. RA6E2-side command parser, armed-state interlocks, flight-controller integration, watchdog and communication-loss failsafe.
5. Bench tests with propellers removed and ESC outputs disabled before any motor tests.

The 3D object is a visualization, not a live aerodynamic or physics simulation. Component names are illustrative. Only values received from the backend are shown as hardware status. No flight commands are sent by this page.
