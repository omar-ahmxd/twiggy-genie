import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch as matches } from "next/experimental/testing/server";
import { expect, it } from "vitest";
import { config, proxy } from "../src/proxy";

const visit = (cookie?: string) => proxy(new NextRequest("http://localhost/profile?a=1", { headers: cookie ? { cookie } : {} }));

it.each([undefined, "other=1", "twiggy_session="])("/profile with the cookie %s is sent to /login by the server", (cookie) => {
  const response = visit(cookie);
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe("http://localhost/login");
});
it("lets a visitor with a session through, and the page checks it", () => {
  const response = visit("twiggy_session=twg_x");
  expect(response.status).toBe(200);
  expect(response.headers.get("x-middleware-next")).toBe("1");
});
it("runs for /profile only", () => {
  const on = (url: string) => matches({ config, nextConfig: {}, url });
  expect(on("/profile")).toBe(true);
  for (const url of ["/", "/login", "/evals", "/api/profile", "/api/chat", "/mcp", "/profile/other"]) expect(on(url), url).toBe(false);
});
