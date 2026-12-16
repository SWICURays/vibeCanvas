type Listener = (data: string) => void;

const listeners = new Map<string, Set<Listener>>();
const subscribedEvents = new Set<string>();
let source: EventSource | undefined;
let lastConnectionEvent: "ready" | "error" | undefined;

function listenTo(eventName: string) {
  if (subscribedEvents.has(eventName)) return;
  subscribedEvents.add(eventName);
  const stream = source!;
  stream.addEventListener(eventName, (event) => {
    if (source !== stream) return;
    if (eventName === "ready" || eventName === "error") lastConnectionEvent = eventName;
    const data = "data" in event && typeof event.data === "string" ? event.data : "";
    for (const listener of listeners.get(eventName) ?? []) listener(data);
  });
}

function connect() {
  if (source || document.visibilityState === "hidden" || !listeners.size) return;
  source = new EventSource("/api/events");
  for (const name of new Set(["ready", "error", ...listeners.keys()])) listenTo(name);
}

function disconnect() {
  source?.close();
  source = undefined;
  subscribedEvents.clear();
  lastConnectionEvent = undefined;
}

function visibilityChanged() {
  // Hidden tabs must release their long-lived HTTP/1 connection. A new ready
  // event on reactivation tells each owner to reconcile its own current state.
  if (document.visibilityState === "hidden") disconnect();
  else connect();
}

/** One multiplexed event connection per window, shared by all workspace owners. */
export function subscribeWorkspaceEvents(eventName: string, listener: Listener): () => void {
  const firstSubscriber = !listeners.size;
  let subscribers = listeners.get(eventName);
  if (!subscribers) {
    subscribers = new Set();
    listeners.set(eventName, subscribers);
    if (source) listenTo(eventName);
  }
  subscribers.add(listener);
  if (firstSubscriber) document.addEventListener("visibilitychange", visibilityChanged);
  connect();
  if (eventName === lastConnectionEvent) {
    queueMicrotask(() => {
      if (subscribers.has(listener) && eventName === lastConnectionEvent) listener("");
    });
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    subscribers.delete(listener);
    if (!subscribers.size) listeners.delete(eventName);
    if (!listeners.size) {
      document.removeEventListener("visibilitychange", visibilityChanged);
      disconnect();
    }
  };
}
