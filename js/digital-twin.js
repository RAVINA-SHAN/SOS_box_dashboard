/**
 * Interactive 3D F450 Quadcopter Digital Twin (Three.js r149).
 * Supports single-canvas reparenting between Overview and Digital Twin pages,
 * orbit rotation, zoom, Front/Side/Top/Reset camera presets, component raycasting,
 * and live MPU6050 attitude visualization (clearly separated from simulated spin).
 */
(function (global) {
  "use strict";

  const COMPONENT_META = [
    {
      id: "frame",
      name: "F450 Quadcopter Frame",
      desc: "450mm X-configuration glass-fiber center plates, 2 red front arms, 2 light rear arms, and landing skids."
    },
    {
      id: "motors",
      name: "Four Motors (A2212/8T 1800KV)",
      desc: "4 brushless outrunners (M1=P409/D5, M2=P408/D3, M3=P113/D6, M4=P301/D10). Disabled unless armed."
    },
    {
      id: "escs",
      name: "Four ESCs (30A SimonK)",
      desc: "50 Hz PWM ESCs (1000-2000 us). Safety lock keeps GPT timers disabled when ENABLE_ESC_OUTPUTS=0."
    },
    {
      id: "propellers",
      name: "Four Propellers (1045 CW/CCW)",
      desc: "Counter-rotating rotor blades. Visual spin only when armed or when Simulated Preview is enabled."
    },
    {
      id: "ra6e2",
      name: "Renesas FPB-RA6E2 Board",
      desc: "Main Cortex-M33 MCU controller (R7FA6E2BB3CFM) running safety interlocks, WDT, IMU, RF, and TCP link."
    },
    {
      id: "da16600",
      name: "DA16600 Wi-Fi Module",
      desc: "PMOD1 Wi-Fi/BLE module connected via SCI9 (TX=P109, RX=P110, RST=P005 @ 115200 8N1) to backend port 5000."
    },
    {
      id: "nrf24",
      name: "NRF24L01 Wireless Module",
      desc: "2.4 GHz transceiver on SW-SPI (CE=P403, CSN=P006, SCK=P008, MOSI=P105, MISO=P500), Ch 100, 250 kbps, NODE1."
    },
    {
      id: "mpu6050",
      name: "MPU6050 IMU Sensor",
      desc: "6-axis accelerometer + gyroscope on IICB0 (SCL=P100, SDA=P101, addr 0x68) sampled at 50 Hz."
    },
    {
      id: "battery",
      name: "3S LiPo Battery",
      desc: "11.1V 3S LiPo pack. Live voltage requires ADC divider on P000 (AN000); reports N/A if unconfigured."
    },
    {
      id: "antenna",
      name: "2.4 GHz Antennas",
      desc: "RF & Wi-Fi antennas serving the Arduino UNO SOS Box (NRF24L01) and GCS Wi-Fi link (DA16600)."
    }
  ];

  class UavDigitalTwin {
    constructor(onSelectCallback) {
      this._onSelect = onSelectCallback;
      this._hostEl = null;
      this._selectedId = "frame";
      this._demoSpin = false;
      this._telemetry = null;
      this._parts = {};
      this._propellers = [];
      this._highlightedMeshes = [];

      /* Spherical orbit state */
      this._theta = Math.PI * 0.25;
      this._phi = Math.PI * 0.34;
      this._radius = 7.4;
      this._dragging = false;
      this._pointerMoved = false;
      this._lastX = 0;
      this._lastY = 0;

      if (typeof global.THREE === "undefined") {
        this._supported = false;
        return;
      }
      this._supported = true;
      this._initThree();
      this._buildQuadcopter();
      this._bindCanvasEvents();
      this.setCameraPreset("iso");
      this._animate();
    }

    _initThree() {
      const THREE = global.THREE;
      this._scene = new THREE.Scene();

      this._camera = new THREE.PerspectiveCamera(42, 16 / 10, 0.1, 100);
      this._renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      this._renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));

      this._raycaster = new THREE.Raycaster();
      this._pointerNdc = new THREE.Vector2();

      const ambient = new THREE.AmbientLight(0xffffff, 0.72);
      this._scene.add(ambient);

      const dir1 = new THREE.DirectionalLight(0xffffff, 0.85);
      dir1.position.set(6, 10, 7);
      this._scene.add(dir1);

      const dir2 = new THREE.DirectionalLight(0x93c5fd, 0.4);
      dir2.position.set(-6, -4, -5);
      this._scene.add(dir2);

      const grid = new THREE.GridHelper(12, 12, 0x94a3b8, 0xcbd5e1);
      grid.position.y = -1.25;
      this._scene.add(grid);

      this._uavRoot = new THREE.Group();
      this._scene.add(this._uavRoot);
    }

    _registerPart(id, group) {
      this._parts[id] = group;
      group.traverse((obj) => {
        if (obj.isMesh) {
          obj.userData.componentId = id;
          obj.material = obj.material.clone();
          obj.userData.baseEmissive = obj.material.emissive ? obj.material.emissive.getHex() : 0x000000;
        }
      });
      this._uavRoot.add(group);
    }

    _buildQuadcopter() {
      const THREE = global.THREE;

      /* 1. F450 Frame */
      const frameGrp = new THREE.Group();
      const plateMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.25 });
      const topPlate = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.06, 1.55), plateMat);
      topPlate.position.y = 0.16;
      const botPlate = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.06, 1.55), plateMat);
      botPlate.position.y = -0.14;
      frameGrp.add(topPlate, botPlate);

      const armOffsets = [
        { x: 1.55, z: -1.55, color: 0xdc2626 },  /* Front-Right Red */
        { x: -1.55, z: -1.55, color: 0xdc2626 }, /* Front-Left Red */
        { x: 1.55, z: 1.55, color: 0xe2e8f0 },   /* Rear-Right White */
        { x: -1.55, z: 1.55, color: 0xe2e8f0 }   /* Rear-Left White */
      ];

      armOffsets.forEach((a) => {
        const armMat = new THREE.MeshStandardMaterial({ color: a.color, roughness: 0.45 });
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.11, 2.55), armMat);
        arm.position.set(a.x * 0.52, 0.02, a.z * 0.52);
        arm.lookAt(a.x, 0.02, a.z);
        frameGrp.add(arm);
      });

      /* Landing skids */
      const skidMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6 });
      [-0.7, 0.7].forEach((sx) => {
        const leg1 = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.72, 10), skidMat);
        leg1.position.set(sx, -0.52, -0.45);
        const leg2 = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.72, 10), skidMat);
        leg2.position.set(sx, -0.52, 0.45);
        const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.8, 10), skidMat);
        rail.rotation.x = Math.PI / 2;
        rail.position.set(sx, -0.88, 0);
        frameGrp.add(leg1, leg2, rail);
      });
      this._registerPart("frame", frameGrp);

      /* 2. Four Motors + 3. Four ESCs + 4. Four Propellers */
      const motorsGrp = new THREE.Group();
      const escsGrp = new THREE.Group();
      const propsGrp = new THREE.Group();

      const motorPositions = [
        { x: 1.68, z: -1.68, dir: -1 },
        { x: 1.68, z: 1.68, dir: 1 },
        { x: -1.68, z: 1.68, dir: -1 },
        { x: -1.68, z: -1.68, dir: 1 }
      ];

      const bellMat = new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.65, roughness: 0.3 });
      const statorMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.4, roughness: 0.5 });
      const escMat = new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.5 });
      const propMatFront = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.4 });
      const propMatRear = new THREE.MeshStandardMaterial({ color: 0x0f294a, roughness: 0.4 });

      motorPositions.forEach((mp, idx) => {
        const stator = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.14, 18), statorMat);
        stator.position.set(mp.x, 0.15, mp.z);
        const bell = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.19, 0.16, 18), bellMat);
        bell.position.set(mp.x, 0.29, mp.z);
        motorsGrp.add(stator, bell);

        const esc = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.08, 0.52), escMat);
        esc.position.set(mp.x * 0.58, -0.05, mp.z * 0.58);
        esc.lookAt(mp.x, -0.05, mp.z);
        escsGrp.add(esc);

        const rotor = new THREE.Group();
        rotor.position.set(mp.x, 0.41, mp.z);
        const pMat = (idx === 0 || idx === 3) ? propMatFront : propMatRear;
        const blade = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.025, 0.14), pMat);
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.08, 12), statorMat);
        rotor.add(blade, hub);
        rotor.userData.spinDir = mp.dir;
        this._propellers.push(rotor);
        propsGrp.add(rotor);
      });

      this._registerPart("motors", motorsGrp);
      this._registerPart("escs", escsGrp);
      this._registerPart("propellers", propsGrp);

      /* 5. Renesas RA6E2 Evaluation Board */
      const raGrp = new THREE.Group();
      const pcbMat = new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.45 });
      const raBoard = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.05, 0.62), pcbMat);
      raBoard.position.set(0, 0.24, 0);
      const mcuChip = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.04, 0.22),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.35 })
      );
      mcuChip.position.set(-0.08, 0.285, 0);
      raGrp.add(raBoard, mcuChip);
      this._registerPart("ra6e2", raGrp);

      /* 6. DA16600 Wi-Fi Module */
      const daGrp = new THREE.Group();
      const daPcb = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.04, 0.26),
        new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.4 })
      );
      daPcb.position.set(0.32, 0.31, -0.18);
      const shield = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.05, 0.16),
        new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.75, roughness: 0.25 })
      );
      shield.position.set(0.32, 0.35, -0.18);
      daGrp.add(daPcb, shield);
      this._registerPart("da16600", daGrp);

      /* 7. NRF24L01 Module */
      const nrfGrp = new THREE.Group();
      const nrfPcb = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, 0.04, 0.34),
        new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.45 })
      );
      nrfPcb.position.set(-0.34, 0.31, 0.14);
      nrfGrp.add(nrfPcb);
      this._registerPart("nrf24", nrfGrp);

      /* 8. MPU6050 IMU Sensor */
      const mpuGrp = new THREE.Group();
      const mpuPcb = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.035, 0.2),
        new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.4 })
      );
      mpuPcb.position.set(0.14, 0.29, 0.2);
      mpuGrp.add(mpuPcb);
      this._registerPart("mpu6050", mpuGrp);

      /* 9. 3S LiPo Battery */
      const batGrp = new THREE.Group();
      const batPack = new THREE.Mesh(
        new THREE.BoxGeometry(0.95, 0.28, 0.46),
        new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.5 })
      );
      batPack.position.set(0, -0.34, 0);
      batGrp.add(batPack);
      this._registerPart("battery", batGrp);

      /* 10. Antennas */
      const antGrp = new THREE.Group();
      const antMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4 });
      const nrfAnt = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.03, 0.58, 10), antMat);
      nrfAnt.position.set(-0.38, 0.62, 0.22);
      const wifiAnt = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.025, 0.42, 10), antMat);
      wifiAnt.position.set(0.38, 0.54, -0.22);
      antGrp.add(nrfAnt, wifiAnt);
      this._registerPart("antenna", antGrp);

      this.selectComponent("frame");
    }

    _bindCanvasEvents() {
      const dom = this._renderer.domElement;
      dom.style.width = "100%";
      dom.style.height = "100%";
      dom.style.display = "block";
      dom.style.touchAction = "none";

      dom.addEventListener("pointerdown", (e) => {
        this._dragging = true;
        this._pointerMoved = false;
        this._lastX = e.clientX;
        this._lastY = e.clientY;
        dom.setPointerCapture(e.pointerId);
      });

      dom.addEventListener("pointermove", (e) => {
        if (!this._dragging) return;
        const dx = e.clientX - this._lastX;
        const dy = e.clientY - this._lastY;
        if (Math.abs(dx) + Math.abs(dy) > 3) {
          this._pointerMoved = true;
        }
        this._lastX = e.clientX;
        this._lastY = e.clientY;
        this._theta -= dx * 0.008;
        this._phi = Math.max(0.18, Math.min(Math.PI * 0.48, this._phi - dy * 0.007));
        this._updateCamera();
      });

      dom.addEventListener("pointerup", (e) => {
        this._dragging = false;
        if (!this._pointerMoved) {
          this._pickAtClientPoint(e.clientX, e.clientY);
        }
      });

      dom.addEventListener("wheel", (e) => {
        e.preventDefault();
        this.zoomBy(e.deltaY > 0 ? 0.6 : -0.6);
      }, { passive: false });
    }

    _pickAtClientPoint(clientX, clientY) {
      if (!this._hostEl) return;
      const rect = this._renderer.domElement.getBoundingClientRect();
      this._pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      this._pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      this._raycaster.setFromCamera(this._pointerNdc, this._camera);
      const hits = this._raycaster.intersectObjects(this._uavRoot.children, true);
      if (hits.length > 0) {
        const compId = hits[0].object.userData.componentId;
        if (compId) {
          this.selectComponent(compId);
        }
      }
    }

    _updateCamera() {
      const sinPhi = Math.sin(this._phi);
      const x = this._radius * sinPhi * Math.sin(this._theta);
      const y = this._radius * Math.cos(this._phi);
      const z = this._radius * sinPhi * Math.cos(this._theta);
      this._camera.position.set(x, y, z);
      this._camera.lookAt(0, 0, 0);
    }

    attachTo(hostEl) {
      if (!this._supported || !hostEl) return;
      this._hostEl = hostEl;
      if (this._renderer.domElement.parentNode !== hostEl) {
        hostEl.textContent = "";
        hostEl.appendChild(this._renderer.domElement);
      }
      this.resize();
    }

    resize() {
      if (!this._supported || !this._hostEl) return;
      const w = Math.max(this._hostEl.clientWidth || 320, 220);
      const h = Math.max(this._hostEl.clientHeight || 260, 220);
      this._camera.aspect = w / h;
      this._camera.updateProjectionMatrix();
      this._renderer.setSize(w, h, false);
    }

    setCameraPreset(preset) {
      if (!this._supported) return;
      switch (preset) {
        case "front":
          this._theta = 0;
          this._phi = Math.PI * 0.42;
          this._radius = 7.0;
          break;
        case "side":
          this._theta = Math.PI * 0.5;
          this._phi = Math.PI * 0.42;
          this._radius = 7.0;
          break;
        case "top":
          this._theta = 0;
          this._phi = 0.14;
          this._radius = 7.5;
          break;
        case "iso":
        default:
          this._theta = Math.PI * 0.25;
          this._phi = Math.PI * 0.34;
          this._radius = 7.4;
          break;
      }
      this._updateCamera();
    }

    zoomBy(delta) {
      if (!this._supported) return;
      this._radius = Math.max(3.6, Math.min(13.0, this._radius + delta));
      this._updateCamera();
    }

    setDemoSpin(enabled) {
      this._demoSpin = Boolean(enabled);
    }

    updateTelemetry(tel) {
      this._telemetry = tel || null;
    }

    selectComponent(compId) {
      this._selectedId = compId;
      if (this._supported) {
        this._highlightedMeshes.forEach((mesh) => {
          mesh.material.emissive.setHex(mesh.userData.baseEmissive || 0x000000);
        });
        this._highlightedMeshes = [];
        const grp = this._parts[compId];
        if (grp) {
          grp.traverse((obj) => {
            if (obj.isMesh && obj.material && obj.material.emissive) {
              obj.material.emissive.setHex(0x2563eb);
              this._highlightedMeshes.push(obj);
            }
          });
        }
      }
      if (typeof this._onSelect === "function") {
        this._onSelect(compId);
      }
    }

    getSelectedComponentId() {
      return this._selectedId;
    }

    _animate() {
      global.requestAnimationFrame(() => this._animate());
      if (!this._supported || !this._hostEl) return;

      /* Apply live MPU6050 attitude ONLY when real values are received */
      const mpu = this._telemetry && this._telemetry.mpu6050 ? this._telemetry.mpu6050 : null;
      if (mpu && typeof mpu.roll_deg === "number" && typeof mpu.pitch_deg === "number") {
        const targetRoll = (mpu.roll_deg * Math.PI) / 180;
        const targetPitch = (mpu.pitch_deg * Math.PI) / 180;
        this._uavRoot.rotation.z += (-targetRoll - this._uavRoot.rotation.z) * 0.2;
        this._uavRoot.rotation.x += (targetPitch - this._uavRoot.rotation.x) * 0.2;
      } else {
        this._uavRoot.rotation.z += (0 - this._uavRoot.rotation.z) * 0.12;
        this._uavRoot.rotation.x += (0 - this._uavRoot.rotation.x) * 0.12;
      }

      const armed = Boolean(this._telemetry && this._telemetry.uav && this._telemetry.uav.armed === true);
      if (armed || this._demoSpin) {
        const speed = armed ? 0.42 : 0.16;
        this._propellers.forEach((prop) => {
          prop.rotation.y += speed * (prop.userData.spinDir || 1);
        });
      }

      this._renderer.render(this._scene, this._camera);
    }
  }

  global.UavTwinMeta = COMPONENT_META;
  global.UavDigitalTwin = UavDigitalTwin;
})(window);
