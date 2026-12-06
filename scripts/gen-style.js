// Writes element.style's property accessors into runtime/style.js, between its "generated: begin" and "generated: end"
// lines: one getter and one setter per property, each naming its field literally, so that porffor's inline caches hit
// (a loop of defineProperty would read this._v[name], a hash lookup each time). A setter compares, and marks the element
// only when the value changed: game code sets the same width every frame.
//
//   node scripts/gen-style.js
//
// The properties: those litehtml reads (its style.cpp), those porth_html.cpp reads itself (renamed to --porth-*,
// place-*), and a few more pages set often. One missing is a plain field, not drawn: PORTH_DOM_CHECK=1 names any a
// page sets on its elements.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'runtime/style.js');

const litehtml = `align-content align-items align-self appearance background background-attachment background-clip background-color
  background-image background-origin background-position background-repeat background-size block-size border border-block
  border-block-color border-block-end border-block-end-color border-block-end-style border-block-end-width border-block-start
  border-block-start-color border-block-start-style border-block-start-width border-block-style border-block-width border-bottom
  border-bottom-color border-bottom-left-radius border-bottom-right-radius border-bottom-style border-bottom-width border-collapse
  border-color border-inline border-inline-color border-inline-end border-inline-end-color border-inline-end-style
  border-inline-end-width border-inline-start border-inline-start-color border-inline-start-style border-inline-start-width
  border-inline-style border-inline-width border-left border-left-color border-left-style border-left-width border-radius
  border-right border-right-color border-right-style border-right-width border-spacing border-style border-top border-top-color
  border-top-left-radius border-top-right-radius border-top-style border-top-width border-width bottom box-decoration-break
  box-shadow box-sizing caption-side clear color column-count column-fill column-gap column-rule column-rule-color
  column-rule-style column-rule-width column-span column-width columns container-type content counter-increment counter-reset
  cursor display empty-cells flex flex-basis flex-direction flex-flow flex-grow flex-shrink flex-wrap float font font-family
  font-size font-style font-variant font-weight gap grid grid-area grid-auto-columns grid-auto-flow grid-auto-rows grid-column
  grid-column-end grid-column-start grid-row grid-row-end grid-row-start grid-template grid-template-areas
  grid-template-columns grid-template-rows height inline-size inset inset-block inset-block-end inset-block-start inset-inline
  inset-inline-end inset-inline-start justify-content justify-items justify-self left line-height list-style list-style-image
  list-style-position list-style-type margin margin-block margin-block-end margin-block-start margin-bottom margin-inline
  margin-inline-end margin-inline-start margin-left margin-right margin-top mask mask-clip mask-composite mask-image mask-mode
  mask-origin mask-position mask-repeat mask-size max-block-size max-height max-inline-size max-width min-block-size min-height
  min-inline-size min-width opacity order outline outline-color outline-offset outline-style outline-width overflow padding
  padding-block padding-block-end padding-block-start padding-bottom padding-inline padding-inline-end padding-inline-start
  padding-left padding-right padding-top position quotes right row-gap table-layout text-align text-decoration
  text-decoration-color text-decoration-line text-decoration-style text-decoration-thickness text-emphasis text-emphasis-color
  text-emphasis-position text-emphasis-style text-indent text-transform top vertical-align visibility white-space width z-index`;
// porth_html.cpp's renamed list and place shorthands
const porth = `aspect-ratio transform-origin transform translate rotate scale letter-spacing text-shadow animation animation-name
  animation-duration animation-delay animation-timing-function animation-iteration-count animation-direction animation-fill-mode
  animation-play-state transition transition-property transition-duration transition-delay transition-timing-function fill
  fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-opacity
  stroke-miterlimit stop-color stop-opacity object-fit object-position pointer-events place-items place-self place-content`;
// not drawn yet, but set by pages often enough to keep with the rest
const more = `filter backdrop-filter overflow-x overflow-y text-overflow word-break word-spacing overflow-wrap user-select touch-action
  will-change mix-blend-mode clip-path direction writing-mode font-stretch image-rendering backface-visibility perspective`;
// other names for a property: the field they read and write
const aliases = { cssFloat: 'float', webkitTransform: 'transform', webkitTransformOrigin: 'transformOrigin', webkitTransition: 'transition',
  webkitAnimation: 'animation', webkitUserSelect: 'userSelect', webkitBackdropFilter: 'backdropFilter', webkitFilter: 'filter',
  webkitMaskImage: 'maskImage' };

const camel = name => name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
const properties = [ ...new Set(`${litehtml} ${porth} ${more}`.split(/\s+/).filter(Boolean).map(camel)) ];
const accessor = (name, field) => [
  `  get ${name}() { return this._v.${field} ?? ''; }`,
  `  set ${name}(value) { if (typeof value !== 'string') value = value === null || value === undefined ? '' : String(value); if ((this._v.${field} ?? '') !== value) { this._v.${field} = value; this._changed('${field}'); } }`,
].join('\n');
const lines = [
  ...properties.map(name => accessor(name, name)),
  ...Object.entries(aliases).map(([ name, field ]) => accessor(name, field)),
];

const text = fs.readFileSync(file, 'utf8');
const begin = text.indexOf('\n', text.indexOf('// generated: begin')) + 1, end = text.lastIndexOf('  // generated: end');
if (begin <= 0 || end < begin) throw new Error('runtime/style.js: no generated region');
fs.writeFileSync(file, text.slice(0, begin) + lines.join('\n') + '\n' + text.slice(end));
console.log(`runtime/style.js: ${lines.length} properties`);
