import { describe, expect, it } from "vitest";
import { backoffMs, resilientFetch } from "./rpc";

const res = (status: number) => new Response("{}", { status });
const noWait = async () => {};

describe("resilientFetch", () => {
  it("retries a 429 on the proxy and then succeeds", async () => {
    const calls: string[] = [];
    const answers = [429, 429, 200];
    const f = resilientFetch({
      endpoints: ["proxy", "public"],
      wait: noWait,
      fetcher: (async (url: string) => (calls.push(url), res(answers.shift()!))) as never,
    });
    expect((await f("x")).status).toBe(200);
    expect(calls).toEqual(["proxy", "proxy", "proxy"]);
  });

  it("falls back to the public endpoint when the proxy keeps failing", async () => {
    const calls: string[] = [];
    const f = resilientFetch({
      endpoints: ["proxy", "public"],
      attempts: 3,
      wait: noWait,
      fetcher: (async (url: string) => (
        calls.push(url),
        url === "proxy" ? res(503) : res(200)
      )) as never,
    });
    expect((await f("x")).status).toBe(200);
    expect(calls).toEqual(["proxy", "proxy", "proxy", "public"]);
  });

  it("retries network errors, and returns the last answer when everything is down", async () => {
    let n = 0;
    const f = resilientFetch({
      endpoints: ["proxy"],
      attempts: 3,
      wait: noWait,
      fetcher: (async () =>
        ++n < 3 ? Promise.reject(new TypeError("fetch failed")) : res(429)) as never,
    });
    expect((await f("x")).status).toBe(429);
    expect(n).toBe(3);
  });

  it("does not retry a client error", async () => {
    let n = 0;
    const f = resilientFetch({
      endpoints: ["proxy", "public"],
      wait: noWait,
      fetcher: (async () => (n++, res(403))) as never,
    });
    expect((await f("x")).status).toBe(403);
    expect(n).toBe(1);
  });

  it("limits how many requests run at once", async () => {
    let active = 0;
    let peak = 0;
    const f = resilientFetch({
      endpoints: ["proxy"],
      concurrency: 3,
      wait: noWait,
      fetcher: (async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return res(200);
      }) as never,
    });
    await Promise.all(Array.from({ length: 12 }, () => f("x")));
    expect(peak).toBe(3);
  });
});

describe("backoffMs", () => {
  it("doubles with bounded jitter", () => {
    expect(backoffMs(0, () => 0.5)).toBe(400);
    expect(backoffMs(2, () => 0.5)).toBe(1600);
    expect(backoffMs(1, () => 0)).toBe(600);
    expect(backoffMs(1, () => 1)).toBe(1000);
  });
});
