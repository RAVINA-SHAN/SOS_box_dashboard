/**
 * UAV SOS Rescue Digital Twin & Wi-Fi GCS Frontend Controller (4-Page Layout: Flight, Twin, SOS, Status).
 */
(function (global) {
  "use strict";

  let session = global.GcsConfig.loadSession();
  const api = new global.GcsApiClient(() => session);

  let latestState = null;
  let cmdSeq = 0;
  let sosPending = false;
  let flightPending = false;
  let sosHistory = loadSosHistory();

  const el = {
    navButtons: Array.from(document.querySelectorAll("[data-page]")),
    pages: {
      flight: document.getElementById("page-flight"),
      twin: document.getElementById("page-twin"),
      sos: document.getElementById("page-sos"),
      system: document.getElementById("page-system")
    },

    backendConfigBanner: document.getElementById("backendConfigBanner"),
    bannerOpenConfigBtn: document.getElementById("bannerOpenConfigBtn"),

    sidebarDeviceLabel: document.getElementById("sidebarDeviceLabel"),
    sidebarOwnerLabel: document.getElementById("sidebarOwnerLabel"),
    pillWs: document.getElementById("pillWs"),
    pillTcp: document.getElementById("pillTcp"),
    pillOwner: document.getElementById("pillOwner"),
    topOwnerText: document.getElementById("topOwnerText"),
    topClock: document.getElementById("topClock"),

    fullTwinHost: document.getElementById("fullTwinHost"),
    twinDemoSpinToggle: document.getElementById("twinDemoSpinToggle"),
    componentSelectorList: document.getElementById("componentSelectorList"),
    inspName: document.getElementById("inspName"),
    inspStatus: document.getElementById("inspStatus"),
    inspDesc: document.getElementById("inspDesc"),
    inspMetrics: document.getElementById("inspMetrics"),

    fcOwnerChip: document.getElementById("fcOwnerChip"),
    fcOwnerDetail: document.getElementById("fcOwnerDetail"),
    fcSelfLabel: document.getElementById("fcSelfLabel"),
    btnReqControl: document.getElementById("btnReqControl"),
    btnHandoverControl: document.getElementById("btnHandoverControl"),
    btnReleaseControl: document.getElementById("btnReleaseControl"),
    fcButtons: Array.from(document.querySelectorAll("[data-fc-cmd]")),
    fcCmdStateChip: document.getElementById("fcCmdStateChip"),
    fcModeVal: document.getElementById("fcModeVal"),
    fcLastCmdVal: document.getElementById("fcLastCmdVal"),
    fcTargetAltVal: document.getElementById("fcTargetAltVal"),
    fcActualAltVal: document.getElementById("fcActualAltVal"),
    fcRollVal: document.getElementById("fcRollVal"),
    fcPitchVal: document.getElementById("fcPitchVal"),
    fcYawVal: document.getElementById("fcYawVal"),
    fcBatteryVal: document.getElementById("fcBatteryVal"),
    fcSignalVal: document.getElementById("fcSignalVal"),
    fcStateVal: document.getElementById("fcStateVal"),
    fcLifecycleText: document.getElementById("fcLifecycleText"),
    fcAckRawPre: document.getElementById("fcAckRawPre"),

    sosButtons: Array.from(document.querySelectorAll("[data-sos-code]")),
    sosHeaderChip: document.getElementById("sosHeaderChip"),
    sosStages: Array.from(document.querySelectorAll(".sos-stage")),
    sosActiveId: document.getElementById("sosActiveId"),
    sosActiveStatus: document.getElementById("sosActiveStatus"),
    sosNrfLast: document.getElementById("sosNrfLast"),
    sosHistoryBody: document.getElementById("sosHistoryBody"),
    btnClearSosHistory: document.getElementById("btnClearSosHistory"),

    sysRa6e2: document.getElementById("sysRa6e2"),
    sysDa16600: document.getElementById("sysDa16600"),
    sysNrf24: document.getElementById("sysNrf24"),
    sysMpu: document.getElementById("sysMpu"),
    sysWifiTcp: document.getElementById("sysWifiTcp"),
    sysBattery: document.getElementById("sysBattery"),
    sysEscMotors: document.getElementById("sysEscMotors"),
    sysAx: document.getElementById("sysAx"),
    sysAy: document.getElementById("sysAy"),
    sysAz: document.getElementById("sysAz"),
    sysGx: document.getElementById("sysGx"),
    sysGy: document.getElementById("sysGy"),
    sysGz: document.getElementById("sysGz"),
    sysRoll: document.getElementById("sysRoll"),
    sysPitch: document.getElementById("sysPitch"),
    sysYaw: document.getElementById("sysYaw"),
    sysLogStream: document.getElementById("sysLogStream"),
    btnClearDiagLogs: document.getElementById("btnClearDiagLogs"),

    openSessionModalBtn: document.getElementById("openSessionModalBtn"),
    sessionModal: document.getElementById("sessionModal"),
    closeSessionModalBtn: document.getElementById("closeSessionModalBtn"),
    cancelSessionBtn: document.getElementById("cancelSessionBtn"),
    sessionForm: document.getElementById("sessionForm"),
    cfgDeviceType: document.getElementById("cfgDeviceType"),
    cfgDeviceName: document.getElementById("cfgDeviceName"),
    cfgBaseUrl: document.getElementById("cfgBaseUrl"),
    cfgApiToken: document.getElementById("cfgApiToken")
  };

  const twin = new global.UavDigitalTwin((compId) => renderInspector(compId));

  function fmtNum(v, unit, dec) {
    if (typeof v !== "number" || !Number.isFinite(v)) return "N/A";
    return v.toFixed(dec) + (unit ? " " + unit : "");
  }

  function setChip(node, state, text) {
    if (!node) return;
    node.setAttribute("data-state", state);
    node.textContent = text;
  }

  function nowIsoShort() {
    return new Date().toLocaleTimeString(undefined, { hour12: false });
  }

  function appendDiagLog(msg) {
    const line = "[" + nowIsoShort() + "] " + msg;
    const prev = el.sysLogStream.textContent === "System initialized. Waiting for backend telemetry..."
      ? []
      : el.sysLogStream.textContent.split("\n");
    prev.unshift(line);
    if (prev.length > 80) prev.length = 80;
    el.sysLogStream.textContent = prev.join("\n");
  }

  function loadSosHistory() {
    try {
      const raw = global.localStorage.getItem(global.GcsConfig.STORAGE_KEY_SOS_LOG);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(0, 40) : [];
    } catch (_e) {
      return [];
    }
  }

  function saveSosHistory() {
    try {
      global.localStorage.setItem(global.GcsConfig.STORAGE_KEY_SOS_LOG, JSON.stringify(sosHistory.slice(0, 40)));
    } catch (_e) {}
  }

  /* --------------------------------------------------------------------------
     Page Switching (4 Pages: flight, twin, sos, system)
     -------------------------------------------------------------------------- */

  function switchPage(pageName) {
    if (!el.pages[pageName]) return;

    Object.keys(el.pages).forEach((key) => {
      el.pages[key].classList.toggle("is-active", key === pageName);
    });

    el.navButtons.forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-page") === pageName);
    });

    if (pageName === "twin") {
      twin.attachTo(el.fullTwinHost);
      twin.resize();
    }
  }

  /* --------------------------------------------------------------------------
     Digital Twin Component Inspector
     -------------------------------------------------------------------------- */

  function buildComponentSelector() {
    el.componentSelectorList.textContent = "";
    global.UavTwinMeta.forEach((comp) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "comp-pill";
      btn.textContent = comp.name;
      btn.setAttribute("data-comp-id", comp.id);
      btn.addEventListener("click", () => twin.selectComponent(comp.id));
      el.componentSelectorList.appendChild(btn);
    });
  }

  function getComponentRealSnapshot(compId) {
    const hw = latestState && latestState.hardware ? latestState.hardware : {};
    const mpu = latestState && latestState.mpu6050 ? latestState.mpu6050 : {};
    const uav = latestState && latestState.uav ? latestState.uav : {};
    const tcpOk = hw.ra6e2_connected === true;

    switch (compId) {
      case "ra6e2":
        return {
          state: tcpOk ? "ok" : "err",
          label: tcpOk ? "CONNECTED" : "OFFLINE",
          rows: [
            ["Controller", tcpOk ? "FPB-RA6E2 Online" : "N/A"],
            ["Mission", (latestState && latestState.mission) || "N/A"]
          ]
        };
      case "da16600":
        return {
          state: hw.da16600_wifi === true ? "ok" : (tcpOk ? "warn" : "neutral"),
          label: hw.da16600_wifi === true ? "CONNECTED" : "N/A",
          rows: [
            ["UART SCI9", hw.da16600_uart === true ? "Active (P109/P110)" : "N/A"],
            ["IP Address", hw.wifi_ip || "N/A"]
          ]
        };
      case "nrf24":
        return {
          state: hw.nrf24_initialized === true ? "ok" : (hw.nrf24_initialized === false ? "err" : "neutral"),
          label: hw.nrf24_initialized === true ? "INITIALIZED" : (hw.nrf24_initialized === false ? "FAULT" : "N/A"),
          rows: [
            ["RF Channel / Rate", "Ch 100 / 250 kbps (NODE1)"],
            ["Last RF SOS", hw.nrf24_last_msg || "None"]
          ]
        };
      case "mpu6050":
        return {
          state: mpu.connected === true ? "ok" : (mpu.connected === false ? "err" : "neutral"),
          label: mpu.connected === true ? "CONNECTED" : (mpu.connected === false ? "DISCONNECTED" : "N/A"),
          rows: [
            ["Accel (g)", fmtNum(mpu.ax_g, "", 2) + " / " + fmtNum(mpu.ay_g, "", 2) + " / " + fmtNum(mpu.az_g, "", 2)],
            ["Roll / Pitch", fmtNum(mpu.roll_deg, "°", 1) + " / " + fmtNum(mpu.pitch_deg, "°", 1)]
          ]
        };
      case "motors":
      case "escs":
      case "propellers":
        return {
          state: uav.armed === true ? "err" : (uav.armed === false ? "ok" : "neutral"),
          label: uav.armed === true ? "ARMED" : (uav.armed === false ? "DISARMED" : "N/A"),
          rows: [
            ["ESC Status", uav.esc_status || "N/A"],
            ["Safety Interlock", uav.armed === false ? "Disarmed / Clamped" : "N/A"]
          ]
        };
      case "battery":
        return {
          state: typeof uav.battery_voltage === "number" ? "ok" : "neutral",
          label: typeof uav.battery_voltage === "number" ? fmtNum(uav.battery_voltage, "V", 2) : "N/A",
          rows: [
            ["Pack", "3S LiPo (11.1V nominal)"],
            ["Sensor Status", uav.battery_status || "N/A (No ADC sensor enabled)"]
          ]
        };
      default:
        return {
          state: tcpOk ? "ok" : "neutral",
          label: tcpOk ? "ACTIVE SYSTEM" : "N/A",
          rows: [
            ["Platform", "F450 Quadcopter"],
            ["Link", tcpOk ? "RA6E2 Connected" : "Offline"]
          ]
        };
    }
  }

  function renderInspector(compId) {
    const meta = global.UavTwinMeta.find((m) => m.id === compId) || global.UavTwinMeta[0];
    Array.from(el.componentSelectorList.children).forEach((btn) => {
      btn.classList.toggle("is-selected", btn.getAttribute("data-comp-id") === meta.id);
    });

    const snap = getComponentRealSnapshot(meta.id);
    el.inspName.textContent = meta.name;
    el.inspDesc.textContent = meta.desc;
    setChip(el.inspStatus, snap.state, snap.label);

    el.inspMetrics.textContent = "";
    snap.rows.forEach(([k, v]) => {
      const row = document.createElement("div");
      row.className = "kv-row";
      const sp = document.createElement("span");
      sp.textContent = k;
      const st = document.createElement("strong");
      st.className = "mono";
      st.textContent = v;
      row.append(sp, st);
      el.inspMetrics.appendChild(row);
    });
  }

  /* --------------------------------------------------------------------------
     SOS Request Dispatch
     -------------------------------------------------------------------------- */

  function setSosStageVisual(activeStage, isFailed) {
    const order = ["Submitted", "Sent to controller", "Acknowledged", "Rescue in progress", "Completed"];
    const activeIdx = order.indexOf(activeStage);
    el.sosStages.forEach((node) => {
      const stage = node.getAttribute("data-stage");
      node.classList.remove("is-done", "is-active", "is-failed");
      if (isFailed) {
        if (stage === "Failed") node.classList.add("is-failed");
        else if (order.indexOf(stage) <= activeIdx) node.classList.add("is-done");
        return;
      }
      const idx = order.indexOf(stage);
      if (idx >= 0 && idx < activeIdx) node.classList.add("is-done");
      else if (idx === activeIdx) node.classList.add(activeStage === "Completed" ? "is-done" : "is-active");
    });
  }

  function renderSosHistory() {
    el.sosHistoryBody.textContent = "";
    if (sosHistory.length === 0) {
      const tr = document.createElement("tr");
      tr.className = "empty-row";
      const td = document.createElement("td");
      td.colSpan = 6;
      td.textContent = "No SOS requests recorded yet.";
      tr.appendChild(td);
      el.sosHistoryBody.appendChild(tr);
      return;
    }

    sosHistory.forEach((item) => {
      const tr = document.createElement("tr");
      [item.request_id, item.message_type, item.source, item.timestamp].forEach((val, idx) => {
        const td = document.createElement("td");
        if (idx === 0 || idx === 3) td.className = "mono";
        td.textContent = val;
        tr.appendChild(td);
      });

      const tdStatus = document.createElement("td");
      const chipSt = document.createElement("span");
      chipSt.className = "chip";
      chipSt.setAttribute("data-state", item.state || "neutral");
      chipSt.textContent = item.status;
      tdStatus.appendChild(chipSt);

      const tdAck = document.createElement("td");
      tdAck.textContent = item.ack_text;

      tr.append(tdStatus, tdAck);
      el.sosHistoryBody.appendChild(tr);
    });
  }

  function upsertSosRecord(rec) {
    const idx = sosHistory.findIndex((x) => x.request_id === rec.request_id);
    if (idx >= 0) sosHistory[idx] = rec;
    else sosHistory.unshift(rec);
    if (sosHistory.length > 40) sosHistory.length = 40;
    saveSosHistory();
    renderSosHistory();
  }

  async function handleSosSubmit(rawCode) {
    if (sosPending) return;
    const spec = global.GcsConfig.SOS_MESSAGES[Number(rawCode)];
    if (!spec) return;

    const reqId = "SOS-" + Date.now().toString(36).toUpperCase() + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
    const ts = nowIsoShort();
    sosPending = true;
    el.sosButtons.forEach((b) => { b.disabled = true; });

    el.sosActiveId.textContent = reqId;
    el.sosActiveStatus.textContent = "Submitted";
    setChip(el.sosHeaderChip, "warn", "Submitted");
    setSosStageVisual("Submitted", false);

    upsertSosRecord({
      request_id: reqId,
      message_type: spec.type,
      source: session.deviceType,
      timestamp: ts,
      status: "Submitted",
      state: "warn",
      ack_text: "Pending"
    });

    try {
      setSosStageVisual("Sent to controller", false);
      el.sosActiveStatus.textContent = "Sent to controller";
      setChip(el.sosHeaderChip, "warn", "Sent to controller");

      const res = await api.sendSos({
        request_id: reqId,
        message_code: spec.code,
        message_type: spec.type,
        source: session.deviceType + "_DASHBOARD"
      });

      const body = res.data || {};
      const validAck = Boolean(
        res.ok &&
        body.device === "RA6E2" &&
        body.request_id === reqId &&
        (body.status === "received" || body.sos_status === "Acknowledged" || body.sos_status === "Rescue in progress")
      );

      if (validAck) {
        const displayStage = body.sos_status || "Acknowledged";
        setSosStageVisual(displayStage, false);
        el.sosActiveStatus.textContent = displayStage;
        setChip(el.sosHeaderChip, "ok", displayStage);
        upsertSosRecord({
          request_id: reqId,
          message_type: spec.type,
          source: session.deviceType,
          timestamp: ts,
          status: displayStage,
          state: "ok",
          ack_text: "RA6E2 Verified"
        });
        appendDiagLog("SOS ACK from RA6E2: " + reqId + " (" + spec.type + ")");
      } else {
        const errMsg = body.error || ("HTTP " + res.status + " without RA6E2 ACK");
        setSosStageVisual("Sent to controller", true);
        el.sosActiveStatus.textContent = "Failed: " + errMsg;
        setChip(el.sosHeaderChip, "err", "Failed");
        upsertSosRecord({
          request_id: reqId,
          message_type: spec.type,
          source: session.deviceType,
          timestamp: ts,
          status: "Failed",
          state: "err",
          ack_text: errMsg
        });
        appendDiagLog("SOS FAILED (" + reqId + "): " + errMsg);
      }
    } catch (err) {
      const msg = err && err.message ? err.message : "Network error";
      setSosStageVisual("Submitted", true);
      el.sosActiveStatus.textContent = "Failed: " + msg;
      setChip(el.sosHeaderChip, "err", "Failed");
      upsertSosRecord({
        request_id: reqId,
        message_type: spec.type,
        source: session.deviceType,
        timestamp: ts,
        status: "Failed",
        state: "err",
        ack_text: msg
      });
      appendDiagLog("SOS ERROR (" + reqId + "): " + msg);
    } finally {
      sosPending = false;
      el.sosButtons.forEach((b) => { b.disabled = false; });
    }
  }

  /* --------------------------------------------------------------------------
     Flight Commands & Control Ownership
     -------------------------------------------------------------------------- */

  function isOwnerSelf() {
    const owner = latestState && latestState.control_ownership ? latestState.control_ownership : null;
    return Boolean(owner && owner.owner_device_id === session.deviceId);
  }

  async function handleFlightCommand(commandName) {
    if (flightPending) return;

    const hw = latestState && latestState.hardware ? latestState.hardware : {};
    if (commandName !== "EMERGENCY_STOP") {
      if (hw.ra6e2_connected !== true) {
        setChip(el.fcCmdStateChip, "err", "Rejected");
        el.fcLifecycleText.textContent = "Blocked: RA6E2 TCP link is OFFLINE.";
        return;
      }
      if (!isOwnerSelf()) {
        setChip(el.fcCmdStateChip, "err", "Rejected");
        el.fcLifecycleText.textContent = "Blocked: This device does not hold flight-control ownership.";
        return;
      }
    }

    cmdSeq += 1;
    const cmdId = "CMD-" + String(cmdSeq).padStart(4, "0");
    const payload = {
      message_type: "FLIGHT_COMMAND",
      command_id: cmdId,
      command: commandName,
      source: session.deviceType,
      device_id: session.deviceId,
      timestamp: new Date().toISOString(),
      sequence_number: cmdSeq
    };

    flightPending = true;
    setChip(el.fcCmdStateChip, "warn", "Transmitting");
    el.fcLastCmdVal.textContent = commandName;
    el.fcLifecycleText.textContent = "Transmitting " + commandName + " (" + cmdId + ") to backend -> RA6E2...";
    el.fcAckRawPre.textContent = JSON.stringify(payload, null, 2);

    try {
      const res = await api.sendFlightCommand(payload);
      const body = res.data || {};
      el.fcAckRawPre.textContent = JSON.stringify(body, null, 2);

      const st = body.status || (res.ok ? "ACCEPTED" : "REJECTED");
      const stLower = String(st).toLowerCase();
      if (st === "EXECUTED" || st === "ACCEPTED") {
        setChip(el.fcCmdStateChip, "ok", st === "EXECUTED" ? "Executed" : "Accepted");
        el.fcLifecycleText.textContent = cmdId + " (" + commandName + "): " + st + " by RA6E2";
      } else if (stLower.includes("time")) {
        setChip(el.fcCmdStateChip, "err", "Timed out");
        el.fcLifecycleText.textContent = cmdId + " (" + commandName + "): Timed out awaiting RA6E2";
      } else {
        setChip(el.fcCmdStateChip, "err", "Rejected");
        el.fcLifecycleText.textContent = cmdId + " (" + commandName + "): Rejected — " + (body.reason || body.error || st);
      }
      appendDiagLog("FLIGHT CMD " + cmdId + " [" + commandName + "] -> " + st + (body.reason ? " (" + body.reason + ")" : ""));
    } catch (err) {
      const isTimeout = err && err.code === "TIMEOUT";
      setChip(el.fcCmdStateChip, "err", isTimeout ? "Timed out" : "Failed");
      el.fcLifecycleText.textContent = cmdId + ": " + (err && err.message ? err.message : "Transmission failed");
    } finally {
      flightPending = false;
    }
  }

  async function handleOwnershipAction(action) {
    try {
      const res = action === "request"
        ? await api.requestControl()
        : action === "release"
          ? await api.releaseControl()
          : await api.handoverControl();

      if (res.data && res.data.control_ownership) {
        if (!latestState) latestState = {};
        latestState.control_ownership = res.data.control_ownership;
        renderState(latestState);
      }
      if (!res.ok) {
        appendDiagLog("Control ownership " + action + " denied: " + ((res.data && res.data.error) || res.status));
      } else {
        appendDiagLog("Control ownership " + action + " succeeded.");
      }
    } catch (err) {
      appendDiagLog("Control ownership error: " + (err && err.message ? err.message : "Network error"));
    }
  }

  /* --------------------------------------------------------------------------
     State Rendering (Zero Fake Values — N/A When Unavailable)
     -------------------------------------------------------------------------- */

  function renderState(state) {
    latestState = state || {};
    twin.updateTelemetry(latestState);

    const hw = latestState.hardware || {};
    const mpu = latestState.mpu6050 || {};
    const uav = latestState.uav || {};
    const own = latestState.control_ownership || {};

    const tcpUp = hw.ra6e2_connected === true;
    el.pillTcp.setAttribute("data-state", tcpUp ? "ok" : "err");
    el.pillTcp.innerHTML = '<span class="dot"></span><span>RA6E2 TCP: <strong id="topTcpText">' + (tcpUp ? "ONLINE" : "OFFLINE") + "</strong></span>";

    const ownerText = own.owner_device_id
      ? (own.owner_device_type + " (" + own.owner_device_name + ")")
      : "NONE";
    const ownerSelf = own.owner_device_id === session.deviceId;
    el.sidebarOwnerLabel.textContent = ownerSelf ? "YOU (" + session.deviceType + ")" : (own.owner_device_type || "NONE");
    el.topOwnerText.textContent = ownerSelf ? "YOU" : (own.owner_device_type || "NONE");
    el.pillOwner.setAttribute("data-state", own.owner_device_id ? (ownerSelf ? "ok" : "warn") : "neutral");
    el.fcOwnerDetail.textContent = ownerText;
    setChip(el.fcOwnerChip, own.owner_device_id ? (ownerSelf ? "ok" : "warn") : "neutral", ownerSelf ? "Control Granted (YOU)" : "Owner: " + (own.owner_device_type || "NONE"));

    const rollStr = fmtNum(mpu.roll_deg, "°", 1);
    const pitchStr = fmtNum(mpu.pitch_deg, "°", 1);
    const yawStr = fmtNum(mpu.yaw_deg, "°", 1);
    const batStr = typeof uav.battery_voltage === "number" ? fmtNum(uav.battery_voltage, "V", 2) : "N/A";

    el.fcModeVal.textContent = uav.flight_mode || "N/A";
    el.fcTargetAltVal.textContent = fmtNum(uav.target_altitude_m, "m", 2);
    el.fcActualAltVal.textContent = fmtNum(uav.actual_altitude_m, "m", 2);
    el.fcRollVal.textContent = rollStr;
    el.fcPitchVal.textContent = pitchStr;
    el.fcYawVal.textContent = yawStr;
    el.fcBatteryVal.textContent = batStr;
    el.fcSignalVal.textContent = tcpUp ? "Wi-Fi + TCP 5000 Online" : "RA6E2 Offline";
    el.fcStateVal.textContent = tcpUp ? (uav.armed === true ? "ARMED" : "DISARMED / READY") : "OFFLINE";

    el.sosNrfLast.textContent = hw.nrf24_last_msg || "N/A";

    setChip(el.sysRa6e2, tcpUp ? "ok" : "err", tcpUp ? "CONNECTED" : "OFFLINE");
    setChip(el.sysDa16600, hw.da16600_wifi === true ? "ok" : (hw.da16600_uart === true ? "warn" : "neutral"),
      hw.da16600_wifi === true ? "WIFI + SCI9 OK" : (hw.da16600_uart === true ? "UART ONLY" : "N/A"));
    setChip(el.sysNrf24, hw.nrf24_initialized === true ? "ok" : (hw.nrf24_initialized === false ? "err" : "neutral"),
      hw.nrf24_initialized === true ? "INITIALIZED" : (hw.nrf24_initialized === false ? "NOT DETECTED" : "N/A"));
    setChip(el.sysMpu, mpu.connected === true ? "ok" : (mpu.connected === false ? "err" : "neutral"),
      mpu.connected === true ? "CONNECTED" : (mpu.connected === false ? "DISCONNECTED" : "N/A"));
    el.sysWifiTcp.textContent = (hw.wifi_ip || "N/A") + " / TCP 5000: " + (tcpUp ? "UP" : "DOWN");
    el.sysBattery.textContent = typeof uav.battery_voltage === "number" ? batStr : (uav.battery_status || "N/A");
    el.sysEscMotors.textContent = uav.esc_status ? (uav.esc_status + (uav.armed === false ? " (Disarmed)" : "")) : "N/A";

    el.sysAx.textContent = fmtNum(mpu.ax_g, "g", 3);
    el.sysAy.textContent = fmtNum(mpu.ay_g, "g", 3);
    el.sysAz.textContent = fmtNum(mpu.az_g, "g", 3);
    el.sysGx.textContent = fmtNum(mpu.gx_dps, "°/s", 2);
    el.sysGy.textContent = fmtNum(mpu.gy_dps, "°/s", 2);
    el.sysGz.textContent = fmtNum(mpu.gz_dps, "°/s", 2);
    el.sysRoll.textContent = rollStr;
    el.sysPitch.textContent = pitchStr;
    el.sysYaw.textContent = yawStr;

    renderInspector(twin.getSelectedComponentId());
  }

  function refreshSessionBadges() {
    el.sidebarDeviceLabel.textContent = session.deviceType;
    el.fcSelfLabel.textContent = session.deviceType + " • " + session.deviceName + " (" + session.deviceId + ")";
    el.backendConfigBanner.hidden = !api.isStaticHostUnconfigured();
  }

  function openSessionModal() {
    el.cfgDeviceType.value = session.deviceType;
    el.cfgDeviceName.value = session.deviceName;
    el.cfgBaseUrl.value = session.apiBaseUrl;
    el.cfgApiToken.value = session.apiToken;
    el.sessionModal.hidden = false;
  }

  function bindEvents() {
    el.navButtons.forEach((btn) => {
      btn.addEventListener("click", () => switchPage(btn.getAttribute("data-page")));
    });

    document.querySelectorAll("[data-twin-cam]").forEach((btn) => {
      btn.addEventListener("click", () => twin.setCameraPreset(btn.getAttribute("data-twin-cam")));
    });

    document.querySelectorAll("[data-twin-zoom]").forEach((btn) => {
      btn.addEventListener("click", () => twin.zoomBy(btn.getAttribute("data-twin-zoom") === "in" ? -0.9 : 0.9));
    });

    el.twinDemoSpinToggle.addEventListener("change", () => {
      twin.setDemoSpin(el.twinDemoSpinToggle.checked);
    });

    el.sosButtons.forEach((btn) => {
      btn.addEventListener("click", () => handleSosSubmit(btn.getAttribute("data-sos-code")));
    });

    el.fcButtons.forEach((btn) => {
      btn.addEventListener("click", () => handleFlightCommand(btn.getAttribute("data-fc-cmd")));
    });

    el.btnReqControl.addEventListener("click", () => handleOwnershipAction("request"));
    el.btnReleaseControl.addEventListener("click", () => handleOwnershipAction("release"));
    el.btnHandoverControl.addEventListener("click", () => handleOwnershipAction("handover"));

    el.btnClearSosHistory.addEventListener("click", () => {
      sosHistory = [];
      saveSosHistory();
      renderSosHistory();
    });

    el.btnClearDiagLogs.addEventListener("click", () => {
      el.sysLogStream.textContent = "Logs cleared.";
    });

    el.openSessionModalBtn.addEventListener("click", openSessionModal);
    el.bannerOpenConfigBtn.addEventListener("click", openSessionModal);

    const closeModal = () => { el.sessionModal.hidden = true; };
    el.closeSessionModalBtn.addEventListener("click", closeModal);
    el.cancelSessionBtn.addEventListener("click", closeModal);
    el.sessionForm.addEventListener("submit", (evt) => {
      evt.preventDefault();
      session = global.GcsConfig.saveSession({
        deviceType: el.cfgDeviceType.value,
        deviceName: el.cfgDeviceName.value,
        apiBaseUrl: el.cfgBaseUrl.value,
        apiToken: el.cfgApiToken.value
      });
      refreshSessionBadges();
      closeModal();
      api.reconnectWebSocket();
      pollOnce();
    });

    global.addEventListener("resize", () => twin.resize());
  }

  async function pollOnce() {
    if (api.isStaticHostUnconfigured()) return;
    try {
      const res = await api.fetchStatus();
      if (res.ok && res.data) {
        renderState(res.data);
      }
    } catch (_e) {}
  }

  function startRealtime() {
    api.connectWebSocket(
      (msg) => {
        if (msg.type === "status_snapshot" && msg.payload) {
          renderState(msg.payload);
        } else if (msg.type === "log" && msg.message) {
          appendDiagLog(msg.message);
        } else if (msg.type === "sos_update" && msg.payload) {
          const p = msg.payload;
          if (p.request_id && p.sos_status) {
            setSosStageVisual(p.sos_status, p.sos_status === "Failed");
            el.sosActiveStatus.textContent = p.sos_status;
            setChip(el.sosHeaderChip, p.sos_status === "Failed" ? "err" : "ok", p.sos_status);
          }
        }
      },
      (wsState) => {
        if (wsState === "open") {
          el.pillWs.setAttribute("data-state", "ok");
          el.pillWs.innerHTML = '<span class="dot"></span><span>WS: <strong id="topWsText">LIVE</strong></span>';
          appendDiagLog("WebSocket live link connected.");
        } else if (wsState === "not_configured") {
          el.pillWs.setAttribute("data-state", "err");
          el.pillWs.innerHTML = '<span class="dot"></span><span>WS: <strong id="topWsText">NOT CONNECTED</strong></span>';
        } else if (wsState === "connecting") {
          el.pillWs.setAttribute("data-state", "warn");
          el.pillWs.innerHTML = '<span class="dot"></span><span>WS: <strong id="topWsText">Connecting</strong></span>';
        } else {
          el.pillWs.setAttribute("data-state", "err");
          el.pillWs.innerHTML = '<span class="dot"></span><span>WS: <strong id="topWsText">Reconnecting</strong></span>';
        }
      }
    );

    pollOnce();
    global.setInterval(pollOnce, 3000);
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  buildComponentSelector();
  refreshSessionBadges();
  renderSosHistory();
  bindEvents();
  switchPage("flight");
  el.topClock.textContent = nowIsoShort();
  global.setInterval(() => { el.topClock.textContent = nowIsoShort(); }, 1000);
  startRealtime();
})(window);
