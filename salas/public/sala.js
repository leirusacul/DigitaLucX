(() => {
  const $ = (id) => document.getElementById(id);
  const code = location.pathname.split('/').pop();
  const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };

  let ws, myId = null, myName = '', peers = new Map(), mode = 'none';
  let player = null, ytReady = false, pendingYt = null, ytLoaded = null;
  let applying = false, lastCtrl = 0, lastT = 0, lastCheck = 0;
  let localStream = null, sharerId = null;
  const outPcs = new Map(); // sharer -> viewer pcs
  let inPc = null, inQueue = [];

  // ---------- util ----------
  const toast = (t) => { const e = $('toast'); e.textContent = t; e.classList.add('on'); setTimeout(() => e.classList.remove('on'), 2500); };
  const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function addMsg(html, cls = '') { const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; $('chat').append(d); $('chat').scrollTop = 1e9; }
  function renderPeers() {
    $('peers').innerHTML = '';
    const all = [[myId, myName + ' (tú)'], ...[...peers].map(([i, n]) => [i, n])];
    for (const [id, n] of all) {
      const c = document.createElement('span');
      c.className = 'chip' + (id === myId ? ' me' : '') + (id === sharerId ? ' live' : '');
      c.textContent = (id === sharerId ? '📺 ' : '') + n; $('peers').append(c);
    }
  }
  const ytId = (u) => { const m = u.match(/(?:youtu\.be\/|v=|\/embed\/|\/shorts\/|\/live\/)([\w-]{11})/); return m ? m[1] : (/^[\w-]{11}$/.test(u) ? u : null); };

  function showMode(m) {
    mode = m;
    $('yt').style.display = m === 'youtube' ? 'block' : 'none';
    $('screen').style.display = m === 'screen' ? 'block' : 'none';
    $('empty').style.display = m === 'none' ? 'grid' : 'none';
    $('tap').style.display = 'none';
    if (m !== 'youtube' && ytReady && player && player.pauseVideo) { applying = true; player.pauseVideo(); setTimeout(() => applying = false, 500); }
  }

  // ---------- YouTube ----------
  window.onYouTubeIframeAPIReady = () => {
    player = new YT.Player('yt', {
      width: '100%', height: '100%', playerVars: { playsinline: 1, rel: 0, origin: location.origin },
      events: { onReady: () => { ytReady = true; if (pendingYt) { const p = pendingYt; pendingYt = null; loadYt(p.videoId, p.time, p.playing); } }, onStateChange: onYtState },
    });
  };
  function loadYt(videoId, time = 0, playing = true) {
    if (!ytReady) { pendingYt = { videoId, time, playing }; showMode('youtube'); return; }
    showMode('youtube'); ytLoaded = videoId;
    lock(1500);
    if (playing) player.loadVideoById(videoId, time); else player.cueVideoById(videoId, time);
    lastT = time; lastCheck = Date.now();
  }
  function lock(ms) { applying = true; clearTimeout(lock.t); lock.t = setTimeout(() => applying = false, ms); }
  function onYtState(e) {
    if (applying || mode !== 'youtube') return;
    const t = player.getCurrentTime();
    if (e.data === YT.PlayerState.PLAYING) { lastCtrl = Date.now(); send({ t: 'yt-ctrl', action: 'play', time: t }); lastT = t; lastCheck = Date.now(); }
    else if (e.data === YT.PlayerState.PAUSED) { lastCtrl = Date.now(); send({ t: 'yt-ctrl', action: 'pause', time: t }); lastT = t; lastCheck = Date.now(); }
  }
  function remoteCtrl(action, time) {
    if (!ytReady || !player) return;
    lock(1000);
    const cur = player.getCurrentTime();
    if (Math.abs(cur - time) > 0.7) player.seekTo(time, true);
    if (action === 'play') player.playVideo(); else if (action === 'pause') player.pauseVideo();
    lastT = time; lastCheck = Date.now();
  }
  // Detecta saltos (el usuario arrastró la barra) y manda ticks anti-deriva
  setInterval(() => {
    if (mode !== 'youtube' || !ytReady || !player || !player.getPlayerState || applying) return;
    const st = player.getPlayerState(), playing = st === YT.PlayerState.PLAYING;
    const t = player.getCurrentTime(), now = Date.now();
    const expected = lastT + (playing ? (now - lastCheck) / 1000 : 0);
    if ((playing || st === YT.PlayerState.PAUSED) && Math.abs(t - expected) > 1.5) {
      lastCtrl = now; send({ t: 'yt-ctrl', action: playing ? 'play' : 'pause', time: t });
    }
    lastT = t; lastCheck = now;
  }, 500);
  setInterval(() => {
    if (mode === 'youtube' && ytReady && player && Date.now() - lastCtrl < 60000 && player.getPlayerState() === 1) send({ t: 'yt-tick', time: player.getCurrentTime() });
  }, 5000);

  // ---------- Transmisión de pantalla (WebRTC) ----------
  async function startShare() {
    if (!canShare) return;
    toast('Haz clic en una pestaña o pantalla para elegirla y luego en "Compartir". Marca el audio.');
    try {
      localStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
    } catch { return; }
    localStream.getVideoTracks()[0].addEventListener('ended', stopShare);
    sharerId = myId; send({ t: 'share-start' });
    const v = $('screen'); v.srcObject = localStream; v.muted = true; v.play().catch(() => {});
    showMode('screen'); renderPeers(); setShareBtn();
    if (!localStream.getAudioTracks().length) toast('Sin audio: al compartir elige una PESTAÑA de Chrome y marca "Compartir audio de la pestaña".');
  }
  function stopShare() {
    if (!localStream) return;
    localStream.getTracks().forEach((t) => t.stop()); localStream = null;
    outPcs.forEach((pc) => pc.close()); outPcs.clear();
    send({ t: 'share-stop' }); sharerId = null;
    $('screen').srcObject = null; showMode(ytLoaded ? 'youtube' : 'none'); renderPeers(); setShareBtn();
  }
  function setShareBtn() { $('share').textContent = localStream ? '⏹ Dejar de transmitir' : '🖥 Transmitir pantalla'; }

  async function onViewerRequest(from) { // soy el que transmite
    if (!localStream) return;
    outPcs.get(from)?.close();
    const pc = new RTCPeerConnection(ICE); outPcs.set(from, pc);
    localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
    pc.onicecandidate = (e) => e.candidate && send({ t: 'signal', to: from, data: { cand: e.candidate } });
    pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) outPcs.delete(from); };
    await pc.setLocalDescription(await pc.createOffer());
    send({ t: 'signal', to: from, data: { sdp: pc.localDescription } });
  }
  function requestStream() { if (sharerId && sharerId !== myId) send({ t: 'signal', to: sharerId, data: { request: true } }); }
  async function onSignal(from, d) {
    if (d.request) return onViewerRequest(from);
    if (d.sdp && d.sdp.type === 'offer') { // viewer
      inPc?.close(); inQueue = [];
      inPc = new RTCPeerConnection(ICE);
      inPc.ontrack = (e) => {
        const v = $('screen'); v.srcObject = e.streams[0]; v.muted = false; showMode('screen');
        v.play().catch(() => { v.muted = true; v.play().catch(() => {}); $('tap').style.display = 'block'; });
      };
      inPc.onicecandidate = (e) => e.candidate && send({ t: 'signal', to: from, data: { cand: e.candidate } });
      await inPc.setRemoteDescription(d.sdp);
      for (const c of inQueue) await inPc.addIceCandidate(c).catch(() => {}); inQueue = [];
      await inPc.setLocalDescription(await inPc.createAnswer());
      send({ t: 'signal', to: from, data: { sdp: inPc.localDescription } });
    } else if (d.sdp && d.sdp.type === 'answer') {
      await outPcs.get(from)?.setRemoteDescription(d.sdp);
    } else if (d.cand) {
      const pc = localStream ? outPcs.get(from) : inPc;
      if (pc && pc.remoteDescription) pc.addIceCandidate(d.cand).catch(() => {}); else if (!localStream) inQueue.push(d.cand);
    }
  }
  $('tap').onclick = () => { const v = $('screen'); v.muted = false; v.play(); $('tap').style.display = 'none'; };

  // ---------- Conexión ----------
  function connect() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => send({ t: 'join', room: code, name: myName });
    ws.onclose = () => { toast('Conexión perdida. Reintentando…'); setTimeout(() => location.reload(), 3000); };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      switch (m.t) {
        case 'welcome':
          myId = m.id; peers = new Map(m.peers.map((p) => [p.id, p.name])); sharerId = m.sharer; renderPeers();
          addMsg('Entraste a la sala. Comparte el link con tus amigos 🎉', 'sys');
          if (m.mode === 'screen') { showMode('screen'); requestStream(); }
          else if (m.yt) loadYt(m.yt.videoId, m.yt.time, m.yt.playing);
          break;
        case 'peer-join': peers.set(m.id, m.name); renderPeers(); addMsg(esc(m.name) + ' entró', 'sys'); break;
        case 'peer-leave': addMsg(esc(peers.get(m.id) || 'Alguien') + ' salió', 'sys'); peers.delete(m.id); outPcs.get(m.id)?.close(); outPcs.delete(m.id); renderPeers(); break;
        case 'yt-load':
          if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; outPcs.forEach((p) => p.close()); outPcs.clear(); $('screen').srcObject = null; setShareBtn(); }
          inPc?.close(); inPc = null; sharerId = null; renderPeers();
          loadYt(m.videoId, 0, true); lastCtrl = 0;
          if (m.by !== myId) addMsg(esc(peers.get(m.by) || 'Alguien') + ' puso un video de YouTube', 'sys');
          break;
        case 'yt-ctrl':
          remoteCtrl(m.action, m.time);
          toast((peers.get(m.by) || 'Alguien') + (m.action === 'play' ? ' dio play ▶' : ' pausó ⏸'));
          break;
        case 'yt-tick':
          if (player && ytReady && !applying && Math.abs(player.getCurrentTime() - m.time) > 2) remoteCtrl(m.playing ? 'play' : 'pause', m.time);
          break;
        case 'share-start':
          sharerId = m.id; renderPeers(); showMode('screen'); addMsg(esc(peers.get(m.id) || 'Alguien') + ' está transmitiendo su pantalla 📺', 'sys'); requestStream(); break;
        case 'share-stop':
          sharerId = null; inPc?.close(); inPc = null; $('screen').srcObject = null; showMode(ytLoaded ? 'youtube' : 'none'); renderPeers(); addMsg('La transmisión terminó', 'sys'); break;
        case 'signal': onSignal(m.from, m.data); break;
        case 'chat': addMsg('<b>' + esc(m.name) + ':</b> ' + esc(m.text)); break;
        case 'error': toast(m.msg); break;
      }
    };
  }

  // ---------- UI ----------
  const canShare = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  if (!canShare) { // celulares: solo pueden ver
    $('share').disabled = true; $('share').textContent = '📱 Desde el celular solo puedes ver';
    $('share').title = 'Para transmitir usa Chrome, Edge, Brave o Firefox en una computadora';
  }
  $('gateForm').onsubmit = (e) => {
    e.preventDefault(); myName = $('nameIn').value.trim() || 'Invitado';
    localStorage.setItem('nombre', myName); $('gate').style.display = 'none'; connect();
  };
  $('nameIn').value = localStorage.getItem('nombre') || '';
  $('copy').onclick = () => navigator.clipboard.writeText(location.href).then(() => toast('Link copiado ✅'), () => prompt('Copia el link:', location.href));
  $('ytGo').onclick = () => {
    const id = ytId($('ytUrl').value.trim());
    if (!id) return toast('Link de YouTube no válido');
    send({ t: 'yt-load', videoId: id }); $('ytUrl').value = '';
  };
  $('ytUrl').onkeydown = (e) => e.key === 'Enter' && $('ytGo').click();
  $('share').onclick = () => (localStream ? stopShare() : startShare());
  $('chatForm').onsubmit = (e) => { e.preventDefault(); const t = $('chatIn').value.trim(); if (t) send({ t: 'chat', text: t }); $('chatIn').value = ''; };
})();
