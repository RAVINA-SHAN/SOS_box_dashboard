/**
 * Unified HTTP + WebSocket Client for Laptop, Mobile, and GitHub Pages GCS.
 */
(function (global) {
  "use strict";

  class GcsApiClient {
    constructor(getSessionFn) {
      this._getSession = getSessionFn;
      this._ws = null;
      this._wsTimer = null;
      this._onWsMessage = null;
      this._onWsState = null;
    }

    isStaticHostUnconfigured() {
      const s = this._getSession();
      if (s && s.apiBaseUrl) {
        return false;
      }
      if (global.location && /github\.io$/i.test(global.location.hostname || "")) {
        return true;
      }
      return false;
    }

    _baseHttp() {
      const s = this._getSession();
      if (s && s.apiBaseUrl) {
        return s.apiBaseUrl;
      }
      if (global.location && /^https?:/i.test(global.location.protocol)) {
        return global.location.origin;
      }
      return "http://127.0.0.1:8080";
    }

    _baseWs() {
      const httpBase = this._baseHttp();
      const wsProto = httpBase.startsWith("https://") ? "wss://" : "ws://";
      const hostPart = httpBase.replace(/^https?:\/\//i, "");
      const s = this._getSession();
      const params = new URLSearchParams({
        device_id: s.deviceId,
        device_type: s.deviceType,
        device_name: s.deviceName
      });
      if (s.apiToken) {
        params.set("token", s.apiToken);
      }
      return wsProto + hostPart + "/ws?" + params.toString();
    }

    _headers(hasBody) {
      const s = this._getSession();
      const h = {
        Accept: "application/json",
        "X-Device-Id": s.deviceId,
        "X-Device-Type": s.deviceType,
        "X-Device-Name": s.deviceName
      };
      if (hasBody) {
        h["Content-Type"] = "application/json";
      }
      if (s.apiToken) {
        h["Authorization"] = "Bearer " + s.apiToken;
      }
      return h;
    }

    async _request(method, path, body, timeoutMs) {
      if (this.isStaticHostUnconfigured()) {
        const e = new Error("Backend URL not configured for GitHub Pages. Click Auth & Device to configure.");
        e.code = "NOT_CONFIGURED";
        throw e;
      }

      const base = this._baseHttp();
      if (
        global.location &&
        global.location.protocol === "https:" &&
        /^http:\/\//i.test(base) &&
        !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(base)
      ) {
        const e = new Error("Mixed content blocked: HTTPS page cannot call an insecure http:// backend URL. Use an HTTPS tunnel.");
        e.code = "MIXED_CONTENT";
        throw e;
      }

      const url = base + path;
      const controller = new AbortController();
      const timer = global.setTimeout(() => controller.abort(), timeoutMs || 8000);
      try {
        const res = await global.fetch(url, {
          method: method,
          headers: this._headers(body !== undefined),
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal
        });
        const text = await res.text();
        let data = {};
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (_e) {
            data = { raw: text };
          }
        }
        return { ok: res.ok, status: res.status, data: data, rawText: text };
      } catch (err) {
        if (err && err.name === "AbortError") {
          const e = new Error("Request timed out");
          e.code = "TIMEOUT";
          throw e;
        }
        const e = new Error(err && err.message ? err.message : "Network error");
        e.code = "NETWORK";
        throw e;
      } finally {
        global.clearTimeout(timer);
      }
    }

    connectWebSocket(onMessage, onState) {
      this._onWsMessage = onMessage;
      this._onWsState = onState;
      this._openWs();
    }

    reconnectWebSocket() {
      if (this._ws) {
        try { this._ws.close(); } catch (_e) {}
      }
      this._openWs();
    }

    _openWs() {
      if (this._wsTimer) {
        global.clearTimeout(this._wsTimer);
        this._wsTimer = null;
      }
      if (this.isStaticHostUnconfigured()) {
        if (this._onWsState) this._onWsState("not_configured");
        return;
      }
      if (typeof global.WebSocket === "undefined") {
        if (this._onWsState) this._onWsState("unavailable");
        return;
      }

      if (this._onWsState) this._onWsState("connecting");
      let ws;
      try {
        ws = new global.WebSocket(this._baseWs());
      } catch (_err) {
        if (this._onWsState) this._onWsState("closed");
        this._scheduleWsReconnect();
        return;
      }
      this._ws = ws;

      ws.addEventListener("open", () => {
        if (this._onWsState) this._onWsState("open");
      });

      ws.addEventListener("message", (evt) => {
        if (!evt || !evt.data) return;
        try {
          const msg = JSON.parse(evt.data);
          if (this._onWsMessage) this._onWsMessage(msg);
        } catch (_e) {}
      });

      ws.addEventListener("close", () => {
        if (this._onWsState) this._onWsState("closed");
        this._scheduleWsReconnect();
      });

      ws.addEventListener("error", () => {
        try { ws.close(); } catch (_e) {}
      });
    }

    _scheduleWsReconnect() {
      if (this._wsTimer || this.isStaticHostUnconfigured()) return;
      this._wsTimer = global.setTimeout(() => {
        this._wsTimer = null;
        this._openWs();
      }, 3000);
    }

    fetchStatus() {
      return this._request("GET", "/api/status", undefined, 4500);
    }

    sendSos(payload) {
      return this._request("POST", "/api/sos", payload, 8000);
    }

    sendFlightCommand(payload) {
      return this._request("POST", "/api/flight/command", payload, 6500);
    }

    requestControl() {
      const s = this._getSession();
      return this._request("POST", "/api/control/request", {
        device_id: s.deviceId,
        device_type: s.deviceType,
        device_name: s.deviceName
      }, 4500);
    }

    releaseControl() {
      const s = this._getSession();
      return this._request("POST", "/api/control/release", {
        device_id: s.deviceId
      }, 4500);
    }

    handoverControl() {
      const s = this._getSession();
      return this._request("POST", "/api/control/handover", {
        device_id: s.deviceId,
        device_type: s.deviceType,
        device_name: s.deviceName
      }, 4500);
    }
  }

  global.GcsApiClient = GcsApiClient;
})(window);
