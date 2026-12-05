// SPDX-License-Identifier: Apache-2.0
// Coalesce bursts while retaining the last hint during a foreground operation.
export function createRefreshQueue({refresh, isBusy, timers = globalThis}) {
  let pending = false, running = false, stopped = false, timer;
  async function flush() {
    timer = undefined;
    if (stopped || running || !pending) return;
    if (isBusy()) { timer = timers.setTimeout(flush, 100); return; }
    pending = false;
    running = true;
    try { await refresh(); }
    finally {
      running = false;
      if (pending && !stopped && timer === undefined) timer = timers.setTimeout(flush, 0);
    }
  }
  return {
    request() { if (!stopped) { pending = true; if (!running && timer === undefined) void flush(); } },
    close() { stopped = true; pending = false; if (timer !== undefined) timers.clearTimeout(timer); }
  };
}

// One connection and one retry timer per signed-in UI. Each retry revalidates
// the session and gets fresh CSRF credentials before contacting Socket.IO.
export function createRealtimeConnection({io, authenticate, onState, onHint,
  onAuthRequired, clientId, timers = globalThis}) {
  let socket, retry, pending = false, stopped = false, delay = 1000;
  let authAbort, authDeadline;
  function schedule() {
    onState(false);
    pending = false;
    if (stopped || retry !== undefined) return;
    retry = timers.setTimeout(() => {
      retry = undefined;
      void connect();
    }, delay);
    delay = Math.min(delay * 2, 5000);
  }
  async function connect() {
    if (stopped || pending || socket?.connected || retry !== undefined) return;
    pending = true;
    try {
      authAbort = new AbortController();
      const request = authAbort;
      let csrfToken;
      try {
        csrfToken = await Promise.race([
          authenticate(request.signal),
          new Promise((_, reject) => {
            authDeadline = timers.setTimeout(() => {
              request.abort();
              reject(Error('AUTH_TIMEOUT'));
            }, 5000);
          })
        ]);
      } finally {
        if (authDeadline !== undefined) timers.clearTimeout(authDeadline);
        authDeadline = undefined;
        authAbort = undefined;
      }
      if (stopped) return;
      if (!csrfToken) {
        disconnect();
        onAuthRequired();
        return;
      }
      if (!socket) {
        socket = io('/orce', {path: '/orce/socket.io', transports: ['websocket'],
          autoConnect: false, reconnection: false, timeout: 5000});
        socket.on('connect', () => {
          if (stopped) return;
          pending = false;
          delay = 1000;
          onState(true);
          onHint(); // Recover any events missed during a disconnected period.
        });
        socket.on('disconnect', schedule);
        socket.on('connect_error', schedule);
        socket.on('ui:hint', () => { if (!stopped) onHint(); });
      }
      socket.auth = {csrfToken, pathName: '/orce/', clientId};
      socket.connect();
    } catch (error) {
      if (stopped) return;
      if (error.status === 401) {
        disconnect();
        onAuthRequired();
      } else schedule();
    }
  }
  function disconnect() {
    stopped = true;
    pending = false;
    authAbort?.abort();
    if (authDeadline !== undefined) timers.clearTimeout(authDeadline);
    authDeadline = undefined;
    if (retry !== undefined) timers.clearTimeout(retry);
    retry = undefined;
    socket?.removeAllListeners();
    socket?.disconnect();
    onState(false);
  }
  return {connect, disconnect};
}
