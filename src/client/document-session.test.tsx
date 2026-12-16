// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyScene } from "../domain/scene.js";
import {
  SCENE_SCHEMA_VERSION,
  type CanvasDocument,
  type DocumentView,
  type SceneOperation,
} from "../shared/types.js";
import { api } from "./api.js";
import { FRESHNESS_PROBE_MS, useDocumentSession } from "./document-session.js";

vi.mock("./api.js", () => ({
  api: {
    list: vi.fn(),
    read: vi.fn(),
    apply: vi.fn(),
    history: vi.fn(),
    exportFigure: vi.fn(),
    importCapture: vi.fn(),
  },
}));

class Events extends EventTarget {
  static instances: Events[] = [];
  closed = false;
  constructor(readonly url: string) {
    super();
    Events.instances.push(this);
  }
  close() {
    this.closed = true;
  }
  emit(name: string) {
    this.dispatchEvent(new Event(name));
  }
}

function fixture(id = "A", revision = 0): CanvasDocument {
  return {
    id,
    name: id,
    revision,
    schemaVersion: SCENE_SCHEMA_VERSION,
    createdAt: "2026-09-06T00:00:00Z",
    updatedAt: "2026-09-06T00:00:00Z",
    scene: emptyScene(),
    undo: [],
    redo: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

let session: ReturnType<typeof useDocumentSession>;
let root: Root;
let host: HTMLDivElement;
const move: SceneOperation[] = [{ kind: "move", ids: ["node"], dx: 1, dy: 0 }];
async function mount() {
  function Harness() {
    session = useDocumentSession();
    return createElement("output", null, session.status);
  }
  await act(async () => {
    root.render(createElement(Harness));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", Events);
  vi.clearAllMocks();
  Events.instances = [];
  vi.mocked(api.list).mockResolvedValue([
    { id: "A", name: "A", revision: 0, updatedAt: "now" },
  ]);
  vi.mocked(api.read).mockImplementation(async (id) => fixture(id));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Regression guards for the mounted session owner. These remain while UI writes
// and server-event freshness are owned here; retire if a replacement owner has
// stronger end-to-end controls for the same concurrency and recovery behavior.
describe("mounted document session", () => {
  it("serializes sibling document commands behind ordinary edits", async () => {
    await mount();
    const first = deferred<CanvasDocument>();
    vi.mocked(api.apply).mockReturnValueOnce(first.promise);
    const command = vi.fn(async (current: DocumentView) => ({
      document: fixture("A", current.revision + 1),
      value: "accepted",
    }));
    let saved!: Promise<boolean>, accepted!: Promise<string | null>;
    await act(async () => {
      saved = session.apply(move, "Move");
      accepted = session.runDocumentCommand("Accept proposal", command);
    });
    expect(command).not.toHaveBeenCalled();
    await act(async () => {
      first.resolve(fixture("A", 1));
      await saved;
      expect(await accepted).toBe("accepted");
    });
    expect(command.mock.calls[0][0].revision).toBe(1);
    expect(session.document?.revision).toBe(2);
  });

  it("queues two rapid edits against acknowledged revisions and preserves both", async () => {
    await mount();
    const first = deferred<CanvasDocument>();
    vi.mocked(api.apply)
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(fixture("A", 2));
    let one!: Promise<boolean>, two!: Promise<boolean>;
    await act(async () => {
      one = session.apply(move, "First nudge");
      two = session.apply(move, "Second nudge");
    });
    expect(api.apply).toHaveBeenCalledTimes(1);
    expect(api.apply).toHaveBeenNthCalledWith(1, "A", move, "First nudge", 0);
    expect(session.isSaving).toBe(true);
    await act(async () => {
      first.resolve(fixture("A", 1));
      expect(await one).toBe(true);
      expect(await two).toBe(true);
    });
    expect(api.apply).toHaveBeenNthCalledWith(2, "A", move, "Second nudge", 1);
    expect(session.document?.revision).toBe(2);
    expect(session.isSaving).toBe(false);
    expect(session.error).toBeNull();
  });

  it("retains a conflict error after readback and cancels already queued stale plans", async () => {
    await mount();
    const rejected = deferred<CanvasDocument>();
    vi.mocked(api.apply).mockReturnValueOnce(rejected.promise);
    vi.mocked(api.read).mockResolvedValue(fixture("A", 4));
    let one!: Promise<boolean>, two!: Promise<boolean>;
    await act(async () => {
      one = session.apply(move, "Edit");
      two = session.apply(move, "Queued edit");
    });
    await act(async () => {
      rejected.reject(
        new Error("Revision conflict: reload and retry this edit"),
      );
      expect(await one).toBe(false);
      expect(await two).toBe(false);
    });
    expect(api.apply).toHaveBeenCalledTimes(1);
    expect(session.document?.revision).toBe(4);
    expect(session.status).toContain("Revision conflict");
    expect(session.error).toContain("Revision conflict");
    expect(session.isSaving).toBe(false);
    vi.mocked(api.apply).mockResolvedValueOnce(fixture("A", 5));
    await act(async () => {
      expect(await session.apply(move, "Fresh edit")).toBe(true);
    });
    expect(api.apply).toHaveBeenLastCalledWith("A", move, "Fresh edit", 4);
    expect(session.error).toBeNull();
  });

  it("catches up an event received while a human write is pending", async () => {
    await mount();
    const writing = deferred<CanvasDocument>();
    vi.mocked(api.apply).mockReturnValueOnce(writing.promise);
    vi.mocked(api.read).mockResolvedValue(fixture("A", 2));
    let saved!: Promise<boolean>;
    await act(async () => {
      saved = session.apply(move, "Edit");
    });
    const readsBefore = vi.mocked(api.read).mock.calls.length;
    await act(async () => {
      Events.instances.at(-1)!.emit("document");
      await vi.advanceTimersByTimeAsync(40);
    });
    expect(api.read).toHaveBeenCalledTimes(readsBefore);
    await act(async () => {
      writing.resolve(fixture("A", 1));
      await saved;
    });
    expect(api.read).toHaveBeenCalledTimes(readsBefore + 1);
    expect(session.document?.revision).toBe(2);
  });

  it("does not silently rebase queued edits onto an external update observed mid-write", async () => {
    await mount();
    const reading = deferred<CanvasDocument>();
    const writing = deferred<CanvasDocument>();
    vi.mocked(api.read)
      .mockReturnValueOnce(reading.promise)
      .mockResolvedValue(fixture("A", 3));
    vi.mocked(api.apply).mockReturnValueOnce(writing.promise);
    let refresh!: Promise<void>, one!: Promise<boolean>, two!: Promise<boolean>;
    await act(async () => {
      refresh = session.loadDocument("A");
      one = session.apply(move, "First move");
      two = session.apply(move, "Queued move");
    });
    await act(async () => {
      reading.resolve(fixture("A", 3));
      await refresh;
    });
    await act(async () => {
      writing.resolve(fixture("A", 1));
      expect(await one).toBe(true);
      expect(await two).toBe(false);
    });
    expect(api.apply).toHaveBeenCalledTimes(1);
    expect(session.document?.revision).toBe(3);
    expect(session.error).toContain("document changed");
  });

  it("reloads current state on reconnect and exposes interrupted connectivity", async () => {
    await mount();
    const events = Events.instances.at(-1)!;
    await act(async () => {
      events.emit("error");
    });
    expect(session.connection).toBe("reconnecting");
    expect(session.status).toContain("reconnecting");
    vi.mocked(api.read).mockResolvedValue(fixture("A", 8));
    await act(async () => {
      events.emit("ready");
      await vi.advanceTimersByTimeAsync(40);
    });
    expect(session.document?.revision).toBe(8);
    expect(session.connection).toBe("connected");
  });

  it("detects a silently missed agent revision with a bounded catalog probe, without reloading unchanged scenes", async () => {
    await mount();
    const initialReads = vi.mocked(api.read).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(FRESHNESS_PROBE_MS + 40); });
    expect(api.read).toHaveBeenCalledTimes(initialReads);
    vi.mocked(api.list).mockResolvedValue([{ id: "A", name: "A", revision: 11, updatedAt: "now" }]);
    vi.mocked(api.read).mockResolvedValue(fixture("A", 11));
    await act(async () => { await vi.advanceTimersByTimeAsync(FRESHNESS_PROBE_MS); });
    expect(session.document?.revision).toBe(11);
    expect(api.read).toHaveBeenCalledTimes(initialReads + 1);
  });

  it("reactivates on focus and visibility, closes hidden streams, and pauses background probes", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("visible");
    await mount();
    vi.mocked(api.read).mockResolvedValue(fixture("A", 7));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(40);
    });
    expect(session.document?.revision).toBe(7);
    const listCalls = vi.mocked(api.list).mock.calls.length;
    await act(async () => {
      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(FRESHNESS_PROBE_MS + 40);
    });
    expect(Events.instances[0].closed).toBe(true);
    expect(api.list).toHaveBeenCalledTimes(listCalls);
    vi.mocked(api.read).mockResolvedValue(fixture("A", 8));
    await act(async () => {
      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(40);
    });
    expect(session.document?.revision).toBe(8);
    visibility.mockRestore();
  });

  it("defers an in-flight background read until pending writes settle and keeps queued CAS revisions", async () => {
    await mount();
    const reading = deferred<CanvasDocument>();
    const writing = deferred<CanvasDocument>();
    vi.mocked(api.read).mockReturnValueOnce(reading.promise).mockResolvedValue(fixture("A", 4));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(40);
    });
    vi.mocked(api.apply).mockReturnValueOnce(writing.promise).mockResolvedValueOnce(fixture("A", 2));
    let one!: Promise<boolean>, two!: Promise<boolean>;
    await act(async () => {
      one = session.apply(move, "First");
      two = session.apply(move, "Second");
    });
    await act(async () => { reading.resolve(fixture("A", 3)); });
    expect(session.document?.revision).toBe(0);
    await act(async () => {
      writing.resolve(fixture("A", 1));
      expect(await one).toBe(true);
      expect(await two).toBe(true);
    });
    expect(api.apply).toHaveBeenNthCalledWith(2, "A", move, "Second", 1);
    expect(session.document?.revision).toBe(4);
  });

  it("does not let successful background catchup erase a failed local edit", async () => {
    await mount();
    vi.mocked(api.apply).mockRejectedValueOnce(new Error("Revision conflict: review unsaved edit"));
    await act(async () => { await session.apply(move, "Edit"); });
    vi.mocked(api.list).mockResolvedValue([{ id: "A", name: "A", revision: 4, updatedAt: "now" }]);
    vi.mocked(api.read).mockResolvedValue(fixture("A", 4));
    await act(async () => { await vi.advanceTimersByTimeAsync(FRESHNESS_PROBE_MS + 40); });
    expect(session.document?.revision).toBe(4);
    expect(session.error).toBe("Revision conflict: review unsaved edit");
    expect(session.status).toBe("Revision conflict: review unsaved edit");
    vi.mocked(api.list).mockRejectedValueOnce(new Error("Background read timed out"));
    await act(async () => { await vi.advanceTimersByTimeAsync(FRESHNESS_PROBE_MS); });
    expect(session.error).toBe("Revision conflict: review unsaved edit");
  });

  it("does not reload the active page when an agent changes another page", async () => {
    await mount();
    const readsBefore = vi.mocked(api.read).mock.calls.length;
    vi.mocked(api.list).mockResolvedValue([
      { id: "A", name: "A", revision: 0, updatedAt: "now" },
      { id: "B", name: "New agent document", revision: 0, updatedAt: "now" },
    ]);
    await act(async () => {
      Events.instances.at(-1)!.dispatchEvent(
        new MessageEvent("document", {
          data: JSON.stringify({ id: "B", revision: 0 }),
        }),
      );
      await vi.advanceTimersByTimeAsync(40);
    });
    expect(session.document?.id).toBe("A");
    expect(api.read).toHaveBeenCalledTimes(readsBefore);
  });

  it("ignores a late read and late mutation from the document left behind", async () => {
    await mount();
    const oldRead = deferred<CanvasDocument>();
    const oldWrite = deferred<CanvasDocument>();
    vi.mocked(api.read).mockImplementation((id) =>
      id === "A" ? oldRead.promise : Promise.resolve(fixture("B", 3)),
    );
    vi.mocked(api.apply).mockReturnValueOnce(oldWrite.promise);
    let pendingRead!: Promise<void>, pendingWrite!: Promise<boolean>;
    await act(async () => {
      pendingWrite = session.apply(move, "Edit A");
      pendingRead = session.loadDocument("A");
    });
    await act(async () => {
      await session.loadDocument("B");
    });
    expect(session.document?.id).toBe("B");
    await act(async () => {
      oldRead.resolve(fixture("A", 1));
      oldWrite.resolve(fixture("A", 2));
      await pendingRead;
      await pendingWrite;
    });
    expect(session.document?.id).toBe("B");
    expect(session.document?.revision).toBe(3);
    expect(session.status).toBe("Saved · revision 3");
  });

  it("shows an initial loading failure and recovers through retry", async () => {
    vi.mocked(api.list).mockRejectedValueOnce(
      new Error("Local service unavailable"),
    );
    await mount();
    expect(session.document).toBeNull();
    expect(session.loading).toBe(false);
    expect(session.error).toBe("Local service unavailable");
    await act(async () => {
      await session.retry();
    });
    expect(session.document?.id).toBe("A");
    expect(session.error).toBeNull();
  });

  it("never rolls back an acknowledged write when an earlier refresh returns late", async () => {
    await mount();
    const stale = deferred<CanvasDocument>();
    vi.mocked(api.read).mockReturnValueOnce(stale.promise);
    let refreshing!: Promise<void>;
    await act(async () => {
      refreshing = session.loadDocument("A");
    });
    vi.mocked(api.apply).mockResolvedValueOnce(fixture("A", 2));
    await act(async () => {
      await session.apply(move, "Edit while refreshing");
    });
    await act(async () => {
      stale.resolve(fixture("A", 1));
      await refreshing;
    });
    expect(session.document?.revision).toBe(2);
    expect(session.status).toBe("Saved · revision 2");
  });

  it("reports undo failure without an unhandled rejection or false success", async () => {
    await mount();
    vi.mocked(api.history).mockRejectedValueOnce(
      new Error("Cannot undo while disconnected"),
    );
    await act(async () => {
      expect(await session.history("undo")).toBe(false);
    });
    expect(session.error).toBe("Cannot undo while disconnected");
    expect(session.isSaving).toBe(false);
  });
});
