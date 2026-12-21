// Run: node fit.test.mjs
import assert from 'node:assert/strict';
import { Vector3 } from './vendor/three.module.js';
import { segmentMatrix, basisMatrix } from './fit.js';

const near = (a, b) => assert.ok(a.distanceTo(b) < 1e-6, `${a.toArray()} != ${b.toArray()}`);
const v = (x, y, z) => new Vector3(x, y, z);

// A bone hanging down in the model, placed on a tilted, longer limb.
const A = v(10, 100, 5), B = v(10, 40, 5), front = v(0, 0, 1);
const P = v(300, -200, 0), Q = v(420, -200, 90), cam = v(0, 0, 1);
const M = segmentMatrix(A, B, front, P, Q, cam);
near(A.clone().applyMatrix4(M), P);
near(B.clone().applyMatrix4(M), Q);
// The model's front side still leans toward the camera, and nothing got mirrored.
const f = A.clone().add(front).applyMatrix4(M).sub(P);
assert.ok(f.z > 0);
assert.ok(M.determinant() > 0);
// Hint along the bone must not produce NaN.
assert.ok(segmentMatrix(A, B, front, P, v(300, -200, 50), cam).elements.every(Number.isFinite));

const T = basisMatrix(v(2, 0, 0), v(0, 3, 0), v(0, 0, 2), v(1, 1, 1), v(50, 60, 70));
near(v(1, 1, 1).applyMatrix4(T), v(50, 60, 70));
near(v(2, 2, 1).applyMatrix4(T), v(52, 63, 70));
// A thickness cap keeps both ends in place.
const C = segmentMatrix(A, B, front, P, Q, cam, { maxThick: 0.5 });
near(A.clone().applyMatrix4(C), P); near(B.clone().applyMatrix4(C), Q);
assert.ok(Math.abs(C.determinant() - 0.5 * 0.5 * 2.5) < 1e-6);
console.log('fit ok');
