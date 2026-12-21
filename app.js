import * as THREE from './vendor/three.module.js';
import { FilesetResolver, HolisticLandmarker, FaceLandmarker, HandLandmarker, PoseLandmarker } from './vendor/mediapipe/vision_bundle.mjs';
import { segmentMatrix, basisMatrix } from './fit.js';

const $ = (id) => document.getElementById(id);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const status = (t) => { $('status').textContent = t; $('status').hidden = !t; };

// ---------- settings (kept between visits) ----------
const DEFAULTS = {
  skull: true, brain: true, muscle: true, chest: true, arms: true, legs: true, hands: true,
  fast: /Android|iPhone|iPad/.test(navigator.userAgent), // phones are too slow for the one big tracking model
  vessel: true, heart: true, labels: true, xray: true, lens: true, lensSize: 0.3,
  boneOpacity: 0.8, brainOpacity: 1, muscleOpacity: 0.3, vesselOpacity: 1, dim: 0.55,
  headW: 1, headH: 1, headD: 1, bodyW: 1,
};
const S = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('xray-settings') || '{}') };
const save = () => localStorage.setItem('xray-settings', JSON.stringify(S));

// ---------- scene ----------
const canvas = $('overlay');
const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.8); sun.position.set(0.3, 0.6, 1); scene.add(sun);
let camera, W = 0, H = 0;

function resize(w, h) { // scene units are video pixels: x right, y up (0 at the top edge), z toward the viewer
  W = w; H = h;
  renderer.setSize(w, h, false);
  camera = new THREE.OrthographicCamera(0, w, 0, -h, 1, 20000);
  camera.position.z = 10000;
}

// Two looks per material: solid, and an X-ray glow that is brightest where a surface turns away from the viewer.
const COLORS = { bone: [0xeee6d2, 0xbfe6ff], brain: [0xe79aa6, 0xff9ab5], muscle: [0xb23a35, 0xff5a4a], vein: [0x2f5fd0, 0x4f8cff], artery: [0xc81e1e, 0xff4040], heart: [0x9c1f2e, 0xff2e55] };
const OPACITY = { bone: 'boneOpacity', brain: 'brainOpacity', muscle: 'muscleOpacity', vein: 'vesselOpacity', artery: 'vesselOpacity', heart: 'vesselOpacity' };
const SOLID = {}, XRAY = {};
for (const [k, [solid, glow]] of Object.entries(COLORS)) {
  SOLID[k] = new THREE.MeshStandardMaterial({ color: solid, roughness: 0.65, transparent: true });
  XRAY[k] = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(glow) }, opacity: { value: 1 } },
    vertexShader: 'varying vec3 vN; void main() { vN = normalMatrix * normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 color; uniform float opacity; varying vec3 vN; void main() { float rim = 1.0 - abs(normalize(vN).z); gl_FragColor = vec4(color, opacity * (0.03 + 0.97 * pow(rim, 2.4))); }',
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}
const ORDER = { brain: 1, heart: 1, bone: 2, muscle: 3, vein: 4, artery: 4 }; // inside first, so see-through layers show what is under them

const mesh = {}; // group name -> THREE.Mesh
const soft = []; // muscles and vessels that ride on a bone
let refs, labels = [];
async function loadAnatomy() {
  const [info, bin] = await Promise.all([
    fetch('models/anatomy.json').then((r) => r.json()),
    fetch('models/anatomy.bin').then((r) => r.arrayBuffer()),
  ]);
  refs = Object.fromEntries(Object.entries(info.refs).map(([k, v]) => [k, Array.isArray(v) ? V(...v) : v]));
  for (const g of info.groups) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bin, g.v[0], g.v[1]), 3));
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(bin, g.i[0], g.i[1]), 1));
    geo.computeVertexNormals();
    const kind = g.mat || (g.layer === 'brain' || g.layer === 'muscle' ? g.layer : 'bone');
    const m = new THREE.Mesh(geo, (S.xray ? XRAY : SOLID)[kind]);
    m.matrixAutoUpdate = false; m.frustumCulled = false; m.visible = false; m.renderOrder = ORDER[kind];
    m.userData = { layer: g.layer, kind, parent: g.parent, A: g.A && V(...g.A), B: g.B && V(...g.B) };
    scene.add(mesh[g.name] = m);
    if (g.parent) soft.push(m);
  }
  labels = info.labels.map((l) => ({ ...l, at: V(...l.at) }));
  $('credit').prepend('Anatomy models: ' + info.credit);
}

