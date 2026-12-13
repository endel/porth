// What runtime/overlay.js writes of the page, marked where it changes. Each mutation the page's markup depends on
// (a child list, an attribute, id, a class, a text node's data, an inline style property, a canvas's size or context)
// marks the element whose markup it changes with what kind of change it was: the element's first mark puts it on the
// list, and every mark moves the version. At its next frame the overlay writes nothing when the version has not moved,
// and otherwise only what the marked elements changed (docs/research/dom-change-tracking.md). A mark is a few stores:
// no check here of whether the element is in the page, which the frame asks once of each marked one.

/** The kinds of change: an element's inline style, its attributes (id and class among them), its content (children, or
 * a text child's data). */
export const STYLE = 1, ATTRS = 2, CONTENT = 4;

/** version: moved by every mark. list: the elements marked since the overlay last cleared them (each once). */
export const changes = { version: 0, list: [] };

// PORTH_DOM_CHECK=1: the last marks, for runtime/overlay.js to say what was marked before a change it missed
export const checking = !!process.env.PORTH_DOM_CHECK;
const recent = [];
let recentAt = 0;

/** Marks a node: kind is STYLE, ATTRS or CONTENT; what names the mutation (a property, a method), kept only when
 * checking. */
export const touch = (node, kind, what) => {
  if (node._dirty === 0) changes.list.push(node);
  node._dirty |= kind;
  changes.version++;
  if (checking) recent[recentAt++ & 15] = [ what, node, kind ];
};

/** The last marks, oldest first, as [ what, node, kind ]. */
export const recentMarks = () => {
  const out = [];
  for (let i = recentAt - Math.min(recentAt, 16); i < recentAt; i++) out.push(recent[i & 15]);
  return out;
};

/** Inline style properties changed since the overlay last laid the page out, as [ element, field ], kept only once a
 * page listens for transitionend (on): the overlay asks which of them a transition covers, to say when it ends. */
export const transitionWatch = { on: false, changed: [] };
