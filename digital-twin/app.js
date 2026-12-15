import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
import { OrbitControls } from 'https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/controls/OrbitControls.js';

const $ = (id) => document.getElementById(id);
const cfgKey = 'uav_rescue_twin_config_v1';
let cfg = (()=>{try{return JSON.parse(localStorage.getItem(cfgKey)||'{}')}catch{return {}}})();
const endpointInput=$('endpoint'), tokenInput=$('token'), dialog=$('settings');
endpointInput.value=cfg.baseUrl||'';
tokenInput.value=cfg.token||'';
$('setup').addEventListener('click',()=>dialog.showModal());
$('settingsForm').addEventListener('submit',(e)=>{
  if(e.submitter?.id==='save'){
    e.preventDefault();
    cfg={baseUrl:endpointInput.value.trim().replace(/\/+$/,''),token:tokenInput.value.trim()};
    localStorage.setItem(cfgKey,JSON.stringify(cfg));dialog.close();pollStatus();
  }
});
function headers(){const h={'Content-Type':'application/json'};if(cfg.token)h.Authorization='Bearer '+cfg.token;return h}
async function api(path, options={}) {
  if(!cfg.baseUrl)throw new Error('Set your backend URL in Connection settings.');
  const response=await fetch(cfg.baseUrl+path,{...options,headers:{...headers(),...(options.headers||{})},cache:'no-store'});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||('HTTP '+response.status));
  return data;
}
function text(id,value){$(id).textContent=value??'N/A'}
function truth(v){return v===true?'Connected':v===false?'Disconnected':'Unknown'}
async function pollStatus(){
  try{
    const s=await api('/api/status');
    const hw=s.hardware||{}, imu=s.mpu6050||{},u=s.uav||{};
    $('link').textContent='Backend reachable';$('link').className='pill good';
    text('controller',truth(hw.ra6e2_connected));text('wifi',truth(hw.da16600_wifi)+' / '+truth(s.tcp_connected));
    text('battery',typeof u.battery_voltage==='number'?u.battery_voltage.toFixed(2)+' V':'N/A');
    text('flight',u.armed===true?'ARMED':u.armed===false?'DISARMED':'Unknown');
    text('tWifi',truth(hw.da16600_wifi));text('tMcu',truth(hw.ra6e2_connected));text('tRf',truth(hw.nrf24_initialized));text('tImu',truth(imu.connected));
    text('tAttitude',[imu.roll_deg,imu.pitch_deg].every(Number.isFinite)?imu.roll_deg.toFixed(1)+'° / '+imu.pitch_deg.toFixed(1)+'°':'N/A');
    text('tVoltage',typeof u.battery_voltage==='number'?u.battery_voltage.toFixed(2)+' V':'N/A');
    text('events','Live status updated '+new Date().toLocaleTimeString());
  }catch(err){
    $('link').textContent='Backend unavailable';$('link').className='pill bad';
    text('controller','Unknown');text('wifi','Disconnected / Unknown');
    text('events',err.message);
  }
}
$('refresh').addEventListener('click',pollStatus);
document.querySelectorAll('.request').forEach(btn=>btn.addEventListener('click',async()=>{
  const code=Number(btn.dataset.code), types={0:'EMERGENCY',1:'MEDICINE',2:'BASIC NEEDS'};
  const req='SOS-'+(crypto.randomUUID?.()||Date.now().toString(16));
  const result=$('sosResult');result.textContent='Sending '+types[code]+' request '+req+'…';
  document.querySelectorAll('.request').forEach(b=>b.disabled=true);
  try{
    const data=await api('/api/sos',{method:'POST',body:JSON.stringify({request_id:req,message_code:code,message_type:types[code],source:matchMedia('(max-width: 700px)').matches?'MOBILE_DASHBOARD':'LAPTOP_DASHBOARD'})});
    if(data.status==='received'&&data.device==='RA6E2'&&data.ra6e2_received===true){
      result.textContent=types[code]+' acknowledged by RA6E2. Request ID: '+req;
    }else{result.textContent='Backend response received, but RA6E2 acknowledgement was not confirmed. '+JSON.stringify(data)}
  }catch(err){result.textContent='Request not confirmed: '+err.message}
  finally{document.querySelectorAll('.request').forEach(b=>b.disabled=false);pollStatus()}
}));
$('claim').addEventListener('click',()=>{text('ownerState','Control ownership API is not implemented; flight controls remain locked.')});
$('owner').addEventListener('change',()=>text('ownerState','Device selected locally only; no control lease exists.'));
document.querySelectorAll('[data-command],#arm,#disarm,#land').forEach(b=>b.disabled=true);

