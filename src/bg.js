// Background work that gives way to the person using the app.
//
// Long jobs (reading a big folder, building the search indexes, embedding, on-device AI)
// run in small slices. Between slices they call `pause()`, which lets clicks, typing and
// painting through first, and holds the job while the person is typing or a note is opening.
// `work` tracks running jobs for the quiet progress indicator in the status bar.

let lastInput = 0;
let foregroundCount = 0;
const QUIET_MS = 350; // how long after a key press or click background work stays paused

if (typeof window !== 'undefined') {
  const mark = () => { lastInput = performance.now(); };
  for (const t of ['keydown', 'pointerdown', 'wheel', 'input', 'compositionupdate']) window.addEventListener(t, mark, { capture: true, passive: true });
}

/** Run `fn` as foreground work (opening a note, a search): background jobs wait for it. */
export async function foreground(fn) {
  foregroundCount++;
  try { return await fn(); } finally { foregroundCount--; }
}
export const busyInForeground = () => foregroundCount > 0;

const yieldTask = () => (globalThis.scheduler?.postTask
  ? globalThis.scheduler.postTask(() => {}, { priority: 'background' })
  : new Promise((r) => setTimeout(r, 0)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Give way: always yields once, then waits while foreground work or recent input is going on. */
export async function pause() {
  await yieldTask();
  while (foregroundCount > 0 || performance.now() - lastInput < QUIET_MS) await wait(60);
}

/** A time slicer for loops: `if (await slice()) …` pauses after ~`ms` of work. Returns true when it paused. */
export function slicer(ms = 12) {
  let t = performance.now();
  return async () => {
    if (performance.now() - t < ms) return false;
    await pause();
    t = performance.now();
    return true;
  };
}

// ---- progress of running jobs (shown only while something is running)
const jobs = new Map();
let listener = null;
let seq = 0;
export const work = {
  /** Start a job: returns {set(done, total, label), end()}. */
  start(label, total = 0) {
    const id = ++seq;
    const job = { label, done: 0, total };
    jobs.set(id, job);
    notify();
    return {
      set(done, tot = job.total, lab = job.label) { job.done = done; job.total = tot; job.label = lab; notify(); },
      end() { if (jobs.delete(id)) notify(); },
    };
  },
  list: () => [...jobs.values()],
  get busy() { return jobs.size > 0; },
  onChange(fn) { listener = fn; },
};
let raf = 0;
function notify() {
  if (!listener || raf) return;
  raf = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(() => { raf = 0; listener(work.list()); });
}
