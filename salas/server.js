// Servidor de salas: web, sincronización, sala de espera con aprobación del dueño y señalización WebRTC.
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const MAX_PEERS = 12, MAX_WAITING = 20, ROOM_IDLE_MS = 15 * 60e3, REJOIN_MS = 6 * 3600e3;
const CODE_RE = /^[A-Z]{4}$/;

// ---------- errores: se usan los códigos de error de HTMPCP (protocols.digitalucx.com); la app no implementa el protocolo ----------
const HT = {
  405: ['Method Not Allowed', 'method_not_allowed', 'Todavía no te cebaron: esperá a que el dueño te acepte.'],
  409: ['Yerba Exhausted', 'yerba_exhausted', 'La yerba ya se lavó: el cebador no aceptó tu entrada.'],
  422: ['Unprocessable Mate', 'clave_invalida', 'Esa clave no es de este mate. Probá de nuevo.'],
  430: ['Bombilla Clogged', 'bombilla_tapada', 'La bombilla está tapada: no entra nadie más.'],
  432: ['Missing Yerba', 'missing_yerba', 'No hay yerba en esta sala: no existe o ya terminó. Revisá el código.'],
  433: ['Empty Thermo', 'empty_thermo', 'Se acabó el agua del termo: demasiados intentos, esperá un rato.'],
  500: ['Internal Cebador Error', 'internal_cebador_error', 'El cebador tuvo un problema interno. No es tu culpa: probá de nuevo en unos segundos.'],
};
const htBody = (code, message, extra) => ({ status: code, state: HT[code][1], message: message || HT[code][2], error: message || HT[code][2], timestamp: new Date().toISOString(), ...extra });
// El código HTTP real queda en la línea de estado; el código de error va en el cuerpo.
function htErr(res, http, code, message, extra) {
  return res.status(http).json(htBody(code, message, extra));
}

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

/** rooms: code -> sala. peers/waiting guardan "conn" = { ws, id, room, status, name, owner, state, rejoin, ip } */
const rooms = new Map();

// ---------- utilidades ----------
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n);
const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const newId = () => crypto.randomBytes(4).toString('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const hashPw = (pw) => { const salt = crypto.randomBytes(16); return { salt, hash: crypto.scryptSync(pw, salt, 32) }; };
const checkPw = (pw, h) => crypto.timingSafeEqual(crypto.scryptSync(String(pw).slice(0, 64), h.salt, 32), h.hash);

const hits = new Map(); // límites de uso por IP
function limited(key, max, windowMs) {
  const now = Date.now(); let h = hits.get(key);
  if (!h || h.reset < now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
  return ++h.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.reset < now) hits.delete(k); }, 60e3);

function newCode() {
  for (let i = 0; i < 100; i++) {
    const c = Array.from({ length: 4 }, () => String.fromCharCode(65 + crypto.randomInt(26))).join('');
    if (!rooms.has(c)) return c;
  }
  return null;
}
const owners = (r) => [...r.peers.values()].filter((p) => p.owner);
const broadcast = (r, msg, exceptId) => { for (const [id, p] of r.peers) if (id !== exceptId) send(p.ws, msg); };
const notifyOwners = (r, msg) => owners(r).forEach((p) => send(p.ws, msg));
const pingWaiting = (r) => { const online = owners(r).length > 0; for (const w of r.waiting.values()) send(w.ws, { t: 'waiting', roomName: r.name, ownerOnline: online }); };
const currentTime = (yt) => (yt.playing ? yt.time + (Date.now() - yt.at) / 1000 : yt.time);

// ---------- HTTP ----------
app.use(express.json({ limit: '2kb' }));
app.use((err, _req, res, next) => (err && err.status < 500 ? htErr(res, err.status, 422) : next(err)));
app.get('/health', (_req, res) => res.send('ok'));

