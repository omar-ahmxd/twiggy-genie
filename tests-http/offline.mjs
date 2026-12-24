import dns from "node:dns";

/* Loaded into every test server before Next.js starts. The server reaches this machine only: no weather service, no paid model.
   TWIGGY_FAKE_WEATHER is the address that stands in for the weather service. */

const local = (host) => ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
const WEATHER = "https://api.open-meteo.com/";

const { lookup } = dns;
dns.lookup = (host, options, done = options) => {
  if (local(host)) return lookup(host, options, done);
  console.warn(`OFFLINE ${host}`);
  process.nextTick(done, Object.assign(new Error(`This test server is offline: ${host}`), { code: "ENOTFOUND" }));
};

const { fetch } = globalThis;
globalThis.fetch = (input, init) => {
  const stand = process.env.TWIGGY_FAKE_WEATHER;
  return fetch(stand && typeof input === "string" && input.startsWith(WEATHER) ? input.replace(WEATHER, stand) : input, init);
};
