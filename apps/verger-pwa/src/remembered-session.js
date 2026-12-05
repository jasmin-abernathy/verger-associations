// Only the packaged Android document can use the origin-restricted native
// bridge. Never persist bearer credentials in localStorage or IndexedDB.
export const SESSION_ORIGIN = "https://app.lepotager.org/verger-api/api/v1";
export function validSessionToken(token) {
  return typeof token === "string" && /^[A-Za-z0-9_-]{30,180}$/.test(token);
}
export function createRememberedSessionStore(bridge, baseUrl, timeoutMs = 3000) {
  let sequence = 0;
  let installed = false;
  const pending = new Map();
  function supported() { return typeof bridge?.postMessage === "function" && baseUrl() === SESSION_ORIGIN; }
  function call(operation, data = {}) {
    // Clearing must also work if the selected API base has just changed.
    if (typeof bridge?.postMessage !== "function" || (operation !== "clear" && !supported())) return Promise.resolve(null);
    if (!installed) {
      bridge.onmessage = event => {
        let reply;
        try { reply = JSON.parse(event.data); } catch { return; }
        const complete = pending.get(reply.id);
        if (complete) complete(reply);
      };
      installed = true;
    }
    const id = String(++sequence);
    return new Promise(resolve => {
      const finish = reply => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(reply?.ok === true ? reply : null);
      };
      const timer = setTimeout(() => finish(null), timeoutMs);
      pending.set(id, finish);
      try { bridge.postMessage(JSON.stringify({id,operation,...data})); } catch { finish(null); }
    });
  }
  return {
    supported,
    async read() {
      const reply = await call("read");
      return validSessionToken(reply?.token) ? reply.token : "";
    },
    async save(token, expiresAt) {
      const expiry = Date.parse(expiresAt);
      if (!validSessionToken(token) || !Number.isSafeInteger(expiry) || expiry <= Date.now()) return false;
      return Boolean(await call("save",{token,expiry}));
    },
    async clear() { return Boolean(await call("clear")); },
  };
}
