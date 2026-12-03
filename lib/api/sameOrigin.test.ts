import { describe, expect, it } from "vitest";
import { assertSameOrigin } from "./sameOrigin";

function request(url: string, origin?: string) {
  return new Request(url, {
    method: "POST",
    headers: origin === undefined ? {} : { origin },
  });
}

describe("assertSameOrigin", () => {
  it("lets a request from the app's own origin through", () => {
    expect(
      assertSameOrigin(request("https://goldkh.app/api/x", "https://goldkh.app"))
    ).toBeNull();
  });

  it("lets a request with no Origin header through (server-to-server, curl)", () => {
    expect(assertSameOrigin(request("https://goldkh.app/api/x"))).toBeNull();
  });

  it("rejects a cross-site origin with 403 CROSS_ORIGIN", async () => {
    const res = assertSameOrigin(
      request("https://goldkh.app/api/x", "https://evil.example")
    );
    expect(res?.status).toBe(403);
    expect(await res?.json()).toEqual({
      error: { code: "CROSS_ORIGIN", message: "Cross-origin request rejected" },
    });
  });

  // SameSite=Lax treats these as the same *site*, so the cookie is sent —
  // the Origin check is what stops them.
  it("rejects a sibling subdomain", () => {
    expect(
      assertSameOrigin(
        request("https://goldkh.app/api/x", "https://evil.goldkh.app")
      )?.status
    ).toBe(403);
  });

  it("rejects a scheme downgrade", () => {
    expect(
      assertSameOrigin(request("https://goldkh.app/api/x", "http://goldkh.app"))
        ?.status
    ).toBe(403);
  });

  it("rejects a different port", () => {
    expect(
      assertSameOrigin(
        request("http://localhost:3000/api/x", "http://localhost:4000")
      )?.status
    ).toBe(403);
  });

  // Browsers send the literal "null" from sandboxed iframes, data: URLs and
  // some redirects. It is not absent, so it must not take the no-Origin pass.
  it('rejects the opaque origin "null"', () => {
    expect(
      assertSameOrigin(request("https://goldkh.app/api/x", "null"))?.status
    ).toBe(403);
  });
});
