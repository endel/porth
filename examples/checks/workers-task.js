// the worker of examples/checks/workers.js: counts primes, echoes what it is sent, throws when asked, and closes
const countPrimes = limit => {
  const sieve = new Uint8Array(limit + 1);
  let count = 0;
  for (let i = 2; i <= limit; i++) {
    if (sieve[i]) continue;
    count++;
    for (let j = i * i; j <= limit; j += i) sieve[j] = 1;
  }
  return count;
};

self.onmessage = event => {
  const job = event.data;
  if (job.type === 'primes') {
    const began = performance.now();
    let count = 0;
    for (let round = 0; round < job.rounds; round++) count = countPrimes(job.limit);
    self.postMessage({ type: 'primes', count, ms: performance.now() - began });
  } else if (job.type === 'echo') {
    // a buffer back, transferred: the page's copy of what it sent was detached when it posted
    const doubled = new Float32Array(job.values.length);
    for (let i = 0; i < doubled.length; i++) doubled[i] = job.values[i] * 2;
    self.postMessage({ type: 'echo', name: self.name, doubled, map: job.map, nested: job.nested, date: job.date }, [ doubled.buffer ]);
  } else if (job.type === 'throw') {
    throw new Error('asked to throw');
  } else if (job.type === 'close') {
    self.postMessage({ type: 'closing' });
    self.close();
  }
};
