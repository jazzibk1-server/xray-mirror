// Downloads the BodyParts3D STL files the app needs into build/raw (skips files already there).
import fs from 'node:fs';
import { GROUPS } from './groups.mjs';

const DATA = 'https://raw.githubusercontent.com/Kevin-Mattheus-Moerman/BodyParts3D/main/assets/BodyParts3D_data/';
const BASE = DATA + 'stl/';
const get = async (url, file) => { if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(await (await fetch(url)).arrayBuffer())); };
fs.mkdirSync('raw', { recursive: true });
await get('https://api.github.com/repos/Kevin-Mattheus-Moerman/BodyParts3D/git/trees/main?recursive=1', 'tree.json');
await get(DATA + 'parts_list_e.txt', 'parts.txt');
const have = new Set(JSON.parse(fs.readFileSync('tree.json', 'utf8')).tree
  .filter((e) => e.path.endsWith('.stl')).map((e) => e.path.split('/').pop().replace('.stl', '')));
const parts = fs.readFileSync('parts.txt', 'utf8').split(/\r?\n/).slice(1)
  .map((l) => l.split('\t')).filter((a) => have.has(a[0]));

const pick = {}; // group name -> [{id, name}]
for (const [id, name] of parts) {
  const g = GROUPS.find((g) => g.test(name));
  if (g) (pick[g.name] ||= []).push({ id, name });
}

// Soft tissue that follows the bones: every muscle not already in a group, and the large vessels of the trunk and neck.
await get(DATA + 'conventional_part_of.txt', 'part_of.txt');
const up = {}, nm = {};
for (const [a, an, b] of fs.readFileSync('part_of.txt', 'utf8').split(/\r?\n/).slice(1).map((l) => l.split('\t'))) { (up[b] ||= []).push(a); nm[a] = an; }
const isMuscle = (id, seen = new Set()) => (up[id] || []).some((p) => !seen.has(p) &&
  (seen.add(p), /muscular system|musculature|set of muscles/.test(nm[p]) || isMuscle(p, seen)));
const ORGAN = /ventric|papillary|mesenteric|gastric|hepatic|splenic|celiac|pulmonary|renal/; // vessels of organs the app does not draw
const taken = new Set(Object.values(pick).flat().map((p) => p.id));
for (const [id, name] of parts) {
  if (taken.has(id) || ORGAN.test(name)) continue;
  const k = name === 'wall of heart' ? 'softHeart' : /\b(veins?|vena cava|coronary sinus)\b/.test(name) ? 'softVein' : /\b(artery|aorta)\b/.test(name) ? 'softArtery' : isMuscle(id) ? 'softMuscle' : null;
  if (k) (pick[k] ||= []).push({ id, name });
}

const missing =GROUPS.filter((g) => !pick[g.name]).map((g) => g.name);
if (missing.length) throw new Error('groups with no parts: ' + missing.join(', '));
fs.writeFileSync('pick.json', JSON.stringify(pick, null, 1));

const todo = Object.values(pick).flat().filter((p) => !fs.existsSync(`raw/${p.id}.stl`));
console.log(`${Object.values(pick).flat().length} parts, ${todo.length} to download`);
let i = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
  while (i < todo.length) {
    const p = todo[i++];
    const r = await fetch(BASE + p.id + '.stl');
    if (!r.ok) throw new Error(`${p.id} ${r.status}`);
    fs.writeFileSync(`raw/${p.id}.stl`, Buffer.from(await r.arrayBuffer()));
  }
}));
console.log('done');
