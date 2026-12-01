// what three.js does on the CPU every frame, and what the minecraft example does once at startup
import * as THREE from 'three';
import { ImprovedNoise } from 'three/addons/math/ImprovedNoise.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { bench, report } from './harness.js';

const a = new THREE.Matrix4().makeRotationY(0.3), b = new THREE.Matrix4().makeTranslation(1, 2, 3), out = new THREE.Matrix4();
const position = new THREE.Vector3(1, 2, 3), quaternion = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.5), scale = new THREE.Vector3(1, 1, 1);
const v = new THREE.Vector3(), euler = new THREE.Euler(0.1, 0.2, 0.3), color = new THREE.Color(), sphere = new THREE.Sphere(new THREE.Vector3(0, 0, -10), 1);
const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 1000);
camera.updateMatrixWorld();
const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));

// 1000 objects, ten to a group
const scene = new THREE.Scene(), leaves = [];
for (let g = 0; g < 100; g++) {
  const group = new THREE.Group();
  for (let i = 0; i < 10; i++) {
    const leaf = new THREE.Object3D();
    leaf.position.set(g, i, 0);
    group.add(leaf);
    leaves.push(leaf);
  }
  scene.add(group);
}
const noise = new ImprovedNoise();
const quad = new THREE.PlaneGeometry(100, 100);
const box = new THREE.BoxGeometry(1, 1, 1);
const mesh = new THREE.Mesh(box, new THREE.MeshBasicMaterial());
mesh.updateMatrixWorld();
const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1));

bench('Matrix4.multiplyMatrices', n => { for (let i = 0; i < n; i++) out.multiplyMatrices(a, b); return out.elements[12]; });
bench('Matrix4.compose', n => { for (let i = 0; i < n; i++) { position.x = i & 7; out.compose(position, quaternion, scale); } return out.elements[12]; });
bench('Matrix4.invert', n => { for (let i = 0; i < n; i++) out.copy(a).invert(); return out.elements[0]; });
bench('Vector3.applyMatrix4', n => { let s = 0; for (let i = 0; i < n; i++) { v.set(i & 15, 1, 2).applyMatrix4(a); s += v.x; } return s; });
bench('Vector3 add, multiplyScalar, length', n => { let s = 0; for (let i = 0; i < n; i++) { v.set(1, 2, 3).add(position).multiplyScalar(0.5); s += v.length(); } return s; });
bench('Quaternion.setFromEuler', n => { for (let i = 0; i < n; i++) { euler.y = i * 0.001; quaternion.setFromEuler(euler); } return quaternion.w; });
bench('Color.setHex', n => { let s = 0; for (let i = 0; i < n; i++) { color.setHex(i & 0xffffff); s += color.r; } return s; });
bench('Frustum.intersectsSphere', n => { let s = 0; for (let i = 0; i < n; i++) { sphere.center.x = (i & 63) - 32; if (frustum.intersectsSphere(sphere)) s++; } return s; });
bench('Object3D.updateMatrixWorld, 1000 moved objects', n => { for (let r = 0; r < n; r += 1000) { for (let i = 0; i < 1000; i++) leaves[i].rotation.y += 0.01; scene.updateMatrixWorld(); } return leaves[5].matrixWorld.elements[0]; });
bench('Object3D.updateMatrixWorld, 1000 still objects', n => { for (let r = 0; r < n; r += 1000) scene.updateMatrixWorld(); return leaves[5].matrixWorld.elements[0]; });
bench('Raycaster against a box', n => { let s = 0; for (let i = 0; i < n; i++) s += raycaster.intersectObject(mesh).length; return s; });
bench('ImprovedNoise.noise', n => { let s = 0; for (let i = 0; i < n; i++) s += noise.noise((i & 127) / 2, (i >> 7) / 2, 0.5); return s; });
bench('PlaneGeometry: new, rotate, translate', n => { let s = 0; for (let i = 0; i < n; i++) { const g = new THREE.PlaneGeometry(100, 100); g.rotateY(Math.PI / 2); g.translate(50, 0, 0); s += g.attributes.position.count; } return s; });
bench('geometry clone and applyMatrix4', n => { let s = 0; for (let i = 0; i < n; i++) s += quad.clone().applyMatrix4(b).attributes.position.count; return s; });
bench('mergeGeometries, 256 quads', n => { let s = 0; const parts = []; for (let i = 0; i < 256; i++) parts.push(quad.clone()); for (let r = 0; r < n; r += 256) s += BufferGeometryUtils.mergeGeometries(parts).attributes.position.count; return s; });

// WebGLRenderer's render list, and the reads its sort makes of each pair of items (painterSortStable)
const materials = [ 0xff5a5f, 0x3fa7d6, 0x59cd90, 0xfac05e, 0xee6c4d ].map(hex => new THREE.MeshStandardMaterial({ color: hex }));
const renderItems = [];
for (let i = 0; i < 1024; i++) {
  const object = new THREE.Mesh(box, materials[i % 5]);
  renderItems.push({ id: object.id, object, geometry: box, material: object.material, materialVariant: 0, groupOrder: 0, renderOrder: object.renderOrder, z: (i * 7919) % 1024, group: null });
}
bench('render item: its own four numbers', n => { let s = 0; for (let i = 0; i < n; i++) { const item = renderItems[i & 1023]; s += item.groupOrder + item.renderOrder + item.z + item.id; } return s; });
bench('render item: material.id over five materials', n => { let s = 0; for (let i = 0; i < n; i++) s += renderItems[i & 1023].material.id; return s; });
bench('render item: object.visible over 1024 meshes', n => { let s = 0; for (let i = 0; i < n; i++) if (renderItems[i & 1023].object.visible) s++; return s; });
bench('render item: object.isSkinnedMesh, which a mesh lacks', n => { let s = 0; for (let i = 0; i < n; i++) if (!renderItems[i & 1023].object.isSkinnedMesh) s++; return s; });
bench('render item: object.matrixWorld.elements', n => { let s = 0; for (let i = 0; i < n; i++) s += renderItems[i & 1023].object.matrixWorld.elements[0]; return s; });
bench('render item: object.layers.test, a method one class up', n => { let s = 0; for (let i = 0; i < n; i++) if (renderItems[i & 1023].object.layers.test(camera.layers)) s++; return s; });

report('three');
