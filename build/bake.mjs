// Shrinks the raw BodyParts3D STL parts and packs them into ../models/anatomy.{bin,json}.
// Output axes (mm): x = subject's left, y = up, z = front. Source is x = left, y = back, z = up.
import fs from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { GROUPS } from './groups.mjs';
import { LABELS } from './labels.mjs';

await MeshoptSimplifier.ready;
const pick = JSON.parse(fs.readFileSync('pick.json', 'utf8'));

function readStl(id) { // -> welded {pos: Float32Array, idx: Uint32Array}
  const b = fs.readFileSync(`raw/${id}.stl`);
  const n = b.readUInt32LE(80);
  if (b.length !== 84 + n * 50) throw new Error(`${id}: not a binary STL`);
  const seen = new Map(), pos = [], idx = new Uint32Array(n * 3);
  for (let t = 0; t < n; t++) for (let v = 0; v < 3; v++) {
    const o = 84 + t * 50 + 12 + v * 12;
    const key = b.toString('latin1', o, o + 12);
    let i = seen.get(key);
    if (i === undefined) {
      i = pos.length / 3; seen.set(key, i);
      pos.push(b.readFloatLE(o), b.readFloatLE(o + 8), -b.readFloatLE(o + 4));
    }
    idx[t * 3 + v] = i;
  }
  return { pos: new Float32Array(pos), idx };
}

function shrink(m, targetTris) {
  const target = Math.max(60, Math.round(targetTris)) * 3;
  if (m.idx.length <= target) return m;
  const [idx] = MeshoptSimplifier.simplify(m.idx, m.pos, 3, target, 1);
  const map = new Int32Array(m.pos.length / 3).fill(-1), pos = [];
  const out = new Uint32Array(idx.length);
  idx.forEach((v, k) => {
    if (map[v] < 0) { map[v] = pos.length / 3; pos.push(m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]); }
    out[k] = map[v];
  });
  return { pos: new Float32Array(pos), idx: out };
}

const verts = (pos) => Array.from({ length: pos.length / 3 }, (_, i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]]);
const mean = (vs) => vs.reduce((a, v) => [a[0] + v[0], a[1] + v[1], a[2] + v[2]], [0, 0, 0]).map((x) => x / vs.length);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function longAxis(vs) { // main direction of a point cloud (power iteration on its covariance)
  const c = mean(vs);
  let d = [0.3, 1, 0.2];
  for (let it = 0; it < 30; it++) {
    const n = [0, 0, 0];
    for (const v of vs) { const r = [v[0] - c[0], v[1] - c[1], v[2] - c[2]], k = dot(r, d); n[0] += r[0] * k; n[1] += r[1] * k; n[2] += r[2] * k; }
    const l = Math.hypot(...n); d = n.map((x) => x / l);
  }
  return d;
}

function ends(vs, name) { // the two joint ends of a bone group: A = near the body, B = far
  let d = longAxis(vs);
  if (name.startsWith('foot') ? d[2] > 0 : d[1] < 0) d = d.map((x) => -x); // A = heel for a foot, else the top
  const t = vs.map((v) => dot(v, d)), lo = Math.min(...t), hi = Math.max(...t), band = (hi - lo) * 0.04;
  let top = vs.filter((_, i) => t[i] > hi - band);
  if (name.startsWith('femur')) { // hip joint = the ball of the femur, which is its inner top part
    top = vs.filter((_, i) => t[i] > hi - (hi - lo) * 0.1).sort((a, b) => Math.abs(a[0]) - Math.abs(b[0]));
    top = top.slice(0, Math.ceil(top.length * 0.35));
    const A = mean(top);
    A[0] += Math.sign(A[0]) * 22; // that found the ball's inner surface; its centre is one radius further out
    return { A, B: mean(vs.filter((_, i) => t[i] < lo + band)) };
  }
  return { A: mean(top), B: mean(vs.filter((_, i) => t[i] < lo + band)) };
}

const partVerts = {}; // part name -> shrunk vertices, for the reference points below
const bins = [], groups = [], boneVerts = [];
let offset = 0;
for (const g of GROUPS) {
  const raw = pick[g.name].map((p) => ({ ...p, m: readStl(p.id) }));
  const total = raw.reduce((s, p) => s + p.m.idx.length / 3, 0);
  const pos = [], idx = [];
  for (const p of raw) {
    const m = shrink(p.m, g.tris * (p.m.idx.length / 3) / total);
    partVerts[p.name] = verts(m.pos);
    const base = pos.length / 3;
    pos.push(...m.pos); for (const i of m.idx) idx.push(base + i);
  }
  const P = new Float32Array(pos), I = new Uint32Array(idx);
  const entry = { name: g.name, layer: g.layer, v: [offset, P.length], i: [offset + P.byteLength, I.length] };
  if (!['skull', 'jaw', 'brain', 'muscle', 'ribcage', 'pelvis'].includes(g.name)) Object.assign(entry, ends(verts(P), g.name));
  if (g.layer !== 'brain' && g.layer !== 'muscle') boneVerts.push([g.name, P]);
  groups.push(entry); bins.push(Buffer.from(P.buffer), Buffer.from(I.buffer));
  offset += P.byteLength + I.byteLength;
  console.log(g.name.padEnd(10), `${total} -> ${I.length / 3} tris`);
}

