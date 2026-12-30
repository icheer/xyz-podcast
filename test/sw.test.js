import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const worker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const origin = "https://podcast.test";

function setup() {
  const listeners = {};
  const entries = new Map();
  const requests = [];
  const cache = {
    match: async req => entries.get(req.url),
    put: async (req, res) => entries.set(req.url, res),
  };
  runInNewContext(worker, {
    URL,
    self: { location: { origin }, addEventListener: (name, fn) => { listeners[name] = fn; } },
    caches: { open: async () => cache, match: cache.match },
    fetch: async req => {
      requests.push(req.url);
      const type = req.url.includes("missing") ? "text/html" : "text/javascript";
      return { status: 200, type: "basic", headers: new Headers({ "content-type": type }), clone() { return this; } };
    },
  });
  async function request(path) {
    let result;
    const pending = [];
    listeners.fetch({
      request: new Request(new URL(path, origin)),
      respondWith: promise => { result = promise; },
      waitUntil: promise => pending.push(promise),
    });
    const response = await result;
    await Promise.all(pending);
    return response;
  }
  return { request, requests };
}

test("vendor scripts use exact cache entries, while business scripts check the network", async () => {
  const { request, requests } = setup();
  const first = await request("/vendor/lib-1.0.0.js");
  assert.equal(await request("/vendor/lib-1.0.0.js"), first);
  assert.notEqual(await request("/vendor/lib-2.0.0.js"), first);
  assert.equal(requests.length, 2);
  await request("/js/app.js");
  await request("/js/app.js");
  assert.equal(requests.length, 4);
});

test("the service worker skips APIs and other origins, and never stores HTML as a vendor script", async () => {
  const { request, requests } = setup();
  for (const path of ["/api/boards/meta", "/__scheduled", "https://media.xyzcdn.net/track.m4a"]) {
    assert.equal(await request(path), undefined);
  }
  assert.equal(requests.length, 0);
  await request("/vendor/missing.js");
  await request("/vendor/missing.js");
  assert.equal(requests.length, 2);
});
