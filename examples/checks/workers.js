// Workers (runtime/workers.js): each one a process of the program, so its work runs beside the page's, not in its
// turns. Two workers count primes while the page counts its own ticks; then a message's values cross and come back
// (a typed array transferred both ways, a Map, nested objects, a Date), an error in a worker reaches the page, and a
// worker that closes itself is gone.
//
//   porth build examples/checks/workers.js -o out && ./out/workers
// prints what crossed and how many ticks the page made while its workers worked: with processes, about as many as
// the time allows (one per 10 ms); with PORTH_WORKERS=thread, few.
const log = text => console.log(`workers: ${text}`);
const started = performance.now();
let ticks = 0;
const ticker = setInterval(() => ticks++, 10);

const make = name => new Worker(new URL('./workers-task.js', import.meta.url), { type: 'module', name });
const a = make('first'), b = make('second');
const answer = (worker, type) => new Promise((resolve, reject) => {
  const listener = event => {
    if (event.data.type !== type) return;
    worker.removeEventListener('message', listener);
    resolve(event.data);
  };
  worker.addEventListener('message', listener);
  worker.addEventListener('error', reject, { once: true });
});

const run = async () => {
  // both at once: a process each
  const job = { type: 'primes', limit: 2000000, rounds: 6 };
  const tickedBefore = ticks, began = performance.now();
  a.postMessage(job);
  b.postMessage(job);
  const [ first, second ] = await Promise.all([ answer(a, 'primes'), answer(b, 'primes') ]);
  const wall = performance.now() - began;
  log(`primes below ${job.limit}: ${first.count} and ${second.count}; the workers took ${first.ms.toFixed(0)} and ${second.ms.toFixed(0)} ms, ${wall.toFixed(0)} ms in all, while the page ticked ${ticks - tickedBefore} times (${Math.floor(wall / 10)} would be every one)`);

  const values = new Float32Array([ 1, 2.5, -3 ]);
  a.postMessage({ type: 'echo', values, map: new Map([ [ 'k', { deep: [ 1, 'two', null ] } ] ]), nested: { a: { b: { c: true } } }, date: new Date(0) }, [ values.buffer ]);
  log(`after posting, the sent buffer has ${values.buffer.byteLength} bytes (0: transferred)`);
  const echo = await answer(a, 'echo');
  log(`echo from ${echo.name}: ${Array.from(echo.doubled).join(', ')}; ${echo.doubled.constructor.name}; map ${JSON.stringify([ ...echo.map ])}; nested ${JSON.stringify(echo.nested)}; date ${echo.date instanceof Date ? echo.date.toISOString() : echo.date}`);

  const failed = new Promise(resolve => b.addEventListener('error', event => resolve(event.message), { once: true }));
  b.postMessage({ type: 'throw' });
  log(`an error in a worker reached the page: ${await failed}`);

  a.postMessage({ type: 'close' });
  await answer(a, 'closing');
  b.terminate();
  clearInterval(ticker);
  log(`done in ${(performance.now() - started).toFixed(0)} ms`);
};

run().catch(err => {
  log(`failed: ${err?.message ?? err}`);
  clearInterval(ticker);
  a.terminate();
  b.terminate();
});
