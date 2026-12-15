# Flask + WebSocket + TCP 5000 Backend (`server.py`)

Serves the unified **UAV SOS Rescue Digital Twin & Wi-Fi GCS** frontend, WebSocket `/ws`, REST APIs (`/api/status`, `/api/sos`, `/api/flight/command`, `/api/control/*`) on port `8080`, and the hardware TCP listener on port `5000`.

## Running for Laptop & Mobile Access

```powershell
# Optional authentication token (recommended on shared Wi-Fi)
$env:UAV_API_TOKEN = "your-operator-token"
python D:\SOS_box_dashboard\backend\server.py --http-host 0.0.0.0 --http-port 8080 --hw-port 5000
```

- **Laptop:** Open `http://127.0.0.1:8080`
- **Mobile (same Wi-Fi):** Open `http://<LAPTOP_LAN_IP>:8080`
- **Windows Firewall:** Allow inbound TCP `8080` (dashboard) and TCP `5000` (DA16600/RA6E2).
