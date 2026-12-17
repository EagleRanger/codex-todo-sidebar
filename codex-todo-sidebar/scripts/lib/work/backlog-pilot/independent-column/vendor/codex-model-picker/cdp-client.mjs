export function createCdpClient(webSocketUrl, WebSocketImpl = WebSocket, { openTimeoutMs = 10000, requestTimeoutMs = 15000 } = {}) {
  const socket = new WebSocketImpl(webSocketUrl);
  const pending = new Map();
  const listeners = new Map();
  let nextId = 1;
  let closed = false, rejectOpen;
  let openTimer;

  const opened = new Promise((resolve, reject) => {
    rejectOpen = reject;
    openTimer = setTimeout(() => { reject(new Error('DevTools connection timed out.'));failPending();try{socket.close();}catch{} }, openTimeoutMs);
    socket.addEventListener("open", () => {clearTimeout(openTimer);resolve();}, { once: true });
    socket.addEventListener("error", () => {clearTimeout(openTimer);reject(new Error('DevTools connection failed.'));}, { once: true });
  });
  opened.catch(() => {});

  const failPending = () => {
    closed = true;clearTimeout(openTimer);rejectOpen(new Error('DevTools connection closed.'));
    for (const request of pending.values()) request.reject(new Error('DevTools connection closed.'));
    pending.clear();
  };

  socket.addEventListener("message", (event) => {
    let message;try{message = JSON.parse(event.data);}catch{return;}
    if (!message.id) {
      for (const listener of listeners.get(message.method) ?? []) listener(message.params);
      return;
    }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });

  socket.addEventListener("close", failPending);
  socket.addEventListener("error", failPending);

  return {
    opened,
    close: () => {failPending();socket.close();},
    on(method, listener) {
      const methodListeners = listeners.get(method) ?? [];
      methodListeners.push(listener);
      listeners.set(method, methodListeners);
    },
    send(method, params = {}, timeoutMs = requestTimeoutMs) {
      if(closed)return Promise.reject(new Error('DevTools connection closed.'));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        // Keep one real event-loop handle while awaiting a CDP reply. Native
        // WebSocket may otherwise leave an unsettled top-level await (exit 13).
        const timer=setTimeout(()=>{pending.delete(id);reject(new Error('DevTools request timed out: '+method));},timeoutMs);
        const finish=(callback,value)=>{clearTimeout(timer);callback(value);};
        // A newer Codex renderer can answer in the same event-loop turn.
        // It must find the waiter before send() reaches that response.
        pending.set(id, { resolve:value=>finish(resolve,value), reject:error=>finish(reject,error) });
        try {
          socket.send(JSON.stringify({ id, method, params }));
        } catch (error) {
          pending.get(id)?.reject(error);pending.delete(id);
        }
      });
    },
  };
}
