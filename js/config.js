/**
 * Runtime session & protocol constants for UAV SOS Rescue Digital Twin & GCS.
 * Security: No Wi-Fi SSIDs, passwords, or private API secrets are stored in repo code.
 */
(function (global) {
  "use strict";

  const STORAGE_KEY_SESSION = "uav_gcs_session_v2";
  const STORAGE_KEY_SOS_LOG = "uav_gcs_sos_history_v2";

  const SOS_MESSAGES = Object.freeze({
    0: Object.freeze({ code: 0, type: "EMERGENCY", priority: "HIGHEST" }),
    1: Object.freeze({ code: 1, type: "MEDICINE", priority: "URGENT" }),
    2: Object.freeze({ code: 2, type: "BASIC AMENITIES", priority: "STANDARD" })
  });

  function detectDefaultDeviceType() {
    const mobileUa = typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    const narrow = global.matchMedia && global.matchMedia("(max-width: 900px)").matches;
    return (mobileUa || narrow) ? "MOBILE" : "LAPTOP";
  }

  function makeDeviceId() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") {
      return "DEV-" + global.crypto.randomUUID().slice(0, 8).toUpperCase();
    }
    return "DEV-" + Math.random().toString(36).slice(2, 10).toUpperCase();
  }

  function normalizeBaseUrl(rawUrl) {
    if (typeof rawUrl !== "string") return "";
    return rawUrl.trim().replace(/\/+$/, "");
  }

  function loadSession() {
    const defType = detectDefaultDeviceType();
    const defaults = {
      deviceId: makeDeviceId(),
      deviceType: defType,
      deviceName: defType === "MOBILE" ? "Mobile-GCS" : "Laptop-GCS",
      apiBaseUrl: "",
      apiToken: ""
    };

    try {
      const raw = global.localStorage.getItem(STORAGE_KEY_SESSION);
      if (!raw) {
        global.localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(defaults));
        return defaults;
      }
      const parsed = JSON.parse(raw);
      return {
        deviceId: typeof parsed.deviceId === "string" && parsed.deviceId ? parsed.deviceId : defaults.deviceId,
        deviceType: parsed.deviceType === "MOBILE" ? "MOBILE" : "LAPTOP",
        deviceName: typeof parsed.deviceName === "string" && parsed.deviceName.trim() ? parsed.deviceName.trim() : defaults.deviceName,
        apiBaseUrl: normalizeBaseUrl(parsed.apiBaseUrl),
        apiToken: typeof parsed.apiToken === "string" ? parsed.apiToken : ""
      };
    } catch (_err) {
      return defaults;
    }
  }

  function saveSession(next) {
    const cur = loadSession();
    const updated = {
      deviceId: cur.deviceId,
      deviceType: next.deviceType === "MOBILE" ? "MOBILE" : "LAPTOP",
      deviceName: (next.deviceName || cur.deviceName || "Operator").trim().slice(0, 32),
      apiBaseUrl: normalizeBaseUrl(next.apiBaseUrl),
      apiToken: typeof next.apiToken === "string" ? next.apiToken.trim() : ""
    };
    global.localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(updated));
    return updated;
  }

  global.GcsConfig = Object.freeze({
    STORAGE_KEY_SOS_LOG,
    SOS_MESSAGES,
    loadSession,
    saveSession
  });
})(window);
