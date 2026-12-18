/**
 * RESQ-UAV COMMAND CENTER — Sidebar View-Switching + Real-Time Frontend
 * Zero simulated logs, zero fake telemetry, event-driven RF wave animation.
 */
(function () {
    "use strict";

    const api = new window.ResqApiClient();

    const store = {
        wsConnected: false,
        appState: null,
        logs: [],
        rfTimer: null,
        activeView: "overview",
    };

    const $ = (id) => document.getElementById(id);

    function isHardwareConnected() {
        const st = store.appState;
        return Boolean(
            store.wsConnected &&
            st &&
            st.connection_mode &&
            st.connection_mode !== "DISCONNECTED"
        );
    }

    function setPillState(el, state, text) {
        if (!el) return;
        el.setAttribute("data-state", state);
        if (text !== undefined) el.textContent = text;
    }

    function triggerRfWavePulse() {
        const bridge = $("rfWaveBridge");
        if (!bridge) return;
        if (store.rfTimer) {
            clearTimeout(store.rfTimer);
            store.rfTimer = null;
        }
        bridge.setAttribute("data-anim", "idle");
        void bridge.offsetWidth;
        bridge.setAttribute("data-anim", "active");
        store.rfTimer = setTimeout(() => {
            bridge.setAttribute("data-anim", "idle");
            store.rfTimer = null;
        }, 1800);
    }

    function switchView(viewName) {
        const allowed = ["overview", "sos", "motors", "console"];
        const target = allowed.includes(viewName) ? viewName : "overview";
        store.activeView = target;

        const wsArea = $("workspaceArea");
        if (wsArea) wsArea.setAttribute("data-active-view", target);

        document.querySelectorAll("[data-view-tab]").forEach((btn) => {
            const isMatch = btn.getAttribute("data-view-tab") === target;
            btn.classList.toggle("is-active", isMatch);
        });

        if (target === "console") {
            const term = $("debugTerminal");
            if (term) term.scrollTop = term.scrollHeight;
        }
    }

    function renderHeader() {
        const pill = $("liveSystemPill");
        const stateText = $("liveSystemState");
        const consoleTag = $("consoleStatusTag");

        if (api.isStaticHostedWithoutBackend()) {
            pill.setAttribute("data-state", "disconnected");
            stateText.textContent = "DISCONNECTED";
            setPillState(consoleTag, "disconnected", "DISCONNECTED");
            return;
        }

        if (!store.wsConnected || !store.appState) {
            pill.setAttribute("data-state", "disconnected");
            stateText.textContent = "DISCONNECTED";
            setPillState(consoleTag, "disconnected", "DISCONNECTED");
            return;
        }

        const mode = store.appState.connection_mode || "DISCONNECTED";
        if (mode === "DISCONNECTED") {
            pill.setAttribute("data-state", "warn");
            stateText.textContent = "DISCONNECTED";
            setPillState(consoleTag, "disconnected", "DISCONNECTED");
        } else {
            pill.setAttribute("data-state", "ok");
            stateText.textContent = "CONNECTED";
            setPillState(consoleTag, "ok", mode);
        }
    }

    function renderStatusTrio(st) {
        const txEl = $("cardTxStatus");
        const linkEl = $("cardLinkStatus");
        const rxEl = $("cardRxStatus");

        if (!isHardwareConnected() || !st) {
            setPillState(txEl, "disconnected", "DISCONNECTED");
            setPillState(linkEl, "disconnected", "DISCONNECTED");
            setPillState(rxEl, "disconnected", "DISCONNECTED");
            return;
        }

        const sos = st.sos || {};
        const health = st.health || {};
        const sources = st.sources || {};
        const hasUnoSerial = (sources.serial_ports || []).some((p) => p.role === "UNO");

        if (hasUnoSerial || sos.tx_attempted || sos.ra6e2_received) {
            setPillState(txEl, "ok", "Connected");
        } else {
            setPillState(txEl, "warn", "Standby");
        }

        if (sos.hw_ack === true) {
            setPillState(linkEl, "ok", "ACK OK");
        } else if (sos.hw_ack === false) {
            setPillState(linkEl, "err", "NO ACK");
        } else if (String(health.nrf24 || "").includes("PASS")) {
            setPillState(linkEl, "ok", "ACK Ready");
        } else {
            setPillState(linkEl, "warn", "ACK Status: N/A");
        }

        if (sos.ra6e2_received) {
            setPillState(rxEl, "ok", "Packet Received");
        } else {
            setPillState(rxEl, "ok", "Connected (Listening)");
        }
    }

    function renderMainSosCard(st) {
        const unoCard = $("nodeUnoCard");
        const raCard = $("nodeRaCard");
        const tsEl = $("sosTimestamp");
        const msgEl = $("sosLastMessage");
        const codeEl = $("sosMessageCode");
        const valEl = $("sosValidity");
        const ackEl = $("sosAckStatus");

        if (!isHardwareConnected() || !st) {
            unoCard.setAttribute("data-state", "disconnected");
            raCard.setAttribute("data-state", "disconnected");
            tsEl.textContent = "--:--:--";
            msgEl.className = "metric-value";
            msgEl.textContent = "DISCONNECTED";
            codeEl.textContent = "N/A";
            valEl.className = "metric-value";
            valEl.textContent = "N/A";
            ackEl.className = "metric-value";
            ackEl.textContent = "N/A";
            return;
        }

        const sos = st.sos || {};
        unoCard.setAttribute("data-state", sos.tx_attempted || sos.ra6e2_received ? "ok" : "idle");
        raCard.setAttribute("data-state", sos.ra6e2_received ? "ok" : "idle");
        tsEl.textContent = sos.timestamp && sos.timestamp !== "N/A" ? sos.timestamp : "LISTENING";

        const rawMsg = (sos.message || "N/A").toUpperCase();
        msgEl.className = "metric-value";
        if (rawMsg === "EMERGENCY") {
            msgEl.classList.add("text-err");
            msgEl.textContent = "EMERGENCY SOS";
            raCard.setAttribute("data-state", "err");
        } else if (rawMsg === "MEDICINE") {
            msgEl.classList.add("text-warn");
            msgEl.textContent = "MEDICINE";
        } else if (rawMsg === "FOOD") {
            msgEl.classList.add("text-ok");
            msgEl.textContent = "FOOD";
        } else {
            msgEl.textContent = rawMsg;
        }

        codeEl.textContent =
            sos.code !== null && sos.code !== undefined ? String(sos.code) : "N/A";

        const valText =
            sos.validation_result && sos.validation_result !== "N/A"
                ? sos.validation_result
                : sos.payload_decoded
                ? "PASS"
                : "N/A";
        valEl.className = "metric-value";
        if (valText.includes("PASS") || valText.includes("VALID") || valText.includes("OK")) {
            valEl.classList.add("text-ok");
        } else if (valText.includes("FAIL") || valText.includes("INVALID")) {
            valEl.classList.add("text-err");
        }
        valEl.textContent = valText;

        ackEl.className = "metric-value";
        if (sos.hw_ack === true) {
            ackEl.classList.add("text-ok");
            ackEl.textContent = sos.hw_ack_result || "ACK RECEIVED";
        } else if (sos.hw_ack === false) {
            ackEl.classList.add("text-err");
            ackEl.textContent = sos.hw_ack_result || "NO ACK";
        } else if (sos.ra6e2_received) {
            ackEl.classList.add("text-ok");
            ackEl.textContent = "ACK CONFIRMED";
        } else {
            ackEl.textContent = sos.hw_ack_result || "N/A";
        }
    }

    function renderDebugAndMotors(st) {
        const fifoEl = $("dbgRxFifo");
        const pktsEl = $("dbgPackets");
        const valEl = $("dbgValidation");
        const motorStatusEl = $("motorDefaultStatus");

        if (!st) {
            fifoEl.textContent = "N/A";
            pktsEl.textContent = "N/A";
            valEl.className = "kv-val";
            valEl.textContent = "N/A";
            ["M1", "M2", "M3", "M4"].forEach((m) => {
                const chip = $(`escChip${m}`);
                if (chip) {
                    chip.setAttribute("data-state", "idle");
                    const sm = chip.querySelector("small");
                    if (sm) sm.textContent = "DISARMED";
                }
            });
            motorStatusEl.setAttribute("data-state", "ok");
            motorStatusEl.textContent = "Default: TEST DISABLED";
            return;
        }

        const meta = st.console_meta || {};
        const rf = st.rf || {};
        const motors = st.motors || {};

        fifoEl.textContent = meta.rx_fifo || "N/A";
        const countVal =
            typeof rf.valid_count === "number"
                ? rf.valid_count
                : typeof rf.rx_total === "number"
                ? rf.rx_total
                : null;
        pktsEl.textContent = countVal !== null ? String(countVal) : "N/A";

        const valStr = meta.validation && meta.validation !== "N/A"
            ? meta.validation
            : st.sos && st.sos.validation_result
            ? st.sos.validation_result
            : "N/A";
        valEl.className = "kv-val";
        if (valStr.includes("PASS") || valStr.includes("VALID")) {
            valEl.classList.add("text-ok");
        } else if (valStr.includes("FAIL") || valStr.includes("INVALID")) {
            valEl.classList.add("text-err");
        }
        valEl.textContent = valStr;

        let anyRunning = false;
        ["M1", "M2", "M3", "M4"].forEach((m) => {
            const chip = $(`escChip${m}`);
            const info = motors[m] || {};
            const stText = info.state || "DISARMED";
            if (!chip) return;
            const sm = chip.querySelector("small");
            if (sm) sm.textContent = stText;

            if (stText === "ESTOP") {
                chip.setAttribute("data-state", "err");
            } else if (stText !== "DISARMED") {
                chip.setAttribute("data-state", "warn");
                anyRunning = true;
            } else {
                chip.setAttribute("data-state", "idle");
            }
        });

        if (motors.estop) {
            motorStatusEl.setAttribute("data-state", "err");
            motorStatusEl.textContent = "EMERGENCY STOP ACTIVE";
        } else if (motors.outputs_enabled || motors.armed || anyRunning) {
            motorStatusEl.setAttribute("data-state", "warn");
            motorStatusEl.textContent = "TEST / OUTPUT ACTIVE";
        } else {
            motorStatusEl.setAttribute("data-state", "ok");
            motorStatusEl.textContent = "Default: TEST DISABLED";
        }
    }

    function renderConsole() {
        const term = $("debugTerminal");
        if (!term) return;
        term.innerHTML = "";

        if (!store.logs || store.logs.length === 0) {
            const empty = document.createElement("div");
            empty.className = "term-empty";
            empty.textContent = isHardwareConnected()
                ? "Connected — Waiting for Renesas RA6E2 firmware debug output..."
                : "DISCONNECTED — Waiting for real Renesas RA6E2 serial or TCP data.";
            term.appendChild(empty);
            return;
        }

        const frag = document.createDocumentFragment();
        const recent = store.logs.slice(-160);
        for (const entry of recent) {
            const row = document.createElement("div");
            const lvl = ["INFO", "SUCCESS", "WARNING", "ERROR"].includes(entry.level)
                ? entry.level
                : "INFO";
            row.className = `term-line term-level-${lvl}`;

            const ts = document.createElement("span");
            ts.className = "term-ts";
            ts.textContent = `[${entry.time || "--:--:--"}]`;

            const txt = document.createElement("span");
            txt.textContent = entry.text || "";

            row.appendChild(ts);
            row.appendChild(txt);
            frag.appendChild(row);
        }
        term.appendChild(frag);
        term.scrollTop = term.scrollHeight;
    }

    function renderActiveSources() {
        const box = $("activeSerialList");
        if (!box) return;
        const st = store.appState;
        if (!st || !st.sources) {
            box.textContent = "No active serial ports.";
            return;
        }
        const s = st.sources;
        const parts = [];
        if (s.tcp_5000) parts.push(`TCP 5000 (${s.tcp_peer || "Connected"})`);
        if (s.log_file) parts.push(`Log: ${s.log_file}`);
        for (const p of s.serial_ports || []) {
            parts.push(`${p.port} @ ${p.baud} (${p.role})`);
        }
        box.textContent = parts.length ? parts.join(" · ") : "No active serial ports.";
    }

    function renderAll() {
        renderHeader();
        renderStatusTrio(store.appState);
        renderMainSosCard(store.appState);
        renderDebugAndMotors(store.appState);
        renderConsole();
        renderActiveSources();
    }

    function handleWsMessage(msg) {
        if (!msg || !msg.type) return;
        if (msg.type === "init" && msg.payload) {
            store.appState = msg.payload.state || null;
            store.logs = Array.isArray(msg.payload.logs) ? msg.payload.logs : [];
            renderAll();
        } else if (msg.type === "state" && msg.state) {
            store.appState = msg.state;
            renderAll();
        } else if (msg.type === "log" && msg.entry) {
            store.logs.push(msg.entry);
            if (store.logs.length > 300) store.logs.shift();
            renderConsole();
        } else if (msg.type === "rf_pulse") {
            triggerRfWavePulse();
        }
    }

    async function refreshSnapshot() {
        try {
            const snap = await api.getSnapshot();
            store.appState = snap.state || null;
            store.logs = Array.isArray(snap.logs) ? snap.logs : [];
            renderAll();
        } catch (_) {
            /* offline */
        }
    }

    async function scanPorts() {
        const sel = $("serialPortSelect");
        if (!sel) return;
        try {
            const data = await api.scanSerialPorts();
            const ports = (data && data.ports) || [];
            sel.innerHTML = "";
            if (!ports.length) {
                const o = document.createElement("option");
                o.value = "";
                o.textContent = "-- No COM ports found --";
                sel.appendChild(o);
                return;
            }
            for (const p of ports) {
                const o = document.createElement("option");
                o.value = p.device;
                o.textContent = `${p.device} — ${p.description || "Serial"}`;
                sel.appendChild(o);
            }
        } catch (_) {
            sel.innerHTML = `<option value="">-- Backend disconnected --</option>`;
        }
    }

    async function openModal() {
        const modal = $("hwConnModal");
        if (!modal) return;
        const inp = $("backendUrlInput");
        if (inp) inp.value = api.getSavedBackendUrl();
        modal.hidden = false;
        await scanPorts();
    }

    function bindUi() {
        document.querySelectorAll("[data-view-tab]").forEach((btn) => {
            btn.addEventListener("click", () => {
                switchView(btn.getAttribute("data-view-tab"));
            });
        });

        const modal = $("hwConnModal");
        const pill = $("liveSystemPill");
        const sideBtn = $("openHwModalBtn");
        const closeBtn = $("closeHwModalBtn");

        if (pill) pill.addEventListener("click", openModal);
        if (sideBtn) sideBtn.addEventListener("click", openModal);

        if (closeBtn && modal) {
            closeBtn.addEventListener("click", () => {
                modal.hidden = true;
            });
        }
        if (modal) {
            modal.addEventListener("click", (e) => {
                if (e.target === modal) modal.hidden = true;
            });
        }

        const scanBtn = $("btnScanPorts");
        if (scanBtn) scanBtn.addEventListener("click", scanPorts);

        const connBtn = $("btnConnectSerial");
        if (connBtn) {
            connBtn.addEventListener("click", async () => {
                const port = $("serialPortSelect").value;
                const role = $("serialRoleSelect").value;
                const baud = $("serialBaudSelect").value;
                if (!port) return;
                try {
                    await api.connectSerial(port, baud, role);
                    await refreshSnapshot();
                } catch (_) {
                    /* status reflected in active list */
                }
            });
        }

        const logBtn = $("btnAttachLogFile");
        if (logBtn) {
            logBtn.addEventListener("click", async () => {
                const path = ($("logFilePathInput").value || "").trim();
                if (!path) return;
                try {
                    await api.attachLogFile(path);
                    await refreshSnapshot();
                } catch (_) {
                    /* handled cleanly */
                }
            });
        }

        const saveBtn = $("btnSaveBackendUrl");
        if (saveBtn) {
            saveBtn.addEventListener("click", () => {
                const val = ($("backendUrlInput").value || "").trim();
                api.setSavedBackendUrl(val);
                renderAll();
                refreshSnapshot();
            });
        }
    }

    function init() {
        bindUi();
        switchView("overview");

        api.onConnectionChange = (connected) => {
            store.wsConnected = connected;
            renderAll();
        };
        api.onMessage = handleWsMessage;

        renderAll();
        api.connectWebSocket();
        if (!api.isStaticHostedWithoutBackend()) {
            refreshSnapshot();
        }
    }

    document.addEventListener("DOMContentLoaded", init);
})();
