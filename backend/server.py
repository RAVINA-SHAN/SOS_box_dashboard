#!/usr/bin/env python3
"""
UAV SOS Rescue Digital Twin & Wi-Fi GCS Backend (Python Flask + WebSocket + TCP 5000)

Bridges Laptop & Mobile browsers (HTTP/WebSocket on 0.0.0.0:8080) with
DA16600 <-> SCI9 <-> Renesas RA6E2 hardware over TCP port 5000.

CRITICAL SAFETY & INTEGRITY GUARANTEES:
- Never fabricates RA6E2 acknowledgements, flight command execution, or sensor telemetry.
- Returns 503 if RA6E2 TCP link is offline; returns 504 if RA6E2 ACK times out.
- Enforces exclusive flight-control ownership across Laptop & Mobile devices.
- Keeps Wi-Fi credentials & API secrets out of frontend source code.
"""

import argparse
import hmac
import json
import os
import socket
import threading
import time
from typing import Any, Dict, List, Optional, Set

import simple_websocket
from flask import Flask, Response, jsonify, request, send_from_directory
from werkzeug.serving import make_server

DASHBOARD_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

VALID_SOS_CODES: Dict[int, str] = {
    0: "EMERGENCY",
    1: "MEDICINE",
    2: "BASIC AMENITIES",
}

ALLOWED_FLIGHT_COMMANDS: Set[str] = {
    "ARM",
    "DISARM",
    "TAKEOFF",
    "LAND",
    "FORWARD",
    "BACKWARD",
    "LEFT",
    "RIGHT",
    "ASCEND",
    "DESCEND",
    "HOVER",
    "RETURN_TO_HOME",
    "EMERGENCY_STOP",
}


