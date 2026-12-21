# X-Ray Mirror

Live camera overlay of the skull, brain, face muscles and skeleton. Everything runs on the device; no video is uploaded.

- Run on this PC: `node server.mjs`, then open http://localhost:4747 and use the browser's Install button.
- Test without a camera: http://localhost:4747/?img=test/male_full_height_hands.jpg
- Check the placement maths: `node fit.test.mjs`
- Rebuild the anatomy file: `cd build && npm i && node fetch.mjs && node bake.mjs` (downloads about 190 MB into build/raw)
- A phone needs the folder served over HTTPS (camera and install both require it). Upload everything except `build/` and `test/`.

Anatomy models: BodyParts3D, © The Database Center for Life Science, licensed under CC Attribution-Share Alike 2.1 Japan.
The packed models in `models/anatomy.*` are a derived work and carry the same licence.
