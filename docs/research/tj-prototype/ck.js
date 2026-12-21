// headless crashcat cube heap: main.js's world, stepped at a fixed 1/60, no rendering
import { quat, vec3 } from 'mathcat';
import { addBroadphaseLayer, addObjectLayer, box, createWorld, createWorldSettings, enableCollision, MotionType, plane, registerAll, rigidBody, updateWorld } from 'crashcat';

let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const randomInRange = (min, max) => random() * (max - min) + min;

registerAll();
const worldSettings = createWorldSettings();
const BP_MOVING = addBroadphaseLayer(worldSettings), BP_STATIC = addBroadphaseLayer(worldSettings);
const OL_MOVING = addObjectLayer(worldSettings, BP_MOVING), OL_STATIC = addObjectLayer(worldSettings, BP_STATIC);
enableCollision(worldSettings, OL_MOVING, OL_MOVING);
enableCollision(worldSettings, OL_MOVING, OL_STATIC);
worldSettings.gravity = [ 0, -50, 0 ];
const world = createWorld(worldSettings);
rigidBody.create(world, { shape: plane.create({ plane: { normal: [ 0, 1, 0 ], constant: 0 }, halfExtent: 50 }), objectLayer: OL_STATIC, motionType: MotionType.STATIC, position: vec3.fromValues(0, 0, 0), restitution: 0, friction: 0.5 });
const cubes = [];
const cubeShape = box.create({ halfExtents: [ 0.25, 0.25, 0.25 ], convexRadius: 0.05 });
const COUNT = 1000;
for (let i = 0; i < COUNT; i++) {
  const position = vec3.fromValues(randomInRange(-2.5, 2.5), randomInRange(0, 10), randomInRange(-2.5, 2.5));
  cubes.push(rigidBody.create(world, { shape: cubeShape, objectLayer: OL_MOVING, motionType: MotionType.DYNAMIC, position, quaternion: quat.create(), restitution: 0, friction: 0.5, mass: 1 }));
}
const step = () => {
  const cube = cubes[Math.floor(random() * cubes.length)];
  rigidBody.setPosition(world, cube, [ 0, randomInRange(0, 10), 0 ], true);
  rigidBody.setLinearVelocity(world, cube, vec3.fromValues(0, 0, 0));
  rigidBody.setAngularVelocity(world, cube, vec3.fromValues(0, 0, 0));
  updateWorld(world, undefined, 1 / 60);
};
const WARM = 0, FRAMES = 0;
const cs = () => { let s = 0; for (const c of cubes) s += c.position[0] + c.position[1] * 3 + c.position[2] * 7 + c.quaternion[0] * 11 + c.quaternion[3] * 13; return s; };
console.log("init", cs());
for (let i = 0; i < 200; i++) { step(); console.log(i, cs()); }
for (let i = 0; i < WARM; i++) step();
const t0 = performance.now();
for (let i = 0; i < FRAMES; i++) step();
const t1 = performance.now();
let sum = 0;
for (const c of cubes) sum += c.position[0] + c.position[1] * 3 + c.position[2] * 7;
console.log(`frames ${WARM}..${WARM + FRAMES}: ${((t1 - t0) / FRAMES).toFixed(2)} ms a step, checksum ${sum}`);
