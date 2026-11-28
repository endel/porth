// time spent in the slow kinds of work since the last PORTH_DEBUG report, to say what a long frame was doing
// `wait` only grows: time spent blocked on the display for a surface to draw into, which is not the page's work
export const stats = { shaders: 0, uploads: 0, canvas: 0, wait: 0 };
