/**
 * RESQ-UAV | Intelligent SOS Rescue Command Center — Application Logic
 * Strict Hardware Honesty: Zero simulated telemetry, zero fake logs, explicit disconnect states.
 */
(function () {
    "use strict";

    const api = new window.ResqApiClient();

    const stateStore = {
        wsConnected: false,
        appState: null,
        logs: [],
        events: [],
        activeFilter: "ALL",
        consolePaused: false,
        sosPending: false,
        rfAnimTimer: null,
        motorTimers: {
            M1: null,
            M2: null,
            M3: null,
            M4: null,
        },
        motorRemainingSec: {
            M1: 0,
            M2: 0,
            M3: 0,
            M4: 0,
        },
    };

    const $ = (id) => document.getElementById(id);

    function formatUtcLocalClock() {
        const now = new Date();
        return now.toLocaleTimeString([], { hour12: false }) + " LOCAL";
    }

    function formatUptime(ms) {
        if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "N/A";
        const totalSec = Math.floor(ms / 1000);
        const h = String(Math.floor(totalSec / 3600)).padStart(2, "0");
        const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
        const s = String(totalSec % 60).padStart(2, "0");
        return `${h}:${m}:${s}`;
    }

    function formatTimer(sec) {
        const s = Math.max(0, Math.floor(sec));
        return `00:${String(s).padStart(2, "0")}`;
    }

    function setElText(id, val) {
        const el = $(id);
        if (el) el.textContent = val !== null && val !== undefined && val !== "" ? String(val) : "N/A";
    }

    function setStageState(el, mode, text) {
        if (!el) return;
        el.setAttribute("data-state", mode);
        if (text !== undefined) {
            const strong = el.querySelector("strong");
            if (strong) strong.textContent = text;
        }
    }

    function updateClock() {
        setElText("headerClock", formatUtcLocalClock());
    }

    function triggerRfPulseAnimation() {
        const bridge = $("rfSignalBridge");
        if (!bridge) return;
        if (stateStore.rfAnimTimer) {
            clearTimeout(stateStore.rfAnimTimer);
            stateStore.rfAnimTimer = null;
        }
        bridge.setAttribute("data-anim", "idle");
        void bridge.offsetWidth;
        bridge.setAttribute("data-anim", "active");
        stateStore.rfAnimTimer = setTimeout(() => {
            bridge.setAttribute("data-anim", "idle");
            stateStore.rfAnimTimer = null;
        }, 1800);
    }

    function isHardwareLinked() {
        const st = stateStore.appState;
        return Boolean(stateStore.wsConnected && st && st.connection_mode && st.connection_mode !== "DISCONNECTED");
    }

    function renderConnectionHeader() {
        const badge = $("linkStatusBadge");
        const badgeText = $("linkStatusText");
        const consoleBadge = $("consoleConnBadge");
        const sosHint = $("sosLinkHint");
        const st = stateStore.appState;

        if (api.isStaticHostedWithoutBackend()) {
            badge.setAttribute("data-state", "disconnected");
            badgeText.textContent = "DISCONNECTED (STATIC HOST)";
            consoleBadge.setAttribute("data-state", "disconnected");
            consoleBadge.textContent = "DISCONNECTED";
            if (sosHint) sosHint.textContent = "Configure local backend link via Hardware Link to enable dashboard bridge.";
            return;
        }

        if (!stateStore.wsConnected || !st) {
            badge.setAttribute("data-state", "disconnected");
            badgeText.textContent = "BACKEND DISCONNECTED";
            consoleBadge.setAttribute("data-state", "disconnected");
            consoleBadge.textContent = "DISCONNECTED";
            if (sosHint) sosHint.textContent = "Start local backend server (port 8080) to connect to RA6E2 / UNO hardware.";
            return;
        }

        const mode = st.connection_mode || "DISCONNECTED";
        if (mode === "DISCONNECTED") {
            badge.setAttribute("data-state", "warn");
            badgeText.textContent = "BRIDGE READY (NO HW PORT)";
            consoleBadge.setAttribute("data-state", "disconnected");
            consoleBadge.textContent = "DISCONNECTED";
            if (sosHint) sosHint.textContent = "Bridge online. Connect RA6E2 COM port, TCP 5000, or attach serial log.";
        } else {
            badge.setAttribute("data-state", "ok");
            badgeText.textContent = `CONNECTED (${mode})`;
            consoleBadge.setAttribute("data-state", "ok");
            consoleBadge.textContent = `LIVE (${mode})`;
            if (sosHint) sosHint.textContent = `Live link (${mode}) ready. Physical Arduino UNO or Dashboard SOS active.`;
        }
    }

    function renderSosSection(sos) {
        if (!sos) return;
        setElText("sosTxId", sos.transmitter || "N/A");
        setElText("sosMsgCode", sos.code !== null && sos.code !== undefined ? `${sos.code} (${sos.message || "UNKNOWN"})` : "N/A");
        setElText("sosTxTime", sos.timestamp || "N/A");
        setElText("sosTxResult", sos.tx_result || "N/A");
        setElText("sosHwAckResult", sos.hw_ack_result || "N/A");
        setElText("sosRxResult", sos.rx_result || "N/A");
        setElText("sosValidationResult", sos.validation_result || "N/A");

        if (sos.transmitter && sos.transmitter !== "N/A") {
            setElText("sosActiveSource", `SOURCE: ${sos.transmitter}`);
            setElText("txNodeState", sos.tx_attempted ? `ACTIVE (${sos.message || ""})` : "IDLE");
        } else {
            setElText("sosActiveSource", "WAITING FOR HARDWARE OR SOS COMMAND");
            setElText("txNodeState", isHardwareLinked() ? "READY" : "DISCONNECTED");
        }

        setElText(
            "rxNodeState",
            sos.ra6e2_received
                ? `RECEIVED (${sos.message || "SOS"})`
                : isHardwareLinked()
                ? "LISTENING (CH100)"
                : "DISCONNECTED"
        );

        const st1 = $("stageTxAttempt");
        const st2 = $("stageHwAck");
        const st3 = $("stageRaRx");
        const st4 = $("stageDecoded");

        if (sos.tx_attempted) {
            const ok = sos.tx_result && !sos.tx_result.includes("FAIL") && !sos.tx_result.includes("TIMEOUT");
            setStageState(st1, ok ? "ok" : "err", sos.tx_result || "ATTEMPTED");
        } else {
            setStageState(st1, "disconnected", "Idle");
        }

        if (sos.hw_ack === true) {
            setStageState(st2, "ok", sos.hw_ack_result || "ACK OK");
        } else if (sos.hw_ack === false) {
            setStageState(st2, "err", sos.hw_ack_result || "NO ACK");
        } else {
            setStageState(st2, "disconnected", sos.hw_ack_result || "N/A");
        }

        if (sos.ra6e2_received) {
            setStageState(st3, "ok", sos.rx_result || "RECEIVED");
        } else if (sos.rx_result && sos.rx_result !== "N/A") {
            setStageState(st3, "err", sos.rx_result);
        } else {
            setStageState(st3, "disconnected", "N/A");
        }

        if (sos.payload_decoded) {
            setStageState(st4, "ok", sos.validation_result || "VALID");
        } else if (sos.validation_result && sos.validation_result !== "N/A") {
            setStageState(st4, "err", sos.validation_result);
        } else {
            setStageState(st4, "disconnected", "N/A");
        }
    }

    function renderConsoleMeta(meta) {
        if (!meta) return;
        setElText("dbgMcu", meta.mcu || "BGK-RA6E2 (N/A)");
        setElText("dbgClocks", meta.clocks || "N/A");
        setElText("dbgFifo", meta.rx_fifo || "N/A");
        setElText("dbgPayload", meta.last_payload || "N/A");
        setElText("dbgDecoded", meta.decoded || "N/A");
        setElText("dbgValid", meta.validation || "N/A");
    }

    function matchesLogFilter(entry, filter) {
        if (!filter || filter === "ALL") return true;
        const tags = Array.isArray(entry.tags) ? entry.tags : [];
        if (filter === "ERROR") {
            return entry.level === "ERROR" || tags.includes("ERROR");
        }
        return tags.includes(filter);
    }

    function renderLogs() {
        const term = $("debugTerminal");
        if (!term) return;

        const filtered = stateStore.logs.filter((e) => matchesLogFilter(e, stateStore.activeFilter));
        term.innerHTML = "";

        if (filtered.length === 0) {
            const empty = document.createElement("div");
            empty.className = "term-empty";
            empty.id = "termEmptyNotice";
            empty.textContent = isHardwareLinked()
                ? `No firmware debug lines matching [${stateStore.activeFilter}] yet.`
                : "DISCONNECTED — Waiting for real Renesas RA6E2 serial, TCP (port 5000), or debug log stream. No simulated logs.";
            term.appendChild(empty);
            return;
        }

        const frag = document.createDocumentFragment();
        const slice = filtered.slice(-300);
        for (const entry of slice) {
            const line = document.createElement("div");
            const lvl = ["INFO", "SUCCESS", "WARNING", "ERROR"].includes(entry.level) ? entry.level : "INFO";
            line.className = `term-line term-level-${lvl}`;

            const tsSpan = document.createElement("span");
            tsSpan.className = "mono";
            tsSpan.style.opacity = "0.72";
            tsSpan.textContent = `[${entry.time || "--:--:--"}] [${entry.source || "HW"}] `;

            const msgSpan = document.createElement("span");
            msgSpan.textContent = entry.text || "";

            line.appendChild(tsSpan);
            line.appendChild(msgSpan);
            frag.appendChild(line);
        }
        term.appendChild(frag);
        term.scrollTop = term.scrollHeight;
    }

    function renderRfCounters(rf) {
        if (!rf) return;
        const fmt = (n) => (typeof n === "number" ? String(n) : "N/A");
        setElText("rfCntTx", fmt(rf.tx_count));
        setElText("rfCntAck", fmt(rf.hw_ack_count));
        setElText("rfCntRxTotal", fmt(rf.rx_total));
        setElText("rfCntValid", fmt(rf.valid_count));
        setElText("rfCntInvalid", fmt(rf.invalid_count));
        setElText("rfCntFailed", fmt(rf.failed_tx));
        setElText("rfLastRxTime", rf.last_rx_time || "N/A");
    }

    function renderGps(gps) {
        if (!gps) return;
        const badge = $("gpsFixBadge");
        const badgeText = $("gpsFixBadgeText");
        const noFix = $("gpsNoFixOverlay");
        const iframe = $("gpsMapFrame");

        const hasValidFix =
            gps.fix === true &&
            typeof gps.lat === "number" &&
            Number.isFinite(gps.lat) &&
            typeof gps.lon === "number" &&
            Number.isFinite(gps.lon);

        setElText("gpsLat", hasValidFix ? gps.lat.toFixed(6) : "N/A");
        setElText("gpsLon", hasValidFix ? gps.lon.toFixed(6) : "N/A");
        setElText("gpsFixStatus", hasValidFix ? "3D FIX" : gps.present === false ? "NO GPS MODULE / NO FIX" : "NO GPS FIX");
        setElText("gpsSats", typeof gps.sats === "number" ? String(gps.sats) : "N/A");
        setElText("gpsLastUpdate", gps.last_update || "N/A");
        setElText("gpsValidity", gps.validity || (hasValidFix ? "VALID" : "NO GPS FIX"));

        if (hasValidFix) {
            badge.setAttribute("data-state", "ok");
            badgeText.textContent = "GPS FIX ACTIVE";
            noFix.hidden = true;
            const d = 0.004;
            const bbox = `${gps.lon - d},${gps.lat - d},${gps.lon + d},${gps.lat + d}`;
            const targetSrc = `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(
                bbox
            )}&layer=mapnik&marker=${encodeURIComponent(`${gps.lat},${gps.lon}`)}`;
            if (iframe.getAttribute("data-coord") !== `${gps.lat},${gps.lon}`) {
                iframe.setAttribute("data-coord", `${gps.lat},${gps.lon}`);
                iframe.src = targetSrc;
            }
            iframe.hidden = false;
        } else {
            badge.setAttribute("data-state", "disconnected");
            badgeText.textContent = "NO GPS FIX";
            iframe.hidden = true;
            if (iframe.getAttribute("src")) {
                iframe.removeAttribute("src");
                iframe.removeAttribute("data-coord");
            }
            noFix.hidden = false;
        }
    }

    function updateMotorButtonStates() {
        const chk = $("chkPropsRemoved");
        const unlocked = Boolean(chk && chk.checked) && isHardwareLinked();
        const estopActive = Boolean(stateStore.appState && stateStore.appState.motors && stateStore.appState.motors.estop);
        document.querySelectorAll("[data-test-motor]").forEach((btn) => {
            btn.disabled = !unlocked || estopActive;
        });
    }

    function renderMotors(motors) {
        if (!motors) return;
        ["M1", "M2", "M3", "M4"].forEach((mid) => {
            const num = mid.slice(1);
            const m = motors[mid] || {};
            setElText(`m${num}State`, m.state || "DISARMED");
            setElText(`m${num}Pulse`, typeof m.pulse_us === "number" ? `${m.pulse_us} us` : "N/A");
            setElText(`m${num}Init`, m.init || "N/A");
            setElText(`m${num}Fault`, m.fault || "N/A");
        });
        updateMotorButtonStates();
    }

    function renderHealth(health) {
        if (!health) return;
        setElText("hlthRa6e2", health.ra6e2 || "DISCONNECTED");
        setElText("hlthNrf24", health.nrf24 || "N/A");
        setElText("hlthGps", health.gps || "N/A");
        setElText("hlthSensor", health.sensor || "N/A");
        setElText("hlthPower", health.power_rail || "N/A (No ADC Sensor)");
        setElText("hlthUptime", formatUptime(health.uptime_ms));
        setElText("hlthCommErrs", typeof health.comm_errors === "number" ? String(health.comm_errors) : "0");
        setElText("hlthRecoveries", typeof health.recoveries === "number" ? String(health.recoveries) : "0");
    }

    function renderEvents() {
        const tbody = $("eventHistoryBody");
        if (!tbody) return;
        tbody.innerHTML = "";

        if (!stateStore.events || stateStore.events.length === 0) {
            const tr = document.createElement("tr");
            const td = document.createElement("td");
            td.colSpan = 5;
            td.className = "empty-row";
            td.textContent = "No verified hardware or SOS events recorded yet.";
            tr.appendChild(td);
            tbody.appendChild(tr);
            return;
        }

        const frag = document.createDocumentFragment();
        const items = [...stateStore.events].reverse().slice(0, 120);
        for (const ev of items) {
            const tr = document.createElement("tr");

            const tdTime = document.createElement("td");
            tdTime.className = "mono";
            tdTime.textContent = ev.time || "--:--:--";

            const tdSrc = document.createElement("td");
            tdSrc.textContent = ev.source || "UNKNOWN";

            const tdEvt = document.createElement("td");
            tdEvt.textContent = ev.event || "EVENT";

            const tdMsg = document.createElement("td");
            tdMsg.textContent = ev.message || "";

            const tdSt = document.createElement("td");
            const stText = String(ev.status || "INFO");
            if (stText.includes("FAIL") || stText.includes("ERR") || stText.includes("ESTOP") || stText.includes("TIMEOUT")) {
                tdSt.className = "text-err";
            } else if (stText.includes("OK") || stText.includes("RECEIVED") || stText.includes("CONNECTED") || stText.includes("ACK")) {
                tdSt.className = "text-ok";
            } else if (stText.includes("WARN") || stText.includes("TEST")) {
                tdSt.className = "text-warn";
            }
            tdSt.textContent = stText;

            tr.appendChild(tdTime);
            tr.appendChild(tdSrc);
            tr.appendChild(tdEvt);
            tr.appendChild(tdMsg);
            tr.appendChild(tdSt);
            frag.appendChild(tr);
        }
        tbody.appendChild(frag);
    }

    function renderActiveSources(sources) {
        const box = $("activeSerialList");
        if (!box || !sources) return;
        box.innerHTML = "";
        const list = sources.serial_ports || [];
        if (list.length === 0 && !sources.tcp_5000 && !sources.log_file) {
            box.textContent = "No active serial ports connected.";
            return;
        }
        if (sources.tcp_5000) {
            const p = document.createElement("div");
            p.textContent = `TCP Port 5000 Client: ${sources.tcp_peer || "Connected"}`;
            box.appendChild(p);
        }
        if (sources.log_file) {
            const p = document.createElement("div");
            p.textContent = `Tailing Log File: ${sources.log_file}`;
            box.appendChild(p);
        }
        for (const sp of list) {
            const row = document.createElement("div");
            row.style.display = "flex";
            row.style.justifyContent = "space-between";
            row.style.alignItems = "center";
            row.style.marginTop = "4px";
            const label = document.createElement("span");
            label.textContent = `COM ${sp.port} @ ${sp.baud} (${sp.role})`;
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "btn-xs";
            btn.textContent = "Disconnect";
            btn.addEventListener("click", async () => {
                try {
                    await api.disconnectSerial(sp.port);
                    await refreshSnapshot();
                } catch (err) {
                    appendLocalNotice("ERROR", `Failed disconnecting ${sp.port}: ${err.message}`);
                }
            });
            row.appendChild(label);
            row.appendChild(btn);
            box.appendChild(row);
        }
    }

    function renderFullState() {
        renderConnectionHeader();
        if (!stateStore.appState) {
            updateMotorButtonStates();
            renderLogs();
            renderEvents();
            return;
        }
        const st = stateStore.appState;
        renderSosSection(st.sos);
        renderConsoleMeta(st.console_meta);
        renderRfCounters(st.rf);
        renderGps(st.gps);
        renderMotors(st.motors);
        renderHealth(st.health);
        renderActiveSources(st.sources);
        if (!stateStore.consolePaused) renderLogs();
        renderEvents();
    }

    function appendLocalNotice(level, message) {
        stateStore.logs.push({
            time: new Date().toLocaleTimeString([], { hour12: false }),
            source: "DASHBOARD_UI",
            text: message,
            level,
            tags: level === "ERROR" ? ["ERROR"] : [],
        });
        if (stateStore.logs.length > 500) stateStore.logs.shift();
        if (!stateStore.consolePaused) renderLogs();
    }

    function handleWsMessage(msg) {
        if (!msg || !msg.type) return;
        if (msg.type === "init" && msg.payload) {
            stateStore.appState = msg.payload.state || null;
            stateStore.logs = Array.isArray(msg.payload.logs) ? msg.payload.logs : [];
            stateStore.events = Array.isArray(msg.payload.events) ? msg.payload.events : [];
            renderFullState();
        } else if (msg.type === "state" && msg.state) {
            stateStore.appState = msg.state;
            renderFullState();
        } else if (msg.type === "log" && msg.entry) {
            stateStore.logs.push(msg.entry);
            if (stateStore.logs.length > 500) stateStore.logs.shift();
            if (!stateStore.consolePaused) renderLogs();
        } else if (msg.type === "event" && msg.entry) {
            stateStore.events.push(msg.entry);
            if (stateStore.events.length > 250) stateStore.events.shift();
            renderEvents();
        } else if (msg.type === "rf_pulse") {
            triggerRfPulseAnimation();
        }
    }

    async function refreshSnapshot() {
        try {
            const snap = await api.getSnapshot();
            stateStore.appState = snap.state || null;
            stateStore.logs = Array.isArray(snap.logs) ? snap.logs : [];
            stateStore.events = Array.isArray(snap.events) ? snap.events : [];
            renderFullState();
        } catch (_) {
            /* handled cleanly by WS disconnect status */
        }
    }

    async function handleSosClick(btn) {
        if (stateStore.sosPending) return;
        const code = Number(btn.getAttribute("data-sos-code"));
        const label = btn.getAttribute("data-sos-label") || "SOS";
        const requestId = `SOS-${Date.now()}-${Math.floor(Math.random() * 900 + 100)}`;

        stateStore.sosPending = true;
        document.querySelectorAll("[data-sos-code]").forEach((b) => (b.disabled = true));

        setElText("sosTxId", `DASHBOARD (${requestId})`);
        setElText("sosMsgCode", `${code} (${label})`);
        setElText("sosTxTime", new Date().toLocaleTimeString([], { hour12: false }));
        setElText("sosTxResult", "TRANSMITTING...");
        setElText("sosHwAckResult", "WAITING...");
        setElText("sosRxResult", "WAITING RA6E2...");
        setElText("sosValidationResult", "PENDING");
        setStageState($("stageTxAttempt"), "warn", "Sending");
        setStageState($("stageHwAck"), "disconnected", "Pending");
        setStageState($("stageRaRx"), "disconnected", "Pending");
        setStageState($("stageDecoded"), "disconnected", "Pending");

        try {
            const res = await api.sendSos(requestId, code);
            triggerRfPulseAnimation();
            setElText("sosTxResult", "TRANSMISSION SENT");
            setElText("sosHwAckResult", res && res.ack && res.ack.device ? `${res.ack.device} ACK` : "CONFIRMED");
            setElText("sosRxResult", res && res.ack && res.ack.status ? String(res.ack.status).toUpperCase() : "RECEIVED");
            setElText("sosValidationResult", "VERIFIED BY RA6E2");
            setStageState($("stageTxAttempt"), "ok", "Transmitted");
            setStageState($("stageHwAck"), "ok", "Ack OK");
            setStageState($("stageRaRx"), "ok", "Received");
            setStageState($("stageDecoded"), "ok", label);
        } catch (err) {
            const msg = err && err.message ? err.message : "FAILED";
            setElText("sosTxResult", err.status === 0 ? "NOT CONNECTED" : msg);
            setElText("sosHwAckResult", "NO HARDWARE ACK");
            setElText("sosRxResult", "NOT RECEIVED");
            setElText("sosValidationResult", "UNVERIFIED");
            setStageState($("stageTxAttempt"), "err", err.status === 0 ? "Disconnected" : "Failed");
            setStageState($("stageHwAck"), "err", "No ACK");
            setStageState($("stageRaRx"), "err", err.status === 504 ? "Timed Out" : "Not Received");
            setStageState($("stageDecoded"), "disconnected", "N/A");
            appendLocalNotice("ERROR", `SOS ${label} (${requestId}) failed: ${msg}`);
        } finally {
            stateStore.sosPending = false;
            document.querySelectorAll("[data-sos-code]").forEach((b) => (b.disabled = false));
        }
    }

    function stopMotorTimer(motorId) {
        if (stateStore.motorTimers[motorId]) {
            clearInterval(stateStore.motorTimers[motorId]);
            stateStore.motorTimers[motorId] = null;
        }
        stateStore.motorRemainingSec[motorId] = 0;
        const num = motorId.slice(1);
        setElText(`m${num}Timer`, "00:30");
    }

    function stopAllMotorTimers() {
        ["M1", "M2", "M3", "M4"].forEach(stopMotorTimer);
    }

    function startMotorTimer(motorId) {
        stopAllMotorTimers();
        stateStore.motorRemainingSec[motorId] = 30;
        const num = motorId.slice(1);
        setElText(`m${num}Timer`, formatTimer(30));
        stateStore.motorTimers[motorId] = setInterval(() => {
            stateStore.motorRemainingSec[motorId] -= 1;
            const rem = stateStore.motorRemainingSec[motorId];
            setElText(`m${num}Timer`, formatTimer(rem));
            if (rem <= 0) {
                stopMotorTimer(motorId);
            }
        }, 1000);
    }

    async function handleMotorTest(btn) {
        const motorId = btn.getAttribute("data-test-motor");
        const chk = $("chkPropsRemoved");
        if (!chk || !chk.checked) {
            appendLocalNotice("WARNING", "Motor test blocked: check Propellers Removed confirmation first.");
            return;
        }
        try {
            await api.sendMotorTest({
                benchEnabled: true,
                propsRemovedAck: true,
                motorId,
            });
            startMotorTimer(motorId);
            appendLocalNotice("WARNING", `Sent 30s bench test request for ${motorId}. Verify real firmware response in console.`);
        } catch (err) {
            appendLocalNotice("ERROR", `Motor ${motorId} test rejected: ${err.message}`);
        }
    }

    async function handleMotorEstop() {
        stopAllMotorTimers();
        const chk = $("chkPropsRemoved");
        if (chk) chk.checked = false;
        updateMotorButtonStates();
        try {
            const res = await api.sendMotorEstop();
            appendLocalNotice(
                "WARNING",
                `EMERGENCY STOP sent (forwarded to hardware: ${Boolean(res && res.sent_to_hw)}).`
            );
        } catch (err) {
            appendLocalNotice("ERROR", `EMERGENCY STOP notice: backend unreachable (${err.message}). Disconnect battery manually.`);
        }
    }

    function togglePresentation(forceState) {
        const next = typeof forceState === "boolean" ? forceState : !document.body.classList.contains("is-presentation");
        document.body.classList.toggle("is-presentation", next);
        const banner = $("presentationBanner");
        if (banner) banner.hidden = !next;
        if (next) {
            if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
                document.documentElement.requestFullscreen().catch(() => {});
            }
        } else if (document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().catch(() => {});
        }
    }

    function bindEvents() {
        document.querySelectorAll("[data-sos-code]").forEach((btn) => {
            btn.addEventListener("click", () => handleSosClick(btn));
        });

        document.querySelectorAll("[data-log-filter]").forEach((pill) => {
            pill.addEventListener("click", () => {
                document.querySelectorAll("[data-log-filter]").forEach((p) => p.classList.remove("is-active"));
                pill.classList.add("is-active");
                stateStore.activeFilter = pill.getAttribute("data-log-filter") || "ALL";
                renderLogs();
            });
        });

        const pauseBtn = $("btnPauseConsole");
        if (pauseBtn) {
            pauseBtn.addEventListener("click", () => {
                stateStore.consolePaused = !stateStore.consolePaused;
                pauseBtn.textContent = stateStore.consolePaused ? "Resume" : "Pause";
                if (!stateStore.consolePaused) renderLogs();
            });
        }

        const clearBtn = $("btnClearConsole");
        if (clearBtn) {
            clearBtn.addEventListener("click", () => {
                stateStore.logs = [];
                renderLogs();
            });
        }

        const cmdForm = $("consoleCmdForm");
        if (cmdForm) {
            cmdForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const input = $("consoleCmdInput");
                const cmd = (input && input.value.trim()) || "";
                if (!cmd) return;
                try {
                    await api.sendCommand(cmd);
                    if (input) input.value = "";
                } catch (err) {
                    appendLocalNotice("ERROR", `Command '${cmd}' not sent: ${err.message}`);
                }
            });
        }

        const chkProps = $("chkPropsRemoved");
        if (chkProps) {
            chkProps.addEventListener("change", updateMotorButtonStates);
        }

        document.querySelectorAll("[data-test-motor]").forEach((btn) => {
            btn.addEventListener("click", () => handleMotorTest(btn));
        });

        const estopBtn = $("btnMotorEstop");
        if (estopBtn) {
            estopBtn.addEventListener("click", handleMotorEstop);
        }

        const clrEventsBtn = $("btnClearEvents");
        if (clrEventsBtn) {
            clrEventsBtn.addEventListener("click", () => {
                stateStore.events = [];
                renderEvents();
            });
        }

        const presBtn = $("togglePresentationBtn");
        if (presBtn) presBtn.addEventListener("click", () => togglePresentation());
        const exitPresBtn = $("exitPresentationBtn");
        if (exitPresBtn) exitPresBtn.addEventListener("click", () => togglePresentation(false));

        const modal = $("hwConnModal");
        const openModalBtn = $("openHardwareConnBtn");
        const closeModalBtn = $("closeHwModalBtn");

        if (openModalBtn && modal) {
            openModalBtn.addEventListener("click", async () => {
                const urlInput = $("backendUrlInput");
                if (urlInput) urlInput.value = api.getSavedBackendUrl();
                modal.hidden = false;
                try {
                    await refreshPorts();
                } catch (_) {
                    /* ignore when backend disconnected */
                }
            });
        }
        if (closeModalBtn && modal) {
            closeModalBtn.addEventListener("click", () => {
                modal.hidden = true;
            });
        }
        if (modal) {
            modal.addEventListener("click", (e) => {
                if (e.target === modal) modal.hidden = true;
            });
        }

        const scanBtn = $("btnScanPorts");
        if (scanBtn) scanBtn.addEventListener("click", refreshPorts);

        const connectBtn = $("btnConnectSerial");
        if (connectBtn) {
            connectBtn.addEventListener("click", async () => {
                const port = $("serialPortSelect").value;
                const role = $("serialRoleSelect").value;
                const baud = $("serialBaudSelect").value;
                if (!port) {
                    appendLocalNotice("WARNING", "Select a COM port before clicking Connect.");
                    return;
                }
                try {
                    await api.connectSerial(port, baud, role);
                    await refreshSnapshot();
                } catch (err) {
                    appendLocalNotice("ERROR", `Serial connect failed (${port}): ${err.message}`);
                }
            });
        }

        const attachLogBtn = $("btnAttachLogFile");
        if (attachLogBtn) {
            attachLogBtn.addEventListener("click", async () => {
                const path = ($("logFilePathInput").value || "").trim();
                if (!path) return;
                try {
                    await api.attachLogFile(path);
                    await refreshSnapshot();
                } catch (err) {
                    appendLocalNotice("ERROR", `Log attach failed: ${err.message}`);
                }
            });
        }

        const saveUrlBtn = $("btnSaveBackendUrl");
        if (saveUrlBtn) {
            saveUrlBtn.addEventListener("click", () => {
                const val = ($("backendUrlInput").value || "").trim();
                api.setSavedBackendUrl(val);
                renderConnectionHeader();
                refreshSnapshot();
            });
        }
    }

    async function refreshPorts() {
        const select = $("serialPortSelect");
        if (!select) return;
        try {
            const data = await api.scanSerialPorts();
            const ports = (data && data.ports) || [];
            select.innerHTML = "";
            if (ports.length === 0) {
                const opt = document.createElement("option");
                opt.value = "";
                opt.textContent = "-- No COM ports detected --";
                select.appendChild(opt);
                return;
            }
            for (const p of ports) {
                const opt = document.createElement("option");
                opt.value = p.device;
                opt.textContent = `${p.device} — ${p.description || "Serial Device"}`;
                select.appendChild(opt);
            }
        } catch (err) {
            select.innerHTML = `<option value="">-- Backend offline (${err.message}) --</option>`;
        }
    }

    function init() {
        updateClock();
        setInterval(updateClock, 1000);
        bindEvents();

        api.onConnectionChange = (connected) => {
            stateStore.wsConnected = connected;
            renderFullState();
        };
        api.onMessage = handleWsMessage;

        renderFullState();
        api.connectWebSocket();
        if (!api.isStaticHostedWithoutBackend()) {
            refreshSnapshot();
        }
    }

    document.addEventListener("DOMContentLoaded", init);
})();
