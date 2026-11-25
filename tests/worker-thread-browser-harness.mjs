import { parentPort, workerData } from 'node:worker_threads';

if (parentPort === null) throw new Error('browser-worker harness requires a parent port');

const messageListeners = new Set();
const queuedMessages = [];

globalThis.addEventListener = (type, listener) => {
  if (type !== 'message') return;
  messageListeners.add(listener);
  while (queuedMessages.length > 0) listener({ data: queuedMessages.shift() });
};

globalThis.removeEventListener = (type, listener) => {
  if (type === 'message') messageListeners.delete(listener);
};

globalThis.postMessage = (message, transfer = []) => {
  parentPort.postMessage(message, transfer);
};

globalThis.close = () => {
  process.exit(0);
};

parentPort.on('message', (message) => {
  if (messageListeners.size === 0) {
    queuedMessages.push(message);
    return;
  }
  for (const listener of messageListeners) listener({ data: message });
});

await import(workerData.moduleUrl);
