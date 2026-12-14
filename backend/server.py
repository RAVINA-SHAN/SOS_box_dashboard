#!/usr/bin/env python3
"""
UAV Patient SOS & Rescue Communication Bridge Server

Bridges HTTP/HTTPS dashboard requests (POST /api/sos, GET /api/status)
to the DA16600MOD <-> SCI9 <-> Renesas RA6E2 TCP JSON link.

CRITICAL SAFETY & INTEGRITY RULES:
- Never fabricates RA6E2 acknowledgements or sensor/motor/battery telemetry.
- Returns HTTP 503 if DA16600MOD/RA6E2 is not connected.
- Returns HTTP 504 if RA6E2 does not send an application-level ACK in time.
- Validates SOS message codes strictly (0=EMERGENCY, 1=MEDICINE, 2=BASIC NEEDS).
"""

import argparse
import hmac
import json
import os
import socket
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Optional

VALID_SOS_CODES: Dict[int, str] = {
    0: "EMERGENCY",
    1: "MEDICINE",
    2: "BASIC NEEDS",
}


class HardwareBridgeState:
    """Thread-safe holder for the live DA16600MOD/RA6E2 socket and real telemetry."""

    def __init__(self, telemetry_stale_sec: float = 15.0) -> None:
        self._lock = threading.Lock()
        self._hw_conn: Optional[socket.socket] = None
        self._hw_peer: Optional[str] = None
        self._last_hw_rx_monotonic: float = 0.0
        self._telemetry_stale_sec = telemetry_stale_sec
        self._latest_telemetry: Dict[str, Any] = {}
        self._pending_acks: Dict[str, Dict[str, Any]] = {}

    def set_connection(self, conn: Optional[socket.socket], peer: Optional[str]) -> None:
        with self._lock:
            self._hw_conn = conn
            self._hw_peer = peer
            if conn is None:
                # Wake any waiters immediately on disconnect
                for entry in self._pending_acks.values():
                    entry["event"].set()

    def get_peer(self) -> Optional[str]:
        with self._lock:
            return self._hw_peer

    def handle_hardware_line(self, raw_line: str) -> None:
        line = raw_line.strip()
        if not line:
            return
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            print(f"[HW RX] Non-JSON line ignored: {line[:120]}")
            return

        if not isinstance(msg, dict):
            return

        now = time.monotonic()
        with self._lock:
            self._last_hw_rx_monotonic = now

            # Check if this message is an application-level SOS ACK from RA6E2
            req_id = msg.get("request_id")
            if (
                isinstance(req_id, str)
                and req_id in self._pending_acks
                and msg.get("device") == "RA6E2"
                and msg.get("status") == "received"
            ):
                entry = self._pending_acks[req_id]
                entry["ack"] = msg
                entry["event"].set()
                print(f"[RA6E2 ACK] Confirmed request_id={req_id} type={msg.get('message_type')}")
                return

            # Otherwise treat as hardware telemetry / status report
            self._latest_telemetry = msg

    def register_pending_ack(self, request_id: str) -> threading.Event:
        ev = threading.Event()
        with self._lock:
            self._pending_acks[request_id] = {"event": ev, "ack": None}
        return ev

    def pop_ack_result(self, request_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            entry = self._pending_acks.pop(request_id, None)
            return entry["ack"] if entry else None

    def send_sos_to_hardware(self, payload: Dict[str, Any]) -> bool:
        wire_line = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        with self._lock:
            conn = self._hw_conn
        if conn is None:
            return False
        try:
            conn.sendall(wire_line)
            return True
        except OSError as exc:
            print(f"[HW TX ERROR] Failed sending to DA16600MOD socket: {exc}")
            return False

    def build_status_snapshot(self) -> Dict[str, Any]:
        with self._lock:
            conn_active = self._hw_conn is not None
            age = (time.monotonic() - self._last_hw_rx_monotonic) if self._last_hw_rx_monotonic else None
            fresh = conn_active and age is not None and age <= self._telemetry_stale_sec
            tel = dict(self._latest_telemetry) if fresh else {}
            peer = self._hw_peer

        if not conn_active:
            return {
                "bridge_connected": True,
                "hardware_peer": None,
                "hardware": {
                    "da16600_wifi": None,
                    "da16600_uart": None,
                    "ra6e2_connected": False,
                    "nrf24_initialized": None,
                    "nrf24_packet_received": None,
                },
                "mpu6050": {},
                "uav": {},
            }

        sensors = tel.get("sensors") if isinstance(tel.get("sensors"), dict) else {}
        hw_block = tel.get("hardware") if isinstance(tel.get("hardware"), dict) else {}
        uav_block = tel.get("uav") if isinstance(tel.get("uav"), dict) else {}
        mpu_block = tel.get("mpu6050") if isinstance(tel.get("mpu6050"), dict) else {}

        # Map both extended status format and legacy dashboard_comm.c format honestly
        return {
            "bridge_connected": True,
            "hardware_peer": peer,
            "telemetry_age_sec": round(age, 2) if age is not None else None,
            "hardware": {
                "da16600_wifi": hw_block.get("da16600_wifi", True if conn_active else None),
                "da16600_uart": hw_block.get("da16600_uart", True if fresh else None),
                "ra6e2_connected": hw_block.get("ra6e2_connected", fresh),
                "nrf24_initialized": hw_block.get("nrf24_initialized", sensors.get("nrf24")),
                "nrf24_packet_received": hw_block.get("nrf24_packet_received"),
                "nrf24_last_msg": hw_block.get("nrf24_last_msg"),
            },
            "mpu6050": {
                "connected": mpu_block.get("connected", sensors.get("mpu6050")),
                "ax_g": mpu_block.get("ax_g"),
                "ay_g": mpu_block.get("ay_g"),
                "az_g": mpu_block.get("az_g"),
                "gx_dps": mpu_block.get("gx_dps"),
                "gy_dps": mpu_block.get("gy_dps"),
                "gz_dps": mpu_block.get("gz_dps"),
                "roll_deg": mpu_block.get("roll_deg", sensors.get("roll_deg")),
                "pitch_deg": mpu_block.get("pitch_deg", sensors.get("pitch_deg")),
                "yaw_deg": mpu_block.get("yaw_deg"),
            },
            "uav": {
                "motors": uav_block.get("motors"),
                "esc_status": uav_block.get("esc_status", sensors.get("motors")),
                "armed": uav_block.get("armed"),
                "battery_voltage": uav_block.get("battery_voltage"),
                "battery_status": uav_block.get("battery_status", tel.get("battery")),
                "wifi_status": uav_block.get("wifi_status", tel.get("uav_status")),
            },
        }


def run_hardware_tcp_server(host: str, port: int, state: HardwareBridgeState) -> None:
    """Accepts TCP connection from DA16600MOD (matching WIFI_CFG_DASH_TCP_PORT=5000)."""
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((host, port))
    srv.listen(2)
    print(f"[HW TCP] Listening for DA16600MOD/RA6E2 on {host}:{port}")

    while True:
        conn, addr = srv.accept()
        peer = f"{addr[0]}:{addr[1]}"
        print(f"[HW TCP] Hardware connected from {peer}")
        state.set_connection(conn, peer)
        buf = ""
        try:
            while True:
                chunk = conn.recv(2048)
                if not chunk:
                    break
                buf += chunk.decode("utf-8", errors="replace")
                while "\n" in buf:
                    line, buf = buf.split("\n", 1)
                    state.handle_hardware_line(line)
        except OSError as exc:
            print(f"[HW TCP] Connection error ({peer}): {exc}")
        finally:
            print(f"[HW TCP] Hardware disconnected ({peer})")
            state.set_connection(None, None)
            try:
                conn.close()
            except OSError:
                pass


def make_handler(
    state: HardwareBridgeState,
    cors_origin: str,
    api_token: str,
    ack_timeout_sec: float,
):
    class DashboardApiHandler(BaseHTTPRequestHandler):
        server_version = "UAV-SOS-Bridge/1.0"

        def log_message(self, fmt: str, *args: Any) -> None:
            print(f"[HTTP] {self.address_string()} - {fmt % args}")

        def _send_cors_headers(self) -> None:
            self.send_header("Access-Control-Allow-Origin", cors_origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.send_header("Cache-Control", "no-store")

        def _send_json(self, status: HTTPStatus, payload: Dict[str, Any]) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(int(status))
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _check_auth(self) -> bool:
            if not api_token:
                return True
            header = self.headers.get("Authorization", "")
            expected = f"Bearer {api_token}"
            return hmac.compare_digest(header, expected)

        def do_OPTIONS(self) -> None:
            self.send_response(int(HTTPStatus.NO_CONTENT))
            self._send_cors_headers()
            self.end_headers()

        def do_GET(self) -> None:
            if self.path.split("?", 1)[0] == "/api/status":
                if not self._check_auth():
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Unauthorized"})
                    return
                self._send_json(HTTPStatus.OK, state.build_status_snapshot())
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

        def do_POST(self) -> None:
            if self.path.split("?", 1)[0] != "/api/sos":
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return

            if not self._check_auth():
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Unauthorized"})
                return

            try:
                content_len = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Content-Length"})
                return

            if content_len <= 0 or content_len > 8192:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid payload size"})
                return

            raw_body = self.rfile.read(content_len)
            try:
                body = json.loads(raw_body.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Malformed JSON"})
                return

            if not isinstance(body, dict):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "JSON object required"})
                return

            request_id = body.get("request_id")
            message_code = body.get("message_code")
            if not isinstance(request_id, str) or not request_id.strip():
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Valid request_id is required"})
                return

            if not isinstance(message_code, int) or isinstance(message_code, bool) or message_code not in VALID_SOS_CODES:
                self._send_json(
                    HTTPStatus.BAD_REQUEST,
                    {"error": "Invalid message_code; allowed values are 0 (EMERGENCY), 1 (MEDICINE), 2 (BASIC NEEDS)"},
                )
                return

            canonical_type = VALID_SOS_CODES[message_code]
            forward_payload = {
                "request_id": request_id.strip(),
                "message_code": message_code,
                "message_type": canonical_type,
                "source": str(body.get("source") or "MOBILE_DASHBOARD"),
            }

            ack_event = state.register_pending_ack(forward_payload["request_id"])
            sent = state.send_sos_to_hardware(forward_payload)
            if not sent:
                state.pop_ack_result(forward_payload["request_id"])
                self._send_json(
                    HTTPStatus.SERVICE_UNAVAILABLE,
                    {
                        "request_id": forward_payload["request_id"],
                        "status": "not_connected",
                        "da16600_received": False,
                        "ra6e2_received": False,
                        "error": "DA16600MOD / RA6E2 hardware TCP link is not connected.",
                    },
                )
                return

            ack_arrived = ack_event.wait(timeout=ack_timeout_sec)
            ack_data = state.pop_ack_result(forward_payload["request_id"])

            if not ack_arrived or not ack_data:
                self._send_json(
                    HTTPStatus.GATEWAY_TIMEOUT,
                    {
                        "request_id": forward_payload["request_id"],
                        "status": "timeout",
                        "da16600_received": True,
                        "ra6e2_received": False,
                        "error": f"Timed out after {ack_timeout_sec:.1f}s waiting for genuine RA6E2 application ACK.",
                    },
                )
                return

            self._send_json(
                HTTPStatus.OK,
                {
                    "request_id": forward_payload["request_id"],
                    "status": "received",
                    "device": "RA6E2",
                    "message_type": ack_data.get("message_type", canonical_type),
                    "da16600_received": True,
                    "ra6e2_received": True,
                },
            )

    return DashboardApiHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="UAV SOS HTTP-to-DA16600MOD/RA6E2 Bridge")
    parser.add_argument("--http-host", default="127.0.0.1", help="HTTP bind address (default: 127.0.0.1)")
    parser.add_argument("--http-port", type=int, default=8080, help="HTTP port (default: 8080)")
    parser.add_argument("--hw-host", default="0.0.0.0", help="Hardware TCP bind address (default: 0.0.0.0)")
    parser.add_argument("--hw-port", type=int, default=5000, help="Hardware TCP port for DA16600MOD (default: 5000)")
    parser.add_argument("--ack-timeout", type=float, default=6.0, help="RA6E2 ACK timeout seconds (default: 6.0)")
    parser.add_argument(
        "--allow-unauthenticated",
        action="store_true",
        help="Allow non-loopback HTTP bind without UAV_API_TOKEN (use only on isolated private LAN)",
    )
    args = parser.parse_args()

    api_token = os.environ.get("UAV_API_TOKEN", "").strip()
    cors_origin = os.environ.get("UAV_CORS_ORIGIN", "*").strip() or "*"

    if args.http_host not in ("127.0.0.1", "localhost", "::1") and not api_token and not args.allow_unauthenticated:
        raise SystemExit(
            "[SECURITY BLOCK] Binding to a non-loopback address without UAV_API_TOKEN is disabled by default. "
            "Set UAV_API_TOKEN in environment or pass --allow-unauthenticated for isolated LAN bench testing."
        )

    state = HardwareBridgeState()
    hw_thread = threading.Thread(
        target=run_hardware_tcp_server,
        args=(args.hw_host, args.hw_port, state),
        daemon=True,
    )
    hw_thread.start()

    handler_cls = make_handler(state, cors_origin, api_token, args.ack_timeout)
    httpd = ThreadingHTTPServer((args.http_host, args.http_port), handler_cls)
    print(f"[HTTP API] Listening on http://{args.http_host}:{args.http_port} (CORS={cors_origin})")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[BRIDGE] Shutting down.")
        httpd.server_close()


if __name__ == "__main__":
    main()