// ---------- tracking ----------
const HAND_SIDE = { Left: 'left', Right: 'right' }; // checked against the big model on the test photo: the labels agree
let tracker, delegate = 'GPU', ticks = 0;
setInterval(() => { $('perf').textContent = tracker ? ` · tracking ${ticks}/s (${delegate}${S.fast ? ', fast' : ''})` : ''; ticks = 0; }, 1000);
async function loadTracker() {
  const files = await FilesetResolver.forVisionTasks('vendor/mediapipe/wasm');
  const make = (Task, model, extra) => {
    const on = (d) => Task.createFromOptions(files, { baseOptions: { modelAssetPath: `models/${model}.task`, delegate: d }, runningMode: 'VIDEO', ...extra });
    return on('GPU').catch(() => { delegate = 'CPU'; return on('CPU'); }); // some phones have no usable GPU path
  };
  if (!S.fast) {
    const all = await make(HolisticLandmarker, 'holistic_landmarker', { outputFaceBlendshapes: true });
    tracker = (src, t) => all.detectForVideo(src, t);
    return;
  }
  // Fast mode: three small trackers instead of the one big one. The face runs every frame; hands and body take turns.
  const [face, hands, body] = await Promise.all([
    make(FaceLandmarker, 'face_landmarker', { outputFaceBlendshapes: true }),
    make(HandLandmarker, 'hand_landmarker', { numHands: 2 }),
    make(PoseLandmarker, 'pose_landmarker_lite'),
  ]);
  const kept = { poseLandmarks: [], leftHandLandmarks: [], rightHandLandmarks: [] };
  let turn = 0;
  tracker = (src, t) => {
    const f = face.detectForVideo(src, t);
    if (turn++ % 2) {
      const h = hands.detectForVideo(src, t);
      kept.leftHandLandmarks = []; kept.rightHandLandmarks = [];
      h.landmarks.forEach((l, i) => { kept[HAND_SIDE[h.handedness[i][0].categoryName] + 'HandLandmarks'] = [l]; });
    } else kept.poseLandmarks = body.detectForVideo(src, t).landmarks;
    return { ...kept, faceLandmarks: f.faceLandmarks, faceBlendshapes: f.faceBlendshapes };
  }; // some phones have no usable GPU path
}

const smoothed = {};
// Landmarks -> smoothed scene points (null when not seen). One-euro filter: heavy smoothing while a point is
// still, so it does not shake, and almost none while it moves fast, so it does not lag. Works at any frame rate.
function track(key, list) {
  const t = performance.now() / 1000, old = smoothed[key];
  if (!list || !list.length) { // the tracker loses a hand or face for a frame now and then: hold the last one briefly instead of blinking
    if (old && t - old.t < 0.5) return old;
    delete smoothed[key]; return null;
  }
  const dt = old ? Math.max(1e-3, t - old.t) : 0;
  const alpha = (cutoffHz) => 1 / (1 + 1 / (2 * Math.PI * cutoffHz * dt));
  const now = list.map((l, i) => {
    const p = Object.assign(V(l.x * W, -l.y * H, -l.z * W), { vis: l.visibility ?? 1, vel: V() });
    if (!old) return p;
    const o = old[i];
    p.vel.copy(p).sub(o).divideScalar(dt).setZ(0).lerp(o.vel, 1 - alpha(1));
    const a = alpha(1 + 25 * p.vel.length() / W); // speed in picture widths per second
    return p.set(o.x + (p.x - o.x) * a, o.y + (p.y - o.y) * a, o.z + (p.z - o.z) * a * 0.4); // depth is the noisiest
  });
  now.t = t;
  return smoothed[key] = now;
}

// ---------- placing the anatomy ----------
const FRONT = V(0, 0, 1), UP = V(0, 1, 0);
const SKIN = 1.1;          // tracked face width is skin to skin; the skull is narrower
let faceRatio = null;      // this person's face height / width, learned while they look straight ahead

