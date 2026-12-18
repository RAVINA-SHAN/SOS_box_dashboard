#!/usr/bin/env python3
"""
RESQ-UAV | Intelligent SOS Rescue Command Center Backend
VLSI Design Contest 2027

Real hardware integration bridge:
- Serves Command Center frontend & REST/WebSocket APIs on 0.0.0.0:8080
- Hardware TCP Socket listener on 0.0.0.0:5000 (DA16600 <-> RA6E2)
- USB Serial COM reader/writer via PySerial (RA6E2 UART or Arduino UNO TX)
- Live Log File tailer (for J-Link RTT / e2 studio console captures)
- HTTP JSON ingest endpoint (POST /api/ingest)

Strict integrity:
- Never fabricates hardware logs, RF counts, GPS fixes, voltages, or motor rotations.
- Displays DISCONNECTED when no live serial/TCP/log source is active.
"""

import argparse
import json
import os
import re
import socket
import threading
import time
from typing import Any, Dict, List, Optional, Set

import serial
import serial.tools.list_ports
import simple_websocket
from flask import Flask, Response, jsonify, request, send_from_directory
from werkzeug.serving import make_server

DASHBOARD_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

VALID_SOS_CODES: Dict[int, str] = {
    0: "EMERGENCY",
    1: "MEDICINE",
    2: "FOOD",
}

MOTOR_CMD_MAP: Dict[str, str] = {
    "NEXT": "TEST_NEXT_MOTOR",
    "SEQ": "TEST_SEQ_30S",
    "M1": "MOTOR_TEST_M1",
    "M2": "MOTOR_TEST_M2",
    "M3": "MOTOR_TEST_M3",
    "M4": "MOTOR_TEST_M4",
    "STOP": "MOTOR_STOP",
}


def utc_hms() -> str:
    return time.strftime("%H:%M:%S", time.localtime())


def classify_log(line: str) -> Dict[str, Any]:
    upper = line.upper()
    level = "INFO"
    if (
        "[ERROR]" in upper
        or "FAIL" in upper
        or "INVALID" in upper
        or "EMERGENCY MOTOR SHUTDOWN" in upper
        or "[SOS] EMERGENCY" in upper
        or "FAULT" in upper
    ):
        level = "ERROR"
    elif "[WARN]" in upper or "WARNING" in upper or "TIMEOUT" in upper or "STALE" in upper:
        level = "WARNING"
    elif (
        "[PASS]" in upper
        or " PASS" in upper
        or "SUCCESS" in upper
        or "RECEIVED" in upper
        or "VALID ACK" in upper
        or "READY" in upper
    ):
        level = "SUCCESS"

    tags: List[str] = []
    if "NRF24" in upper or "CHECK_RF" in upper or "RPD" in upper or "FIFO" in upper or "NODE1" in upper:
        tags.append("NRF24")
    if '"TYPE":"RX"' in upper or "PACKET RECEIVED" in upper or "RX STATUS" in upper or "RX_DR" in upper:
        tags.append("RX")
    if "SOS" in upper or "EMERGENCY" in upper or "MEDICINE" in upper or "FOOD" in upper:
        tags.append("SOS")
    if "GPS" in upper or "NMEA" in upper or "LAT" in upper:
        tags.append("GPS")
    if "MOTOR" in upper or "ESC" in upper or "GPT" in upper or "PWM" in upper:
        tags.append("MOTOR")
    if level == "ERROR":
        tags.append("ERROR")

    return {"level": level, "tags": tags}


