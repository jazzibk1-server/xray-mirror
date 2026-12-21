// Which BodyParts3D parts go into which mesh group of the app. `tris` is the triangle budget after shrinking.
const side = (re) => (n, s) => n.includes(s) && re.test(n);
const FINGERS = ['thumb', 'index finger', 'middle finger', 'ring finger', 'little finger'];
const ORD = ['first', 'second', 'third', 'fourth', 'fifth'];

export const GROUPS = [
  { name: 'skull', layer: 'skull', tris: 45000, test: (n) =>
      /^(occipital bone|frontal bone|sphenoid bone|ethmoid|vomer)$/.test(n) ||
      /(temporal bone|parietal bone|zygomatic bone|lacrimal bone|nasal bone|maxilla|palatine bone|inferior nasal concha)$/.test(n) ||
      /upper .*tooth$/.test(n) },
  { name: 'jaw', layer: 'skull', tris: 14000, test: (n) => n === 'mandible' || /lower .*tooth$/.test(n) },
  { name: 'brain', layer: 'brain', tris: 45000, test: (n) =>
      /gyrus|gyri|occipital lobe|insula$|^cerebellum$|^pons$|^medulla oblongata$|white matter structure of cerebral hemisphere|midbrain, nsn/.test(n) &&
      !/hippocamp|cingulate/.test(n) },
  { name: 'muscle', layer: 'muscle', tris: 30000, test: (n) =>
      /orbicularis|zygomaticus|masseter|temporalis$|buccinator|frontalis|levator labii|depressor|mentalis|risorius|nasalis|procerus|corrugator|levator anguli/.test(n) },
  { name: 'neck', layer: 'chest', tris: 9000, test: (n) =>
      /^(atlas|axis)$/.test(n) || /cervical vertebra$/.test(n) || n === 'intervertebral disk of axis' },
  { name: 'ribcage', layer: 'chest', tris: 52000, test: (n) =>
      /thoracic vertebra$/.test(n) || /\brib$/.test(n) || /costal cartilage$/.test(n) ||
      /^(manubrium|body of sternum|xiphoid process)$/.test(n) || /(clavicle|scapula)$/.test(n) },
  { name: 'pelvis', layer: 'chest', tris: 20000, test: (n) =>
      /lumbar vertebra$/.test(n) || n === 'sacrum' || /hip bone$/.test(n) },
];

for (const s of ['left', 'right']) {
  const S = s[0].toUpperCase();
  GROUPS.push(
    { name: 'humerus' + S, layer: 'arms', tris: 3500, test: (n) => n === `${s} humerus` },
    { name: 'forearm' + S, layer: 'arms', tris: 5000, test: (n) => n === `${s} radius` || n === `${s} ulna` },
    { name: 'femur' + S, layer: 'legs', tris: 5000, test: (n) => n === `${s} femur` || n === `${s} patella` },
    { name: 'shin' + S, layer: 'legs', tris: 5000, test: (n) => n === `${s} tibia` || n === `${s} fibula` },
    { name: 'foot' + S, layer: 'legs', tris: 6000, test: (n) => n.includes(s) &&
        /talus|calcaneus|navicular|cuneiform|cuboid|metatarsal|toe$|sesamoid/.test(n) },
    { name: 'carpals' + S, layer: 'hands', tris: 2400, test: (n) => n.includes(s) &&
        /scaphoid|lunate|triquetral|pisiform|trapezium|trapezoid|capitate|hamate/.test(n) },
  );
  FINGERS.forEach((f, i) => {
    GROUPS.push({ name: `mc${i}${S}`, layer: 'hands', tris: 500, test: (n) => n === `${s} ${ORD[i]} metacarpal bone` });
    for (const [k, seg] of ['proximal', 'middle', 'distal'].entries()) {
      if (i === 0 && seg === 'middle') continue; // the thumb has no middle phalanx
      GROUPS.push({ name: `ph${i}${k}${S}`, layer: 'hands', tris: 300, test: (n) => n === `${seg} phalanx of ${s} ${f}` });
    }
  });
}