function show(name, matrix) {
  const m = mesh[name];
  m.userData.placed = !!matrix; // soft tissue and labels follow a bone even when the bone itself is switched off
  if (matrix) m.matrix.copy(matrix);
  m.visible = !!matrix && S[m.userData.layer];
}
function bone(name, P, Q, hintW, hintM = FRONT, opts) {
  const { A, B } = mesh[name].userData;
  show(name, P && Q && P.distanceTo(Q) > 1 ? segmentMatrix(A, B, hintM, P, Q, hintW, opts) : null);
}

const HEAD = ['skull', 'jaw', 'brain', 'muscle', 'neck'];
const isHandBone = (n) => /^(carpals|mc|ph)/.test(n);

// Rib cage (hung from the shoulders) and pelvis with lower spine (set on the hips).
function placeTorso(p) {
  if (!p || !seen(p, 11, 12)) { show('ribcage', null); show('pelvis', null); return null; }
  const sMid = p[11].clone().add(p[12]).multiplyScalar(0.5);
  const mS = refs.shoulderL.clone().add(refs.shoulderR).multiplyScalar(0.5);
  const mH = refs.hipL.clone().add(refs.hipR).multiplyScalar(0.5);
  const X = p[11].clone().sub(p[12]).divideScalar(refs.shoulderL.x - refs.shoulderR.x).multiplyScalar(S.bodyW);
  const hMid = p[23].clone().add(p[24]).multiplyScalar(0.5);
  // The tracker guesses hips that are out of frame, and guesses them too high: ignore a torso too short to be real.
  const hips = seen(p, 23, 24) && sMid.distanceTo(hMid) > 1.3 * p[11].distanceTo(p[12]);
  const Y = hips ? sMid.clone().sub(hMid).divideScalar(mS.y - mH.y)
    // hips out of frame (desk webcam): assume an upright torso of average proportions
    : UP.clone().addScaledVector(X, -UP.dot(X) / X.lengthSq()).setLength(X.length());
  const depth = (x) => V().crossVectors(x, Y).setLength(Math.sqrt(x.length() * Y.length()));
  const ribcage = basisMatrix(X, Y, depth(X), mS, sMid);
  show('ribcage', ribcage);
  if (hips) { // same spine line as the rib cage, but as wide as this person's hips
    const hX = p[23].clone().sub(p[24]).divideScalar(refs.hipL.x - refs.hipR.x);
    show('pelvis', basisMatrix(hX, Y, depth(hX), mH, hMid));
  } else show('pelvis', null);
  return { ribcage, fwd: depth(X).normalize(), scale: Y.length() }; // scale = video pixels per mm of this body
}

function placeHead(f, jawOpen, torso) {
  if (!f) { HEAD.forEach((n) => show(n, null)); return; }
  const X = f[454].clone().sub(f[234]); const width = X.length(); X.normalize();
  const Y = f[10].clone().sub(f[152]); Y.addScaledVector(X, -Y.dot(X)).normalize();
  const Z = V().crossVectors(X, Y);

  // Fit to this head: width from cheek to cheek, height from between the eyes to the upper lip.
  const modelRatio = (refs.nasion.y - refs.incisor.y) / (refs.faceWidth * SKIN);
  if (Z.z > 0.92 && jawOpen < 0.08) {
    const r = f[168].clone().sub(f[13]).dot(Y) / width;
    faceRatio = faceRatio === null ? r : faceRatio + (r - faceRatio) * 0.03;
  }
  const sx = width / (refs.faceWidth * SKIN);
  const sy = sx * (faceRatio ?? modelRatio) / modelRatio;

  const at = f[168].clone().addScaledVector(Z, -6 * sx); // bone sits a few mm under the skin
  const M = basisMatrix(X.clone().multiplyScalar(sx * S.headW), Y.clone().multiplyScalar(sy * S.headH),
    Z.clone().multiplyScalar(sx * S.headD), refs.nasion, at);

  if (torso) { // face and body depths are tracked separately: set the head at the depth of the neck's base
    const base = mesh.neck.userData.B.clone().applyMatrix4(torso.ribcage);
    const top = mesh.neck.userData.A.clone().applyMatrix4(M);
    M.elements[14] += base.z - top.z; top.z = base.z;
    bone('neck', top, base, Z.clone().add(torso.fwd));
  } else show('neck', null);

  show('skull', M); show('brain', M); show('muscle', M);
  const h = refs.jawHinge;
  show('jaw', M.clone().multiply(new THREE.Matrix4().makeTranslation(h.x, h.y, h.z))
    .multiply(new THREE.Matrix4().makeRotationX(jawOpen * 0.5))
    .multiply(new THREE.Matrix4().makeTranslation(-h.x, -h.y, -h.z)));
}

