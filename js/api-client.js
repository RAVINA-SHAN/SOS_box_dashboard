/**
 * RESQ-UAV Command Center — Backend REST & WebSocket Client
 * Connects either to same-origin Flask server or a user-configured URL stored in localStorage.
 * On static hosts (e.g. GitHub Pages) without a configured backend URL, stays cleanly DISCONNECTED.
 */
(function (global) {
    "use strict";

    const STORAGE_KEY = "resquav_backend_url";

    class ResqApiClient {
        constructor() {
            this.ws = null;
            this.reconnectTimer = null;
            this.reconnectDelayMs = 2000;
            this.wsConnected = false;
            this.manualClose = false;
            this.onMessage = null;
            this.onConnectionChange = null;
        }

        getSavedBackendUrl() {
            try {
                return (localStorage.getItem(STORAGE_KEY) || "").trim().replace(/\/+$/, "");
            } catch (_) {
                return "";
            }
        }

        setSavedBackendUrl(url) {
            const clean = (url || "").trim().replace(/\/+$/, "");
            try {
                if (clean) {
                    localStorage.setItem(STORAGE_KEY, clean);
                } else {
                    localStorage.removeItem(STORAGE_KEY);
                }
            } catch (_) {
                /* ignore storage failures */
            }
            this.reconnectDelayMs = 2000;
            this.restartWebSocket();
            return clean;
        }

        isStaticHostedWithoutBackend() {
            const host = (global.location && global.location.hostname) || "";
            const isStaticHost =
                host.endsWith("github.io") ||
                (global.location && global.location.protocol === "file:");
            return isStaticHost && !this.getSavedBackendUrl();
        }

        getBaseUrl() {
            const saved = this.getSavedBackendUrl();
            if (saved) return saved;
            if (this.isStaticHostedWithoutBackend()) return "";
            return (global.location && global.location.origin) || "";
        }

        getWsUrl() {
            const base = this.getBaseUrl();
            if (!base) return "";
            return base.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:") + "/ws";
        }

        async request(path, options = {}, timeoutMs = 8000) {
            const base = this.getBaseUrl();
            if (!base) {
                const err = new Error("Backend URL not configured (static host DISCONNECTED).");
                err.status = 0;
                throw err;
            }
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const headers = Object.assign(
                    { "Content-Type": "application/json" },
                    options.headers || {}
                );
                const resp = await fetch(base + path, {
                    method: options.method || "GET",
                    headers,
                    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
                    signal: controller.signal,
                });
                let data = null;
                try {
                    data = await resp.json();
                } catch (_) {
                    data = null;
                }
                if (!resp.ok) {
                    const msg = (data && (data.error || data.message)) || `HTTP ${resp.status}`;
                    const err = new Error(msg);
                    err.status = resp.status;
                    err.data = data;
                    throw err;
                }
                return data;
            } finally {
                clearTimeout(timer);
            }
        }

        getSnapshot() {
            return this.request("/api/snapshot");
        }

        scanSerialPorts() {
            return this.request("/api/serial/ports");
        }

        connectSerial(port, baud, role) {
            return this.request("/api/serial/connect", {
                method: "POST",
                body: { port, baud: Number(baud), role },
            });
        }

        disconnectSerial(port) {
            return this.request("/api/serial/disconnect", {
                method: "POST",
                body: { port },
            });
        }

        sendCommand(command) {
            return this.request("/api/serial/send", {
                method: "POST",
                body: { command },
            });
        }

        attachLogFile(path) {
            return this.request("/api/log-file/attach", {
                method: "POST",
                body: { path },
            });
        }

        sendSos(requestId, messageCode) {
            return this.request(
                "/api/sos",
                {
                    method: "POST",
                    body: {
                        request_id: requestId,
                        message_code: Number(messageCode),
                    },
                },
                10000
            );
        }

        sendMotorTest({ benchEnabled, propsRemovedAck, motorId }) {
            return this.request("/api/motor/test", {
                method: "POST",
                body: {
                    bench_enabled: Boolean(benchEnabled),
                    props_removed_ack: Boolean(propsRemovedAck),
                    motor_id: motorId,
                },
            });
        }

        sendMotorEstop() {
            return this.request("/api/motor/estop", {
                method: "POST",
                body: {},
            });
        }

        sendDirectionDemo(direction) {
            return this.request("/api/demo/direction", {
                method: "POST",
                body: { direction: String(direction || "").toUpperCase() },
            });
        }

        connectWebSocket() {
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
            if (this.isStaticHostedWithoutBackend()) {
                this._setWsConnected(false);
                return;
            }
            const wsUrl = this.getWsUrl();
            if (!wsUrl) {
                this._setWsConnected(false);
                return;
            }
            this.manualClose = false;
            try {
                const ws = new WebSocket(wsUrl);
                this.ws = ws;
                ws.onopen = () => {
                    this.reconnectDelayMs = 2000;
                    this._setWsConnected(true);
                };
                ws.onmessage = (evt) => {
                    if (!evt.data) return;
                    try {
                        const msg = JSON.parse(evt.data);
                        if (this.onMessage) this.onMessage(msg);
                    } catch (_) {
                        /* ignore malformed WS frame */
                    }
                };
                ws.onclose = () => {
                    if (this.ws === ws) this.ws = null;
                    this._setWsConnected(false);
                    if (!this.manualClose && !this.isStaticHostedWithoutBackend()) {
                        this._scheduleReconnect();
                    }
                };
                ws.onerror = () => {
                    /* handled via onclose */
                };
            } catch (_) {
                this._setWsConnected(false);
                this._scheduleReconnect();
            }
        }

        restartWebSocket() {
            this.manualClose = true;
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
            if (this.ws) {
                try {
                    this.ws.close();
                } catch (_) {
                    /* ignore */
                }
                this.ws = null;
            }
            this.connectWebSocket();
        }

        _scheduleReconnect() {
            if (this.reconnectTimer) return;
            const delay = this.reconnectDelayMs;
            this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 1.5, 10000);
            this.reconnectTimer = setTimeout(() => {
                this.reconnectTimer = null;
                this.connectWebSocket();
            }, delay);
        }

        _setWsConnected(connected) {
            if (this.wsConnected !== connected) {
                this.wsConnected = connected;
                if (this.onConnectionChange) this.onConnectionChange(connected);
            } else if (this.onConnectionChange) {
                this.onConnectionChange(connected);
            }
        }
    }

    global.ResqApiClient = ResqApiClient;
})(window);
