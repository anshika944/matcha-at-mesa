// TEST-ONLY recording fake of Slack's Web API (chat.postMessage). It never touches the network. It records every call so
// tests can assert exactly what would have been sent, and that nothing else was attempted.
export function fakeSlackPost({ failWith = [] } = {}) {
  const calls = []; const script = [...failWith]; let n = 0;
  const fetchImpl = async (url, init) => {
    const rec = { url, method: init.method, body: init.body ? JSON.parse(init.body) : null, hasAuth: /^Bearer xoxb-/.test(init.headers.Authorization ?? "") };
    calls.push(rec);
    const step = script.shift();
    if (step === "throw") throw new Error("socket hang up");
    if (step?.status) return { status: step.status, headers: { get: (h) => (h.toLowerCase() === "retry-after" ? String(step.retryAfter ?? "") : null) }, json: async () => step.json ?? {} };
    if (step?.error) return { status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: step.error }) };
    n++;
    return { status: 200, headers: { get: () => null }, json: async () => ({ ok: true, ts: `${1800000000 + n}.000100` }) };
  };
  return { fetchImpl, calls };
}
