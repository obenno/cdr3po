import { parentPort, workerData } from "node:worker_threads";

if (parentPort === null) throw new Error("worker qualification host requires a parent port");

const listeners = new Set();
const queued = [];

globalThis.addEventListener = (type, listener) => {
  if (type !== "message") return;
  listeners.add(listener);
  while (queued.length > 0) listener({ data: queued.shift() });
};

globalThis.removeEventListener = (type, listener) => {
  if (type === "message") listeners.delete(listener);
};

globalThis.postMessage = (message, transfer = []) => {
  parentPort.postMessage(message, transfer);
};

globalThis.close = () => {
  process.exit(0);
};

parentPort.on("message", (message) => {
  if (listeners.size === 0) {
    queued.push(message);
    return;
  }
  for (const listener of listeners) listener({ data: message });
});

await import(workerData.moduleUrl);
