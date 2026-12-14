/**
 * Runtime configuration and protocol constants for UAV Patient SOS Dashboard.
 * IMPORTANT: Never commit Wi-Fi credentials, passwords, or private API tokens here.
 */
(function (global) {
  "use strict";

  const STORAGE_KEY_CONFIG = "uav_sos_dashboard_config_v1";
  const STORAGE_KEY_HISTORY = "uav_sos_event_history_v1";

  const SOS_MESSAGES = Object.freeze({
    0: Object.freeze({ code: 0, type: "EMERGENCY", label: "EMERGENCY" }),
    1: Object.freeze({ code: 1, type: "MEDICINE", label: "MEDICINE" }),
    2: Object.freeze({ code: 2, type: "BASIC NEEDS", label: "BASIC NEEDS" })
  });

  const DEFAULT_CONFIG = Object.freeze({
    apiBaseUrl: "",
    apiToken: "",
    sosTimeoutMs: 8000,
    statusPollMs: 3000
  });

  function normalizeBaseUrl(rawUrl) {
    if (typeof rawUrl !== "string") {
      return "";
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      return "";
    }
    return trimmed.replace(/\/+$/, "");
  }

  function clampNumber(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function loadConfig() {
    try {
      const raw = global.localStorage.getItem(STORAGE_KEY_CONFIG);
      if (!raw) {
        return Object.assign({}, DEFAULT_CONFIG);
      }
      const parsed = JSON.parse(raw);
      return {
        apiBaseUrl: normalizeBaseUrl(parsed.apiBaseUrl),
        apiToken: typeof parsed.apiToken === "string" ? parsed.apiToken : "",
        sosTimeoutMs: clampNumber(parsed.sosTimeoutMs, 1500, 30000, DEFAULT_CONFIG.sosTimeoutMs),
        statusPollMs: clampNumber(parsed.statusPollMs, 1000, 60000, DEFAULT_CONFIG.statusPollMs)
      };
    } catch (_err) {
      return Object.assign({}, DEFAULT_CONFIG);
    }
  }

  function saveConfig(nextCfg) {
    const sanitized = {
      apiBaseUrl: normalizeBaseUrl(nextCfg.apiBaseUrl),
      apiToken: typeof nextCfg.apiToken === "string" ? nextCfg.apiToken.trim() : "",
      sosTimeoutMs: clampNumber(nextCfg.sosTimeoutMs, 1500, 30000, DEFAULT_CONFIG.sosTimeoutMs),
      statusPollMs: clampNumber(nextCfg.statusPollMs, 1000, 60000, DEFAULT_CONFIG.statusPollMs)
    };
    global.localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(sanitized));
    return sanitized;
  }

  function clearConfig() {
    global.localStorage.removeItem(STORAGE_KEY_CONFIG);
    return Object.assign({}, DEFAULT_CONFIG);
  }

  global.UavConfig = Object.freeze({
    STORAGE_KEY_HISTORY,
    SOS_MESSAGES,
    DEFAULT_CONFIG,
    normalizeBaseUrl,
    loadConfig,
    saveConfig,
    clearConfig
  });
})(window);
