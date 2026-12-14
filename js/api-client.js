/**
 * Hardware Communication Abstraction Layer.
 * Decouples dashboard UI from backend transport / endpoint URL.
 * Never fabricates success or hardware acknowledgements.
 */
(function (global) {
  "use strict";

  class HardwareApiClient {
    constructor(getConfigFn) {
      this._getConfig = getConfigFn;
    }

    isConfigured() {
      const cfg = this._getConfig();
      return Boolean(cfg && cfg.apiBaseUrl);
    }

    detectMixedContentRisk(baseUrl) {
      if (!baseUrl || !global.location) {
        return false;
      }
      const isHttpsPage = global.location.protocol === "https:";
      const isHttpTarget = /^http:\/\//i.test(baseUrl);
      const isLoopback = /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(baseUrl);
      return isHttpsPage && isHttpTarget && !isLoopback;
    }

    _buildHeaders(hasBody) {
      const cfg = this._getConfig();
      const headers = {
        Accept: "application/json"
      };
      if (hasBody) {
        headers["Content-Type"] = "application/json";
      }
      if (cfg && cfg.apiToken) {
        headers["Authorization"] = "Bearer " + cfg.apiToken;
      }
      return headers;
    }

    async _fetchJson(path, options, timeoutMs) {
      const cfg = this._getConfig();
      if (!cfg || !cfg.apiBaseUrl) {
        const err = new Error("Backend endpoint is NOT CONNECTED / unconfigured.");
        err.code = "NOT_CONFIGURED";
        throw err;
      }

      if (this.detectMixedContentRisk(cfg.apiBaseUrl)) {
        const err = new Error(
          "Blocked mixed content: HTTPS GitHub Pages cannot call an insecure http:// endpoint. Use HTTPS (tunnel/reverse proxy) for the backend."
        );
        err.code = "MIXED_CONTENT";
        throw err;
      }

      const url = cfg.apiBaseUrl + path;
      const controller = new AbortController();
      const timerId = global.setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await global.fetch(url, Object.assign({}, options, { signal: controller.signal }));
        const rawText = await response.text();
        let data = null;

        if (rawText) {
          try {
            data = JSON.parse(rawText);
          } catch (_parseErr) {
            data = { raw: rawText };
          }
        }

        return {
          ok: response.ok,
          httpStatus: response.status,
          data: data,
          rawText: rawText
        };
      } catch (err) {
        if (err && err.name === "AbortError") {
          const timeoutErr = new Error("Request timed out after " + timeoutMs + " ms waiting for RA6E2 acknowledgement.");
          timeoutErr.code = "TIMEOUT";
          throw timeoutErr;
        }
        const netErr = new Error("Network/CORS error communicating with backend: " + (err && err.message ? err.message : "Unknown error"));
        netErr.code = "NETWORK_ERROR";
        throw netErr;
      } finally {
        global.clearTimeout(timerId);
      }
    }

    /**
     * Transmits an SOS request and requires explicit RA6E2 acknowledgement validation.
     * Expected payload:
     *   { request_id, message_code, message_type, source }
     * Expected genuine ACK response:
     *   { request_id, status: "received", device: "RA6E2", message_type }
     */
    async sendSos(payload) {
      const cfg = this._getConfig();
      const res = await this._fetchJson(
        "/api/sos",
        {
          method: "POST",
          headers: this._buildHeaders(true),
          body: JSON.stringify(payload)
        },
        cfg.sosTimeoutMs
      );

      const body = res.data && typeof res.data === "object" ? res.data : {};
      const da16600Received = Boolean(
        body.da16600_received === true ||
        (res.ok && body.device === "RA6E2" && body.status === "received")
      );
      const ra6e2Received = Boolean(
        body.ra6e2_received === true ||
        (res.ok && body.device === "RA6E2" && body.status === "received")
      );
      const genuineAck = Boolean(
        res.ok &&
        body.status === "received" &&
        body.device === "RA6E2" &&
        body.request_id === payload.request_id
      );

      return {
        httpOk: res.ok,
        httpStatus: res.httpStatus,
        da16600Received: da16600Received,
        ra6e2Received: ra6e2Received,
        genuineAck: genuineAck,
        body: body,
        rawText: res.rawText
      };
    }

    async fetchStatus() {
      const cfg = this._getConfig();
      const pollTimeout = Math.min(cfg.sosTimeoutMs || 5000, 5000);
      return this._fetchJson(
        "/api/status",
        {
          method: "GET",
          headers: this._buildHeaders(false)
        },
        pollTimeout
      );
    }
  }

  global.HardwareApiClient = HardwareApiClient;
})(window);
