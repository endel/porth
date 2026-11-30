// three.js in a headset: a ring of cubes around where the viewer stands. With no headset (or no OpenXR runtime)
// the same scene shows in the window. PORTH_XR_FRAMES=n ends the session after n frames.
import * as THREE from 'three';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101418);
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.05, 50);
camera.position.set(0, 1.6, 0);
scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 1.5));
const sun = new THREE.DirectionalLight(0xffffff, 2.5);
sun.position.set(3, 5, 4);
scene.add(sun);

const floor = new THREE.Mesh(new THREE.CircleGeometry(4, 48), new THREE.MeshStandardMaterial({ color: 0x2a3138, roughness: 0.9 }));
floor.rotation.x = -Math.PI / 2;
scene.add(floor);

const geometry = new THREE.BoxGeometry(0.3, 0.3, 0.3);
const colors = [ 0xff5a5f, 0x3fa7d6, 0x59cd90, 0xfac05e, 0xee6c4d ];
const cubes = [];
for (let i = 0; i < 12; i++) {
  const cube = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: colors[i % colors.length], roughness: 0.5 }));
  const angle = i / 12 * Math.PI * 2;
  cube.position.set(Math.sin(angle) * 2, 1.2 + 0.4 * Math.sin(angle * 3), -Math.cos(angle) * 2);
  scene.add(cube);
  cubes.push(cube);
}

addEventListener('resize', () => {
  if (renderer.xr.isPresenting) return;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const limit = Number(process.env.PORTH_XR_FRAMES ?? 0);
let frames = 0;
renderer.setAnimationLoop(time => {
  for (const cube of cubes) cube.rotation.set(time / 900, time / 1300, 0);
  renderer.render(scene, camera);
  if (renderer.xr.isPresenting && ++frames === limit) renderer.xr.getSession().end();
});

// what three.js's VRButton does on a click: nothing draws a button here, so the session is asked for outright
if (navigator.xr && await navigator.xr.isSessionSupported('immersive-vr')) {
  const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: [ 'local-floor' ] });
  session.addEventListener('end', () => console.log('session ended'));
  await renderer.xr.setSession(session);
  console.log('presenting in the headset');
} else {
  console.log('no headset: drawing in the window');
}
