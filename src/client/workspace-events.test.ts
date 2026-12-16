// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeWorkspaceEvents } from "./workspace-events.js";

class Events extends EventTarget {
  static instances: Events[] = [];
  closed = false;
  constructor(readonly url: string) { super(); Events.instances.push(this); }
  close() { this.closed = true; }
  emit(name: string, data = "") { this.dispatchEvent(new MessageEvent(name, { data })); }
}

const cleanup: (() => void)[] = [];
beforeEach(() => {
  Events.instances = [];
  vi.stubGlobal("EventSource", Events);
});
afterEach(() => {
  for (const unsubscribe of cleanup.splice(0)) unsubscribe();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Permanent transport-owner contract: one stream for every mounted workspace
// consumer, until the transport is replaced by an equivalent shared owner.
describe("shared workspace events", () => {
  it("multiplexes document, focus, marks and library without accumulating listeners on remount", () => {
    const seen = new Map<string, ReturnType<typeof vi.fn<(data: string) => void>>>();
    for (const name of ["document", "focus", "mark", "library"]) {
      const callback = vi.fn<(data: string) => void>();
      seen.set(name, callback);
      cleanup.push(subscribeWorkspaceEvents(name, callback));
    }
    expect(Events.instances).toHaveLength(1);
    expect(Events.instances[0].url).toBe("/api/events");
    cleanup[1]();
    cleanup.push(subscribeWorkspaceEvents("focus", seen.get("focus")!));
    for (const name of seen.keys()) Events.instances[0].emit(name, name);
    for (const [name, callback] of seen) {
      expect(callback).toHaveBeenCalledExactlyOnceWith(name);
    }
    cleanup.shift()!();
    expect(Events.instances[0].closed).toBe(false);
    for (const unsubscribe of cleanup.splice(0)) unsubscribe();
    expect(Events.instances[0].closed).toBe(true);
  });

  it("closes hidden-tab connections and reopens with current ready state on activation", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("visible");
    const ready = vi.fn();
    cleanup.push(subscribeWorkspaceEvents("ready", ready));
    Events.instances[0].emit("ready");
    const lateReady = vi.fn();
    cleanup.push(subscribeWorkspaceEvents("ready", lateReady));
    await Promise.resolve();
    expect(lateReady).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(Events.instances[0].closed).toBe(true);
    Events.instances[0].emit("ready");
    expect(ready).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(Events.instances).toHaveLength(2);
    Events.instances[1].emit("ready");
    expect(ready).toHaveBeenCalledTimes(2);
    expect(lateReady).toHaveBeenCalledTimes(2);
  });
});
