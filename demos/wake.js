// A hosted demo sleeps when idle, and while it starts its host answers 502, 503 or 504. wake()
// asks again every `every` ms until it answers otherwise or `within` ms have passed, and gives the
// last answer: { status } or, for a request that failed outright (offline), { error }.
const WAKING = new Set([502, 503, 504]);

export async function wake(url, { within = 120_000, every = 5_000, fetch = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const until = now() + within;
  for (;;) {
    let answer;
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(90_000) });
      answer = { status: response.status };
    } catch (error) {
      return { error };
    }
    if (!WAKING.has(answer.status) || now() + every > until) return answer;
    await sleep(every);
  }
}