// Reference points the app lines up with the tracked face and body.
const byY = (vs, frac, top) => { const s = [...vs].sort((a, b) => top ? b[1] - a[1] : a[1] - b[1]); return s.slice(0, Math.max(3, Math.ceil(s.length * frac))); };
const nasal = [...partVerts['left nasal bone'], ...partVerts['right nasal bone']];
const incisors = [...partVerts['left upper central secondary incisor tooth'], ...partVerts['right upper central secondary incisor tooth']];
const zyg = [...partVerts['left zygomatic bone'], ...partVerts['right zygomatic bone']].map((v) => v[0]);
const condyle = (s) => { // jaw hinge: the top back corner of the mandible on one side
  const half = partVerts.mandible.filter((v) => v[0] * s > 10);
  const top = byY(half, 0.03, true).sort((a, b) => a[2] - b[2]);
  return mean(top.slice(0, Math.ceil(top.length / 2)));
};
const G = Object.fromEntries(groups.map((g) => [g.name, g]));
for (const S of 'LR') { // wrist bones are a blob, not a stick: place them by their centre and the middle knuckle
  G['carpals' + S].A = mean(pick['carpals' + S].flatMap((p) => partVerts[p.name]));
  G['carpals' + S].B = G['mc2' + S].B;
}
const refs = {
  nasion: mean(byY(nasal, 0.1, true)),
  incisor: mean(byY(incisors, 0.1, false)),
  faceWidth: Math.max(...zyg) - Math.min(...zyg),
  jawHinge: mean([condyle(1), condyle(-1)]),
  shoulderL: G.humerusL.A, shoulderR: G.humerusR.A, hipL: G.femurL.A, hipR: G.femurR.A,
};
console.log(refs);

// ---------- soft tissue (muscles, vessels): each triangle goes with its nearest bone and moves with it ----------
const CELL = 15, grid = new Map();
for (const [name, P] of boneVerts) for (let i = 0; i < P.length; i += 3) {
  const k = `${Math.floor(P[i] / CELL)},${Math.floor(P[i + 1] / CELL)},${Math.floor(P[i + 2] / CELL)}`;
  let c = grid.get(k); if (!c) grid.set(k, c = []);
  c.push(P[i], P[i + 1], P[i + 2], name === 'jaw' ? 'skull' : name); // soft tissue does not swing with the jaw
}
function nearestBone(x, y, z) {
  const c = [x, y, z].map((v) => Math.floor(v / CELL));
  let best = Infinity, who = null;
  for (let r = 0; r <= 14 && !(who && (r - 1) * CELL > Math.sqrt(best)); r++)
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== r) continue;
      const cell = grid.get(`${c[0] + dx},${c[1] + dy},${c[2] + dz}`);
      if (cell) for (let k = 0; k < cell.length; k += 4) {
        const d = (cell[k] - x) ** 2 + (cell[k + 1] - y) ** 2 + (cell[k + 2] - z) ** 2;
        if (d < best) { best = d; who = cell[k + 3]; }
      }
    }
  return who;
}
if (nearestBone(...mean(verts(boneVerts.find(([n]) => n === 'shinL')[1]))) !== 'shinL') throw new Error('nearestBone self-check failed');

const soft = {}; // "<material>_<bone>" -> mesh being built
function addSoft(mat, layer, m, who) { // with `who`, all of it goes with that bone
  const local = new Map();
  for (let t = 0; t < m.idx.length; t += 3) {
    const tri = [m.idx[t], m.idx[t + 1], m.idx[t + 2]];
    const w = who || nearestBone(...[0, 1, 2].map((a) => (m.pos[tri[0] * 3 + a] + m.pos[tri[1] * 3 + a] + m.pos[tri[2] * 3 + a]) / 3));
    if (!w) continue;
    const s = soft[`${mat}_${w}`] ||= { mat, layer, parent: w, pos: [], idx: [] };
    for (const v of tri) {
      let i = local.get(w + v);
      if (i === undefined) { i = s.pos.length / 3; local.set(w + v, i); s.pos.push(m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]); }
      s.idx.push(i);
    }
  }
}
for (const [mat, layer, parts, budget, who] of [['heart', 'heart', pick.softHeart, 12000, 'ribcage'], ['muscle', 'muscle', pick.softMuscle, 280000], ['vein', 'vessel', pick.softVein, 14000], ['artery', 'vessel', pick.softArtery, 16000]]) {
  const size = (p) => (fs.statSync(`raw/${p.id}.stl`).size - 84) / 50;
  const total = parts.reduce((s, p) => s + size(p), 0);
  for (const p of parts) {
    const m = shrink(readStl(p.id), Math.max(150, budget * size(p) / total));
    partVerts[p.name] = verts(m.pos);
    addSoft(mat, layer, m, who);
  }
  console.log(mat, parts.length, 'parts');
}

