// Placement maths: where a bone model goes, given the tracked joints.
import { Matrix4, Vector3 } from './vendor/three.module.js';

// Rotation whose y axis is `axis` and whose z axis leans toward `hint`.
function frame(axis, hint) {
  const y = axis.clone().normalize();
  let z = hint.clone().addScaledVector(y, -hint.dot(y));
  if (z.lengthSq() < 1e-8) z = new Vector3(1, 0, 0).cross(y); // hint lies along the bone: any roll will do
  if (z.lengthSq() < 1e-8) z = new Vector3(0, 0, 1).cross(y);
  z.normalize();
  return new Matrix4().makeBasis(new Vector3().crossVectors(y, z), y, z);
}

// Matrix that carries model point A to P and B to Q (same scale in all directions),
// rolled about the bone so the model's `hintM` side faces `hintW`.
// `maxThick` caps the bone's thickness scale: tracked depth is noisy, and a limb that reads
// too long must not also turn fat. `fixed` sets one size outright instead of stretching to reach Q.
export function segmentMatrix(A, B, hintM, P, Q, hintW, { maxThick = Infinity, fixed } = {}) {
  const dm = B.clone().sub(A), dw = Q.clone().sub(P);
  const s = fixed ?? dw.length() / dm.length(), thick = Math.min(s, maxThick);
  return new Matrix4().makeTranslation(P.x, P.y, P.z)
    .multiply(frame(dw, hintW)).multiply(new Matrix4().makeScale(thick, s, thick))
    .multiply(frame(dm, hintM).transpose())
    .multiply(new Matrix4().makeTranslation(-A.x, -A.y, -A.z));
}

// Matrix that carries model point `from` to `to`, with the model's x, y, z axes sent to X, Y, Z (not unit: they carry the scale).
export function basisMatrix(X, Y, Z, from, to) {
  return new Matrix4().makeBasis(X, Y, Z).setPosition(to)
    .multiply(new Matrix4().makeTranslation(-from.x, -from.y, -from.z));
}
