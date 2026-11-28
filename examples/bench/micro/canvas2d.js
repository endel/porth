// the 2d canvas, which pages use for HUDs, text and generated textures
import { bench, report } from './harness.js';

const canvas = document.createElement('canvas');
canvas.width = 256;
canvas.height = 256;
const context = canvas.getContext('2d'), sprite = document.createElement('canvas');
sprite.width = 32;
sprite.height = 32;
sprite.getContext('2d').fillRect(4, 4, 24, 24);
context.font = '14px sans-serif';

bench('fillRect, 16x16', n => { for (let i = 0; i < n; i++) { context.fillStyle = (i & 1) === 0 ? '#f00' : '#00f'; context.fillRect(i & 127, (i >> 7) & 127, 16, 16); } return context.getImageData(0, 0, 1, 1).data[3]; });
bench('clearRect, whole canvas', n => { for (let i = 0; i < n; i++) context.clearRect(0, 0, 256, 256); return context.getImageData(0, 0, 1, 1).data[3] + n; });
bench('path: arc, fill', n => { for (let i = 0; i < n; i++) { context.beginPath(); context.arc(128, 128, 20 + (i & 31), 0, Math.PI * 2); context.fill(); } return context.getImageData(128, 128, 1, 1).data[3]; });
bench('path: four lines, stroke', n => { for (let i = 0; i < n; i++) { context.beginPath(); context.moveTo(10, 10); context.lineTo(200, 30 + (i & 31)); context.lineTo(120, 200); context.lineTo(30, 90); context.stroke(); } return context.getImageData(10, 10, 1, 1).data[3] + n; });
bench('fillText, 12 characters', n => { for (let i = 0; i < n; i++) context.fillText('60 FPS (0-60)', 10, 20 + (i & 127)); return context.getImageData(12, 20, 1, 1).data[3] + n; });
bench('measureText', n => { let s = 0; for (let i = 0; i < n; i++) s += context.measureText('60 FPS (0-60)').width; return s; });
bench('drawImage, 32x32 canvas', n => { for (let i = 0; i < n; i++) context.drawImage(sprite, i & 127, (i >> 7) & 127); return context.getImageData(8, 8, 1, 1).data[3] + n; });
bench('save, translate, restore', n => { for (let i = 0; i < n; i++) { context.save(); context.translate(1, 1); context.restore(); } return n; });
bench('getImageData, 64x64', n => { let s = 0; for (let i = 0; i < n; i++) s += context.getImageData(0, 0, 64, 64).data[3]; return s + n; });

report('canvas2d');
