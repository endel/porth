// three.js's WebGPURenderer: every cube is its own draw call, so a frame is mostly calls into the GPU API.
// PORTH_URL='http://x/?count=5000' sets how many; '?webgl' has the same renderer draw through WebGL2 instead
import * as THREE from 'three/webgpu';

const params = new URLSearchParams(location.search);
const count = Number(params.get('count') ?? 2000);

const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: params.has('webgl') });
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
document.body.appendChild(renderer.domElement);
await renderer.init();

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101418);
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 200);
camera.position.set(0, 0, 46);
scene.add(new THREE.HemisphereLight(0xffffff, 0x223344, 1.5));
const sun = new THREE.DirectionalLight(0xffffff, 2.5);
sun.position.set(3, 5, 4);
scene.add(sun);

const geometry = new THREE.BoxGeometry(1, 1, 1);
const materials = [ 0xff5a5f, 0x3fa7d6, 0x59cd90, 0xfac05e, 0xee6c4d ].map(color => new THREE.MeshStandardMaterial({ color, roughness: 0.5 }));
const cubes = [];
// a fixed sequence, so every run draws the same scene
let seed = 1;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < count; i++) {
  const cube = new THREE.Mesh(geometry, materials[i % materials.length]);
  const radius = 6 + 14 * Math.cbrt(random()), theta = random() * Math.PI * 2, phi = Math.acos(2 * random() - 1);
  cube.position.set(radius * Math.sin(phi) * Math.cos(theta), radius * Math.sin(phi) * Math.sin(theta), radius * Math.cos(phi));
  cube.rotation.set(random() * 3, random() * 3, 0);
  cube.userData.spin = 0.2 + random();
  scene.add(cube);
  cubes.push(cube);
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

let last = 0;
renderer.setAnimationLoop(time => {
  const dt = (time - last) / 1000;
  last = time;
  for (const cube of cubes) {
    cube.rotation.x += cube.userData.spin * dt;
    cube.rotation.y += cube.userData.spin * dt * 0.7;
  }
  scene.rotation.y = time / 4000;
  renderer.render(scene, camera);
});
