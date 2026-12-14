/**
 * UAV Patient SOS & Rescue Communication Dashboard Controller.
 * Strictly separates UI button clicks, HTTP transmission, DA16600MOD reception,
 * RA6E2 reception, and genuine RA6E2 application acknowledgement.
 */
(function (global) {
  "use strict";

  const MAX_HISTORY_ENTRIES = 50;

  let currentConfig = global.UavConfig.loadConfig();
  const apiClient = new global.HardwareApiClient(() => currentConfig);

  let isRequestPending = false;
  let pollTimerId = null;
  let eventHistory = loadHistory();

  /* DOM Cache */
  const el = {
    systemStatusPill: document.getElementById("systemStatusPill"),
    systemStatusText: document.getElementById("systemStatusText"),
    networkStatusPill: document.getElementById("networkStatusPill"),
    networkStatusText: document.getElementById("networkStatusText"),
    currentDateTime: document.getElementById("currentDateTime"),
    endpointBanner: document.getElementById("endpointBanner"),
    endpointBannerText: document.getElementById("endpointBannerText"),

    sosButtons: Array.from(document.querySelectorAll(".sos-btn")),
    activeRequestId: document.getElementById("activeRequestId"),
    latestRequestStatus: document.getElementById("latestRequestStatus"),
    lastRequestTimestamp: document.getElementById("lastRequestTimestamp"),
    rawResponsePre: document.getElementById("rawResponsePre"),

    stepItems: [1, 2, 3, 4, 5].map((n) => document.querySelector('.step-item[data-step="' + n + '"]')),
    stepDetails: [1, 2, 3, 4, 5].map((n) => document.getElementById("stepDetail" + n)),

    hwWifiChip: document.getElementById("hwWifiChip"),
    hwUartChip: document.getElementById("hwUartChip"),
    hwRa6e2Chip: document.getElementById("hwRa6e2Chip"),
    hwNrfInitChip: document.getElementById("hwNrfInitChip"),
    hwNrfRxChip: document.getElementById("hwNrfRxChip"),
    hwNrfRxDetail: document.getElementById("hwNrfRxDetail"),

    mpuConnChip: document.getElementById("mpuConnChip"),
    mpuAx: document.getElementById("mpuAx"),
    mpuAy: document.getElementById("mpuAy"),
    mpuAz: document.getElementById("mpuAz"),
    mpuGx: document.getElementById("mpuGx"),
    mpuGy: document.getElementById("mpuGy"),
    mpuGz: document.getElementById("mpuGz"),
    mpuRoll: document.getElementById("mpuRoll"),
    mpuPitch: document.getElementById("mpuPitch"),
    mpuYaw: document.getElementById("mpuYaw"),

    uavArmedChip: document.getElementById("uavArmedChip"),
    motor1Status: document.getElementById("motor1Status"),
    motor2Status: document.getElementById("motor2Status"),
    motor3Status: document.getElementById("motor3Status"),
    motor4Status: document.getElementById("motor4Status"),
    escStatus: document.getElementById("escStatus"),
    armedStatus: document.getElementById("armedStatus"),
    batteryVoltage: document.getElementById("batteryVoltage"),
    uavWifiStatus: document.getElementById("uavWifiStatus"),

    historyTableBody: document.getElementById("historyTableBody"),
    clearHistoryBtn: document.getElementById("clearHistoryBtn"),
    refreshTelemetryBtn: document.getElementById("refreshTelemetryBtn"),
    lastPollFooter: document.getElementById("lastPollFooter"),

    openConfigBtn: document.getElementById("openConfigBtn"),
    bannerConfigBtn: document.getElementById("bannerConfigBtn"),
    configModal: document.getElementById("configModal"),
    closeConfigBtn: document.getElementById("closeConfigBtn"),
    cancelConfigBtn: document.getElementById("cancelConfigBtn"),
    disconnectConfigBtn: document.getElementById("disconnectConfigBtn"),
    configForm: document.getElementById("configForm"),
    cfgApiBaseUrl: document.getElementById("cfgApiBaseUrl"),
    cfgApiToken: document.getElementById("cfgApiToken"),
    cfgTimeoutMs: document.getElementById("cfgTimeoutMs"),
    cfgPollMs: document.getElementById("cfgPollMs")
  };

  /* --------------------------------------------------------------------------
     Utilities
     -------------------------------------------------------------------------- */

  function generateUniqueRequestId() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") {
      return "SOS-" + global.crypto.randomUUID().slice(0, 12).toUpperCase();
    }
    const ts = Date.now().toString(36).toUpperCase();
    const rand = Math.floor(Math.random() * 0xfffff).toString(36).toUpperCase().padStart(4, "0");
    return "SOS-" + ts + "-" + rand;
  }

  function detectClientSource() {
    const isTouchOrNarrow =
      (global.matchMedia && global.matchMedia("(max-width: 768px)").matches) ||
      (typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent));
    return isTouchOrNarrow ? "MOBILE_DASHBOARD" : "LAPTOP_DASHBOARD";
  }

  function formatTimestamp(date) {
    const d = date instanceof Date ? date : new Date(date);
    return d.toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    });
  }

  function setChip(node, state, text) {
    if (!node) return;
    node.setAttribute("data-state", state);
    node.textContent = text;
  }

  function formatNumeric(val, unit, decimals) {
    if (typeof val !== "number" || !Number.isFinite(val)) {
      return null;
    }
    return val.toFixed(decimals) + (unit ? " " + unit : "");
  }

  function loadHistory() {
    try {
      const raw = global.localStorage.getItem(global.UavConfig.STORAGE_KEY_HISTORY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.slice(0, MAX_HISTORY_ENTRIES) : [];
    } catch (_err) {
      return [];
    }
  }

  function saveHistory() {
    try {
      global.localStorage.setItem(
        global.UavConfig.STORAGE_KEY_HISTORY,
        JSON.stringify(eventHistory.slice(0, MAX_HISTORY_ENTRIES))
      );
    } catch (_err) {
      /* Ignore storage quota issues */
    }
  }

  /* --------------------------------------------------------------------------
     5-Stage Pipeline Rendering
     -------------------------------------------------------------------------- */

  function setPipelineStep(stepNumber, state, detail) {
    const idx = stepNumber - 1;
    const item = el.stepItems[idx];
    const detailNode = el.stepDetails[idx];
    if (item) item.setAttribute("data-state", state);
    if (detailNode) detailNode.textContent = detail;
  }

  function resetPipeline() {
    setPipelineStep(1, "idle", "Waiting for operator");
    setPipelineStep(2, "idle", "Idle");
    setPipelineStep(3, "idle", "Unverified");
    setPipelineStep(4, "idle", "Unverified");
    setPipelineStep(5, "idle", "Awaiting confirmation");
  }

  function setButtonsDisabled(disabled, activeCode) {
    el.sosButtons.forEach((btn) => {
      btn.disabled = disabled;
      const code = Number(btn.getAttribute("data-code"));
      btn.classList.toggle("is-active", disabled && code === activeCode);
    });
  }

  /* --------------------------------------------------------------------------
     SOS Event History Rendering
     -------------------------------------------------------------------------- */

  function addOrUpdateHistory(entry) {
    const existingIdx = eventHistory.findIndex((item) => item.request_id === entry.request_id);
    if (existingIdx >= 0) {
      eventHistory[existingIdx] = entry;
    } else {
      eventHistory.unshift(entry);
      if (eventHistory.length > MAX_HISTORY_ENTRIES) {
        eventHistory.length = MAX_HISTORY_ENTRIES;
      }
    }
    saveHistory();
    renderHistory();
  }

  function renderHistory() {
    const tbody = el.historyTableBody;
    tbody.textContent = "";

    if (eventHistory.length === 0) {
      const tr = document.createElement("tr");
      tr.className = "empty-row";
      const td = document.createElement("td");
      td.colSpan = 5;
      td.textContent = "No SOS requests recorded yet.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    eventHistory.forEach((item) => {
      const tr = document.createElement("tr");

      const tdId = document.createElement("td");
      tdId.className = "mono";
      tdId.textContent = item.request_id;

      const tdType = document.createElement("td");
      tdType.textContent = item.message_type + " (Code " + item.message_code + ")";

      const tdTime = document.createElement("td");
      tdTime.className = "mono";
      tdTime.textContent = item.timestamp;

      const tdTx = document.createElement("td");
      const txChip = document.createElement("span");
      txChip.className = "status-chip";
      txChip.setAttribute("data-state", item.txState || "unknown");
      txChip.textContent = item.txStatus;
      tdTx.appendChild(txChip);

      const tdAck = document.createElement("td");
      const ackChip = document.createElement("span");
      ackChip.className = "status-chip";
      ackChip.setAttribute("data-state", item.ackState || "unknown");
      ackChip.textContent = item.ackStatus;
      tdAck.appendChild(ackChip);

      tr.appendChild(tdId);
      tr.appendChild(tdType);
      tr.appendChild(tdTime);
      tr.appendChild(tdTx);
      tr.appendChild(tdAck);
      tbody.appendChild(tr);
    });
  }

  /* --------------------------------------------------------------------------
     SOS Transmission Flow
     -------------------------------------------------------------------------- */

  async function handleSosClick(rawCode) {
    if (isRequestPending) {
      return;
    }

    const spec = global.UavConfig.SOS_MESSAGES[Number(rawCode)];
    if (!spec) {
      el.latestRequestStatus.textContent = "Blocked invalid SOS message code.";
      return;
    }

    const requestId = generateUniqueRequestId();
    const clickTimeStr = formatTimestamp(new Date());
    const payload = {
      request_id: requestId,
      message_code: spec.code,
      message_type: spec.type,
      source: detectClientSource()
    };

    isRequestPending = true;
    setButtonsDisabled(true, spec.code);

    el.activeRequestId.textContent = "REQ: " + requestId;
    el.lastRequestTimestamp.textContent = clickTimeStr;
    el.latestRequestStatus.textContent = "Pending — " + spec.type + " selected; awaiting RA6E2 acknowledgement...";
    el.rawResponsePre.textContent = "Transmitting to POST /api/sos ...\n" + JSON.stringify(payload, null, 2);

    /* Stage 1: Dashboard button clicked */
    resetPipeline();
    setPipelineStep(1, "done", spec.type + " (Code " + spec.code + ")");

    addOrUpdateHistory({
      request_id: requestId,
      message_code: spec.code,
      message_type: spec.type,
      timestamp: clickTimeStr,
      txStatus: "Button Clicked",
      txState: "warn",
      ackStatus: "Pending",
      ackState: "warn"
    });

    if (!apiClient.isConfigured()) {
      setPipelineStep(2, "failed", "NOT CONNECTED (no endpoint)");
      setPipelineStep(3, "failed", "Not reached");
      setPipelineStep(4, "failed", "Not reached");
      setPipelineStep(5, "failed", "No RA6E2 ACK");
      el.latestRequestStatus.textContent = "Failed: Backend endpoint NOT CONNECTED. Configure Endpoint Setup first.";
      el.rawResponsePre.textContent = "Transmission aborted: No backend API base URL configured.";
      addOrUpdateHistory({
        request_id: requestId,
        message_code: spec.code,
        message_type: spec.type,
        timestamp: clickTimeStr,
        txStatus: "Failed (Not Connected)",
        txState: "err",
        ackStatus: "No ACK",
        ackState: "err"
      });
      isRequestPending = false;
      setButtonsDisabled(false, null);
      return;
    }

    /* Stage 2: HTTP request sent */
    setPipelineStep(2, "active", "POST /api/sos sent...");
    setPipelineStep(3, "active", "Awaiting DA16600MOD...");
    setPipelineStep(4, "active", "Awaiting RA6E2...");
    setPipelineStep(5, "active", "Awaiting RA6E2 ACK...");

    addOrUpdateHistory({
      request_id: requestId,
      message_code: spec.code,
      message_type: spec.type,
      timestamp: clickTimeStr,
      txStatus: "HTTP Request Sent",
      txState: "warn",
      ackStatus: "Waiting for RA6E2",
      ackState: "warn"
    });

    try {
      const result = await apiClient.sendSos(payload);
      el.rawResponsePre.textContent = result.rawText
        ? (typeof result.body === "object" ? JSON.stringify(result.body, null, 2) : result.rawText)
        : "HTTP " + result.httpStatus + " (empty response body)";

      setPipelineStep(2, "done", "HTTP " + result.httpStatus);

      /* Stage 3: DA16600MOD received */
      if (result.da16600Received) {
        setPipelineStep(3, "done", "DA16600MOD confirmed");
      } else {
        setPipelineStep(3, "failed", "DA16600MOD did not confirm");
      }

      /* Stage 4: RA6E2 received */
      if (result.ra6e2Received) {
        setPipelineStep(4, "done", "UART SCI9 delivered");
      } else {
        setPipelineStep(4, "failed", "RA6E2 did not confirm");
      }

      /* Stage 5: Genuine RA6E2 application ACK */
      if (result.genuineAck) {
        setPipelineStep(5, "done", "RA6E2 ACK (" + result.body.message_type + ")");
        el.latestRequestStatus.textContent =
          "SUCCESS — RA6E2 acknowledged " + spec.type + " (" + requestId + ")";
        addOrUpdateHistory({
          request_id: requestId,
          message_code: spec.code,
          message_type: spec.type,
          timestamp: clickTimeStr,
          txStatus: "Delivered (DA16600MOD -> RA6E2)",
          txState: "ok",
          ackStatus: "ACK Received (RA6E2)",
          ackState: "ok"
        });
      } else {
        const errDetail =
          (result.body && (result.body.error || result.body.message)) ||
          "No valid RA6E2 application ACK (HTTP " + result.httpStatus + ")";
        setPipelineStep(5, "failed", errDetail);
        el.latestRequestStatus.textContent = "FAILED — " + errDetail;
        addOrUpdateHistory({
          request_id: requestId,
          message_code: spec.code,
          message_type: spec.type,
          timestamp: clickTimeStr,
          txStatus: result.da16600Received ? "DA16600MOD RX (Incomplete)" : "HTTP " + result.httpStatus + " Error",
          txState: "err",
          ackStatus: "No RA6E2 ACK",
          ackState: "err"
        });
      }
    } catch (err) {
      const isTimeout = err && err.code === "TIMEOUT";
      const isMixed = err && err.code === "MIXED_CONTENT";
      const msg = err && err.message ? err.message : "Connection failure";

      if (isMixed) {
        setPipelineStep(2, "failed", "Blocked by HTTPS Mixed Content");
      } else if (isTimeout) {
        setPipelineStep(2, "done", "HTTP Sent (Timed Out)");
      } else {
        setPipelineStep(2, "failed", "Connection failed");
      }

      setPipelineStep(3, "failed", isTimeout ? "Timed out waiting" : "Unreachable");
      setPipelineStep(4, "failed", isTimeout ? "No RA6E2 response" : "Unreachable");
      setPipelineStep(5, "failed", isTimeout ? "ACK Timeout" : "Failed");

      el.latestRequestStatus.textContent = (isTimeout ? "TIMEOUT — " : "CONNECTION FAILURE — ") + msg;
      el.rawResponsePre.textContent = msg;

      addOrUpdateHistory({
        request_id: requestId,
        message_code: spec.code,
        message_type: spec.type,
        timestamp: clickTimeStr,
        txStatus: isTimeout ? "Timed Out" : "Connection Failed",
        txState: "err",
        ackStatus: isTimeout ? "ACK Timeout" : "No ACK",
        ackState: "err"
      });
    } finally {
      isRequestPending = false;
      setButtonsDisabled(false, null);
    }
  }

  /* --------------------------------------------------------------------------
     Live Hardware & Telemetry Polling (Zero Fake Values)
     -------------------------------------------------------------------------- */

  function resetTelemetryToUnknown(reasonLabel) {
    setChip(el.hwWifiChip, "unknown", "Unknown");
    setChip(el.hwUartChip, "unknown", "Unknown");
    setChip(el.hwRa6e2Chip, "unknown", "Unknown");
    setChip(el.hwNrfInitChip, "unknown", "Unknown");
    setChip(el.hwNrfRxChip, "unknown", "Unknown");
    el.hwNrfRxDetail.textContent = "Arduino SOS Box RF Link (Unchanged)";

    setChip(el.mpuConnChip, "unknown", "Unknown");
    el.mpuAx.textContent = "--";
    el.mpuAy.textContent = "--";
    el.mpuAz.textContent = "--";
    el.mpuGx.textContent = "--";
    el.mpuGy.textContent = "--";
    el.mpuGz.textContent = "--";
    el.mpuRoll.textContent = "Unavailable";
    el.mpuPitch.textContent = "Unavailable";
    el.mpuYaw.textContent = "Not Implemented";

    setChip(el.uavArmedChip, "unknown", "Unknown");
    el.motor1Status.textContent = "Unknown";
    el.motor2Status.textContent = "Unknown";
    el.motor3Status.textContent = "Unknown";
    el.motor4Status.textContent = "Unknown";
    el.escStatus.textContent = "Unknown";
    el.armedStatus.textContent = "Unknown";
    el.batteryVoltage.textContent = "Not Implemented (No Sensor)";
    el.uavWifiStatus.textContent = reasonLabel || "Unknown";
  }

  function applyHwFlag(chipEl, value, trueLabel, falseLabel) {
    if (value === true || value === "CONNECTED" || value === "OK" || value === "PASS" || value === "INITIALIZED") {
      setChip(chipEl, "ok", trueLabel);
    } else if (value === false || value === "DISCONNECTED" || value === "FAIL" || value === "ERROR") {
      setChip(chipEl, "err", falseLabel);
    } else if (typeof value === "string" && value.trim() && value.toUpperCase() !== "UNKNOWN") {
      setChip(chipEl, "warn", value);
    } else {
      setChip(chipEl, "unknown", "Unknown");
    }
  }

  function renderTelemetryPayload(data) {
    if (!data || typeof data !== "object") {
      resetTelemetryToUnknown("Unknown");
      return;
    }

    const hw = data.hardware || {};
    applyHwFlag(el.hwWifiChip, hw.da16600_wifi, "Connected", "Disconnected");
    applyHwFlag(el.hwUartChip, hw.da16600_uart, "SCI9 Active", "UART Fault");
    applyHwFlag(el.hwRa6e2Chip, hw.ra6e2_connected, "Connected", "Offline");
    applyHwFlag(el.hwNrfInitChip, hw.nrf24_initialized, "Initialized", "Not Initialized");

    if (hw.nrf24_packet_received === true) {
      setChip(el.hwNrfRxChip, "ok", "Packet Received");
      if (hw.nrf24_last_msg) {
        el.hwNrfRxDetail.textContent = "Last RF SOS: " + hw.nrf24_last_msg;
      }
    } else if (hw.nrf24_packet_received === false && hw.nrf24_initialized === true) {
      setChip(el.hwNrfRxChip, "warn", "Listening (No Packet)");
    } else if (hw.nrf24_packet_received === false) {
      setChip(el.hwNrfRxChip, "err", "Unavailable");
    } else {
      setChip(el.hwNrfRxChip, "unknown", "Unknown");
    }

    /* MPU6050 Panel (only real values) */
    const mpu = data.mpu6050 || {};
    applyHwFlag(el.mpuConnChip, mpu.connected, "Connected", "Disconnected");
    el.mpuAx.textContent = formatNumeric(mpu.ax_g, "g", 3) || "--";
    el.mpuAy.textContent = formatNumeric(mpu.ay_g, "g", 3) || "--";
    el.mpuAz.textContent = formatNumeric(mpu.az_g, "g", 3) || "--";
    el.mpuGx.textContent = formatNumeric(mpu.gx_dps, "°/s", 2) || "--";
    el.mpuGy.textContent = formatNumeric(mpu.gy_dps, "°/s", 2) || "--";
    el.mpuGz.textContent = formatNumeric(mpu.gz_dps, "°/s", 2) || "--";
    el.mpuRoll.textContent = formatNumeric(mpu.roll_deg, "°", 1) || "Unavailable";
    el.mpuPitch.textContent = formatNumeric(mpu.pitch_deg, "°", 1) || "Unavailable";
    el.mpuYaw.textContent = formatNumeric(mpu.yaw_deg, "°", 1) || "Not Implemented";

    /* UAV Status Panel (only real values) */
    const uav = data.uav || {};
    const motors = Array.isArray(uav.motors) ? uav.motors : [];
    el.motor1Status.textContent = motors[0] || "Unknown";
    el.motor2Status.textContent = motors[1] || "Unknown";
    el.motor3Status.textContent = motors[2] || "Unknown";
    el.motor4Status.textContent = motors[3] || "Unknown";
    el.escStatus.textContent = uav.esc_status || "Unknown";

    if (uav.armed === false) {
      el.armedStatus.textContent = "DISARMED (Safety Lock)";
      setChip(el.uavArmedChip, "ok", "DISARMED");
    } else if (uav.armed === true) {
      el.armedStatus.textContent = "ARMED";
      setChip(el.uavArmedChip, "err", "ARMED");
    } else {
      el.armedStatus.textContent = "Unknown";
      setChip(el.uavArmedChip, "unknown", "Unknown");
    }

    if (typeof uav.battery_voltage === "number" && Number.isFinite(uav.battery_voltage)) {
      el.batteryVoltage.textContent = uav.battery_voltage.toFixed(2) + " V";
    } else {
      el.batteryVoltage.textContent = uav.battery_status || "Not Implemented (No Sensor)";
    }

    el.uavWifiStatus.textContent = uav.wifi_status || (hw.da16600_wifi === true ? "Connected" : "Unknown");
  }

  async function pollBackendStatus() {
    const browserOnline = typeof navigator !== "undefined" ? navigator.onLine : true;

    if (!apiClient.isConfigured()) {
      el.systemStatusPill.setAttribute("data-state", "disconnected");
      el.systemStatusText.textContent = "NOT CONNECTED";
      el.networkStatusPill.setAttribute("data-state", browserOnline ? "pending" : "error");
      el.networkStatusText.textContent = browserOnline ? "Wi-Fi OK • Endpoint Unconfigured" : "Browser Offline";
      el.endpointBanner.hidden = false;
      el.endpointBanner.classList.remove("is-error");
      el.endpointBannerText.innerHTML =
        "No backend communication endpoint is configured. Click <strong>Endpoint Setup</strong> to connect to your DA16600MOD / RA6E2 HTTP bridge. No simulated responses will be generated.";
      resetTelemetryToUnknown("Unknown");
      return;
    }

    if (!browserOnline) {
      el.systemStatusPill.setAttribute("data-state", "error");
      el.systemStatusText.textContent = "BROWSER OFFLINE";
      el.networkStatusPill.setAttribute("data-state", "error");
      el.networkStatusText.textContent = "No Network";
      return;
    }

    try {
      const res = await apiClient.fetchStatus();
      el.lastPollFooter.textContent = "Last telemetry poll: " + formatTimestamp(new Date());

      if (!res.ok || !res.data) {
        el.systemStatusPill.setAttribute("data-state", "error");
        el.systemStatusText.textContent = "BACKEND ERROR (" + res.httpStatus + ")";
        el.networkStatusPill.setAttribute("data-state", "degraded");
        el.networkStatusText.textContent = "Bridge HTTP " + res.httpStatus;
        el.endpointBanner.hidden = false;
        el.endpointBanner.classList.add("is-error");
        el.endpointBannerText.textContent =
          "Backend returned HTTP " + res.httpStatus + ". Hardware status remains Unknown until live RA6E2 telemetry arrives.";
        resetTelemetryToUnknown("Unknown");
        return;
      }

      const ra6e2Online = Boolean(res.data.hardware && res.data.hardware.ra6e2_connected === true);
      el.systemStatusPill.setAttribute("data-state", ra6e2Online ? "online" : "degraded");
      el.systemStatusText.textContent = ra6e2Online ? "ONLINE — RA6E2 LINKED" : "BRIDGE ONLINE • RA6E2 UNLINKED";
      el.networkStatusPill.setAttribute("data-state", "online");
      el.networkStatusText.textContent = "Backend Connected";
      el.endpointBanner.hidden = true;
      renderTelemetryPayload(res.data);
    } catch (err) {
      el.lastPollFooter.textContent = "Last telemetry poll failed: " + formatTimestamp(new Date());
      el.systemStatusPill.setAttribute("data-state", "disconnected");
      el.systemStatusText.textContent = "BACKEND UNREACHABLE";
      el.networkStatusPill.setAttribute("data-state", "error");
      el.networkStatusText.textContent = "Endpoint Unreachable";
      el.endpointBanner.hidden = false;
      el.endpointBanner.classList.add("is-error");
      el.endpointBannerText.textContent = err && err.message ? err.message : "Cannot reach backend endpoint.";
      resetTelemetryToUnknown("Unknown");
    }
  }

  function restartPolling() {
    if (pollTimerId !== null) {
      global.clearInterval(pollTimerId);
    }
    pollBackendStatus();
    pollTimerId = global.setInterval(pollBackendStatus, currentConfig.statusPollMs);
  }

  /* --------------------------------------------------------------------------
     Modal & Event Listeners
     -------------------------------------------------------------------------- */

  function openConfigModal() {
    el.cfgApiBaseUrl.value = currentConfig.apiBaseUrl;
    el.cfgApiToken.value = currentConfig.apiToken;
    el.cfgTimeoutMs.value = String(currentConfig.sosTimeoutMs);
    el.cfgPollMs.value = String(currentConfig.statusPollMs);
    el.configModal.hidden = false;
    el.cfgApiBaseUrl.focus();
  }

  function closeConfigModal() {
    el.configModal.hidden = true;
  }

  function updateClock() {
    el.currentDateTime.textContent = formatTimestamp(new Date());
  }

  function bindEvents() {
    el.sosButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        handleSosClick(btn.getAttribute("data-code"));
      });
    });

    el.refreshTelemetryBtn.addEventListener("click", () => {
      pollBackendStatus();
    });

    el.clearHistoryBtn.addEventListener("click", () => {
      eventHistory = [];
      saveHistory();
      renderHistory();
    });

    el.openConfigBtn.addEventListener("click", openConfigModal);
    el.bannerConfigBtn.addEventListener("click", openConfigModal);
    el.closeConfigBtn.addEventListener("click", closeConfigModal);
    el.cancelConfigBtn.addEventListener("click", closeConfigModal);

    el.configModal.addEventListener("click", (evt) => {
      if (evt.target === el.configModal) {
        closeConfigModal();
      }
    });

    el.disconnectConfigBtn.addEventListener("click", () => {
      currentConfig = global.UavConfig.clearConfig();
      closeConfigModal();
      restartPolling();
    });

    el.configForm.addEventListener("submit", (evt) => {
      evt.preventDefault();
      currentConfig = global.UavConfig.saveConfig({
        apiBaseUrl: el.cfgApiBaseUrl.value,
        apiToken: el.cfgApiToken.value,
        sosTimeoutMs: el.cfgTimeoutMs.value,
        statusPollMs: el.cfgPollMs.value
      });
      closeConfigModal();
      restartPolling();
    });

    global.addEventListener("online", pollBackendStatus);
    global.addEventListener("offline", pollBackendStatus);
  }

  /* --------------------------------------------------------------------------
     Init
     -------------------------------------------------------------------------- */

  updateClock();
  global.setInterval(updateClock, 1000);
  renderHistory();
  resetPipeline();
  resetTelemetryToUnknown("Unknown");
  bindEvents();
  restartPolling();
})(window);