// A joint counts only if the tracker is confident and it is inside the picture: joints guessed beyond the edge are unreliable.
const seen = (p, ...ids) => ids.every((i) => p[i].vis > 0.5 && p[i].x > -0.15 * W && p[i].x < 1.15 * W && p[i].y < 0.15 * H && p[i].y > -1.15 * H);

function placeLimbs(p, torso) {
  const names = Object.keys(mesh).filter((n) => /^(humerus|forearm|femur|shin|foot)/.test(n));
  if (!torso) { names.forEach((n) => show(n, null)); return; }
  for (const [s, o] of [['L', 0], ['R', 1]]) {
    const j = (i) => p[i + o];
    const ok = (...ids) => seen(p, ...ids.map((i) => i + o));
    const cap = { maxThick: torso.scale * 1.1 };
    bone('humerus' + s, ok(13) && j(11), j(13), torso.fwd, FRONT, cap);
    bone('forearm' + s, ok(13, 15) && j(13), j(15), palm[s] || FRONT, FRONT, cap);
    bone('femur' + s, ok(23, 25) && j(23), j(25), torso.fwd, FRONT, cap);
    bone('shin' + s, ok(25, 27) && j(25), j(27), torso.fwd, FRONT, cap);
    // A foot seen from the front is too foreshortened to measure: size it from the body instead.
    bone('foot' + s, ok(27, 29, 31) && j(29), j(31), j(25).clone().sub(j(27)), UP, { fixed: torso.scale });
  }
}

const palm = {}; // side -> direction the palm faces, when that hand is tracked
function placeHand(s, h, wrist) {
  const names = Object.keys(mesh).filter((n) => isHandBone(n) && n.endsWith(s));
  if (!h) { delete palm[s]; names.forEach((n) => show(n, null)); return; }
  if (wrist) h = h.map((q) => q.clone().setZ(q.z - h[0].z + wrist.z)); // hand depth is only known relative to its wrist
  const n = V().crossVectors(h[5].clone().sub(h[0]), h[17].clone().sub(h[0])).normalize();
  if (s === 'L') n.negate();
  palm[s] = n;
  const mix = (a, b, t) => h[a].clone().lerp(h[b], t);
  bone('carpals' + s, mix(0, 9, 0.18), h[9], n);
  bone('mc0' + s, h[1], h[2], n); bone('ph00' + s, h[2], h[3], n); bone('ph02' + s, h[3], h[4], n);
  for (let i = 1; i < 5; i++) {
    const k = i * 4 + 1; // this finger's knuckle
    bone(`mc${i}${s}`, mix(0, k, 0.36), h[k], n);
    for (let seg = 0; seg < 3; seg++) bone(`ph${i}${seg}${s}`, h[k + seg], h[k + seg + 1], n);
  }
}

// ---------- camera and main loop ----------
const video = $('video');
const testImage = new URLSearchParams(location.search).get('img'); // ?img=photo.jpg tests without a camera
let source = video, facing = 'user', lastTime = -1;

async function startCamera() {
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
  });
  await video.play();
  $('stage').classList.toggle('mirror', facing === 'user');
}

