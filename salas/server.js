// Servidor de salas: sirve la web, sincroniza reproducción y hace de señalización WebRTC.
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const app = express();
app.set('trust proxy', 1);
app.get('/health', (_req, res) => res.send('ok'));
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

app.use(express.static(path.join(__dirname, 'public')));
app.get('/sala/:code', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'sala.html')));
app.get('/nueva', (_req, res) => {
  res.redirect('/sala/' + crypto.randomBytes(4).toString('hex'));
});

/** rooms: code -> { peers: Map<id,{ws,name}>, sharer: id|null, yt: {videoId,playing,time,at}|null, mode } */
const rooms = new Map();

const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (room, msg, exceptId) => {
  for (const [id, p] of room.peers) if (id !== exceptId) send(p.ws, msg);
};
const currentTime = (yt) => (yt.playing ? yt.time + (Date.now() - yt.at) / 1000 : yt.time);

wss.on('connection', (ws) => {
  let room = null, me = null, code = null;

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }

    if (m.t === 'join') {
      if (room) return;
      code = String(m.room || '').replace(/[^a-z0-9-]/gi, '').slice(0, 32);
      if (!code) return;
      if (!rooms.has(code)) rooms.set(code, { peers: new Map(), sharer: null, yt: null, mode: 'none', call: new Set() });
      room = rooms.get(code);
      if (room.peers.size >= 12) { send(ws, { t: 'error', msg: 'La sala está llena (máx. 12).' }); return ws.close(); }
      me = crypto.randomBytes(4).toString('hex');
      const name = String(m.name || 'Invitado').slice(0, 24);
      room.peers.set(me, { ws, name });
      send(ws, {
        t: 'welcome', id: me, mode: room.mode, sharer: room.sharer,
        peers: [...room.peers].filter(([i]) => i !== me).map(([id, p]) => ({ id, name: p.name })),
        callPeers: [...room.call].map((id) => ({ id, ...room.peers.get(id).state })),
        yt: room.yt ? { ...room.yt, time: currentTime(room.yt) } : null,
      });
      broadcast(room, { t: 'peer-join', id: me, name }, me);
      return;
    }
    if (!room || !me) return;

    switch (m.t) {
      case 'yt-load': {
        const videoId = String(m.videoId || '').slice(0, 20);
        if (!videoId) return;
        if (room.sharer) { room.sharer = null; }
        room.mode = 'youtube';
        room.yt = { videoId, playing: true, time: 0, at: Date.now() };
        broadcast(room, { t: 'yt-load', videoId, by: me });
        send(ws, { t: 'yt-load', videoId, by: me });
        break;
      }
      case 'yt-ctrl': {
        if (!room.yt) return;
        const time = Number(m.time) || 0;
        room.yt.time = time;
        room.yt.at = Date.now();
        if (m.action === 'play') room.yt.playing = true;
        if (m.action === 'pause') room.yt.playing = false;
        broadcast(room, { t: 'yt-ctrl', action: m.action, time, by: me }, me);
        break;
      }
      case 'yt-tick': { // el último en controlar corrige la deriva de los demás
        if (!room.yt) return;
        room.yt.time = Number(m.time) || 0; room.yt.at = Date.now();
        broadcast(room, { t: 'yt-tick', time: room.yt.time, playing: room.yt.playing }, me);
        break;
      }
      case 'share-start':
        if (room.sharer && room.sharer !== me) { send(ws, { t: 'error', msg: 'Otra persona ya está transmitiendo.' }); return; }
        room.sharer = me; room.mode = 'screen';
        broadcast(room, { t: 'share-start', id: me }, me);
        break;
      case 'share-stop':
        if (room.sharer !== me) return;
        room.sharer = null; room.mode = room.yt ? 'youtube' : 'none';
        broadcast(room, { t: 'share-stop', id: me }, me);
        break;
      case 'signal': { // relé WebRTC punto a punto
        const target = room.peers.get(m.to);
        if (target) send(target.ws, { t: 'signal', from: me, data: m.data });
        break;
      }
      case 'call-join': { // llamada de voz/video de la sala (malla WebRTC entre participantes)
        const me_ = room.peers.get(me);
        me_.state = { mic: m.mic !== false, cam: !!m.cam };
        const others = [...room.call].filter((i) => i !== me).map((id) => ({ id, ...room.peers.get(id).state }));
        room.call.add(me);
        send(ws, { t: 'call-peers', peers: others });
        broadcast(room, { t: 'call-join', id: me, ...me_.state }, me);
        break;
      }
      case 'call-leave':
        if (room.call.delete(me)) broadcast(room, { t: 'call-leave', id: me }, me);
        break;
      case 'call-state': {
        const p = room.peers.get(me);
        if (!room.call.has(me)) return;
        p.state = { mic: !!m.mic, cam: !!m.cam };
        broadcast(room, { t: 'call-state', id: me, ...p.state }, me);
        break;
      }
      case 'chat': {
        const text = String(m.text || '').slice(0, 500);
        if (text) broadcast(room, { t: 'chat', from: me, name: room.peers.get(me).name, text });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (!room || !me) return;
    room.peers.delete(me);
    room.call.delete(me);
    if (room.sharer === me) { room.sharer = null; room.mode = room.yt ? 'youtube' : 'none'; broadcast(room, { t: 'share-stop', id: me }); }
    broadcast(room, { t: 'peer-leave', id: me });
    if (room.peers.size === 0) rooms.delete(code);
  });
});

// Evita conexiones zombi detrás de proxies
setInterval(() => wss.clients.forEach((c) => c.readyState === 1 && c.ping()), 25000);

server.listen(PORT, () => console.log('Salas de cine en http://localhost:' + PORT));
