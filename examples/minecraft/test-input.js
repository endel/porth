// input check: posts real macOS key and mouse events to the app, so they travel the same path a person's do
// (AppKit queue -> porffor-webgl -> DOM events -> FirstPersonControls). saves a frame before and after.
//   PORF_WEBGL_TEST_OUT=/some/dir ./test-input
import 'porffor-webgl';
import './page.js';
import './main.js';

Porffor.c`
static void pwt_post(id ev) { MSG(void, id, BOOL)(pw_app, SN("postEvent:atStart:"), ev, NO); }

static void pwt_key(int down, unsigned short code, const char *chars) {
  id s = pw_ns(chars);
  pwt_post(MSG(id, unsigned long, pw_point, unsigned long, double, long, id, id, id, BOOL, unsigned short)(CLS("NSEvent"),
    SN("keyEventWithType:location:modifierFlags:timestamp:windowNumber:context:characters:charactersIgnoringModifiers:isARepeat:keyCode:"),
    down ? 10 : 11, (pw_point){ 0, 0 }, 0, 0, MSG(long)(pw_win, SN("windowNumber")), nil, s, s, NO, code));
}

// x, y in points from the top-left of the content, like clientX/clientY
static void pwt_mouse(unsigned long type, double x, double y) {
  pwt_post(MSG(id, unsigned long, pw_point, unsigned long, double, long, id, long, long, float)(CLS("NSEvent"),
    SN("mouseEventWithType:location:modifierFlags:timestamp:windowNumber:context:eventNumber:clickCount:pressure:"),
    type, (pw_point){ x, pw_h - y }, 0, 0, MSG(long)(pw_win, SN("windowNumber")), nil, 0, 1, 1.0f));
}
`;

const out = process.env.PORF_WEBGL_TEST_OUT ?? '.';
const key = (down, code, chars) => {
  const d = down ? 1 : 0;
  Porffor.c`{ char *s = pw_cstr(chars); pwt_key((int)NUM(d), (unsigned short)NUM(code), s); free(s); }`;
};
const mouse = (type, x, y) => {
  Porffor.c`pwt_mouse((unsigned long)NUM(type), NUM(x), NUM(y));`;
};
const dump = path => {
  Porffor.c`{ char *p = pw_cstr(path); pw_dump(p); free(p); }`;
};

// NSEvent types
const LEFT_DOWN = 1, LEFT_UP = 2, LEFT_DRAGGED = 6;

let frame = 0, startedAt = 0;
const step = now => {
  frame++;
  const cx = innerWidth / 2, cy = innerHeight / 2;
  if (frame === 60) {
    dump(`${out}/before.ppm`);
    startedAt = now;
  }
  // hold W, and drag right while holding the left button: forward and turning
  if (frame === 61) key(true, 13, 'w');
  if (frame === 70) mouse(LEFT_DOWN, cx, cy);
  if (frame > 70 && frame < 130) mouse(LEFT_DRAGGED, cx + (frame - 70) * 4, cy);
  if (frame === 130) mouse(LEFT_UP, cx + 240, cy);
  if (frame === 150) key(false, 13, 'w');
  if (frame === 180) {
    dump(`${out}/after.ppm`);
    console.log(`120 frames in ${Math.round(now - startedAt)}ms (${(120000 / (now - startedAt)).toFixed(1)} fps)`);
    process.exit(0);
  }
  requestAnimationFrame(step);
};
requestAnimationFrame(step);