function makeTwin(){
  const host=$('viewer');
  if(!window.WebGLRenderingContext){host.textContent='WebGL is not available in this browser.';return}
  const scene=new THREE.Scene();scene.background=new THREE.Color(0xf0f5fb);
  const camera=new THREE.PerspectiveCamera(42,1,.1,100);camera.position.set(4.5,4.0,5.2);
  let renderer;
  try{renderer=new THREE.WebGLRenderer({antialias:true,alpha:false})}catch{host.textContent='3D rendering is unavailable on this device.';return}
  renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.shadowMap.enabled=true;renderer.outputColorSpace=THREE.SRGBColorSpace;
  host.appendChild(renderer.domElement);
  const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.target.set(0,.2,0);controls.maxDistance=12;controls.minDistance=2.4;
  scene.add(new THREE.HemisphereLight(0xffffff,0xaab8ca,2));
  const light=new THREE.DirectionalLight(0xffffff,2.3);light.position.set(4,8,5);light.castShadow=true;scene.add(light);
  const grid=new THREE.GridHelper(10,20,0xc2d0df,0xe0e7ef);grid.position.y=-.22;scene.add(grid);
  const drone=new THREE.Group();scene.add(drone);
  const mat=(color,metalness=0.2,roughness=.55)=>new THREE.MeshStandardMaterial({color,metalness,roughness});
  const carbon=mat(0x26384f,.65,.35),blue=mat(0x2876bd,.35,.35),dark=mat(0x15243a,.4,.4),silver=mat(0x9aa9ba,.7,.3),orange=mat(0xe69a36,.2,.45),pcb=mat(0x167b65,.35,.4);
  function box(parent,x,y,z,sx,sy,sz,m){const o=new THREE.Mesh(new THREE.BoxGeometry(sx,sy,sz),m);o.position.set(x,y,z);o.castShadow=true;o.receiveShadow=true;parent.add(o);return o}
  function cylinder(parent,x,y,z,r1,r2,h,m,segments=24){const o=new THREE.Mesh(new THREE.CylinderGeometry(r1,r2,h,segments),m);o.position.set(x,y,z);o.castShadow=true;parent.add(o);return o}
  function arm(a,b){const d=new THREE.Vector3(...b).sub(new THREE.Vector3(...a));const o=new THREE.Mesh(new THREE.CylinderGeometry(.055,.065,d.length(),16),carbon);o.position.copy(new THREE.Vector3(...a).add(new THREE.Vector3(...b)).multiplyScalar(.5));o.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),d.normalize());o.castShadow=true;drone.add(o)}
  box(drone,0,0,0,.72,.13,.62,blue);box(drone,0,.085,0,.40,.045,.36,dark);
  const positions=[[-1.35,0,-1.15],[1.35,0,-1.15],[-1.35,0,1.15],[1.35,0,1.15]];
  positions.forEach((p,i)=>{
    arm([0,.02,0],[p[0],.02,p[2]]);
    const motor=cylinder(drone,p[0],.16,p[2],.19,.19,.22,dark); motor.userData.component='Brushless motor '+(i+1);
    const bell=cylinder(drone,p[0],.30,p[2],.115,.115,.09,silver); bell.userData.component='Motor '+(i+1)+' bell / ESC position';
    const prop=new THREE.Group();prop.position.set(p[0],.37,p[2]);drone.add(prop);
    const blade=box(prop,0,0,0,.95,.025,.075,i%2?orange:blue);blade.rotation.y=.12;blade.userData.component='Propeller '+(i+1);
    const blade2=box(prop,0,0,0,.95,.025,.075,i%2?orange:blue);blade2.rotation.y=Math.PI/2+.12;blade2.userData.component='Propeller '+(i+1);
    prop.userData.component='Motor '+(i+1)+' / Propeller';
  });
  const flightBoard=box(drone,0,.22,.02,.46,.16,.36,pcb); flightBoard.userData.component='Renesas RA6E2 controller board';
  const wifiModule=box(drone,-.02,.36,.02,.25,.07,.20,orange); wifiModule.userData.component='DA16600 Wi-Fi module';
  const rfModule=box(drone,.12,.34,.12,.16,.045,.12,blue); rfModule.userData.component='nRF24L01 RF transceiver';
  const battery=box(drone,0,-.14,.03,.54,.18,.40,dark); battery.userData.component='3S LiPo battery';
  const antenna=cylinder(drone,.27,.58,-.18,.018,.018,.38,silver,12); antenna.rotation.z=.25; antenna.userData.component='Communication antenna';
  drone.traverse(o=>{if(o.isMesh){o.userData.component=o.userData.component||'F450 frame / UAV hardware';}});
  const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();
  renderer.domElement.addEventListener('click',ev=>{
    const r=renderer.domElement.getBoundingClientRect();pointer.set(((ev.clientX-r.left)/r.width)*2-1,-((ev.clientY-r.top)/r.height)*2+1);raycaster.setFromCamera(pointer,camera);
    const hit=raycaster.intersectObjects(drone.children,true)[0];
    if(hit){const group=hit.object; text('twinState','Selected: '+(group.userData.component||'UAV component'))}
  });
  function resize(){const w=host.clientWidth,h=host.clientHeight;renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix()}
  new ResizeObserver(resize).observe(host);resize();
  function frame(){requestAnimationFrame(frame);controls.update();renderer.render(scene,camera)}frame();
}
makeTwin();pollStatus();setInterval(pollStatus,5000);
