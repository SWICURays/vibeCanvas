import { afterEach, describe, expect, it, vi } from "vitest";
import { request, REQUEST_TIMEOUT_MS } from "./api.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Transport deadline regression: keep while all workspace HTTP owners use
// request(); retire only when a replacement transport owns bounded completion.
describe("workspace HTTP request", () => {
  it.each(["headers", "body"])("bounds a stalled %s read and releases its connection", async (stage) => {
    vi.useFakeTimers();
    const never = new Promise<never>(() => {});
    const fetcher = vi.fn().mockReturnValue(stage === "headers" ? never : Promise.resolve({ ok: true, json: () => never }));
    vi.stubGlobal("fetch", fetcher);
    const reading = request("/api/documents").catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await reading).toMatchObject({ message: expect.stringMatching(/retry/i) });
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it("does not claim a timed-out write failed to commit or retry it automatically", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockReturnValue(new Promise<never>(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const writing = request("/api/documents/A/operations", { method: "POST" }).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    expect(await writing).toMatchObject({ message: expect.stringContaining("may have completed") });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("preserves owner errors and clears the deadline after a completed request", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: "Revision conflict: reload and retry" }) });
    vi.stubGlobal("fetch", fetcher);
    await expect(request("/api/documents/A")).rejects.toThrow("Revision conflict: reload and retry");
    expect(vi.getTimerCount()).toBe(0);
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(false);
  });

  it("forwards caller cancellation without misreporting it as a timeout", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
    })));
    const reason = new Error("Document was left behind");
    const reading = request("/api/documents/A", { signal: controller.signal });
    controller.abort(reason);
    await expect(reading).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });
});