function frame() {
  requestAnimationFrame(frame);
  const w = source.videoWidth || source.naturalWidth, h = source.videoHeight || source.naturalHeight;
  if (!w) return;
  if (w !== W || h !== H) resize(w, h);
  const t = testImage ? performance.now() : video.currentTime;
  if (t === lastTime) return;
  lastTime = t;
  const r = tracker(source, performance.now()); ticks++;
  let pose = track('pose', r.poseLandmarks[0]);
  const jaw = r.faceBlendshapes[0]?.categories.find((c) => c.categoryName === 'jawOpen')?.score ?? 0;
  const face = track('face', r.faceLandmarks[0]);
  // Up close (a selfie, a hand near the lens) the body tracker sometimes invents a tiny body: when a face is
  // tracked, believe a body only if its shoulders are wider than that face and sit below it.
  if (pose && face && !(pose[11].distanceTo(pose[12]) > 1.3 * face[454].distanceTo(face[234]) && (pose[11].y + pose[12].y) / 2 < face[168].y)) pose = null;
  const torso = placeTorso(pose);
  placeHead(face, jaw, torso);
  placeHand('L', track('handL', r.leftHandLandmarks[0]), pose?.[15]);
  placeHand('R', track('handR', r.rightHandLandmarks[0]), pose?.[16]);
  placeLimbs(pose, torso);
  for (const m of soft) {
    const p = mesh[m.userData.parent];
    m.visible = !!p.userData.placed && S[m.userData.layer];
    if (m.visible) m.matrix.copy(p.matrix);
  }
  renderer.render(scene, camera);
  const lc = $('labels'), dpr = devicePixelRatio || 1;
  const cw = Math.round(lc.clientWidth * dpr), ch = Math.round(lc.clientHeight * dpr);
  if (lc.width !== cw || lc.height !== ch) { lc.width = cw; lc.height = ch; }
  const g = lc.getContext('2d'), k = Math.min(cw / W, ch / H); // the picture is fitted inside the view, not cropped
  const ox = (cw - W * k) / 2, oy = (ch - H * k) / 2;
  g.clearRect(0, 0, cw, ch);
  // Round lens: the X-ray shows only inside a circle that follows a hand (it waits where the hand was last seen).
  const hand = smoothed.handR || smoothed.handL;
  if (hand) lensAt = hand[9].clone();
  lensAt ||= V(W / 2, -H / 2, 0); lensR = S.lensSize * H;
  canvas.style.clipPath = $('dim').style.clipPath = S.lens // the stage is mirrored as a whole, so this stays in unmirrored picture space
    ? `circle(${lensR * k / dpr}px at ${(ox + lensAt.x * k) / dpr}px ${(oy - lensAt.y * k) / dpr}px)` : '';
  if (S.lens) {
    const mirror = $('stage').classList.contains('mirror');
    g.lineWidth = 2 * dpr; g.strokeStyle = '#6fd3ff'; g.shadowColor = '#6fd3ff'; g.shadowBlur = 12 * dpr;
    g.beginPath(); g.arc(ox + (mirror ? W - lensAt.x : lensAt.x) * k, oy - lensAt.y * k, lensR * k, 0, 7); g.stroke();
    g.shadowBlur = 0;
  }
  if (S.labels) drawLabels(g, k, ox, oy, 12 * dpr, cw);
  status(pose || face ? '' : 'Step into view of the camera');
}

// ---------- name labels ----------
let lensAt = null, lensR = 0; // lens centre and radius, in scene units
function drawLabels(g, k, ox, oy, px, width) { // k = canvas pixels per video pixel, (ox, oy) = where the picture starts
  const mirror = $('stage').classList.contains('mirror');
  const pts = [];
  for (const l of labels) {
    const m = mesh[l.group];
    if (!m.userData.placed || !S[l.layer]) continue;
    const p = l.at.clone().applyMatrix4(m.matrix);
    if (S.lens && Math.hypot(p.x - lensAt.x, p.y - lensAt.y) > lensR) continue;
    pts.push({ text: l.text, x: ox + (mirror ? W - p.x : p.x) * k, y: oy - p.y * k });
  }
  if (!pts.length) return;
  const mid = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  g.font = `${px}px system-ui, "Segoe UI", Roboto, sans-serif`; g.textBaseline = 'middle'; g.lineJoin = 'round';
  for (const left of [true, false]) { // one column of names each side of the body, pointers running to the parts
    const col = pts.filter((p) => (p.x < mid) === left).sort((a, b) => a.y - b.y);
    if (!col.length) continue;
    const room = Math.max(...col.map((p) => g.measureText(p.text).width)) + px;
    const edge = left ? Math.max(room, Math.min(...col.map((p) => p.x)) - 3 * px) : Math.min(width - room, Math.max(...col.map((p) => p.x)) + 3 * px);
    let y = -Infinity;
    for (const p of col) {
      y = Math.max(p.y, y + px * 1.3);
      g.lineWidth = Math.max(1, px / 12); g.strokeStyle = '#6fd3ffb0';
      g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(edge, y); g.stroke();
      g.fillStyle = '#6fd3ff'; g.beginPath(); g.arc(p.x, p.y, px / 6, 0, 7); g.fill();
      g.textAlign = left ? 'right' : 'left';
      const tx = edge + (left ? -px / 3 : px / 3);
      g.lineWidth = px / 4; g.strokeStyle = '#05090d'; g.strokeText(p.text, tx, y);
      g.fillStyle = '#dff3ff'; g.fillText(p.text, tx, y);
    }
  }
}