// Servidores ICE: STUN siempre; TURN si está configurado por variables de entorno (TURN_URLS + TURN_USERNAME/TURN_CREDENTIAL, o TURN_SECRET de coturn)
app.get('/api/ice', (_req, res) => {
  const iceServers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const urls = String(process.env.TURN_URLS || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (urls.length) {
    if (process.env.TURN_SECRET) { // credenciales temporales de coturn (use-auth-secret)
      const username = String(Math.floor(Date.now() / 1000) + 6 * 3600);
      iceServers.push({ urls, username, credential: crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64') });
    } else if (process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
      iceServers.push({ urls, username: process.env.TURN_USERNAME, credential: process.env.TURN_CREDENTIAL });
    }
  }
  res.set('Cache-Control', 'no-store').json({ iceServers });
});

app.post('/api/rooms', (req, res) => {
  if (limited('create:' + req.ip, 10, 3600e3)) return htErr(res, 429, 433, 'Creaste demasiadas salas: se acabó el agua del termo. Probá más tarde.');
  if (rooms.size >= 2000) return htErr(res, 503, 430, 'La bombilla está tapada: el servidor está lleno, probá más tarde.');
  const name = clean(req.body && req.body.name, 40) || 'Noche de peli';
  const pw = String((req.body && req.body.password) ?? '').slice(0, 64);
  const code = newCode();
  if (!code) return htErr(res, 503, 430, 'La bombilla está tapada: no se pudo crear la sala.');
  const ownerToken = crypto.randomBytes(16).toString('hex');
  rooms.set(code, {
    code, name, pw: pw ? hashPw(pw) : null, ownerToken,
    peers: new Map(), waiting: new Map(), tokens: new Map(), call: new Set(),
    sharer: null, yt: null, mode: 'none', queue: [], ready: null, cdUntil: 0, emptySince: Date.now(),
  });
  res.json({ code, ownerToken });
});

app.get('/api/rooms/:code', (req, res) => {
  if (limited('info:' + req.ip, 60, 60e3)) return htErr(res, 429, 433);
  const r = rooms.get(String(req.params.code).toUpperCase());
  if (!r) return htErr(res, 404, 432, null, { exists: false });
  res.json({ exists: true, name: r.name, hasPassword: !!r.pw });
});

app.get('/nueva', (_req, res) => res.redirect('/'));
app.get('/sala/:code', (req, res) => {
  const c = req.params.code, up = c.toUpperCase();
  if (!CODE_RE.test(up)) return res.redirect('/');
  if (c !== up) return res.redirect('/sala/' + up);
  res.sendFile(path.join(__dirname, 'public', 'sala.html'));
});
app.use(express.static(path.join(__dirname, 'public')));

// ---------- WebSocket ----------
function welcome(r, c) {
  return {
    t: 'welcome', id: c.id, owner: c.owner, share: !!(c.owner || c.canShare), roomName: r.name, code: r.code, rejoin: c.rejoin,
    mode: r.mode, sharer: r.sharer,
    peers: [...r.peers].filter(([i]) => i !== c.id).map(([id, p]) => ({ id, name: p.name, owner: p.owner, share: !!(p.owner || p.canShare) })),
    callPeers: [...r.call].map((id) => ({ id, ...r.peers.get(id).state })),
    yt: r.yt ? { ...r.yt, time: currentTime(r.yt) } : null, queue: r.queue,
    waiting: c.owner ? [...r.waiting.values()].map((w) => ({ id: w.id, name: w.name })) : [],
  };
}

function admit(r, c) {
  r.waiting.delete(c.id);
  r.peers.set(c.id, c); c.status = 'in'; r.emptySince = null;
  c.rejoin = crypto.randomBytes(16).toString('hex');
  r.tokens.set(c.rejoin, { exp: Date.now() + REJOIN_MS, owner: !!c.owner, share: !!c.canShare });
  send(c.ws, welcome(r, c));
  broadcast(r, { t: 'peer-join', id: c.id, name: c.name, owner: c.owner, share: !!(c.owner || c.canShare) }, c.id);
  if (c.owner) pingWaiting(r);
}

const REACTIONS = ['laugh', 'heart', 'wow', 'like', 'fire', 'sad'];
function checkReady(r) {
  if (!r.ready) return;
  const n = [...r.ready.set].filter((id) => r.peers.has(id)).length, total = r.peers.size;
  for (const p of r.peers.values()) send(p.ws, { t: 'ready-state', n, total });
  if (n >= total) { const by = r.ready.by; r.ready = null; for (const p of r.peers.values()) send(p.ws, { t: 'ready-all', by }); }
}

wss.on('connection', (ws, req) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const c = { ws, id: newId(), room: null, status: 'none', name: 'Invitado', owner: false, state: { mic: true, cam: false }, rejoin: null, ip };

  const DENY_CODE = { 'no-room': 432, password: 422, 'too-many': 433, full: 430, rejected: 409, closed: 432 };
  const deny = (reason) => { send(ws, { t: 'denied', reason, code: DENY_CODE[reason] }); ws.close(); };

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }

    // --- entrada: dueño, reconexión, o sala de espera ---
    if (m.t === 'join') {
      if (c.status !== 'none') return;
      const code = String(m.room || '').toUpperCase();
      const r = CODE_RE.test(code) && rooms.get(code);
      if (!r) return deny('no-room');
      c.name = clean(m.name, 24) || 'Invitado';
      const isOwner = typeof m.ownerToken === 'string' && safeEq(m.ownerToken, r.ownerToken);
      const tk = typeof m.rejoin === 'string' && r.tokens.get(m.rejoin);
      const rejoinOk = !!tk && tk.exp > Date.now();
      if (!isOwner && !rejoinOk) {
        if (r.pw) {
          if (limited('pw:' + ip + code, 8, 600e3)) return deny('too-many');
          if (!checkPw(m.password || '', r.pw)) return deny('password');
        }
        if (r.waiting.size >= MAX_WAITING) return deny('full');
      } else if (r.peers.size >= MAX_PEERS) return deny('full');
      c.room = r; c.owner = isOwner || (rejoinOk && !!tk.owner); // co-dueño: conserva el rol al reconectar
      c.canShare = rejoinOk && !!tk.share; // permiso de transmitir: se conserva al reconectar
      if (isOwner || rejoinOk) {
        if (r.peers.size >= MAX_PEERS) return deny('full');
        admit(r, c);
      } else { // el dueño tiene que aceptarlo
        c.status = 'waiting'; r.waiting.set(c.id, c);
        send(ws, { t: 'waiting', roomName: r.name, ownerOnline: owners(r).length > 0 });
        notifyOwners(r, { t: 'wait-add', id: c.id, name: c.name });
      }
      return;
    }
    if (c.status !== 'in') { if (c.status === 'waiting') send(ws, { t: 'error', code: 405, msg: HT[405][2] }); return; } // quien espera no puede hacer nada más
    const room = c.room;

    switch (m.t) {
      case 'admit': case 'reject': {
        if (!c.owner) return;
        const w = room.waiting.get(String(m.id));
        if (!w) return;
        if (m.t === 'admit') {
          if (room.peers.size >= MAX_PEERS) { send(ws, { t: 'error', code: 430, msg: 'La bombilla está tapada: la sala está llena (máx. ' + MAX_PEERS + ').' }); return; }
          admit(room, w);
        } else { room.waiting.delete(w.id); send(w.ws, { t: 'denied', reason: 'rejected', code: 409 }); w.ws.close(); }
        notifyOwners(room, { t: 'wait-remove', id: w.id });
        break;
      }
      case 'close-room': { // el dueño cierra la sala para todos
        if (!c.owner) return;
        const all = [...room.peers.values(), ...room.waiting.values()];
        rooms.delete(room.code);
        for (const p of all) { send(p.ws, p.status === 'waiting' ? { t: 'denied', reason: 'closed', code: 432 } : { t: 'closed', code: 432 }); p.ws.close(); }
        break;
      }
      case 'kick': { // el dueño expulsa a alguien (no a otro dueño)
        if (!c.owner) return;
        const v = room.peers.get(String(m.id));
        if (!v || v.owner) return;
        if (v.rejoin) room.tokens.delete(v.rejoin);
        send(v.ws, { t: 'kicked', code: 409 }); v.ws.close();
        break;
      }
      case 'grant': { // el dueño da o quita el permiso de transmitir a cada miembro
        if (!c.owner) return;
        const v = room.peers.get(String(m.id));
        if (!v || v.owner) return;
        v.canShare = !!m.value;
        const tk3 = room.tokens.get(v.rejoin); if (tk3) tk3.share = v.canShare;
        if (!v.canShare && room.sharer === v.id) { room.sharer = null; room.mode = room.yt ? 'youtube' : 'none'; for (const p of room.peers.values()) send(p.ws, { t: 'share-stop', id: v.id }); }
        for (const p of room.peers.values()) send(p.ws, { t: 'perm', id: v.id, share: v.canShare });
        break;
      }
      case 'promote': { // el dueño nombra co-dueño: puede aceptar, silenciar y expulsar
        if (!c.owner) return;
        const v = room.peers.get(String(m.id));
        if (!v || v.owner) return;
        v.owner = true;
        const tk2 = room.tokens.get(v.rejoin); if (tk2) tk2.owner = true;
        const list = [...room.waiting.values()].map((w) => ({ id: w.id, name: w.name }));
        for (const p of room.peers.values()) send(p.ws, { t: 'owner-add', id: v.id, waiting: p.id === v.id ? list : undefined });
        break;
      }
      case 'mute-all': // el dueño silencia los micrófonos de todos
        if (c.owner) broadcast(room, { t: 'mute-all' }, c.id);
        break;
      case 'leave':
        if (c.rejoin) room.tokens.delete(c.rejoin);
        ws.close();
        break;
      case 'yt-load': {
        const videoId = String(m.videoId || '').slice(0, 20);
        if (!videoId) return;
        room.sharer = null; room.mode = 'youtube';
        room.yt = { videoId, playing: true, time: 0, at: Date.now() };
        broadcast(room, { t: 'yt-load', videoId, by: c.id });
        send(ws, { t: 'yt-load', videoId, by: c.id });
        break;
      }
      case 'yt-queue': { // cualquiera puede sumar videos a la cola (máx. 20)
        const videoId = String(m.videoId || '').slice(0, 20);
        if (!videoId || room.queue.length >= 20) return;
        room.queue.push({ videoId, by: c.name });
        broadcast(room, { t: 'queue', queue: room.queue }); send(ws, { t: 'queue', queue: room.queue });
        break;
      }
      case 'yt-queue-del': { // el dueño o quien lo sumó puede sacarlo
        const i = Number(m.index), q = room.queue[i];
        if (!q || !(c.owner || q.by === c.name)) return;
        room.queue.splice(i, 1);
        broadcast(room, { t: 'queue', queue: room.queue }); send(ws, { t: 'queue', queue: room.queue });
        break;
      }
      case 'yt-next': { // terminó el video (lo avisan todos; solo vale el primero) o alguien pide el siguiente
        if (!room.queue.length || (m.from && (!room.yt || room.yt.videoId !== m.from))) return;
        const nx = room.queue.shift();
        room.sharer = null; room.mode = 'youtube';
        room.yt = { videoId: nx.videoId, playing: true, time: 0, at: Date.now() };
        for (const p of room.peers.values()) { send(p.ws, { t: 'yt-load', videoId: nx.videoId, by: c.id }); send(p.ws, { t: 'queue', queue: room.queue }); }
        break;
      }
      case 'countdown': { // cuenta regresiva 3-2-1 sincronizada; al llegar a 0 la primera persona que la inició da play
        if (Date.now() < room.cdUntil) return;
        room.cdUntil = Date.now() + 3500;
        for (const p of room.peers.values()) send(p.ws, { t: 'countdown', by: c.id });
        break;
      }
      case 'ready-ask': {
        room.ready = { by: c.id, set: new Set([c.id]) };
        for (const p of room.peers.values()) send(p.ws, { t: 'ready-ask', by: c.id, name: c.name });
        checkReady(room);
        break;
      }
      case 'ready': if (room.ready) { room.ready.set.add(c.id); checkReady(room); } break;
      case 'react': { // reacciones con emoji flotante
        if (!REACTIONS.includes(m.emoji) || Date.now() - (c.lastReact || 0) < 150) return;
        c.lastReact = Date.now();
        for (const p of room.peers.values()) send(p.ws, { t: 'react', emoji: m.emoji, id: c.id });
        break;
      }
      case 'yt-ctrl': {
        if (!room.yt) return;
        const time = Number(m.time) || 0;
        room.yt.time = time; room.yt.at = Date.now();
        if (m.action === 'play') room.yt.playing = true;
        if (m.action === 'pause') room.yt.playing = false;
        broadcast(room, { t: 'yt-ctrl', action: m.action, time, by: c.id }, c.id);
        break;
      }
      case 'yt-tick':
        if (!room.yt) return;
        room.yt.time = Number(m.time) || 0; room.yt.at = Date.now();
        broadcast(room, { t: 'yt-tick', time: room.yt.time, playing: room.yt.playing }, c.id);
        break;
      case 'share-start':
        if (!c.owner && !c.canShare) { send(ws, { t: 'error', code: 405, msg: 'Todavía no te dieron el mate: pedile permiso al dueño para transmitir.' }); return; }
        if (room.sharer && room.sharer !== c.id) { send(ws, { t: 'error', code: 409, msg: 'Ya hay una cebada en curso: otra persona está transmitiendo.' }); return; }
        room.sharer = c.id; room.mode = 'screen';
        broadcast(room, { t: 'share-start', id: c.id }, c.id);
        break;
      case 'share-stop':
        if (room.sharer !== c.id) return;
        room.sharer = null; room.mode = room.yt ? 'youtube' : 'none';
        broadcast(room, { t: 'share-stop', id: c.id }, c.id);
        break;
      case 'signal': { // relé WebRTC punto a punto (solo entre miembros admitidos)
        const target = room.peers.get(m.to);
        if (target) send(target.ws, { t: 'signal', from: c.id, data: m.data });
        break;
      }
      case 'call-join': {
        c.state = { mic: m.mic !== false, cam: !!m.cam };
        const others = [...room.call].filter((i) => i !== c.id).map((id) => ({ id, ...room.peers.get(id).state }));
        room.call.add(c.id);
        send(ws, { t: 'call-peers', peers: others });
        broadcast(room, { t: 'call-join', id: c.id, ...c.state }, c.id);
        break;
      }
      case 'call-leave':
        if (room.call.delete(c.id)) broadcast(room, { t: 'call-leave', id: c.id }, c.id);
        break;
      case 'call-state':
        if (!room.call.has(c.id)) return;
        c.state = { mic: !!m.mic, cam: !!m.cam };
        broadcast(room, { t: 'call-state', id: c.id, ...c.state }, c.id);
        break;
      case 'chat': {
        const text = String(m.text || '').slice(0, 500);
        if (text) broadcast(room, { t: 'chat', from: c.id, name: c.name, text });
        break;
      }
    }
  });

  ws.on('close', () => {
    const r = c.room;
    if (!r) return;
    if (c.status === 'waiting') { r.waiting.delete(c.id); notifyOwners(r, { t: 'wait-remove', id: c.id }); return; }
    if (c.status !== 'in') return;
    r.peers.delete(c.id); r.call.delete(c.id);
    if (r.sharer === c.id) { r.sharer = null; r.mode = r.yt ? 'youtube' : 'none'; broadcast(r, { t: 'share-stop', id: c.id }); }
    broadcast(r, { t: 'peer-leave', id: c.id });
    checkReady(r);
    if (c.owner) pingWaiting(r);
    if (r.peers.size === 0) r.emptySince = Date.now();
  });
});

// Limpieza: salas vacías por mucho tiempo desaparecen (y su código queda libre)
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    for (const [k, t] of r.tokens) if (t.exp < now) r.tokens.delete(k);
    if (r.peers.size === 0 && r.emptySince && now - r.emptySince > ROOM_IDLE_MS) {
      for (const w of r.waiting.values()) { send(w.ws, { t: 'denied', reason: 'closed', code: 432 }); w.ws.close(); }
      rooms.delete(code);
    }
  }
}, 60e3);
setInterval(() => wss.clients.forEach((s) => s.readyState === 1 && s.ping()), 25000);

// Cualquier fallo no previsto responde con el error del protocolo
app.use((err, _req, res, _next) => { console.error(err); htErr(res, 500, 500); });

// Conexiones HTTP persistentes más largas que las del proxy (evita cortes esporádicos 502/504) y errores a los logs en vez de tumbar el proceso
server.keepAliveTimeout = 65e3; server.headersTimeout = 66e3;
process.on('uncaughtException', (e) => console.error('uncaughtException', e));
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));

server.listen(PORT, () => console.log('Salas de cine en http://localhost:' + PORT));
