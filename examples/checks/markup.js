// innerHTML and its kin: the tree they build and the markup read back. Prints one line per check, then a count.
let failed = 0;
const check = (name, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

const box = document.createElement('div');
document.body.appendChild(box);

box.innerHTML = `
<span class="tabs"></span>
<span class="text">
	<span class="fps counter" data-unit-name="fps">-</span>
</span>
<span class="icon"><svg viewBox="0 0 24 24" class="a b"><path d="M0 0h24"/><path d="M9 17h2" /></svg></span>`;
check('children skip text', box.children.length, 3);
check('childNodes keep it', box.childNodes.length, 6);
check('class selector', box.querySelector('.fps.counter').textContent, '-');
check('descendant selector', box.querySelector('.text .counter') !== null, true);
check('child selector misses a grandchild', box.querySelector('div > .counter'), null);
check('child selector', box.querySelector('.text > .counter') !== null, true);
check('style is there', typeof box.querySelector('.fps').style, 'object');
check('dataset', box.querySelector('.fps').dataset.unitName, 'fps');
check('svg attribute case', box.querySelector('svg').getAttribute('viewBox'), '0 0 24 24');
check('svg self-closing', box.querySelectorAll('path').length, 2);
check('svg siblings', box.querySelector('svg').children.length, 2);
check('textContent', box.querySelector('.text').textContent.trim(), '-');

const fps = box.querySelector('.fps');
fps.textContent = 60;
const node = fps.firstChild;
fps.textContent = '61';
check('textContent keeps its text node', fps.firstChild === node && node.data === '61', true);
fps.textContent = '';
check('textContent empties', fps.childNodes.length, 0);

box.innerHTML = '<input type="range" min="0" max="10" value="3" disabled><br>a &lt; b &amp; c &#x2715; &nbsp;&bogus; <b style="color: red; margin-top:2px">x</b>';
const input = box.firstChild;
check('void tag', box.childNodes.length, 4);
check('reflected value', input.value, '3');
check('reflected flag', input.disabled, true);
check('entities', box.childNodes[2].data, 'a < b & c ✕  &bogus; ');
check('style attribute', box.querySelector('b').style.marginTop, '2px');
check('innerHTML read back', box.innerHTML, '<input type="range" min="0" max="10" value="3" disabled=""><br>a &lt; b &amp; c ✕  &amp;bogus; <b style="color: red; margin-top:2px">x</b>');

box.innerHTML = '<ul><li>a<li>b</ul><table><tr><td>1<td>2<tr><td>3</table><!-- note --><p>1 < 2</p>';
check('implied li', box.querySelectorAll('li').length, 2);
check('implied td', box.querySelector('tr').children.length, 2);
check('implied tr', box.querySelectorAll('tr').length, 2);
check('comment', box.childNodes[2].nodeType, 8);
check('comment not text', box.textContent, 'ab1231 < 2');
check('bare <', box.querySelector('p').textContent, '1 < 2');

box.innerHTML = '<script type="x-shader/x-vertex">if (a < b && c) {}</script><style>a > b {}</style><textarea>&lt;i&gt;</textarea>';
check('script text', box.children[0].textContent, 'if (a < b && c) {}');
check('textarea text', box.children[2].textContent, '<i>');
check('raw text read back', box.children[0].outerHTML, '<script type="x-shader/x-vertex">if (a < b && c) {}</script>');

box.innerHTML = '<i id="one"></i>';
const one = box.firstChild;
one.insertAdjacentHTML('beforebegin', '<a></a>text');
one.insertAdjacentHTML('afterend', '<b></b>');
one.insertAdjacentHTML('afterbegin', '<u></u>');
one.insertAdjacentHTML('beforeend', '<s></s>');
check('insertAdjacentHTML', box.innerHTML, '<a></a>text<i id="one"><u></u><s></s></i><b></b>');
one.outerHTML = '<em class="x">y</em>';
check('outerHTML set', box.innerHTML, '<a></a>text<em class="x">y</em><b></b>');
check('parent of what it replaced', one.parentNode, null);

const em = box.querySelector('em');
em.classList.add('z');
check('classList to className', em.className, 'x z');
em.className = 'p q';
check('className to classList', em.classList.contains('q') && !em.classList.contains('x'), true);
check('class attribute', em.getAttribute('class'), 'p q');
let names = '';
for (const name of em.classList) names += name;
check('classList iterates', names, 'pq');
check('toggle', em.classList.toggle('q'), false);

em.style.color = 'red';
const copy = em.cloneNode(true);
check('clone keeps children', copy.textContent, 'y');
check('clone keeps class and style', copy.className + copy.style.color, 'pred');
check('shallow clone', em.cloneNode().childNodes.length, 0);
check('clone is detached', copy.parentNode, null);

const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
svg.innerHTML = '<linearGradient gradientUnits="userSpaceOnUse"/><path d="M1 1"/>';
check('svg innerHTML', svg.children.length, 2);
check('svg innerHTML case', svg.firstChild.getAttribute('gradientUnits'), 'userSpaceOnUse');

const fragment = document.createDocumentFragment();
fragment.append(document.createElement('a'), 'text');
box.replaceChildren(fragment);
check('fragment gives its children', box.childNodes.length, 2);
check('fragment is emptied', fragment.childNodes.length, 0);
check('append takes strings', box.lastChild.data, 'text');
check('parentElement stops at the document', document.documentElement.parentElement, null);
check('element siblings', box.firstChild.nextElementSibling, null);

box.innerHTML = '<div class="row"><i class="cell" data-kind="big-one"></i><b class="cell on"></b><i class="cell"></i></div><input type="checkbox" checked>';
const row = box.firstChild;
check(':first-child', row.querySelector('.cell:first-child'), row.children[0]);
check(':last-child', row.querySelector('.cell:last-child'), row.children[2]);
check(':nth-child', row.querySelectorAll('.cell:nth-child(odd)').length, 2);
check(':nth-child(an+b)', row.querySelector(':nth-child(2n)'), row.children[1]);
check(':last-of-type', row.querySelector('i:last-of-type'), row.children[2]);
check(':not', row.querySelectorAll('.cell:not(.on)').length, 2);
check(':checked', box.querySelector('input:checked') !== null, true);
check('a state nothing tracks', row.querySelector('.cell:hover'), null);
check('[attr^=]', row.querySelector('[data-kind^="big"]'), row.children[0]);
check('[attr*=]', row.querySelectorAll('[class*=cell]').length, 3);
check('*', row.querySelectorAll('*').length, 3);
check('closest', row.children[1].closest('.row'), row);
check('matches a list', row.children[1].matches('a, b.on'), true);

box.innerHTML = '<h2 class="t">a</h2><p id="p1">b</p><p id="p2" title="x, y + z">c</p><ul><li class="on">1</li><li>2</li><li><i>3</i></li></ul><p id="p3">d</p>';
const ids = selector => [ ...box.querySelectorAll(selector) ].map(x => x.id || x.textContent).join(' ');
check('+', ids('h2 + p'), 'p1');
check('+ without spaces', ids('h2+p'), 'p1');
check('~', ids('h2 ~ p'), 'p1 p2 p3');
check('~ after +', ids('h2 + p ~ p'), 'p2 p3');
check('+ then descendant', ids('p + ul li'), '1 2 3');
check('+ skips nothing', ids('h2 + ul'), '');
check(':is()', ids(':is(h2, #p3)'), 'a p3');
check(':is() of complex selectors', ids(':is(ul > li, h2 + p)'), 'p1 1 2 3');
check(':where()', ids('ul :where(.on, i)'), '1 3');
check(':not() of a list', ids('p:not(#p1, #p3)'), 'p2');
check(':not() of a complex selector', ids('li:not(.on + li)'), '1 3');
check(':not() nested', ids('li:not(:nth-child(2))'), '1 3');
check(':has()', ids('li:has(i)'), '3');
check(':has() of a child', ids(':has(> i)'), '3');
check(':has() misses a grandchild', ids('ul:has(> i)'), '');
check(':has() of a sibling', ids('p:has(+ ul)'), 'p2');
check(':has() of later siblings', ids('h2:has(~ ul .on)'), 'a');
check(':has() in :not()', ids('li:not(:has(i))'), '1 2');
check('a comma in an attribute', ids('[title="x, y + z"]'), 'p2');
check('a combinator at the end', ids('h2 +'), '');
check('a pseudo-element', ids('p::before'), '');

// element.style's one store (runtime/style.js), dataset and id reflected
const st = document.createElement('div');
st.style.setProperty('background-color', 'red');
check('setProperty reads as a field', st.style.backgroundColor, 'red');
st.style.marginTop = '3px';
check('a field reads by its CSS name', st.style.getPropertyValue('margin-top'), '3px');
check('cssText of fields', st.style.cssText, 'background-color:red;margin-top:3px;');
st.style.cssText = 'color: blue';
check('cssText replaces the fields', st.style.backgroundColor + '|' + st.style.color, '|blue');
st.style = 'width: 5px';
check('style assigned is its text', st.style.width + '|' + st.style.color, '5px|');
check('style attribute as written', st.getAttribute('style'), 'width: 5px');
st.style.width = '';
check('empty removes', st.style.cssText + '|' + st.hasAttribute('style'), '|false');
st.style.setProperty('--v', 0.5);
check('custom property', st.style.getPropertyValue('--v') + '|' + st.style.cssText, '0.5|--v:0.5;');
st.style.removeProperty('--v');
check('removeProperty', st.style.length, 0);
st.style.cssFloat = 'left';
check('cssFloat is float', st.style.float + st.style.cssText, 'leftfloat:left;');
const opacity = 'opacity';
st.style[opacity] = 0.5;
check('a number set by a computed name', st.style.opacity, '0.5');
Object.assign(st.style, { top: '1px', left: '2px' });
check('Object.assign sets fields', st.style.top + st.style.left, '1px2px');
st.style.width = null;
check('null removes', st.style.width, '');
check('computed copy', getComputedStyle(st).top, '1px');
st.style.padding = '1px 2px';
check('computed shorthand', getComputedStyle(st).paddingLeft, '2px');
check('style attribute after fields', st.getAttribute('style'), 'float:left;opacity:0.5;top:1px;left:2px;padding:1px 2px;');
st.dataset.unitName = 'fps';
check('dataset to attribute', st.getAttribute('data-unit-name'), 'fps');
st.setAttribute('data-state', 'open');
check('attribute to dataset', st.dataset.state, 'open');
check('dataset in', 'state' in st.dataset && !('nope' in st.dataset), true);
delete st.dataset.state;
check('dataset delete', st.hasAttribute('data-state'), false);
check('dataset missing', st.dataset.nope, undefined);
check('dataset keys', Object.keys(st.dataset).join(','), 'unitName');
st.id = 'x';
check('id to attribute', st.getAttribute('id'), 'x');
st.setAttribute('id', 'y');
check('attribute to id', st.id, 'y');
const lone = document.createTextNode('a');
lone.data = 5;
check('data is text', lone.data, '5');
lone.nodeValue = null;
check('null data is empty', lone.data, '');

let heard = 0;
box.innerHTML = '<button><span>x</span></button>';
box.addEventListener('click', () => heard++);
box.querySelector('span').click();
check('events bubble from parsed nodes', heard, 1);

console.log(failed === 0 ? 'markup: all passed' : `markup: ${failed} FAILED`);