// ---------- controls ----------
function bindControls() {
  for (const el of document.querySelectorAll('[data-key]')) {
    const key = el.dataset.key, box = el.type === 'checkbox';
    if (box) el.checked = S[key]; else el.value = S[key];
    el.addEventListener('input', () => {
      S[key] = box ? el.checked : +el.value;
      save(); applySettings();
      if (key === 'fast') location.reload(); // a different set of tracking models has to be loaded
    });
  }
  $('reset').onclick = () => { Object.assign(S, DEFAULTS); faceRatio = null; save(); location.reload(); };
  $('flip').onclick = () => { facing = facing === 'user' ? 'environment' : 'user'; startCamera().catch(fail); };
  $('toggle').onclick = () => { const p = $('panel'); p.hidden = !p.hidden; $('toggle').setAttribute('aria-expanded', !p.hidden); };
  $('snap').onclick = snapshot;
  $('lensBtn').onclick = () => document.querySelector('[data-key=lens]').click();
  if (innerWidth < 700) $('toggle').click(); // on a phone the controls would take half the screen: start with the picture full size
  applySettings();
}
function applySettings() {
  for (const k in SOLID) SOLID[k].opacity = XRAY[k].uniforms.opacity.value = S[OPACITY[k]];
  for (const m of Object.values(mesh)) m.material = (S.xray ? XRAY : SOLID)[m.userData.kind];
  $('dim').style.opacity = S.dim;
  $('lensBtn').setAttribute('aria-pressed', S.lens);
}
function snapshot() {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  if ($('stage').classList.contains('mirror')) { g.translate(W, 0); g.scale(-1, 1); }
  g.drawImage(source, 0, 0, W, H);
  g.save();
  if (S.lens && lensAt) { g.beginPath(); g.arc(lensAt.x, -lensAt.y, lensR, 0, 7); g.strokeStyle = '#6fd3ff'; g.lineWidth = 2; g.stroke(); g.clip(); }
  g.fillStyle = `rgba(0,8,16,${S.dim})`; g.fillRect(0, 0, W, H);
  renderer.render(scene, camera); g.drawImage(canvas, 0, 0, W, H); // render right before reading the WebGL canvas
  g.restore(); // drops the lens clip and the mirroring, so the names read normally
  if (S.labels) drawLabels(g, 1, 0, 0, Math.max(11, H / 45), W);
  const a = document.createElement('a');
  a.download = 'xray-mirror.png'; a.href = c.toDataURL('image/png'); a.click();
}

const fail = (e) => status(e.name === 'NotAllowedError' ? 'Camera access was refused. Allow the camera for this page and reload.'
  : e.name === 'NotFoundError' ? 'No camera found on this device.' : 'Could not start: ' + e.message);

async function main() {
  bindControls();
  status('Loading anatomy and tracking…');
  await Promise.all([loadAnatomy(), loadTracker()]);
  if (testImage) {
    source = $('photo'); source.src = testImage; source.hidden = false; video.hidden = true;
    await source.decode();
  } else {
    status('Starting camera…');
    await startCamera();
  }
  status('');
  frame();
}
main().catch(fail);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
