// Shrinks the raw BodyParts3D STL parts and packs them into ../models/anatomy.{bin,json}.
// Output axes (mm): x = subject's left, y = up, z = front. Source is x = left, y = back, z = up.
import fs from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { GROUPS } from './groups.mjs';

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
const bins = [], groups = [];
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

fs.mkdirSync('../models', { recursive: true });
fs.writeFileSync('../models/anatomy.bin', Buffer.concat(bins));
fs.writeFileSync('../models/anatomy.json', JSON.stringify({
  credit: 'BodyParts3D, © The Database Center for Life Science, licensed under CC Attribution-Share Alike 2.1 Japan',
  refs, groups,
}));
console.log('anatomy.bin', (offset / 1e6).toFixed(1), 'MB');