class GcsBridgeState:
    """Thread-safe shared state for RA6E2 TCP connection, ACKs, ownership, and WebSockets."""

    def __init__(self, telemetry_stale_sec: float = 15.0, ownership_ttl_sec: float = 180.0) -> None:
        self._lock = threading.Lock()
        self._hw_conn: Optional[socket.socket] = None
        self._hw_peer: Optional[str] = None
        self._last_hw_rx_monotonic: float = 0.0
        self._telemetry_stale_sec = telemetry_stale_sec
        self._ownership_ttl_sec = ownership_ttl_sec

        self._latest_telemetry: Dict[str, Any] = {}
        self._pending_sos_acks: Dict[str, Dict[str, Any]] = {}
        self._pending_cmd_acks: Dict[str, Dict[str, Any]] = {}
        self._ws_clients: Set[simple_websocket.Server] = set()

        self._owner: Dict[str, Any] = {
            "owner_device_id": None,
            "owner_device_type": None,
            "owner_device_name": None,
            "granted_at_iso": None,
            "last_activity_mono": 0.0,
        }

    # ---------------- WebSocket Broadcast ----------------

    def add_ws_client(self, ws: simple_websocket.Server) -> None:
        with self._lock:
            self._ws_clients.add(ws)

    def remove_ws_client(self, ws: simple_websocket.Server) -> None:
        with self._lock:
            self._ws_clients.discard(ws)

    def broadcast_ws(self, message: Dict[str, Any]) -> None:
        encoded = json.dumps(message)
        with self._lock:
            clients = list(self._ws_clients)
        dead: List[simple_websocket.Server] = []
        for ws in clients:
            try:
                ws.send(encoded)
            except Exception:
                dead.append(ws)
        if dead:
            with self._lock:
                for ws in dead:
                    self._ws_clients.discard(ws)

    def emit_log(self, text: str) -> None:
        self.broadcast_ws({"type": "log", "message": text})

    # ---------------- Ownership Management ----------------

    def _expire_owner_if_stale_locked(self) -> None:
        if self._owner["owner_device_id"] is None:
            return
        if (time.monotonic() - self._owner["last_activity_mono"]) > self._ownership_ttl_sec:
            self._owner.update({
                "owner_device_id": None,
                "owner_device_type": None,
                "owner_device_name": None,
                "granted_at_iso": None,
                "last_activity_mono": 0.0,
            })

    def get_ownership_snapshot(self) -> Dict[str, Any]:
        with self._lock:
            self._expire_owner_if_stale_locked()
            return {
                "owner_device_id": self._owner["owner_device_id"],
                "owner_device_type": self._owner["owner_device_type"],
                "owner_device_name": self._owner["owner_device_name"],
                "granted_at_iso": self._owner["granted_at_iso"],
            }

    def request_ownership(self, dev_id: str, dev_type: str, dev_name: str, force_handover: bool = False) -> tuple:
        with self._lock:
            self._expire_owner_if_stale_locked()
            cur = self._owner["owner_device_id"]
            if cur is None or cur == dev_id or force_handover:
                self._owner.update({
                    "owner_device_id": dev_id,
                    "owner_device_type": dev_type,
                    "owner_device_name": dev_name,
                    "granted_at_iso": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "last_activity_mono": time.monotonic(),
                })
                snap = dict(self._owner)
                snap.pop("last_activity_mono", None)
                ok = True
            else:
                snap = dict(self._owner)
                snap.pop("last_activity_mono", None)
                ok = False
        if ok:
            self.broadcast_ws({"type": "status_snapshot", "payload": self.build_status_snapshot()})
            self.emit_log(f"Control ownership granted to {dev_type} ({dev_name} / {dev_id})")
        return ok, snap

    def release_ownership(self, dev_id: str) -> tuple:
        with self._lock:
            self._expire_owner_if_stale_locked()
            cur = self._owner["owner_device_id"]
            if cur is None or cur == dev_id:
                self._owner.update({
                    "owner_device_id": None,
                    "owner_device_type": None,
                    "owner_device_name": None,
                    "granted_at_iso": None,
                    "last_activity_mono": 0.0,
                })
                ok = True
            else:
                ok = False
            snap = dict(self._owner)
            snap.pop("last_activity_mono", None)
        if ok:
            self.broadcast_ws({"type": "status_snapshot", "payload": self.build_status_snapshot()})
            self.emit_log(f"Control ownership released by {dev_id}")
        return ok, snap

    def touch_ownership_if_owner(self, dev_id: str) -> bool:
        with self._lock:
            self._expire_owner_if_stale_locked()
            if self._owner["owner_device_id"] == dev_id:
                self._owner["last_activity_mono"] = time.monotonic()
                return True
            return False

    # ---------------- Hardware TCP Link ----------------

    def set_connection(self, conn: Optional[socket.socket], peer: Optional[str]) -> None:
        with self._lock:
            self._hw_conn = conn
            self._hw_peer = peer
            if conn is None:
                for entry in self._pending_sos_acks.values():
                    entry["event"].set()
                for entry in self._pending_cmd_acks.values():
                    entry["event"].set()
        self.broadcast_ws({"type": "status_snapshot", "payload": self.build_status_snapshot()})
        self.emit_log(f"Hardware TCP {'connected: ' + peer if peer else 'disconnected'}")

    def handle_hardware_line(self, raw_line: str) -> None:
        line = raw_line.strip()
        if not line:
            return
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            print(f"[HW RX] Non-JSON ignored: {line[:120]}")
            return
        if not isinstance(msg, dict):
            return

        now = time.monotonic()
        msg_type = msg.get("message_type")

        with self._lock:
            self._last_hw_rx_monotonic = now

            # 1. Flight command ACK from RA6E2
            cmd_id = msg.get("command_id")
            if msg_type == "COMMAND_ACK" and isinstance(cmd_id, str) and cmd_id in self._pending_cmd_acks:
                self._pending_cmd_acks[cmd_id]["ack"] = msg
                self._pending_cmd_acks[cmd_id]["event"].set()
                return

            # 2. SOS ACK from RA6E2 (both new SOS_ACK and legacy status=="received")
            req_id = msg.get("request_id")
            if (
                isinstance(req_id, str)
                and req_id in self._pending_sos_acks
                and msg.get("device") == "RA6E2"
                and msg.get("status") == "received"
            ):
                self._pending_sos_acks[req_id]["ack"] = msg
                self._pending_sos_acks[req_id]["event"].set()
                return

            # 3. Telemetry update
            self._latest_telemetry = msg

        self.broadcast_ws({"type": "status_snapshot", "payload": self.build_status_snapshot()})

    def register_sos_waiter(self, request_id: str) -> threading.Event:
        ev = threading.Event()
        with self._lock:
            self._pending_sos_acks[request_id] = {"event": ev, "ack": None}
        return ev

    def pop_sos_ack(self, request_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            entry = self._pending_sos_acks.pop(request_id, None)
            return entry["ack"] if entry else None

    def register_cmd_waiter(self, command_id: str) -> threading.Event:
        ev = threading.Event()
        with self._lock:
            self._pending_cmd_acks[command_id] = {"event": ev, "ack": None}
        return ev

    def pop_cmd_ack(self, command_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            entry = self._pending_cmd_acks.pop(command_id, None)
            return entry["ack"] if entry else None

    def send_json_line_to_ra6e2(self, payload: Dict[str, Any]) -> bool:
        wire_line = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        with self._lock:
            conn = self._hw_conn
        if conn is None:
            return False
        try:
            conn.sendall(wire_line)
            return True
        except OSError as exc:
            print(f"[HW TX ERROR] {exc}")
            return False

    def build_status_snapshot(self) -> Dict[str, Any]:
        with self._lock:
            conn_active = self._hw_conn is not None
            age = (time.monotonic() - self._last_hw_rx_monotonic) if self._last_hw_rx_monotonic else None
            fresh = conn_active and age is not None and age <= self._telemetry_stale_sec
            tel = dict(self._latest_telemetry) if fresh else {}
            peer = self._hw_peer
            self._expire_owner_if_stale_locked()
            owner_snap = {
                "owner_device_id": self._owner["owner_device_id"],
                "owner_device_type": self._owner["owner_device_type"],
                "owner_device_name": self._owner["owner_device_name"],
                "granted_at_iso": self._owner["granted_at_iso"],
            }

        if not conn_active:
            return {
                "bridge_connected": True,
                "hardware_peer": None,
                "control_ownership": owner_snap,
                "mission": None,
                "hardware": {
                    "da16600_wifi": None,
                    "da16600_uart": None,
                    "ra6e2_connected": False,
                    "nrf24_initialized": None,
                    "nrf24_packet_received": None,
                    "wifi_ip": None,
                },
                "mpu6050": {},
                "uav": {},
            }

        sensors = tel.get("sensors") if isinstance(tel.get("sensors"), dict) else {}
        hw_block = tel.get("hardware") if isinstance(tel.get("hardware"), dict) else {}
        uav_block = tel.get("uav") if isinstance(tel.get("uav"), dict) else {}
        mpu_block = tel.get("mpu6050") if isinstance(tel.get("mpu6050"), dict) else {}

        return {
            "bridge_connected": True,
            "hardware_peer": peer,
            "telemetry_age_sec": round(age, 2) if age is not None else None,
            "control_ownership": owner_snap,
            "mission": tel.get("mission"),
            "hardware": {
                "da16600_wifi": hw_block.get("da16600_wifi", True if conn_active else None),
                "da16600_uart": hw_block.get("da16600_uart", True if fresh else None),
                "ra6e2_connected": hw_block.get("ra6e2_connected", fresh),
                "nrf24_initialized": hw_block.get("nrf24_initialized", sensors.get("nrf24")),
                "nrf24_packet_received": hw_block.get("nrf24_packet_received"),
                "nrf24_last_msg": hw_block.get("nrf24_last_msg"),
                "wifi_ip": hw_block.get("wifi_ip"),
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
                "flight_mode": uav_block.get("flight_mode"),
                "target_altitude_m": uav_block.get("target_altitude_m"),
                "actual_altitude_m": uav_block.get("actual_altitude_m"),
                "battery_voltage": uav_block.get("battery_voltage"),
                "battery_status": uav_block.get("battery_status", tel.get("battery")),
                "wifi_status": uav_block.get("wifi_status", tel.get("uav_status")),
            },
        }


def run_hardware_tcp_server(host: str, port: int, state: GcsBridgeState) -> None:
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((host, port))
    srv.listen(2)
    print(f"[HW TCP] Listening for DA16600/RA6E2 on {host}:{port}")

    while True:
        conn, addr = srv.accept()
        peer = f"{addr[0]}:{addr[1]}"
        print(f"[HW TCP] Connected: {peer}")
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
            print(f"[HW TCP] Error ({peer}): {exc}")
        finally:
            print(f"[HW TCP] Disconnected: {peer}")
            state.set_connection(None, None)
            try:
                conn.close()
            except OSError:
                pass


def create_app(
    state: GcsBridgeState,
    cors_origin: str,
    api_token: str,
    ack_timeout_sec: float,
) -> Flask:
    app = Flask(__name__, static_folder=None)

    def check_token(allow_query: bool = False) -> bool:
        if not api_token:
            return True
        auth_hdr = request.headers.get("Authorization", "")
        if hmac.compare_digest(auth_hdr, f"Bearer {api_token}"):
            return True
        if allow_query:
            q_tok = request.args.get("token", "")
            if hmac.compare_digest(q_tok, api_token):
                return True
        return False

    @app.after_request
    def add_cors_headers(resp: Response) -> Response:
        resp.headers["Access-Control-Allow-Origin"] = cors_origin
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization, X-Device-Id, X-Device-Type, X-Device-Name"
        resp.headers["Cache-Control"] = "no-store"
        return resp

    # ---------------- Static Frontend & PWA ----------------

    @app.route("/")
    def index():
        return send_from_directory(DASHBOARD_ROOT, "index.html")

    @app.route("/<path:rel_path>")
    def static_assets(rel_path: str):
        if rel_path.startswith("api/") or rel_path.startswith("backend/") or rel_path.startswith(".git"):
            return jsonify({"error": "Not found"}), 404
        full_path = os.path.abspath(os.path.join(DASHBOARD_ROOT, rel_path))
        if not full_path.startswith(DASHBOARD_ROOT) or not os.path.isfile(full_path):
            return jsonify({"error": "Not found"}), 404
        return send_from_directory(DASHBOARD_ROOT, rel_path)

    # ---------------- WebSocket Live Stream ----------------

    @app.route("/ws", websocket=True)
    def ws_endpoint():
        if not check_token(allow_query=True):
            return jsonify({"error": "Unauthorized"}), 401
        ws = simple_websocket.Server.accept(request.environ)
        state.add_ws_client(ws)
        try:
            ws.send(json.dumps({"type": "status_snapshot", "payload": state.build_status_snapshot()}))
            while True:
                data = ws.receive(timeout=30)
                if data is None:
                    break
        except simple_websocket.ConnectionClosed:
            pass
        finally:
            state.remove_ws_client(ws)
        return ""

    # ---------------- REST APIs ----------------

    @app.route("/api/status", methods=["GET", "OPTIONS"])
    def api_status():
        if request.method == "OPTIONS":
            return ("", 204)
        if not check_token():
            return jsonify({"error": "Unauthorized"}), 401
        return jsonify(state.build_status_snapshot())

    @app.route("/api/control/status", methods=["GET", "OPTIONS"])
    def api_control_status():
        if request.method == "OPTIONS":
            return ("", 204)
        if not check_token():
            return jsonify({"error": "Unauthorized"}), 401
        return jsonify({"control_ownership": state.get_ownership_snapshot()})

    @app.route("/api/control/request", methods=["POST", "OPTIONS"])
    def api_control_request():
        if request.method == "OPTIONS":
            return ("", 204)
        if not check_token():
            return jsonify({"error": "Unauthorized"}), 401
        body = request.get_json(silent=True) or {}
        dev_id = str(body.get("device_id") or "").strip()
        dev_type = str(body.get("device_type") or "LAPTOP").strip().upper()
        dev_name = str(body.get("device_name") or dev_type).strip()[:32]
        if not dev_id:
            return jsonify({"error": "device_id is required"}), 400
        ok, snap = state.request_ownership(dev_id, dev_type, dev_name, force_handover=False)
        if not ok:
            return jsonify({"error": "Control currently held by another device", "control_ownership": snap}), 409
        return jsonify({"status": "GRANTED", "control_ownership": snap})

    @app.route("/api/control/handover", methods=["POST", "OPTIONS"])
    def api_control_handover():
        if request.method == "OPTIONS":
            return ("", 204)
        if not check_token():
            return jsonify({"error": "Unauthorized"}), 401
        body = request.get_json(silent=True) or {}
        dev_id = str(body.get("device_id") or "").strip()
        dev_type = str(body.get("device_type") or "LAPTOP").strip().upper()
        dev_name = str(body.get("device_name") or dev_type).strip()[:32]
        if not dev_id:
            return jsonify({"error": "device_id is required"}), 400
        _, snap = state.request_ownership(dev_id, dev_type, dev_name, force_handover=True)
        return jsonify({"status": "HANDED_OVER", "control_ownership": snap})

    @app.route("/api/control/release", methods=["POST", "OPTIONS"])
    def api_control_release():
        if request.method == "OPTIONS":
            return ("", 204)
        if not check_token():
            return jsonify({"error": "Unauthorized"}), 401
        body = request.get_json(silent=True) or {}
        dev_id = str(body.get("device_id") or "").strip()
        if not dev_id:
            return jsonify({"error": "device_id is required"}), 400
        ok, snap = state.release_ownership(dev_id)
        if not ok:
            return jsonify({"error": "Only current owner can release control", "control_ownership": snap}), 403
        return jsonify({"status": "RELEASED", "control_ownership": snap})

    @app.route("/api/sos", methods=["POST", "OPTIONS"])
    def api_sos():
        if request.method == "OPTIONS":
            return ("", 204)
        if not check_token():
            return jsonify({"error": "Unauthorized"}), 401

        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"error": "JSON object required"}), 400

        req_id = body.get("request_id")
        code = body.get("message_code")
        if not isinstance(req_id, str) or not req_id.strip():
            return jsonify({"error": "Valid request_id is required"}), 400
        if not isinstance(code, int) or isinstance(code, bool) or code not in VALID_SOS_CODES:
            return jsonify({"error": "Invalid message_code; allowed: 0 (EMERGENCY), 1 (MEDICINE), 2 (BASIC AMENITIES)"}), 400

        req_id = req_id.strip()
        canonical_type = VALID_SOS_CODES[code]
        wire_payload = {
            "message_type": "SOS_REQUEST",
            "request_id": req_id,
            "message_code": code,
            "sos_type": canonical_type,
            "source": str(body.get("source") or "MOBILE_DASHBOARD"),
        }

        state.broadcast_ws({"type": "sos_update", "payload": {"request_id": req_id, "sos_status": "Sent to controller"}})
        wait_ev = state.register_sos_waiter(req_id)
        if not state.send_json_line_to_ra6e2(wire_payload):
            state.pop_sos_ack(req_id)
            state.broadcast_ws({"type": "sos_update", "payload": {"request_id": req_id, "sos_status": "Failed"}})
            return jsonify({
                "request_id": req_id,
                "status": "not_connected",
                "sos_status": "Failed",
                "da16600_received": False,
                "ra6e2_received": False,
                "error": "DA16600 / RA6E2 TCP link (port 5000) is not connected.",
            }), 503

        arrived = wait_ev.wait(timeout=ack_timeout_sec)
        ack_data = state.pop_sos_ack(req_id)
        if not arrived or not ack_data:
            state.broadcast_ws({"type": "sos_update", "payload": {"request_id": req_id, "sos_status": "Failed"}})
            return jsonify({
                "request_id": req_id,
                "status": "timeout",
                "sos_status": "Failed",
                "da16600_received": True,
                "ra6e2_received": False,
                "error": f"Timed out after {ack_timeout_sec:.1f}s waiting for RA6E2 SOS acknowledgement.",
            }), 504

        state.broadcast_ws({"type": "sos_update", "payload": {"request_id": req_id, "sos_status": "Acknowledged"}})
        state.emit_log(f"SOS ACK received from RA6E2: {req_id} ({canonical_type})")
        return jsonify({
            "request_id": req_id,
            "status": "received",
            "sos_status": "Acknowledged",
            "device": "RA6E2",
            "message_type": ack_data.get("message_type_label", canonical_type),
            "da16600_received": True,
            "ra6e2_received": True,
        })

    @app.route("/api/flight/command", methods=["POST", "OPTIONS"])
    def api_flight_command():
        if request.method == "OPTIONS":
            return ("", 204)
        if not check_token():
            return jsonify({"error": "Unauthorized"}), 401

        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            return jsonify({"error": "JSON object required"}), 400

        cmd_id = str(body.get("command_id") or "").strip()
        cmd = str(body.get("command") or "").strip().upper()
        dev_id = str(body.get("device_id") or request.headers.get("X-Device-Id") or "").strip()
        seq = body.get("sequence_number", 0)

        if not cmd_id or cmd not in ALLOWED_FLIGHT_COMMANDS:
            return jsonify({"status": "REJECTED", "reason": "INVALID_COMMAND"}), 400

        if cmd != "EMERGENCY_STOP":
            if not dev_id or not state.touch_ownership_if_owner(dev_id):
                return jsonify({
                    "message_type": "COMMAND_ACK",
                    "command_id": cmd_id,
                    "status": "REJECTED",
                    "reason": "NO_CONTROL_OWNERSHIP",
                    "control_ownership": state.get_ownership_snapshot(),
                }), 403

        wire_cmd = {
            "message_type": "FLIGHT_COMMAND",
            "command_id": cmd_id,
            "command": cmd,
            "source": str(body.get("source") or "LAPTOP"),
            "sequence_number": int(seq) if isinstance(seq, int) else 0,
        }

        wait_ev = state.register_cmd_waiter(cmd_id)
        if not state.send_json_line_to_ra6e2(wire_cmd):
            state.pop_cmd_ack(cmd_id)
            return jsonify({
                "message_type": "COMMAND_ACK",
                "command_id": cmd_id,
                "status": "REJECTED",
                "controller_status": "OFFLINE",
                "reason": "RA6E2_TCP_DISCONNECTED",
            }), 503

        arrived = wait_ev.wait(timeout=ack_timeout_sec)
        ack_data = state.pop_cmd_ack(cmd_id)
        if not arrived or not ack_data:
            return jsonify({
                "message_type": "COMMAND_ACK",
                "command_id": cmd_id,
                "status": "TIMED_OUT",
                "controller_status": "UNKNOWN",
                "reason": "RA6E2_ACK_TIMEOUT",
            }), 504

        state.emit_log(f"FLIGHT ACK [{cmd_id} {cmd}] -> {ack_data.get('status')} ({ack_data.get('reason', 'OK')})")
        return jsonify(ack_data), (200 if ack_data.get("status") in ("ACCEPTED", "EXECUTED") else 422)

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="UAV SOS Digital Twin Flask + WebSocket + TCP Server")
    parser.add_argument("--http-host", default="0.0.0.0", help="HTTP/WS bind host (default: 0.0.0.0)")
    parser.add_argument("--http-port", type=int, default=8080, help="HTTP/WS port (default: 8080)")
    parser.add_argument("--hw-host", default="0.0.0.0", help="Hardware TCP bind host (default: 0.0.0.0)")
    parser.add_argument("--hw-port", type=int, default=5000, help="Hardware TCP port (default: 5000)")
    parser.add_argument("--ack-timeout", type=float, default=5.0, help="RA6E2 ACK timeout seconds (default: 5.0)")
    args = parser.parse_args()

    api_token = os.environ.get("UAV_API_TOKEN", "").strip()
    cors_origin = os.environ.get("UAV_CORS_ORIGIN", "*").strip() or "*"

    state = GcsBridgeState()
    hw_thread = threading.Thread(
        target=run_hardware_tcp_server,
        args=(args.hw_host, args.hw_port, state),
        daemon=True,
    )
    hw_thread.start()

    app = create_app(state, cors_origin, api_token, args.ack_timeout)
    print(f"[FLASK + WS] Serving GCS on http://{args.http_host}:{args.http_port} (Auth={'ENABLED' if api_token else 'OPEN LAN'})")
    httpd = make_server(args.http_host, args.http_port, app, threaded=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[GCS SERVER] Stopped.")
        httpd.shutdown()


if __name__ == "__main__":
    main()