// The dataset has no arm or leg vessels: draw the main ones as tubes beside the bones (positions approximate).
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => a.map((x) => x / Math.hypot(...a));
function tube(pts, r, sides = 6) {
  const pos = [], idx = [];
  pts.forEach((p, k) => {
    const t = unit(sub(pts[Math.min(pts.length - 1, k + 1)], pts[Math.max(0, k - 1)]));
    const u = unit(cross(t, [0.31, 0.2, 0.93])), v = cross(t, u);
    for (let s = 0; s < sides; s++) { const an = s / sides * 2 * Math.PI; pos.push(...[0, 1, 2].map((i) => p[i] + r * (Math.cos(an) * u[i] + Math.sin(an) * v[i]))); }
    if (k) for (let s = 0; s < sides; s++) { const q = (k - 1) * sides, n = (s + 1) % sides; idx.push(q + s, q + n, q + sides + s, q + n, q + sides + n, q + sides + s); }
  });
  return { pos, idx };
}
const labels = [];
[ // [bone, material, label, mm toward the midline, mm forward, radius]
  ['humerus', 'artery', 'Brachial artery', 18, 6, 2.2], ['humerus', 'vein', 'Basilic vein', 26, -4, 2], ['humerus', 'vein', 'Cephalic vein', -24, 12, 1.8],
  ['forearm', 'artery', 'Radial artery', -10, 12, 1.6], ['forearm', 'artery', 'Ulnar artery', 14, 9, 1.6], ['forearm', 'vein', 'Forearm veins', -18, 4, 1.6], ['forearm', 'vein', '', 18, -2, 1.6],
  ['femur', 'artery', 'Femoral artery', 24, 26, 3], ['femur', 'vein', 'Femoral vein', 32, 18, 3], ['femur', 'vein', 'Great saphenous vein', 46, 6, 2],
  ['shin', 'artery', 'Tibial artery', 8, 14, 2], ['shin', 'vein', '', 30, 4, 1.8], ['shin', 'vein', 'Small saphenous vein', -20, -14, 1.6],
  ...[1, 2, 3, 4].map((i) => [`mc${i}`, 'vein', i === 2 ? 'Veins of the hand' : '', 0, -7, 1.1]),
].forEach(([bone, mat, text, med, fwd, r], n) => {
  for (const S of 'LR') {
    const { A, B } = G[bone + S], inward = -Math.sign(A[0]);
    const pts = Array.from({ length: 12 }, (_, k) => {
      const t = k / 11, slim = 1 - 0.3 * t; // limbs narrow toward their far end
      return [A[0] + (B[0] - A[0]) * t + inward * (med * slim + 3 * Math.sin(t * 9 + n)), A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t + fwd * slim + 2 * Math.sin(t * 7 + n)];
    });
    addSoft(mat, 'vessel', tube(pts, r), bone + S);
    if (text && S === 'LR'[n % 2]) labels.push({ text, group: bone + S, layer: 'vessel', at: pts[6] });
  }
});

const groupOf = {};
for (const [g, ps] of Object.entries(pick)) for (const p of ps) groupOf[p.name] = g;
for (const [text, re] of LABELS) {
  const name = Object.keys(partVerts).find((n) => re.test(n));
  if (!name) { console.warn('no part for label:', text); continue; }
  const at = mean(partVerts[name]), g = groupOf[name];
  labels.push(g.startsWith('soft') ? { text, group: nearestBone(...at), layer: { softMuscle: 'muscle', softHeart: 'heart' }[g] || 'vessel', at }
    : { text, group: g, layer: G[g].layer, at });
}

for (const [name, s] of Object.entries(soft)) {
  const P = new Float32Array(s.pos), I = new Uint32Array(s.idx);
  groups.push({ name, layer: s.layer, mat: s.mat, parent: s.parent, v: [offset, P.length], i: [offset + P.byteLength, I.length] });
  bins.push(Buffer.from(P.buffer), Buffer.from(I.buffer));
  offset += P.byteLength + I.byteLength;
}
console.log(Object.keys(soft).length, 'soft groups,', labels.length, 'labels');

fs.mkdirSync('../models', { recursive: true });
fs.writeFileSync('../models/anatomy.bin', Buffer.concat(bins));
fs.writeFileSync('../models/anatomy.json', JSON.stringify({
  credit: 'BodyParts3D, © The Database Center for Life Science, licensed under CC Attribution-Share Alike 2.1 Japan',
  refs, groups, labels: labels.filter((l) => l.group),
}));
console.log('anatomy.bin', (offset / 1e6).toFixed(1), 'MB');
