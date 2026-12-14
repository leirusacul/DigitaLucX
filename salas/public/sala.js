(() => {
  const $ = (id) => document.getElementById(id);
  const code = location.pathname.split('/').pop();
  const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };
  const QUALITY = { low: { h: 480, fps: 24, kbps: 1500 }, med: { h: 720, fps: 30, kbps: 4000 }, high: { h: 1080, fps: 30, kbps: 8000 }, sharp: { h: 1080, fps: 24, kbps: 8000, hint: 'detail', deg: 'maintain-resolution' } };

  let ws, myId = null, myName = '', peers = new Map(), mode = 'none';
  let player = null, ytReady = false, pendingYt = null, ytLoaded = null;
  let applying = false, lastCtrl = 0, lastT = 0, lastCheck = 0;
  let localStream = null, sharerId = null, quality = localStorage.getItem('calidad2') || 'sharp';
  const outPcs = new Map(); // sharer -> viewer pcs
  let inPc = null, inQueue = [];
  let vol = +(localStorage.getItem('volumen') ?? 100), muted = false;
  // llamada
  let callStream = null, inCall = false, myCall = { mic: true, cam: false };
  const callPcs = new Map(), callMembers = new Map(), tiles = new Map();

  // ---------- util ----------
  const toast = (t) => { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), 2800); };
  const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function addMsg(html, cls = '') { const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; $('chat').append(d); $('chat').scrollTop = 1e9; }
  function renderPeers() {
    $('peers').innerHTML = '';
    const all = [[myId, myName + ' (tú)'], ...peers];
    for (const [id, n] of all) {
      const c = document.createElement('span');
      const talking = id === myId ? inCall : callMembers.has(id);
      c.className = 'chip' + (id === myId ? ' me' : '') + (id === sharerId ? ' live' : '');
      c.textContent = (id === sharerId ? '📺 ' : '') + (talking ? '📞 ' : '') + n; $('peers').append(c);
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

  // ---------- volumen, pantalla completa, modo cine ----------
  function applyVol() {
    const v = $('screen');
    v.volume = vol / 100;
    v.muted = localStream ? true : muted; // tu propia transmisión siempre muda (evita eco)
    if (ytReady && player && player.setVolume) { player.setVolume(vol); muted ? player.mute() : player.unMute(); }
    $('mute').textContent = muted || vol === 0 ? '🔇' : '🔊';
  }
  $('vol').value = vol;
  $('vol').oninput = () => { vol = +$('vol').value; muted = false; localStorage.setItem('volumen', vol); applyVol(); };
  $('mute').onclick = () => { muted = !muted; applyVol(); };
  if (!document.fullscreenEnabled) $('full').style.display = 'none';
  $('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('theater').requestFullscreen().catch(() => {}));
  const cine = (on) => { document.body.classList.toggle('cine', on); $('cine').textContent = on ? '🗗' : '🎬'; };
  $('cine').onclick = () => cine(!document.body.classList.contains('cine'));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cine(false); });

  // ---------- YouTube ----------
  window.onYouTubeIframeAPIReady = () => {
    player = new YT.Player('yt', {
      width: '100%', height: '100%', playerVars: { playsinline: 1, rel: 0, origin: location.origin },
      events: { onReady: () => { ytReady = true; applyVol(); if (pendingYt) { const p = pendingYt; pendingYt = null; loadYt(p.videoId, p.time, p.playing); } }, onStateChange: onYtState, onError: onYtError },
    });
  };
  function onYtError(e) {
    const bloqueado = [101, 150].includes(e.data);
    toast(bloqueado ? 'Ese video no permite reproducirse fuera de YouTube (el dueño lo bloqueó). Prueba con otro.' : e.data === 100 ? 'Ese video no existe o es privado.' : 'YouTube no pudo reproducir el video (error ' + e.data + ').');
  }
  function loadYt(videoId, time = 0, playing = true) {
    if (!ytReady) { pendingYt = { videoId, time, playing }; showMode('youtube'); return; }
    showMode('youtube'); ytLoaded = videoId;
    lock(1500);
    if (playing) player.loadVideoById(videoId, time); else player.cueVideoById(videoId, time);
    lastT = time; lastCheck = Date.now(); applyVol();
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

  if (window.YT && window.YT.Player && !player) window.onYouTubeIframeAPIReady();

  // ---------- Transmisión de pantalla (WebRTC) ----------
  const canShare = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
  // Sube la tasa inicial/mínima/máxima del video (Chrome arranca en ~300 kbps y tarda en subir) y pide audio estéreo de más calidad.
  function tuneSdp(sdp, kbps, audioOnly) {
    const nl = sdp.includes('\r\n') ? '\r\n' : '\n', lines = sdp.split(nl);
    const V = ['VP8', 'VP9', 'H264', 'AV1', 'AV1X'], vpt = new Set(), apt = new Set(), hasFmtp = new Set();
    let sec = '';
    for (const l of lines) {
      if (l.startsWith('m=')) sec = l.slice(2).split(' ')[0];
      const r = l.match(/^a=rtpmap:(\d+) ([\w-]+)\//), f = l.match(/^a=fmtp:(\d+) /);
      if (f) hasFmtp.add(f[1]);
      if (r) { const c = r[2].toUpperCase(); if (sec === 'video' && V.includes(c)) vpt.add(r[1]); if (sec === 'audio' && c === 'OPUS') apt.add(r[1]); }
    }
    const xv = 'x-google-min-bitrate=' + Math.round(kbps * 0.25) + ';x-google-start-bitrate=' + Math.round(kbps * 0.7) + ';x-google-max-bitrate=' + kbps;
    const xa = 'stereo=1;sprop-stereo=1;maxaveragebitrate=192000';
    const out = [];
    for (let l of lines) {
      const f = l.match(/^a=fmtp:(\d+) /), r = l.match(/^a=rtpmap:(\d+) /);
      if (f && vpt.has(f[1]) && !audioOnly && !l.includes('x-google-')) l += ';' + xv;
      else if (f && apt.has(f[1]) && !l.includes('stereo=1')) l += ';' + xa;
      out.push(l);
      if (r && !hasFmtp.has(r[1])) { if (vpt.has(r[1]) && !audioOnly) out.push('a=fmtp:' + r[1] + ' ' + xv); else if (apt.has(r[1])) out.push('a=fmtp:' + r[1] + ' ' + xa); }
    }
    return out.join(nl);
  }
  function setBitrate(pc) {
    const q = QUALITY[quality];
    pc.getSenders().forEach((s) => {
      if (!s.track || s.track.kind !== 'video') return;
      const p = s.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = q.kbps * 1000; p.encodings[0].maxFramerate = q.fps; if (q.deg) p.degradationPreference = q.deg;
      s.setParameters(p).catch(() => {});
    });
  }
  function applyQuality() {
    if (!localStream) return;
    const q = QUALITY[quality], vt = localStream.getVideoTracks()[0];
    if (vt) { vt.contentHint = q.hint || 'motion'; vt.applyConstraints({ height: { max: q.h }, frameRate: { max: q.fps } }).catch(() => {}); }
    outPcs.forEach(setBitrate);
  }
  $('quality').value = quality;
  $('quality').onchange = () => { quality = $('quality').value; localStorage.setItem('calidad2', quality); applyQuality(); [...outPcs.keys()].forEach(onViewerRequest); toast('Calidad de transmisión: ' + $('quality').selectedOptions[0].text); };

  // Indicador de calidad para quien transmite (lo que sale) y para quien mira (lo que llega)
  let lastB = 0, lastTs = 0, lastLost = 0, lastPk = 0;
  setInterval(async () => {
    const st = $('stat'), pc = localStream ? outPcs.values().next().value : (mode === 'screen' ? inPc : null);
    if (!pc) { st.textContent = ''; lastB = 0; return; }
    let v = null, rtt = null;
    try { (await pc.getStats()).forEach((r) => { if ((r.type === 'outbound-rtp' || r.type === 'inbound-rtp') && r.kind === 'video') v = r; if (r.type === 'candidate-pair' && r.nominated && r.currentRoundTripTime) rtt = r.currentRoundTripTime; }); } catch { return; }
    if (!v) return;
    const bytes = v.bytesSent ?? v.bytesReceived ?? 0;
    const kbps = lastB && v.timestamp > lastTs ? Math.round(((bytes - lastB) * 8) / (v.timestamp - lastTs)) : 0;
    lastB = bytes; lastTs = v.timestamp;
    let txt = (localStream ? 'Envías ' : 'Recibes ') + (v.frameHeight || '?') + 'p · ' + Math.round(v.framesPerSecond || 0) + ' fps · ' + (kbps / 1000).toFixed(1) + ' Mbps';
    let warn = false;
    if (v.type === 'inbound-rtp') {
      const dl = (v.packetsLost || 0) - lastLost, dp = (v.packetsReceived || 0) - lastPk; lastLost = v.packetsLost || 0; lastPk = v.packetsReceived || 0;
      const loss = dp + dl > 0 ? Math.round((100 * dl) / (dp + dl)) : 0;
      txt += ' · pérdida ' + Math.max(0, loss) + '%'; warn = loss > 3;
    } else {
      const why = { bandwidth: 'tu subida de internet', cpu: 'tu computadora' }[v.qualityLimitationReason];
      if (why) { txt += ' · limitado por ' + why; warn = true; }
    }
    if (rtt) txt += ' · ping ' + Math.round(rtt * 1000) + ' ms';
    st.textContent = txt; st.style.color = warn ? '#ff9f5c' : '';
  }, 2000);

  async function startShare() {
    if (!canShare) return;
    toast('Haz clic en una pestaña o pantalla para elegirla y luego en "Compartir". Marca el audio.');
    try {
      localStream = await navigator.mediaDevices.getDisplayMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: true });
    } catch { return; }
    localStream.getVideoTracks()[0].addEventListener('ended', stopShare);
    sharerId = myId; send({ t: 'share-start' });
    const v = $('screen'); v.srcObject = localStream; applyVol(); v.play().catch(() => {});
    applyQuality();
    showMode('screen'); renderPeers(); setShareBtn();
    if (!localStream.getAudioTracks().length) toast('Sin audio: al compartir elige una PESTAÑA de Chrome y marca "Compartir audio de la pestaña".');
  }
  function stopShare() {
    if (!localStream) return;
    localStream.getTracks().forEach((t) => t.stop()); localStream = null;
    outPcs.forEach((pc) => pc.close()); outPcs.clear();
    send({ t: 'share-stop' }); sharerId = null;
    $('screen').srcObject = null; showMode(ytLoaded ? 'youtube' : 'none'); renderPeers(); setShareBtn(); applyVol();
  }
  function setShareBtn() {
    $('share').textContent = localStream ? '⏹ Dejar de transmitir' : '🖥 Transmitir pantalla';
    $('quality').style.display = localStream ? '' : 'none';
  }

  async function onViewerRequest(from) { // soy el que transmite
    if (!localStream) return;
    outPcs.get(from)?.close();
    const pc = new RTCPeerConnection(ICE); outPcs.set(from, pc);
    localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
    pc.onicecandidate = (e) => e.candidate && send({ t: 'signal', to: from, data: { cand: e.candidate } });
    pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) outPcs.delete(from); };
    const offer = await pc.createOffer();
    await pc.setLocalDescription({ type: 'offer', sdp: tuneSdp(offer.sdp, QUALITY[quality].kbps) });
    setBitrate(pc);
    send({ t: 'signal', to: from, data: { sdp: pc.localDescription } });
  }
  function requestStream() { if (sharerId && sharerId !== myId) send({ t: 'signal', to: sharerId, data: { request: true } }); }
  async function onSignal(from, d) {
    if (d.k === 'call') return onCallSignal(from, d);
    if (d.request) return onViewerRequest(from);
    if (d.sdp && d.sdp.type === 'offer') { // viewer
      inPc?.close(); inQueue = [];
      inPc = new RTCPeerConnection(ICE);
      inPc.ontrack = (e) => {
        const v = $('screen'); v.srcObject = e.streams[0]; showMode('screen'); applyVol();
        v.play().catch(() => { v.muted = true; v.play().catch(() => {}); $('tap').style.display = 'block'; });
      };
      inPc.onicecandidate = (e) => e.candidate && send({ t: 'signal', to: from, data: { cand: e.candidate } });
      await inPc.setRemoteDescription(d.sdp);
      for (const c of inQueue) await inPc.addIceCandidate(c).catch(() => {}); inQueue = [];
      const ans = await inPc.createAnswer();
      await inPc.setLocalDescription({ type: 'answer', sdp: tuneSdp(ans.sdp, 0, true) });
      send({ t: 'signal', to: from, data: { sdp: inPc.localDescription } });
    } else if (d.sdp && d.sdp.type === 'answer') {
      await outPcs.get(from)?.setRemoteDescription(d.sdp);
    } else if (d.cand) {
      const pc = localStream ? outPcs.get(from) : inPc;
      if (pc && pc.remoteDescription) pc.addIceCandidate(d.cand).catch(() => {}); else if (!localStream) inQueue.push(d.cand);
    }
  }
  $('tap').onclick = () => { muted = false; applyVol(); $('screen').play(); $('tap').style.display = 'none'; };

  // ---------- Llamada de voz / video de la sala ----------
  function addTile(id, name, stream, self) {
    let t = tiles.get(id);
    if (!t) {
      t = document.createElement('div'); t.className = 'tile' + (self ? ' me' : '');
      t.innerHTML = '<video autoplay playsinline></video><div class="av"></div><div class="nm"></div>';
      $('callBar').append(t); tiles.set(id, t);
    }
    const v = t.querySelector('video');
    if (v.srcObject !== stream) v.srcObject = stream;
    v.muted = !!self; // tu propia voz nunca se reproduce
    t.querySelector('.av').textContent = (name || '?')[0].toUpperCase();
    t.querySelector('.nm').textContent = name;
    updateTile(id); v.play().catch(() => {});
  }
  function updateTile(id) {
    const t = tiles.get(id); if (!t) return;
    const st = id === myId ? myCall : callMembers.get(id) || { mic: true, cam: false };
    t.classList.toggle('novid', !st.cam); t.classList.toggle('muted', !st.mic);
  }
  function removeTile(id) { tiles.get(id)?.remove(); tiles.delete(id); }
  function dropCallPeer(id) { callPcs.get(id)?.pc.close(); callPcs.delete(id); removeTile(id); callMembers.delete(id); renderPeers(); }

  function getCallPc(id, withTracks) {
    let e = callPcs.get(id); if (e) return e.pc;
    const pc = new RTCPeerConnection(ICE);
    e = { pc, making: false, ignore: false, polite: myId > id }; callPcs.set(id, e); // negociación perfecta (evita choques de ofertas)
    pc.onicecandidate = (ev) => ev.candidate && send({ t: 'signal', to: id, data: { k: 'call', cand: ev.candidate } });
    pc.ontrack = (ev) => {
      let st = ev.streams[0];
      if (!st) { st = tiles.get(id)?.querySelector('video').srcObject || new MediaStream(); st.addTrack(ev.track); } // pista sin flujo asociado
      addTile(id, peers.get(id) || 'Invitado', st);
    };
    pc.onnegotiationneeded = async () => {
      try { e.making = true; await pc.setLocalDescription(); send({ t: 'signal', to: id, data: { k: 'call', sdp: pc.localDescription } }); }
      catch (err) { console.warn(err); } finally { e.making = false; }
    };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') pc.restartIce && pc.restartIce(); };
    if (withTracks && callStream) callStream.getTracks().forEach((t) => pc.addTrack(t, callStream));
    return pc;
  }
  async function onCallSignal(from, d) {
    if (!inCall) return;
    const pc = getCallPc(from, false), e = callPcs.get(from);
    try {
      if (d.sdp) {
        const collision = d.sdp.type === 'offer' && (e.making || pc.signalingState !== 'stable');
        e.ignore = !e.polite && collision; if (e.ignore) return;
        await pc.setRemoteDescription(d.sdp);
        if (d.sdp.type === 'offer') {
          if (callStream) callStream.getTracks().forEach((t) => { if (!pc.getSenders().some((s) => s.track === t)) pc.addTrack(t, callStream); });
          await pc.setLocalDescription();
          send({ t: 'signal', to: from, data: { k: 'call', sdp: pc.localDescription } });
        }
      } else if (d.cand) {
        try { await pc.addIceCandidate(d.cand); } catch (err) { if (!e.ignore) console.warn(err); }
      }
    } catch (err) { console.warn(err); }
  }
  async function joinCall(video) {
    if (inCall) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return toast('Tu navegador no permite micrófono/cámara (se necesita HTTPS).');
    try {
      callStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: video ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } } : false,
      });
    } catch { return toast('No se pudo acceder al ' + (video ? 'micrófono/cámara' : 'micrófono') + '. Revisa los permisos del navegador.'); }
    inCall = true; myCall = { mic: true, cam: !!video };
    addTile(myId, myName + ' (tú)', callStream, true);
    send({ t: 'call-join', ...myCall }); setCallUI(); renderPeers();
  }
  function leaveCall() {
    if (!inCall) return;
    callStream.getTracks().forEach((t) => t.stop()); callStream = null;
    callPcs.forEach((e) => e.pc.close()); callPcs.clear();
    [...tiles.keys()].forEach(removeTile);
    inCall = false; send({ t: 'call-leave' }); setCallUI(); renderPeers();
  }
  function setCallUI() {
    $('callBtns').style.display = inCall ? 'none' : ''; $('callCtl').style.display = inCall ? '' : 'none';
    $('mic').textContent = myCall.mic ? '🎙' : '🔇'; $('cam').textContent = myCall.cam ? '📹' : '🚫';
    $('mic').classList.toggle('red', !myCall.mic); $('cam').classList.toggle('red', !myCall.cam);
  }
  function pushCallState() { send({ t: 'call-state', ...myCall }); updateTile(myId); setCallUI(); }
  async function setVideoTrack(track) { // enciende/apaga la cámara sin cortar la llamada
    for (const { pc } of callPcs.values()) {
      const tr = pc.getTransceivers().find((t) => t.receiver.track.kind === 'video');
      if (tr) { if (track && tr.sender.setStreams) tr.sender.setStreams(callStream); await tr.sender.replaceTrack(track).catch(() => {}); if (track && (tr.direction === 'recvonly' || tr.direction === 'inactive')) tr.direction = 'sendrecv'; }
      else if (track) pc.addTrack(track, callStream);
    }
  }
  $('mic').onclick = () => { const t = callStream && callStream.getAudioTracks()[0]; if (!t) return; myCall.mic = !myCall.mic; t.enabled = myCall.mic; pushCallState(); };
  $('cam').onclick = async () => {
    if (!inCall) return;
    if (myCall.cam) {
      const t = callStream.getVideoTracks()[0]; t && (t.stop(), callStream.removeTrack(t));
      myCall.cam = false; await setVideoTrack(null);
    } else {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } } });
        const t = s.getVideoTracks()[0]; callStream.addTrack(t); myCall.cam = true; await setVideoTrack(t);
        addTile(myId, myName + ' (tú)', callStream, true);
      } catch { return toast('No se pudo acceder a la cámara.'); }
    }
    pushCallState();
  };
  $('callAudio').onclick = () => joinCall(false);
  $('callVideo').onclick = () => joinCall(true);
  $('leave').onclick = leaveCall;

  // ---------- Conexión ----------
  function connect() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => send({ t: 'join', room: code, name: myName });
    ws.onclose = () => { toast('Conexión perdida. Reintentando…'); setTimeout(() => location.reload(), 3000); };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      switch (m.t) {
        case 'welcome':
          myId = m.id; peers = new Map(m.peers.map((p) => [p.id, p.name])); sharerId = m.sharer;
          (m.callPeers || []).forEach((p) => callMembers.set(p.id, { mic: p.mic, cam: p.cam })); renderPeers();
          addMsg('Entraste a la sala. Comparte el link con tus amigos 🎉', 'sys');
          if (m.mode === 'screen') { showMode('screen'); requestStream(); }
          else if (m.yt) loadYt(m.yt.videoId, m.yt.time, m.yt.playing);
          break;
        case 'peer-join': peers.set(m.id, m.name); renderPeers(); addMsg(esc(m.name) + ' entró', 'sys'); break;
        case 'peer-leave': addMsg(esc(peers.get(m.id) || 'Alguien') + ' salió', 'sys'); outPcs.get(m.id)?.close(); outPcs.delete(m.id); dropCallPeer(m.id); peers.delete(m.id); renderPeers(); break;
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
        case 'call-peers': // me uní a la llamada: yo ofrezco a los que ya estaban
          m.peers.forEach((p) => { callMembers.set(p.id, { mic: p.mic, cam: p.cam }); getCallPc(p.id, true); }); renderPeers(); break;
        case 'call-join': callMembers.set(m.id, { mic: m.mic, cam: m.cam }); renderPeers(); addMsg(esc(peers.get(m.id) || 'Alguien') + ' se unió a la llamada 📞', 'sys'); break;
        case 'call-leave': dropCallPeer(m.id); break;
        case 'call-state': callMembers.set(m.id, { mic: m.mic, cam: m.cam }); updateTile(m.id); break;
        case 'signal': onSignal(m.from, m.data); break;
        case 'chat': addMsg('<b>' + esc(m.name) + ':</b> ' + esc(m.text)); break;
        case 'error': toast(m.msg); break;
      }
    };
  }

  // ---------- UI ----------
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
  setCallUI(); setShareBtn();
})();
