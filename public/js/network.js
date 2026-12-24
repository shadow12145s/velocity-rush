import { getPlayerId } from './state.js';

// Remember the last room in this tab so a page reload during a race can ask the
// server to rejoin with the same stable player id.
const ROOM_KEY = 'vr_room_code';
const ACK_TIMEOUT_MS = 6000;

function readStoredRoom() {
  try { return sessionStorage.getItem(ROOM_KEY) || null; } catch { return null; }
}
function storeRoom(code) {
  try {
    if (code) sessionStorage.setItem(ROOM_KEY, code);
    else sessionStorage.removeItem(ROOM_KEY);
  } catch { /* storage unavailable (private mode) */ }
}

/**
 * Socket.IO client wrapper for multiplayer.
 * `playerId` is stable for the lifetime of the tab and is used for reconnects.
 */
export class Network {
  constructor() {
    this.socket = null;
    this.connected = false;
    this.playerId = getPlayerId();
    this.room = null;
    this.roomCode = null;
    this.listeners = new Map();
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    if (this.socket) this.socket.on(event, fn);
  }

  off(event, fn) {
    const set = this.listeners.get(event);
    if (set) set.delete(fn);
    if (this.socket) this.socket.off(event, fn);
  }

  _emitLocal(event, ...args) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of Array.from(set)) fn(...args);
  }

  connect() {
    if (this.socket) return this.socket;
    if (!this.roomCode) this.roomCode = readStoredRoom();
    this.socket = io({
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 30,
      reconnectionDelay: 600,
      reconnectionDelayMax: 4000,
      timeout: 10000,
    });

    // Rebind stored listeners
    for (const [event, fns] of this.listeners.entries()) {
      for (const fn of fns) this.socket.on(event, fn);
    }

    this.socket.on('connect', () => {
      this.connected = true;
      this.socket.emit('lobby:join');

      const emitConnected = () => this._emitLocal('_connected', { id: this.playerId });

      if (this.roomCode) {
        // Re-enter the room we were in before the connection dropped (or before a reload).
        const code = this.roomCode;
        this.socket.emit('room:rejoin', { code, playerId: this.playerId }, (res) => {
          if (res && res.ok) {
            this.room = res.room;
            this.roomCode = res.room.code;
            this.playerId = res.playerId || this.playerId;
            storeRoom(this.roomCode);
            this._emitLocal('_rejoined', res.room);
            emitConnected();
          } else {
            storeRoom(null);
            this.room = null;
            this.roomCode = null;
            this._emitLocal('_rejoin_failed', res || { error: 'Could not rejoin the room.' });
            emitConnected();
          }
        });
      } else {
        emitConnected();
      }
    });

    this.socket.on('disconnect', (reason) => {
      this.connected = false;
      this._emitLocal('_disconnected', { reason });
    });

    this.socket.on('connect_error', (err) => {
      this._emitLocal('_connect_error', err);
    });

    // Keep room state
    this.on('room:state', (room) => { this.room = room; });
    return this.socket;
  }

  isConnected() {
    return !!(this.socket && this.socket.connected);
  }

  /** Emit with an ack callback, never hanging forever if the server is unreachable. */
  _request(event, payload, timeoutMs = ACK_TIMEOUT_MS) {
    return new Promise((resolve) => {
      if (!this.socket) {
        resolve({ ok: false, error: 'Not connected.' });
        return;
      }
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res || { ok: false, error: 'No response from server.' });
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: 'Server did not respond. Check your connection.' });
      }, timeoutMs);
      this.socket.emit(event, payload, finish);
    });
  }

  joinLobby() {
    this.connect();
    if (this.socket?.connected) this.socket.emit('lobby:join');
  }

  getLeaderboard() {
    this.connect();
    this.socket.emit('leaderboard:get');
  }

  async quickMatch(payload) {
    this.connect();
    const res = await this._request('room:quick-match', { ...payload, playerId: this.playerId });
    if (res && res.ok) {
      this.room = res.room;
      this.roomCode = res.room.code;
      this.playerId = res.playerId || this.playerId;
      storeRoom(this.roomCode);
    }
    return res;
  }

  async getStats(payload = {}) {
    this.connect();
    return this._request('stats:get', { ...payload, playerId: this.playerId });
  }

  refreshRooms() {
    this.connect();
    if (this.socket?.connected) this.socket.emit('lobby:join');
  }

  async createRoom(payload) {
    this.connect();
    const res = await this._request('room:create', { ...payload, playerId: this.playerId });
    if (res && res.ok) {
      this.room = res.room;
      this.roomCode = res.room.code;
      this.playerId = res.playerId || this.playerId;
      storeRoom(this.roomCode);
    }
    return res;
  }

  async joinRoom(payload) {
    this.connect();
    const res = await this._request('room:join', { ...payload, playerId: this.playerId });
    if (res && res.ok) {
      this.room = res.room;
      this.roomCode = res.room.code;
      this.playerId = res.playerId || this.playerId;
      storeRoom(this.roomCode);
    }
    return res;
  }

  leaveRoom() {
    if (!this.socket) return Promise.resolve({ ok: true });
    return new Promise((resolve) => {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        this.room = null;
        this.roomCode = null;
        storeRoom(null);
        resolve(res || { ok: true });
      };
      this.socket.emit('room:leave', {}, done);
      // Don't hang forever if the socket is currently offline.
      setTimeout(() => done({ ok: true }), 1200);
    });
  }

  setReady(ready) {
    if (!this.socket) return Promise.resolve({ ok: false, error: 'Not connected.' });
    return this._request('room:ready', { ready });
  }

  startRace() {
    if (!this.socket) return Promise.resolve({ ok: false, error: 'Not connected.' });
    return this._request('room:start', {});
  }

  sendUpdate(state) {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('player:update', state);
  }

  notifyFinished(payload) {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('race:finished-client', payload || {});
  }

  requestRematch() {
    if (!this.socket || !this.socket.connected) return;
    this.socket.emit('room:request-rematch');
  }
}

export const net = new Network();