class CommandCenterState:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._ws_clients: Set[simple_websocket.Server] = set()

        # Live hardware transport handles
        self._tcp_conn: Optional[socket.socket] = None
        self._tcp_peer: Optional[str] = None
        self._serial_links: Dict[str, Dict[str, Any]] = {}
        self._log_file_path: Optional[str] = None
        self._log_file_stop = threading.Event()

        self._logs: List[Dict[str, Any]] = []
        self._events: List[Dict[str, Any]] = []
        self._pending_sos_acks: Dict[str, Dict[str, Any]] = {}

        # Real telemetry state (None / N/A until actually reported)
        self._state: Dict[str, Any] = {
            "connection_mode": "DISCONNECTED",
            "sources": {
                "tcp_5000": False,
                "tcp_peer": None,
                "serial_ports": [],
                "log_file": None,
            },
            "console_meta": {
                "mcu": "BGK-RA6E2 (N/A)",
                "clocks": "N/A",
                "rx_fifo": "N/A",
                "last_payload": "N/A",
                "decoded": "N/A",
                "validation": "N/A",
            },
            "sos": {
                "tx_attempted": False,
                "hw_ack": None,
                "ra6e2_received": False,
                "payload_decoded": False,
                "transmitter": "N/A",
                "code": None,
                "message": "N/A",
                "timestamp": "N/A",
                "tx_result": "N/A",
                "hw_ack_result": "N/A",
                "rx_result": "N/A",
                "validation_result": "N/A",
            },
            "rf": {
                "tx_count": None,
                "hw_ack_count": None,
                "rx_total": None,
                "valid_count": None,
                "invalid_count": None,
                "failed_tx": None,
                "last_rx_time": "N/A",
            },
            "gps": {
                "present": False,
                "fix": False,
                "lat": None,
                "lon": None,
                "sats": None,
                "last_update": "N/A",
                "validity": "NO GPS FIX",
            },
            "motors": {
                "outputs_enabled": False,
                "armed": False,
                "estop": False,
                "freq_hz": 50,
                "diag_state": "READY",
                "active_motor": 0,
                "next_motor": 1,
                "remaining_s": 0,
                "M1": {"name": "M1 FRONT LEFT",  "gpt": "GPT4 P301/D10", "pulse_us": None, "init": "N/A", "gpt_status": "N/A", "state": "DISARMED", "test_status": "READY", "remaining_s": None, "fault": "NONE"},
                "M2": {"name": "M2 FRONT RIGHT", "gpt": "GPT1A P409/D5", "pulse_us": None, "init": "N/A", "gpt_status": "N/A", "state": "DISARMED", "test_status": "READY", "remaining_s": None, "fault": "NONE"},
                "M3": {"name": "M3 REAR RIGHT",  "gpt": "GPT1B P408/D3", "pulse_us": None, "init": "N/A", "gpt_status": "N/A", "state": "DISARMED", "test_status": "READY", "remaining_s": None, "fault": "NONE"},
                "M4": {"name": "M4 REAR LEFT",   "gpt": "GPT2A P113/D6", "pulse_us": None, "init": "N/A", "gpt_status": "N/A", "state": "DISARMED", "test_status": "READY", "remaining_s": None, "fault": "NONE"},
            },
            "flight_demo": {
                "state": "READY",
                "dir": "NONE",
                "remaining_s": 0,
            },
            "health": {
                "ra6e2": "DISCONNECTED",
                "nrf24": "N/A",
                "gps": "N/A",
                "sensor": "N/A",
                "power_rail": "N/A (No ADC Sensor)",
                "uptime_ms": None,
                "comm_errors": 0,
                "recoveries": 0,
            },
        }

    # ---------------- WebSocket ----------------

    def add_ws(self, ws: simple_websocket.Server) -> None:
        with self._lock:
            self._ws_clients.add(ws)

    def remove_ws(self, ws: simple_websocket.Server) -> None:
        with self._lock:
            self._ws_clients.discard(ws)

    def broadcast(self, msg: Dict[str, Any]) -> None:
        raw = json.dumps(msg)
        with self._lock:
            clients = list(self._ws_clients)
        dead = []
        for ws in clients:
            try:
                ws.send(raw)
            except Exception:
                dead.append(ws)
        if dead:
            with self._lock:
                for ws in dead:
                    self._ws_clients.discard(ws)

    def _refresh_connection_mode_locked(self) -> None:
        tcp_up = self._tcp_conn is not None
        serial_up = len(self._serial_links) > 0
        log_up = self._log_file_path is not None

        self._state["sources"]["tcp_5000"] = tcp_up
        self._state["sources"]["tcp_peer"] = self._tcp_peer
        self._state["sources"]["serial_ports"] = [
            {"port": p, "role": info["role"], "baud": info["baud"]}
            for p, info in self._serial_links.items()
        ]
        self._state["sources"]["log_file"] = self._log_file_path

        modes = []
        if serial_up:
            modes.append("SERIAL LIVE")
        if tcp_up:
            modes.append("TCP 5000 LIVE")
        if log_up:
            modes.append("LOG TAIL LIVE")

        if modes:
            self._state["connection_mode"] = " + ".join(modes)
            if self._state["health"]["ra6e2"] == "DISCONNECTED":
                self._state["health"]["ra6e2"] = "CONNECTED"
        else:
            self._state["connection_mode"] = "DISCONNECTED"
            self._state["health"]["ra6e2"] = "DISCONNECTED"

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            self._refresh_connection_mode_locked()
            return {
                "state": json.loads(json.dumps(self._state)),
                "logs": list(self._logs[-150:]),
                "events": list(self._events[:60]),
            }

    def _push_event_locked(self, source: str, event: str, message: str, status: str) -> Dict[str, Any]:
        ev = {
            "time": utc_hms(),
            "source": source,
            "event": event,
            "message": message,
            "status": status,
        }
        self._events.insert(0, ev)
        if len(self._events) > 80:
            self._events = self._events[:80]
        return ev

    def _push_log_locked(self, source: str, text: str, level: Optional[str] = None, tags: Optional[List[str]] = None) -> Dict[str, Any]:
        meta = classify_log(text)
        entry = {
            "time": utc_hms(),
            "source": source,
            "text": text,
            "level": level or meta["level"],
            "tags": tags if tags is not None else meta["tags"],
        }
        self._logs.append(entry)
        if len(self._logs) > 400:
            self._logs = self._logs[-400:]
        return entry

    # ---------------- Real Data Ingestion ----------------

    def ingest_line(self, source: str, raw_line: str) -> None:
        line = raw_line.strip()
        if not line:
            return

        # 1. Try JSON parsing first
        if line.startswith("{") and line.endswith("}"):
            try:
                obj = json.loads(line)
                if isinstance(obj, dict):
                    self._handle_json_event(source, obj, line)
                    return
            except json.JSONDecodeError:
                pass

        # 2. Parse genuine RA6E2 / Arduino debug text line
        with self._lock:
            self._pending_rf_pulse = False
            log_entry = self._push_log_locked(source, line)
            ev_out = self._extract_text_telemetry_locked(source, line)
            emit_rf_pulse = bool(getattr(self, "_pending_rf_pulse", False))
            self._pending_rf_pulse = False
            snap_state = json.loads(json.dumps(self._state))

        self.broadcast({"type": "log", "entry": log_entry})
        if emit_rf_pulse:
            self.broadcast({"type": "rf_pulse"})
        if ev_out:
            self.broadcast({"type": "event", "entry": ev_out})
        self.broadcast({"type": "state", "state": snap_state})

    def _extract_text_telemetry_locked(self, source: str, line: str) -> Optional[Dict[str, Any]]:
        upper = line.upper()
        ts = utc_hms()
        ev_out = None

        if "BOARD: BGK-RA6E2" in upper or "R7FA6E2BB3CFM" in upper:
            self._state["console_meta"]["mcu"] = "BGK-RA6E2 / R7FA6E2BB3CFM"
            self._state["health"]["ra6e2"] = "RUNNING"
            ev_out = self._push_event_locked("RA6E2", "BOOT", "Controller initialized", "PASS")
        elif "CLOCKS:" in upper and "ICLK=" in upper:
            self._state["console_meta"]["clocks"] = line.split("Clocks:", 1)[-1].strip()
        elif "RX FIFO STATUS" in upper:
            self._state["console_meta"]["rx_fifo"] = line.split(":", 1)[-1].strip()
        elif "[RX] CODE:" in upper:
            m_code = re.search(r"CODE:\s*(\d+)", upper)
            if m_code:
                code_val = int(m_code.group(1))
                self._state["sos"]["code"] = code_val
                self._state["console_meta"]["last_payload"] = f"CODE: {code_val}"
        elif "[NRF24] PACKET RECEIVED" in upper:
            self._state["sos"]["ra6e2_received"] = True
            self._state["sos"]["rx_result"] = "PACKET RECEIVED"
            self._state["sos"]["timestamp"] = ts
            self._state["rf"]["last_rx_time"] = ts
            self._state["rf"]["rx_total"] = (self._state["rf"]["rx_total"] or 0) + 1
            self._pending_rf_pulse = True
        elif "[VALIDATION] PASS" in upper:
            self._state["console_meta"]["validation"] = "PASS"
            self._state["sos"]["payload_decoded"] = True
            self._state["sos"]["validation_result"] = "PASS"
        elif "[SOS]" in upper and any(k in upper for k in ("EMERGENCY", "MEDICINE", "FOOD")):
            for code_i, name_i in VALID_SOS_CODES.items():
                if name_i in upper:
                    self._state["sos"]["code"] = code_i
                    self._state["sos"]["message"] = name_i
                    self._state["sos"]["timestamp"] = ts
                    self._state["console_meta"]["decoded"] = name_i
                    break
        elif "[CHECK_RF]" in upper:
            self._state["health"]["nrf24"] = "PASS" if "VER=PASS" in upper else "FAIL"
            m_fifo = re.search(r"FIFO=0x[0-9A-F]+", upper)
            if m_fifo:
                self._state["console_meta"]["rx_fifo"] = m_fifo.group(0)
        elif "NRF24L01" in upper and "INITIALIZATION FAILED" in upper:
            self._state["health"]["nrf24"] = "INIT FAILED"
            self._state["health"]["comm_errors"] += 1
            ev_out = self._push_event_locked("NRF24", "HW_FAULT", line, "ERROR")
        elif "NRF24" in upper and ("RECOVER" in upper or "POR RECOVERY" in upper):
            self._state["health"]["recoveries"] += 1
            ev_out = self._push_event_locked("NRF24", "RECOVERY", line, "RECOVERED")
        elif "NRF24L01+" in upper and "PASS" in upper:
            self._state["health"]["nrf24"] = "PASS (LISTENING)"
        elif "[SOS TX]" in upper:
            # Arduino UNO TX serial line
            self._state["sos"]["tx_attempted"] = True
            self._state["sos"]["transmitter"] = "Arduino UNO (Serial)"
            self._state["sos"]["timestamp"] = ts
            self._state["sos"]["tx_result"] = "TRANSMITTED"
            m_type = re.search(r"TYPE=(\d+)", upper)
            if m_type:
                self._state["sos"]["code"] = int(m_type.group(1))
            if self._state["rf"]["tx_count"] is None:
                self._state["rf"]["tx_count"] = 0
            self._state["rf"]["tx_count"] += 1
            if "RF_TX=OK" in upper:
                self._state["sos"]["hw_ack"] = True
                self._state["sos"]["hw_ack_result"] = "AUTO_ACK OK"
                if self._state["rf"]["hw_ack_count"] is None:
                    self._state["rf"]["hw_ack_count"] = 0
                self._state["rf"]["hw_ack_count"] += 1
            elif "NO_AUTO_ACK" in upper:
                self._state["sos"]["hw_ack"] = False
                self._state["sos"]["hw_ack_result"] = "NO AUTO ACK"
                if self._state["rf"]["failed_tx"] is None:
                    self._state["rf"]["failed_tx"] = 0
                self._state["rf"]["failed_tx"] += 1
            ev_out = self._push_event_locked("ARDUINO_UNO", "RF_TX", line, "SENT")
        elif "[RA6E2] MOTOR CONTROLLER INITIALIZED" in upper:
            self._state["motors"]["diag_state"] = "READY"
            self._state["motors"]["active_motor"] = 0
            self._state["motors"]["next_motor"] = 1
            self._state["motors"]["remaining_s"] = 0
            for mk in ["M1", "M2", "M3", "M4"]:
                self._state["motors"][mk]["init"] = "INITIALIZED"
                self._state["motors"][mk]["test_status"] = "READY"
                self._state["motors"][mk]["remaining_s"] = None
                self._state["motors"][mk]["fault"] = "NONE"
            ev_out = self._push_event_locked("RA6E2", "MOTOR_INIT", "Motor controller initialized", "READY")
        elif "[GPT] MOTOR " in upper and "READY" in upper:
            m_gpt = re.search(r"MOTOR\s+([1-4])\s+(?:PWM\s+)?READY", upper)
            if m_gpt:
                mk = f"M{m_gpt.group(1)}"
                self._state["motors"][mk]["gpt_status"] = "50 Hz READY"
        elif "[FLIGHT DEMO]" in upper:
            m_cmd = re.search(r"\[FLIGHT DEMO\]\s*(UP|DOWN|RIGHT|LEFT)\s+COMMAND", upper)
            if m_cmd:
                self._state["flight_demo"]["state"] = "SIMULATION MODE"
                self._state["flight_demo"]["dir"] = m_cmd.group(1)
                self._state["flight_demo"]["remaining_s"] = 30
                ev_out = self._push_event_locked("RA6E2", "FLIGHT_DEMO", f"{m_cmd.group(1)} simulation (30s)", "SIMULATION")
            elif "SIMULATION MODE" in upper:
                m_dir = re.search(r"DIR=(UP|DOWN|RIGHT|LEFT)", upper)
                m_rem = re.search(r"REMAINING=(\d+)\s*S", upper)
                self._state["flight_demo"]["state"] = "SIMULATION MODE"
                if m_dir:
                    self._state["flight_demo"]["dir"] = m_dir.group(1)
                if m_rem:
                    self._state["flight_demo"]["remaining_s"] = int(m_rem.group(1))
            elif "SIMULATION COMPLETED" in upper:
                self._state["flight_demo"]["state"] = "COMPLETED"
                self._state["flight_demo"]["remaining_s"] = 0
                ev_out = self._push_event_locked("RA6E2", "FLIGHT_DEMO", "Direction simulation completed", "COMPLETED")
            elif "SIMULATION STOPPED" in upper:
                self._state["flight_demo"]["state"] = "STOPPED"
                self._state["flight_demo"]["remaining_s"] = 0
                ev_out = self._push_event_locked("RA6E2", "FLIGHT_DEMO", "Direction simulation stopped", "STOPPED")
            elif "BLOCKED" in upper:
                self._state["flight_demo"]["state"] = "FAULT"
                self._state["flight_demo"]["remaining_s"] = 0
        elif "[MOTOR TEST] MOTOR " in upper:
            m_num = re.search(r"\[MOTOR TEST\]\s*MOTOR\s+([1-4])\s+([A-Z _]+)", upper)
            if m_num:
                n_idx = int(m_num.group(1))
                mk = f"M{n_idx}"
                action = m_num.group(2).strip()
                if action.startswith("STARTED"):
                    self._state["motors"]["diag_state"] = "TESTING"
                    self._state["motors"]["active_motor"] = n_idx
                    self._state["motors"]["remaining_s"] = 30
                    self._state["motors"][mk]["test_status"] = "TESTING"
                    self._state["motors"][mk]["gpt_status"] = "PWM ACTIVE"
                    self._state["motors"][mk]["remaining_s"] = 30
                    ev_out = self._push_event_locked("RA6E2", "MOTOR_TEST", f"{mk} started (30s)", "TESTING")
                elif "PWM ACTIVE" in action:
                    self._state["motors"]["diag_state"] = "TESTING"
                    self._state["motors"]["active_motor"] = n_idx
                    m_rem = re.search(r"REMAINING=(\d+)\s*S", upper)
                    m_pls = re.search(r"PULSE=(\d+)\s*US", upper)
                    rem_v = int(m_rem.group(1)) if m_rem else self._state["motors"][mk].get("remaining_s")
                    pls_v = int(m_pls.group(1)) if m_pls else None
                    self._state["motors"]["remaining_s"] = rem_v if rem_v is not None else 0
                    self._state["motors"][mk]["test_status"] = "TESTING"
                    self._state["motors"][mk]["remaining_s"] = rem_v
                    if pls_v is not None:
                        self._state["motors"][mk]["pulse_us"] = pls_v
                        self._state["motors"][mk]["gpt_status"] = f"{pls_v} us @ 50Hz"
                elif action.startswith("COMPLETED"):
                    self._state["motors"]["diag_state"] = "COMPLETED"
                    self._state["motors"]["next_motor"] = (n_idx % 4) + 1
                    self._state["motors"][mk]["test_status"] = "COMPLETED"
                    self._state["motors"][mk]["remaining_s"] = 0
                    self._state["motors"][mk]["pulse_us"] = 1000
                    self._state["motors"][mk]["gpt_status"] = "1000 us SAFE"
                    ev_out = self._push_event_locked("RA6E2", "MOTOR_TEST", f"{mk} 30s test completed", "COMPLETED")
                elif action.startswith("STOPPED"):
                    if self._state["motors"][mk]["test_status"] not in ("COMPLETED", "FAULT"):
                        self._state["motors"][mk]["test_status"] = "STOPPED"
                        self._state["motors"]["diag_state"] = "STOPPED"
                    self._state["motors"]["active_motor"] = 0
                    self._state["motors"]["remaining_s"] = 0
                    self._state["motors"][mk]["remaining_s"] = 0
                    self._state["motors"][mk]["pulse_us"] = 1000
                    self._state["motors"][mk]["gpt_status"] = "1000 us SAFE"
                    ev_out = self._push_event_locked("RA6E2", "MOTOR_TEST", f"{mk} stopped (safe idle)", "STOPPED")
                elif action.startswith("FAULT"):
                    self._state["motors"]["diag_state"] = "FAULT"
                    self._state["motors"]["active_motor"] = 0
                    self._state["motors"]["remaining_s"] = 0
                    self._state["motors"][mk]["test_status"] = "FAULT"
                    self._state["motors"][mk]["remaining_s"] = 0
                    self._state["motors"][mk]["fault"] = "FAULT"
        elif "[ESC] TEST BLOCKED" in upper:
            self._state["motors"]["diag_state"] = "STOPPED"
            ev_out = self._push_event_locked("RA6E2", "MOTOR_BLOCKED", line, "LOCKED")
        elif "[ESC]" in upper and "M1=" in upper:
            m_en = "ENABLE=1" in upper
            m_arm = "ARMED=1" in upper
            m_est = "ESTOP=1" in upper
            self._state["motors"]["outputs_enabled"] = m_en
            self._state["motors"]["armed"] = m_arm
            self._state["motors"]["estop"] = m_est
            for idx, mk in enumerate(["M1", "M2", "M3", "M4"], start=1):
                mm = re.search(rf"M{idx}=(\d+)", upper)
                if mm:
                    self._state["motors"][mk]["pulse_us"] = int(mm.group(1))
                self._state["motors"][mk]["init"] = "ENABLED" if m_en else "LOCKED (0)"
                self._state["motors"][mk]["state"] = "ESTOP" if m_est else ("ARMED" if m_arm else "DISARMED")
            ev_out = self._push_event_locked("RA6E2", "MOTOR_STATUS", line, "OK")
        elif "EMERGENCY MOTOR SHUTDOWN" in upper or "HARDWARE EMERGENCY STOP" in upper:
            self._state["motors"]["estop"] = True
            self._state["motors"]["armed"] = False
            self._state["motors"]["diag_state"] = "FAULT"
            self._state["motors"]["active_motor"] = 0
            self._state["motors"]["remaining_s"] = 0
            for mk in ["M1", "M2", "M3", "M4"]:
                self._state["motors"][mk]["state"] = "ESTOP"
                self._state["motors"][mk]["test_status"] = "FAULT"
                self._state["motors"][mk]["remaining_s"] = 0
                self._state["motors"][mk]["fault"] = line[:48]
            ev_out = self._push_event_locked("RA6E2", "MOTOR_FAULT", line, "ESTOP")
        elif "UPTIME" in upper and "MS" in upper:
            mu = re.search(r"UPTIME\s*:\s*(\d+)\s*MS", upper)
            if mu:
                self._state["health"]["uptime_ms"] = int(mu.group(1))

        return ev_out

    def _handle_json_event(self, source: str, obj: Dict[str, Any], raw_line: str) -> None:
        ts = utc_hms()
        ev_out = None
        rf_trigger = False

        with self._lock:
            msg_type = obj.get("type") or obj.get("message_type")

            # 1. Exact RA6E2 RX JSON schema: {"type":"RX","source":"RENESAS_RA6E2","message":"EMERGENCY","code":0,"status":"RECEIVED","valid":true,"count":1}
            if msg_type == "RX":
                code = obj.get("code")
                message = str(obj.get("message") or "UNKNOWN")
                valid = bool(obj.get("valid"))
                status = str(obj.get("status") or ("RECEIVED" if valid else "INVALID"))
                cnt = obj.get("count")

                self._state["console_meta"]["last_payload"] = f"code={code}"
                self._state["console_meta"]["decoded"] = message
                self._state["console_meta"]["validation"] = "VALID" if valid else "INVALID"

                self._state["sos"].update({
                    "tx_attempted": True,
                    "ra6e2_received": True,
                    "payload_decoded": valid,
                    "transmitter": self._state["sos"]["transmitter"] if self._state["sos"]["transmitter"] != "N/A" else "Arduino UNO (nRF24L01)",
                    "code": code,
                    "message": message,
                    "timestamp": ts,
                    "rx_result": status,
                    "validation_result": "VALID CRC/CODE" if valid else "INVALID SOS CODE",
                })
                if self._state["rf"]["rx_total"] is None:
                    self._state["rf"]["rx_total"] = 0
                if self._state["rf"]["valid_count"] is None:
                    self._state["rf"]["valid_count"] = 0
                if self._state["rf"]["invalid_count"] is None:
                    self._state["rf"]["invalid_count"] = 0

                self._state["rf"]["rx_total"] += 1
                if valid:
                    self._state["rf"]["valid_count"] = cnt if isinstance(cnt, int) else (self._state["rf"]["valid_count"] + 1)
                else:
                    self._state["rf"]["invalid_count"] += 1
                    self._state["health"]["comm_errors"] += 1
                self._state["rf"]["last_rx_time"] = ts

                self._state["health"]["nrf24"] = "PASS (RX ACTIVE)"
                rf_trigger = True
                log_entry = self._push_log_locked(source, raw_line, "SUCCESS" if valid else "ERROR", ["RX", "SOS", "NRF24"] + ([] if valid else ["ERROR"]))
                ev_out = self._push_event_locked(
                    str(obj.get("source") or "RENESAS_RA6E2"),
                    "SOS_RX" if valid else "SOS_INVALID",
                    f"{message} (code={code})",
                    status,
                )

            # 2. SOS ACK from RA6E2 TCP/Serial
            elif msg_type == "SOS_ACK" or (isinstance(obj.get("request_id"), str) and obj.get("device") == "RA6E2"):
                req_id = obj.get("request_id")
                if req_id in self._pending_sos_acks:
                    self._pending_sos_acks[req_id]["ack"] = obj
                    self._pending_sos_acks[req_id]["event"].set()
                rf_trigger = True
                log_entry = self._push_log_locked(source, raw_line, "SUCCESS", ["SOS", "RX"])
                ev_out = self._push_event_locked("RENESAS_RA6E2", "SOS_ACK", f"{obj.get('message_type_label', obj.get('message_type', 'SOS'))}", "ACKNOWLEDGED")

            # 3. Telemetry JSON from dashboard_comm.c
            elif msg_type == "TELEMETRY":
                hw = obj.get("hardware") if isinstance(obj.get("hardware"), dict) else {}
                mpu = obj.get("mpu6050") if isinstance(obj.get("mpu6050"), dict) else {}
                hw290 = obj.get("hw290") if isinstance(obj.get("hw290"), dict) else {}
                gps = obj.get("gps") if isinstance(obj.get("gps"), dict) else {}
                uav = obj.get("uav") if isinstance(obj.get("uav"), dict) else {}
                nav = obj.get("nav") if isinstance(obj.get("nav"), dict) else {}

                self._state["health"]["ra6e2"] = "CONNECTED (RUNNING)" if hw.get("ra6e2_connected") else self._state["health"]["ra6e2"]
                if "nrf24_initialized" in hw:
                    self._state["health"]["nrf24"] = "INITIALIZED" if hw["nrf24_initialized"] else "FAULT"
                if mpu.get("connected") is True:
                    self._state["health"]["sensor"] = (
                        f"MPU6050 OK (ax={mpu.get('ax_g')}g ay={mpu.get('ay_g')}g az={mpu.get('az_g')}g)"
                    )
                elif mpu.get("connected") is False:
                    self._state["health"]["sensor"] = "HW-290 / MPU6050 NOT DETECTED"

                if isinstance(uav.get("battery_voltage"), (int, float)):
                    self._state["health"]["power_rail"] = f"{uav['battery_voltage']:.2f} V"
                else:
                    self._state["health"]["power_rail"] = "N/A (No ADC Sensor)"

                if gps.get("fix") is True and isinstance(gps.get("lat"), (int, float)) and isinstance(gps.get("lon"), (int, float)):
                    self._state["gps"] = {
                        "present": True,
                        "fix": True,
                        "lat": gps["lat"],
                        "lon": gps["lon"],
                        "sats": gps.get("sats"),
                        "last_update": ts,
                        "validity": "VALID 3D FIX",
                    }
                    self._state["health"]["gps"] = f"FIX ({gps.get('sats', '?')} sats)"
                else:
                    self._state["gps"]["present"] = bool(gps.get("present"))
                    self._state["gps"]["fix"] = False
                    self._state["gps"]["validity"] = "NO GPS FIX"
                    self._state["health"]["gps"] = str(gps.get("status") or "NO GPS FIX")

                outputs_en = bool(uav.get("outputs_enabled"))
                armed = bool(uav.get("armed"))
                esc_str = str(uav.get("esc_status") or "N/A")
                self._state["motors"]["outputs_enabled"] = outputs_en
                self._state["motors"]["armed"] = armed
                mdiag = obj.get("motor_diag") if isinstance(obj.get("motor_diag"), dict) else {}
                if mdiag:
                    d_phase = str(mdiag.get("phase") or "READY")
                    act_m = int(mdiag.get("active_motor") or 0)
                    nxt_m = int(mdiag.get("next_motor") or 1)
                    rem_s = int(mdiag.get("remaining_s") or 0)
                    hw_list = mdiag.get("hw_us") if isinstance(mdiag.get("hw_us"), list) else []
                    st_list = mdiag.get("states") if isinstance(mdiag.get("states"), list) else []
                    fault_val = str(mdiag.get("fault") or "NONE")
                    self._state["motors"]["diag_state"] = d_phase
                    self._state["motors"]["active_motor"] = act_m
                    self._state["motors"]["next_motor"] = nxt_m
                    self._state["motors"]["remaining_s"] = rem_s
                    self._state["motors"]["estop"] = (d_phase == "FAULT")
                    for idx, mk in enumerate(["M1", "M2", "M3", "M4"]):
                        self._state["motors"][mk]["init"] = esc_str
                        self._state["motors"][mk]["state"] = "ARMED" if armed else "DISARMED"
                        if idx < len(hw_list):
                            self._state["motors"][mk]["pulse_us"] = hw_list[idx]
                            self._state["motors"][mk]["gpt_status"] = f"{hw_list[idx]} us @ 50Hz"
                        if idx < len(st_list):
                            self._state["motors"][mk]["test_status"] = str(st_list[idx])
                        self._state["motors"][mk]["remaining_s"] = rem_s if act_m == (idx + 1) else 0
                        self._state["motors"][mk]["fault"] = fault_val
                else:
                    for idx, mk in enumerate(["M1", "M2", "M3", "M4"]):
                        self._state["motors"][mk]["init"] = esc_str
                        self._state["motors"][mk]["state"] = "ARMED" if armed else "DISARMED"
                        if idx == 0 and isinstance(nav.get("m1_hw_us"), int):
                            self._state["motors"][mk]["pulse_us"] = nav["m1_hw_us"]

                fd = obj.get("flight_demo") if isinstance(obj.get("flight_demo"), dict) else {}
                if fd:
                    self._state["flight_demo"]["state"] = str(fd.get("state") or "READY")
                    self._state["flight_demo"]["dir"] = str(fd.get("dir") or "NONE")
                    self._state["flight_demo"]["remaining_s"] = int(fd.get("remaining_s") or 0)

                log_entry = self._push_log_locked(source, raw_line, "INFO", ["NRF24"] if hw.get("nrf24_initialized") else [])

            else:
                log_entry = self._push_log_locked(source, raw_line)

            snap_state = json.loads(json.dumps(self._state))

        self.broadcast({"type": "log", "entry": log_entry})
        if ev_out:
            self.broadcast({"type": "event", "entry": ev_out})
        if rf_trigger:
            self.broadcast({"type": "rf_pulse"})
        self.broadcast({"type": "state", "state": snap_state})

    # ---------------- Serial / TCP / File Transports ----------------

    def set_tcp_connection(self, conn: Optional[socket.socket], peer: Optional[str]) -> None:
        with self._lock:
            self._tcp_conn = conn
            self._tcp_peer = peer
            self._refresh_connection_mode_locked()
            snap_state = json.loads(json.dumps(self._state))
        self.broadcast({"type": "state", "state": snap_state})

    def send_command_to_ra6e2(self, cmd_str: str) -> bool:
        line = (cmd_str.strip() + "\n").encode("utf-8")
        with self._lock:
            # Prefer RA6E2 serial link if open, else TCP 5000
            for port, info in self._serial_links.items():
                if str(info.get("role", "")).lower() == "ra6e2":
                    try:
                        info["ser"].write(line)
                        return True
                    except Exception:
                        pass
            if self._tcp_conn is not None:
                try:
                    self._tcp_conn.sendall(line)
                    return True
                except OSError:
                    return False
        return False

    def send_json_tcp(self, obj: Dict[str, Any]) -> bool:
        with self._lock:
            conn = self._tcp_conn
        if conn is None:
            return False
        try:
            conn.sendall((json.dumps(obj, separators=(",", ":")) + "\n").encode("utf-8"))
            return True
        except OSError:
            return False

    def open_serial_port(self, port: str, baud: int, role: str) -> None:
        with self._lock:
            if port in self._serial_links:
                return
        ser = serial.Serial(port=port, baudrate=baud, timeout=0.25)
        stop_ev = threading.Event()
        info = {"ser": ser, "baud": baud, "role": role, "stop": stop_ev}
        with self._lock:
            self._serial_links[port] = info
            self._refresh_connection_mode_locked()
            ev_out = self._push_event_locked("SYSTEM", "SERIAL_CONNECT", f"{port} @ {baud} ({role})", "CONNECTED")
            snap_state = json.loads(json.dumps(self._state))

        self.broadcast({"type": "event", "entry": ev_out})
        self.broadcast({"type": "state", "state": snap_state})

        def reader():
            try:
                while not stop_ev.is_set():
                    raw = ser.readline()
                    if raw:
                        txt = raw.decode("utf-8", errors="replace").strip()
                        if txt:
                            self.ingest_line(f"SERIAL:{port}", txt)
            except Exception as exc:
                with self._lock:
                    err_log = self._push_log_locked("SYSTEM", f"[ERROR] Serial {port} closed: {exc}", "ERROR", ["ERROR"])
                self.broadcast({"type": "log", "entry": err_log})
            finally:
                try:
                    ser.close()
                except Exception:
                    pass
                with self._lock:
                    self._serial_links.pop(port, None)
                    self._refresh_connection_mode_locked()
                    snap2 = json.loads(json.dumps(self._state))
                self.broadcast({"type": "state", "state": snap2})

        threading.Thread(target=reader, daemon=True).start()

    def close_serial_port(self, port: str) -> None:
        with self._lock:
            info = self._serial_links.get(port)
            if not info:
                return
            info["stop"].set()
            try:
                info["ser"].close()
            except Exception:
                pass

    def attach_log_file(self, path: str) -> None:
        if not os.path.isfile(path):
            raise FileNotFoundError(path)
        self._log_file_stop.set()
        time.sleep(0.05)
        self._log_file_stop = threading.Event()
        stop_ev = self._log_file_stop

        with self._lock:
            self._log_file_path = path
            self._refresh_connection_mode_locked()
            snap_state = json.loads(json.dumps(self._state))
        self.broadcast({"type": "state", "state": snap_state})

        def tailer():
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                while not stop_ev.is_set():
                    line = f.readline()
                    if line:
                        self.ingest_line("LOG_FILE", line)
                    else:
                        time.sleep(0.15)

        threading.Thread(target=tailer, daemon=True).start()

    def register_sos_waiter(self, req_id: str) -> threading.Event:
        ev = threading.Event()
        with self._lock:
            self._pending_sos_acks[req_id] = {"event": ev, "ack": None}
        return ev

    def pop_sos_ack(self, req_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            entry = self._pending_sos_acks.pop(req_id, None)
            return entry["ack"] if entry else None


def run_tcp_server(host: str, port: int, state: CommandCenterState) -> None:
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((host, port))
    srv.listen(2)
    print(f"[HW TCP] Listening for DA16600/RA6E2 on {host}:{port}", flush=True)
    while True:
        conn, addr = srv.accept()
        peer = f"{addr[0]}:{addr[1]}"
        print(f"[HW TCP] Connected: {peer}", flush=True)
        state.set_tcp_connection(conn, peer)
        buf = ""
        try:
            while True:
                chunk = conn.recv(2048)
                if not chunk:
                    break
                buf += chunk.decode("utf-8", errors="replace")
                while "\n" in buf:
                    line, buf = buf.split("\n", 1)
                    state.ingest_line("TCP_5000", line)
        except OSError:
            pass
        finally:
            print(f"[HW TCP] Disconnected: {peer}", flush=True)
            state.set_tcp_connection(None, None)
            try:
                conn.close()
            except OSError:
                pass


def create_app(state: CommandCenterState) -> Flask:
    app = Flask(__name__, static_folder=None)

    @app.after_request
    def add_headers(resp: Response) -> Response:
        resp.headers["Access-Control-Allow-Origin"] = "*"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
        resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.route("/")
    def index():
        return send_from_directory(DASHBOARD_ROOT, "index.html")

    @app.route("/<path:rel_path>")
    def static_files(rel_path: str):
        if rel_path.startswith("api/") or rel_path.startswith("backend/") or rel_path.startswith(".git"):
            return jsonify({"error": "Not found"}), 404
        full = os.path.abspath(os.path.join(DASHBOARD_ROOT, rel_path))
        if not full.startswith(DASHBOARD_ROOT) or not os.path.isfile(full):
            return jsonify({"error": "Not found"}), 404
        return send_from_directory(DASHBOARD_ROOT, rel_path)

    @app.route("/ws", websocket=True)
    def ws_stream():
        ws = simple_websocket.Server.accept(request.environ)
        state.add_ws(ws)
        try:
            ws.send(json.dumps({"type": "init", "payload": state.snapshot()}))
            while True:
                data = ws.receive(timeout=30)
                if data is None:
                    break
        except simple_websocket.ConnectionClosed:
            pass
        finally:
            state.remove_ws(ws)
        return ""

    @app.route("/api/snapshot", methods=["GET"])
    def api_snapshot():
        return jsonify(state.snapshot())

    @app.route("/api/serial/ports", methods=["GET"])
    def api_serial_ports():
        ports = [
            {"device": p.device, "description": p.description, "hwid": p.hwid}
            for p in serial.tools.list_ports.comports()
        ]
        return jsonify({"ports": ports})

    @app.route("/api/serial/connect", methods=["POST"])
    def api_serial_connect():
        body = request.get_json(silent=True) or {}
        port = str(body.get("port") or "").strip()
        baud = int(body.get("baud") or 115200)
        role = str(body.get("role") or "ra6e2").strip()
        if not port:
            return jsonify({"error": "Serial port is required"}), 400
        try:
            state.open_serial_port(port, baud, role)
            return jsonify({"status": "connected", "port": port, "baud": baud, "role": role})
        except Exception as exc:
            return jsonify({"error": str(exc)}), 500

    @app.route("/api/serial/disconnect", methods=["POST"])
    def api_serial_disconnect():
        body = request.get_json(silent=True) or {}
        port = str(body.get("port") or "").strip()
        if not port:
            return jsonify({"error": "Serial port is required"}), 400
        state.close_serial_port(port)
        return jsonify({"status": "disconnected", "port": port})

    @app.route("/api/serial/send", methods=["POST"])
    def api_serial_send():
        body = request.get_json(silent=True) or {}
        cmd = str(body.get("command") or "").strip()
        if not cmd:
            return jsonify({"error": "Command is required"}), 400
        if not state.send_command_to_ra6e2(cmd):
            return jsonify({"error": "No live RA6E2 serial or TCP 5000 connection active"}), 503
        state.ingest_line("DASHBOARD_TX", f"[CMD TX] {cmd}")
        return jsonify({"status": "sent", "command": cmd})

    @app.route("/api/log-file/attach", methods=["POST"])
    def api_attach_log():
        body = request.get_json(silent=True) or {}
        path = str(body.get("path") or "").strip()
        try:
            state.attach_log_file(path)
            return jsonify({"status": "attached", "path": path})
        except Exception as exc:
            return jsonify({"error": str(exc)}), 400

    @app.route("/api/ingest", methods=["POST"])
    def api_ingest():
        body = request.get_json(silent=True)
        if isinstance(body, dict):
            state.ingest_line(str(body.get("source") or "INGEST"), json.dumps(body))
            return jsonify({"status": "ok"})
        raw = request.get_data(as_text=True)
        if raw:
            for line in raw.splitlines():
                state.ingest_line("INGEST", line)
            return jsonify({"status": "ok"})
        return jsonify({"error": "Empty payload"}), 400

    @app.route("/api/sos", methods=["POST"])
    def api_sos():
        body = request.get_json(silent=True) or {}
        req_id = str(body.get("request_id") or "").strip()
        code = body.get("message_code")
        if not req_id or not isinstance(code, int) or isinstance(code, bool) or code not in VALID_SOS_CODES:
            return jsonify({"error": "Valid request_id and message_code (0, 1, 2) required"}), 400

        label = VALID_SOS_CODES[code]
        wait_ev = state.register_sos_waiter(req_id)
        wire = {
            "message_type": "SOS_REQUEST",
            "request_id": req_id,
            "message_code": code,
            "sos_type": label,
            "source": "COMMAND_CENTER",
        }
        if not state.send_json_tcp(wire):
            state.pop_sos_ack(req_id)
            return jsonify({
                "request_id": req_id,
                "status": "disconnected",
                "error": "No live RA6E2 TCP 5000 connection. Connect hardware or use physical Arduino UNO SOS buttons.",
            }), 503

        if not wait_ev.wait(timeout=5.0):
            state.pop_sos_ack(req_id)
            return jsonify({
                "request_id": req_id,
                "status": "timeout",
                "error": "Timed out waiting for RA6E2 SOS acknowledgement.",
            }), 504

        ack = state.pop_sos_ack(req_id)
        return jsonify({"request_id": req_id, "status": "received", "device": "RA6E2", "ack": ack})

    @app.route("/api/motor/test", methods=["POST"])
    def api_motor_test():
        body = request.get_json(silent=True) or {}
        if body.get("bench_enabled") is not True or body.get("props_removed_ack") is not True:
            return jsonify({"error": "Explicit bench test enable and Propellers Removed confirmation required"}), 400
        motor_id = str(body.get("motor_id") or "").upper()
        if motor_id not in MOTOR_CMD_MAP:
            return jsonify({"error": "Invalid motor_id; expected M1..M4 or STOP"}), 400

        cmd = MOTOR_CMD_MAP[motor_id]
        if not state.send_command_to_ra6e2(cmd):
            return jsonify({"error": "RA6E2 not connected via Serial or TCP 5000"}), 503
        state.ingest_line("ESC_BENCH", f"[MOTOR] Dispatched {cmd} to RA6E2")
        return jsonify({"status": "dispatched", "command": cmd})

    @app.route("/api/motor/estop", methods=["POST"])
    def api_motor_estop():
        sent = state.send_command_to_ra6e2("EMERGENCY_STOP")
        state.ingest_line("ESC_BENCH", "[MOTOR] EMERGENCY_STOP triggered from Command Center")
        return jsonify({"status": "estop_sent" if sent else "estop_logged_offline", "sent_to_hw": sent})

    @app.route("/api/demo/direction", methods=["POST"])
    def api_demo_direction():
        body = request.get_json(silent=True) or {}
        direction = str(body.get("direction") or "").strip().upper()
        if direction not in ("UP", "DOWN", "RIGHT", "LEFT", "STOP"):
            return jsonify({"error": "Invalid direction; expected UP, DOWN, RIGHT, LEFT, or STOP"}), 400
        cmd = f"DEMO_{direction}"
        if not state.send_command_to_ra6e2(cmd):
            return jsonify({"error": "RA6E2 not connected via Serial or TCP 5000"}), 503
        state.ingest_line("FLIGHT_DEMO", f"[DEMO TX] Dispatched {cmd} to RA6E2")
        return jsonify({"status": "dispatched", "command": cmd})

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="RESQ-UAV VLSI 2027 Command Center Backend")
    parser.add_argument("--http-host", default="0.0.0.0", help="HTTP/WS bind host")
    parser.add_argument("--http-port", type=int, default=8080, help="HTTP/WS port")
    parser.add_argument("--hw-host", default="0.0.0.0", help="TCP 5000 bind host")
    parser.add_argument("--hw-port", type=int, default=5000, help="TCP 5000 port")
    parser.add_argument("--serial-port", default="", help="Optional RA6E2 COM port to open at startup")
    parser.add_argument("--serial-baud", type=int, default=115200, help="Serial baud rate")
    parser.add_argument("--log-file", default="", help="Optional debug log file to tail at startup")
    args = parser.parse_args()

    state = CommandCenterState()
    threading.Thread(target=run_tcp_server, args=(args.hw_host, args.hw_port, state), daemon=True).start()

    if args.serial_port:
        try:
            state.open_serial_port(args.serial_port, args.serial_baud, "ra6e2")
        except Exception as exc:
            print(f"[SERIAL WARN] Could not open {args.serial_port}: {exc}", flush=True)

    if args.log_file:
        try:
            state.attach_log_file(args.log_file)
        except Exception as exc:
            print(f"[LOG FILE WARN] Could not tail {args.log_file}: {exc}", flush=True)

    app = create_app(state)
    print(f"[COMMAND CENTER] Serving on http://{args.http_host}:{args.http_port}", flush=True)
    httpd = make_server(args.http_host, args.http_port, app, threaded=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        httpd.shutdown()


if __name__ == "__main__":
    main()
