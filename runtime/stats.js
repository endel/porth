// time spent in the slow kinds of work since the last PORTH_DEBUG report, to say what a long frame was doing
// `wait` only grows: time spent blocked on the display for a surface to draw into, which is not the page's work
// `workers`: time the main-thread workers ran between frames, over `workerTasks` tasks, the longest `workerWorst`
// `overlay`: time the page's elements took to write out, lay out and paint (runtime/overlay.js)
export const stats = { shaders: 0, uploads: 0, canvas: 0, wait: 0, workers: 0, workerTasks: 0, workerWorst: 0, overlay: 0 };
