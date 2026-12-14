(() => {
  const $ = (id) => document.getElementById(id);
  const code = location.pathname.split('/').pop().toUpperCase();
  let ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };
  fetch('/api/ice').then((r) => r.json()).then((j) => { if (j.iceServers) ICE = j; }).catch(() => {}); // suma TURN si el servidor lo tiene configurado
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
  // sala: dueño, sala de espera, silencios y dispositivos
  let myShare = false; const sharePerm = new Set(); // permiso de transmitir (el dueño siempre puede)
  let isOwner = false, phase = 'gate', leaving = false, roomName = '', joinInfo = { password: '' };
  const owners = new Set(), localMuted = new Set(), reqs = new Map();
  const prefs = JSON.parse(localStorage.getItem('devprefs') || '{}');
  const audioC = () => ({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(prefs.mic ? { deviceId: { ideal: prefs.mic } } : {}) });
  const videoC = () => ({ width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 }, ...(prefs.cam ? { deviceId: { ideal: prefs.cam } } : {}) });

  // ---------- util ----------
  const toast = (t) => { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('on'), 2800); };
  const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const I = (n, x = '') => '<i class="bi bi-' + n + (x ? ' ' + x : '') + '"></i>'; // iconos Bootstrap
  const REACT = { laugh: 'emoji-laughing-fill', heart: 'heart-fill', wow: 'emoji-surprise-fill', like: 'hand-thumbs-up-fill', fire: 'fire', sad: 'emoji-frown-fill' };
  function addMsg(html, cls = '') { const d = document.createElement('div'); d.className = 'msg ' + cls; d.innerHTML = html; $('chat').append(d); $('chat').scrollTop = 1e9; }
  function renderPeers() {
    $('peers').innerHTML = '';
    const all = [[myId, myName + ' (tú)'], ...peers];
    for (const [id, n] of all) {
      const c = document.createElement('span');
      const talking = id === myId ? inCall : callMembers.has(id);
      c.className = 'chip' + (id === myId ? ' me' : '') + (id === sharerId ? ' live' : '');
      c.innerHTML = (owners.has(id) ? I('star-fill', 'gold') + ' ' : '') + (id === sharerId ? I('broadcast') + ' ' : '') + (talking ? I('telephone-fill') + ' ' : '') + esc(n); $('peers').append(c);
      if (isOwner && id !== myId && !owners.has(id)) { // el dueño puede dar permiso de transmitir, nombrar co-dueño o expulsar
        const mk = (txt, title, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'chipbtn'; b.innerHTML = txt; b.title = title; b.onclick = fn; c.append(' ', b); };
        mk(I('star-fill', 'gold'), 'Nombrar co-dueño', () => confirm('¿Nombrar co-dueño a ' + n + '? Va a poder aceptar gente, silenciar y expulsar.') && send({ t: 'promote', id }));
        mk(I(sharePerm.has(id) ? 'display-fill' : 'display', sharePerm.has(id) ? 'okc' : ''), sharePerm.has(id) ? 'Quitar permiso para transmitir' : 'Dar permiso para transmitir', () => send({ t: 'grant', id, value: !sharePerm.has(id) }));
        mk(I('x-lg'), 'Expulsar de la sala', () => confirm('¿Expulsar a ' + n + ' de la sala?') && send({ t: 'kick', id }));
      }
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
    $('mute').innerHTML = I(muted || vol === 0 ? 'volume-mute-fill' : 'volume-up-fill');
  }
  $('vol').value = vol;
  $('vol').oninput = () => { vol = +$('vol').value; muted = false; localStorage.setItem('volumen', vol); applyVol(); };
  $('mute').onclick = () => { muted = !muted; applyVol(); };
  if (!document.fullscreenEnabled) $('full').style.display = 'none';
  $('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('theater').requestFullscreen().then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {})).catch(() => {}));
  const cine = (on) => { document.body.classList.toggle('cine', on); $('cine').innerHTML = I(on ? 'fullscreen-exit' : 'aspect-ratio'); };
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
    toast(HT.msg(435, 'El mate no está listo: ' + (bloqueado ? 'ese video no permite reproducirse fuera de YouTube. Probá con otro.' : e.data === 100 ? 'ese video no existe o es privado.' : 'YouTube no pudo reproducir el video (error ' + e.data + ').')));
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
    else if (e.data === YT.PlayerState.ENDED) { if (ytLoaded) send({ t: 'yt-next', from: ytLoaded }); }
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
    if (!isOwner && !myShare) return toast(HT.msg(405, 'Todavía no te dieron el mate: pedile permiso al dueño para transmitir.'));
    if (!canShare) return toast(HT.msg(418, 'Soy una tetera, no puedo transmitir pantalla desde acá. Usá Chrome, Edge, Brave o Firefox en una computadora.'));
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
    $('share').innerHTML = localStream ? I('stop-fill') + ' Dejar de transmitir' : !canShare ? I('phone') + ' Desde el celular solo podés ver' : I('display') + ' Transmitir pantalla';
    $('quality').style.display = localStream ? '' : 'none';
    $('share').style.opacity = (canShare && (isOwner || myShare)) || localStream ? '' : '.55';
    $('share').title = isOwner || myShare ? '' : 'Pedile permiso al dueño para transmitir';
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
      t.innerHTML = '<video autoplay playsinline></video><div class="av"></div><div class="nm"></div><button type="button" class="tmute"></button>';
      t.querySelector('.tmute').onclick = () => { localMuted.has(id) ? localMuted.delete(id) : localMuted.add(id); t.querySelector('video').muted = localMuted.has(id); syncTileMute(id); };
      $('callBar').append(t); tiles.set(id, t);
    }
    const v = t.querySelector('video');
    if (v.srcObject !== stream) v.srcObject = stream;
    v.muted = !!self || localMuted.has(id); // tu propia voz nunca se reproduce; a quien silenciaste tampoco
    syncTileMute(id);
    t.querySelector('.av').textContent = (name || '?')[0].toUpperCase();
    t.querySelector('.nm').textContent = name;
    updateTile(id); v.play().catch(() => {});
  }
  function syncTileMute(id) {
    const t = tiles.get(id); if (!t) return;
    const m = localMuted.has(id); t.classList.toggle('lm', m);
    const b = t.querySelector('.tmute'); b.innerHTML = I(m ? 'volume-mute-fill' : 'volume-up-fill');
    b.title = m ? 'Volver a escuchar a esta persona' : 'No escuchar a esta persona (solo para ti)';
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
  async function joinCall(video, existing) {
    if (inCall) return;
    if (existing) callStream = existing; // flujo ya probado en la sala de espera
    else {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return toast('Tu navegador no permite micrófono/cámara (se necesita HTTPS).');
      try { callStream = await navigator.mediaDevices.getUserMedia({ audio: audioC(), video: video ? videoC() : false }); }
      catch { return toast('No se pudo acceder al ' + (video ? 'micrófono/cámara' : 'micrófono') + '. Revisa los permisos del navegador.'); }
    }
    const a = callStream.getAudioTracks()[0];
    inCall = true; myCall = { mic: !!a && a.enabled, cam: callStream.getVideoTracks().length > 0 };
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
    $('mic').innerHTML = I(myCall.mic ? 'mic-fill' : 'mic-mute-fill'); $('cam').innerHTML = I(myCall.cam ? 'camera-video-fill' : 'camera-video-off-fill');
    $('mic').classList.toggle('red', !myCall.mic); $('cam').classList.toggle('red', !myCall.cam);
  }
  function pushCallState() { send({ t: 'call-state', ...myCall }); updateTile(myId); setCallUI(); }
  async function setTrack(kind, track) { // enciende/apaga micrófono o cámara sin cortar la llamada
    for (const { pc } of callPcs.values()) {
      const tr = pc.getTransceivers().find((t) => t.receiver.track.kind === kind);
      if (tr) { if (track && tr.sender.setStreams) tr.sender.setStreams(callStream); await tr.sender.replaceTrack(track).catch(() => {}); if (track && (tr.direction === 'recvonly' || tr.direction === 'inactive')) tr.direction = 'sendrecv'; }
      else if (track) pc.addTrack(track, callStream);
    }
  }
  $('mic').onclick = async () => {
    if (!inCall) return;
    const t = callStream.getAudioTracks()[0];
    if (t) { myCall.mic = !myCall.mic; t.enabled = myCall.mic; }
    else { // entraste solo con cámara: consigue el micrófono ahora
      try { const s = await navigator.mediaDevices.getUserMedia({ audio: audioC() }); const nt = s.getAudioTracks()[0]; callStream.addTrack(nt); myCall.mic = true; await setTrack('audio', nt); }
      catch { return toast('No se pudo acceder al micrófono.'); }
    }
    pushCallState();
  };
  $('cam').onclick = async () => {
    if (!inCall) return;
    if (myCall.cam) {
      const t = callStream.getVideoTracks()[0]; t && (t.stop(), callStream.removeTrack(t));
      myCall.cam = false; await setTrack('video', null);
    } else {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: videoC() });
        const t = s.getVideoTracks()[0]; callStream.addTrack(t); myCall.cam = true; await setTrack('video', t);
        addTile(myId, myName + ' (tú)', callStream, true);
      } catch { return toast('No se pudo acceder a la cámara.'); }
    }
    pushCallState();
  };
  $('callAudio').onclick = () => joinCall(false);
  $('callVideo').onclick = () => joinCall(true);
  $('leave').onclick = leaveCall;

  // ---------- Sala de espera: probar cámara y micrófono ----------
  const pv = { stream: null, mic: false, cam: false, ac: null, raf: 0 };
  function pvStop(keep) {
    cancelAnimationFrame(pv.raf); if (pv.ac) pv.ac.close().catch(() => {}); pv.ac = null;
    if (!keep && pv.stream) pv.stream.getTracks().forEach((t) => t.stop());
    pv.stream = null; $('pvMeter').style.width = '0'; $('pvVideo').srcObject = null;
  }
  function setPvBtns() {
    $('pvMicBtn').innerHTML = I('mic-fill') + (pv.mic ? ' Micrófono activado' : ' Probar micrófono'); $('pvMicBtn').classList.toggle('red', pv.mic);
    $('pvCamBtn').innerHTML = I('camera-video-fill') + (pv.cam ? ' Cámara activada' : ' Probar cámara'); $('pvCamBtn').classList.toggle('red', pv.cam);
    $('pvOff').style.display = pv.cam ? 'none' : 'grid';
  }
  function startMeter(stream) {
    try {
      pv.ac = new (window.AudioContext || window.webkitAudioContext)();
      const an = pv.ac.createAnalyser(); an.fftSize = 512;
      pv.ac.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const loop = () => { an.getByteTimeDomainData(buf); let sum = 0; for (const v of buf) { const d = (v - 128) / 128; sum += d * d; } $('pvMeter').style.width = Math.min(100, Math.sqrt(sum / buf.length) * 300) + '%'; pv.raf = requestAnimationFrame(loop); };
      loop();
    } catch { /* sin medidor */ }
  }
  async function fillDevices() {
    try {
      const ds = await navigator.mediaDevices.enumerateDevices();
      const fill = (sel, kind, cur, def, label) => {
        sel.innerHTML = ''; const o0 = document.createElement('option'); o0.value = ''; o0.textContent = def; sel.append(o0);
        ds.filter((d) => d.kind === kind).forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || label + ' ' + (i + 1); sel.append(o); });
        sel.value = [...sel.options].some((o) => o.value === cur) ? cur : '';
      };
      fill($('pvMic'), 'audioinput', prefs.mic, 'Predeterminado', 'Micrófono'); fill($('pvCam'), 'videoinput', prefs.cam, 'Predeterminada', 'Cámara');
    } catch { /* ignorar */ }
  }
  async function pvRefresh() {
    pvStop(false);
    if (pv.mic || pv.cam) {
      try { pv.stream = await navigator.mediaDevices.getUserMedia({ audio: pv.mic ? audioC() : false, video: pv.cam ? videoC() : false }); }
      catch { toast('No se pudo acceder a tu ' + (pv.cam ? 'cámara/micrófono' : 'micrófono') + '. Revisa los permisos del navegador.'); pv.mic = pv.cam = false; }
    }
    if (pv.stream) { if (pv.cam) $('pvVideo').srcObject = pv.stream; if (pv.mic) startMeter(pv.stream); await fillDevices(); }
    setPvBtns();
  }
  $('pvMicBtn').onclick = () => { pv.mic = !pv.mic; pvRefresh(); };
  $('pvCamBtn').onclick = () => { pv.cam = !pv.cam; pvRefresh(); };
  const savePrefs = () => localStorage.setItem('devprefs', JSON.stringify(prefs));
  $('pvMic').onchange = () => { prefs.mic = $('pvMic').value; savePrefs(); if (pv.mic) pvRefresh(); };
  $('pvCam').onchange = () => { prefs.cam = $('pvCam').value; savePrefs(); if (pv.cam) pvRefresh(); };
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('pvMicBtn').disabled = $('pvCamBtn').disabled = true; }

  // ---------- Conexión ----------
  function showGate(err) { phase = 'gate'; $('gate').style.display = 'grid'; $('lobby').style.display = 'none'; $('gateFields').style.display = ''; $('gateBtn').disabled = false; $('gateErr').textContent = err || ''; }
  function showBlock(msg, title) { showGate(msg); $('gateFields').style.display = 'none'; if (title) $('gateTitle').textContent = title; }
  function beep() { try { const ac = new AudioContext(), o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.15); setTimeout(() => ac.close(), 400); } catch { /* sin sonido */ } }
  function renderReqs() {
    const box = $('reqs'); box.innerHTML = ''; box.classList.toggle('on', reqs.size > 0);
    for (const [id, name] of reqs) {
      const d = document.createElement('div'); d.className = 'rq';
      const sp = document.createElement('span'), tag = document.createElement('b'); tag.textContent = 'Quiere entrar'; sp.append(tag, document.createTextNode(name));
      const ok = document.createElement('button'), no = document.createElement('button');
      ok.className = 'ok'; ok.innerHTML = I('check-lg'); ok.title = 'Aceptar'; ok.onclick = () => send({ t: 'admit', id });
      no.className = 'no'; no.innerHTML = I('x-lg'); no.title = 'Rechazar'; no.onclick = () => send({ t: 'reject', id });
      d.append(sp, ok, no); box.append(d);
    }
  }
  function connect() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
    ws.onopen = () => send({ t: 'join', room: code, name: myName, password: joinInfo.password, ownerToken: localStorage.getItem('own_' + code) || undefined, rejoin: sessionStorage.getItem('rj_' + code) || undefined });
    ws.onclose = () => {
      if (leaving) return;
      if (phase === 'in') { toast('Conexión perdida. Reintentando…'); setTimeout(() => location.reload(), 3000); }
      else if (phase === 'waiting') { pvStop(false); showGate('Se perdió la conexión con el servidor. Vuelve a intentarlo.'); }
    };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      switch (m.t) {
        case 'denied': {
          pvStop(false); const r = m.reason;
          if (r === 'password') { sessionStorage.removeItem('rj_' + code); $('pwIn').style.display = ''; $('pwIn').required = true; $('pwIn').value = ''; showGate(HT.msg(422, 'Esa clave no es de este mate. Probá de nuevo.')); }
          else if (r === 'too-many') showGate(HT.msg(433, 'Se acabó el agua del termo: demasiados intentos con clave incorrecta. Esperá unos minutos.'));
          else if (r === 'full') showGate(HT.msg(430, 'La bombilla está tapada: la sala está llena.'));
          else if (r === 'rejected') showBlock(HT.msg(409, 'La yerba ya se lavó: el cebador no aceptó tu entrada.'), HT.tag(409));
          else showBlock(HT.msg(432, 'No hay yerba en esta sala: ya no existe.'), HT.tag(432));
          break;
        }
        case 'waiting':
          phase = 'waiting'; $('gate').style.display = 'none'; $('lobby').style.display = 'grid';
          $('lobbyRoom').textContent = (m.roomName || roomName) + ' · ' + code;
          $('lobbyTitle').innerHTML = I('hourglass-split') + (m.ownerOnline ? ' Esperando que el dueño te acepte…' : ' El dueño aún no está en la sala. Espera aquí…');
          setPvBtns(); break;
        case 'welcome': {
          phase = 'in'; myId = m.id; isOwner = m.owner; roomName = m.roomName; sessionStorage.setItem('rj_' + code, m.rejoin);
          peers = new Map(m.peers.map((p) => [p.id, p.name])); myShare = !!m.share; sharePerm.clear(); m.peers.forEach((p) => p.share && !p.owner && sharePerm.add(p.id)); owners.clear(); m.peers.forEach((p) => p.owner && owners.add(p.id)); if (m.owner) owners.add(m.id);
          sharerId = m.sharer; (m.callPeers || []).forEach((p) => callMembers.set(p.id, { mic: p.mic, cam: p.cam }));
          const keep = $('lobby').style.display !== 'none' && pv.stream && $('pvAutoCall').checked ? pv.stream : null; // cámara/micrófono ya probados
          pvStop(!!keep); $('lobby').style.display = 'none'; $('gate').style.display = 'none';
          $('roomName').textContent = roomName; $('copyCode').textContent = code; document.title = roomName + ' · Peli y Mate';
          $('muteAll').style.display = isOwner ? '' : 'none'; setShareBtn();
          reqs.clear(); (m.waiting || []).forEach((w) => reqs.set(w.id, w.name)); renderReqs();
          renderPeers(); renderQueue(m.queue || []);
          addMsg(isOwner ? 'Eres el dueño de la sala ' + I('star-fill', 'gold') + ' Comparte el código <b>' + code + '</b> o el link. Tú decides quién entra.' : 'Entraste a la sala', 'sys');
          if (m.mode === 'screen') { showMode('screen'); requestStream(); }
          else if (m.yt) loadYt(m.yt.videoId, m.yt.time, m.yt.playing);
          if (keep) joinCall(null, keep);
          break;
        }
        case 'wait-add': reqs.set(m.id, m.name); renderReqs(); beep(); toast(m.name + ' quiere entrar a la sala'); break;
        case 'wait-remove': reqs.delete(m.id); renderReqs(); break;
        case 'perm':
          m.share ? sharePerm.add(m.id) : sharePerm.delete(m.id);
          if (m.id === myId) {
            myShare = m.share; setShareBtn();
            if (m.share) toast('El dueño te dio permiso para transmitir'); else { toast('El dueño te quitó el permiso para transmitir'); if (localStream) stopShare(); }
          }
          renderPeers(); break;
        case 'closed': // el dueño cerró la sala
          leaving = true; try { leaveCall(); stopShare(); } catch { /* seguir */ }
          sessionStorage.removeItem('rj_' + code); try { ws.close(); } catch { /* ya cerrado */ }
          $('leaveDlg').style.display = 'none'; showBlock(HT.msg(432, 'No hay yerba en esta sala: el dueño la cerró.'), HT.tag(432)); break;
        case 'kicked': leaving = true; sessionStorage.removeItem('rj_' + code); sessionStorage.setItem('flash_' + code, HT.msg(409, 'La yerba ya se lavó: el cebador te sacó de la sala.')); location.reload(); break;
        case 'owner-add':
          owners.add(m.id); peers.has(m.id) && addMsg(esc(peers.get(m.id)) + ' ahora es co-dueño ' + I('star-fill', 'gold'), 'sys');
          if (m.id === myId) { isOwner = true; setShareBtn(); $('muteAll').style.display = ''; reqs.clear(); (m.waiting || []).forEach((w) => reqs.set(w.id, w.name)); renderReqs(); addMsg('Ahora sos co-dueño ' + I('star-fill', 'gold') + ': podés aceptar gente, silenciar y expulsar.', 'sys'); }
          renderPeers(); break;
        case 'mute-all':
          if (inCall && myCall.mic) { const t = callStream.getAudioTracks()[0]; if (t) t.enabled = false; myCall.mic = false; pushCallState(); toast('El dueño silenció a todos (puedes activar tu micrófono otra vez)'); }
          break;
        case 'peer-join': peers.set(m.id, m.name); if (m.owner) owners.add(m.id); if (m.share && !m.owner) sharePerm.add(m.id); renderPeers(); addMsg(esc(m.name) + ' entró', 'sys'); break;
        case 'peer-leave': addMsg(esc(peers.get(m.id) || 'Alguien') + ' salió', 'sys'); outPcs.get(m.id)?.close(); outPcs.delete(m.id); dropCallPeer(m.id); peers.delete(m.id); owners.delete(m.id); sharePerm.delete(m.id); localMuted.delete(m.id); renderPeers(); break;
        case 'yt-load':
          if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; outPcs.forEach((p) => p.close()); outPcs.clear(); $('screen').srcObject = null; setShareBtn(); }
          inPc?.close(); inPc = null; sharerId = null; renderPeers();
          loadYt(m.videoId, 0, true); lastCtrl = 0;
          if (m.by !== myId) addMsg(esc(peers.get(m.by) || 'Alguien') + ' puso un video de YouTube', 'sys');
          break;
        case 'yt-ctrl':
          remoteCtrl(m.action, m.time);
          toast((peers.get(m.by) || 'Alguien') + (m.action === 'play' ? ' dio play' : ' pausó'));
          break;
        case 'yt-tick':
          if (player && ytReady && !applying && Math.abs(player.getCurrentTime() - m.time) > 2) remoteCtrl(m.playing ? 'play' : 'pause', m.time);
          break;
        case 'share-start':
          sharerId = m.id; renderPeers(); showMode('screen'); addMsg(esc(peers.get(m.id) || 'Alguien') + ' está transmitiendo su pantalla ' + I('broadcast'), 'sys'); requestStream(); break;
        case 'share-stop':
          sharerId = null; inPc?.close(); inPc = null; $('screen').srcObject = null; showMode(ytLoaded ? 'youtube' : 'none'); renderPeers(); addMsg('La transmisión terminó', 'sys'); break;
        case 'call-peers': // me uní a la llamada: yo ofrezco a los que ya estaban
          m.peers.forEach((p) => { callMembers.set(p.id, { mic: p.mic, cam: p.cam }); getCallPc(p.id, true); }); renderPeers(); break;
        case 'call-join': callMembers.set(m.id, { mic: m.mic, cam: m.cam }); renderPeers(); addMsg(esc(peers.get(m.id) || 'Alguien') + ' se unió a la llamada ' + I('telephone-fill'), 'sys'); break;
        case 'call-leave': dropCallPeer(m.id); break;
        case 'call-state': callMembers.set(m.id, { mic: m.mic, cam: m.cam }); updateTile(m.id); break;
        case 'signal': onSignal(m.from, m.data); break;
        case 'chat':
          addMsg('<b>' + esc(m.name) + ':</b> ' + esc(m.text));
          if (m.from !== myId && (document.hidden || document.body.classList.contains('cine') || document.fullscreenElement)) { beep(); toast(m.name + ': ' + m.text.slice(0, 80)); }
          break;
        case 'queue': renderQueue(m.queue); break;
        case 'countdown': runCountdown(m.by === myId); break;
        case 'react': floatEmoji(m.emoji); break;
        case 'ready-ask':
          if (m.by === myId) break;
          beep(); { document.getElementById('ask')?.remove(); const d = document.createElement('div'); d.id = 'ask'; const q = document.createElement('span'); q.textContent = m.name + ' pregunta: ¿están listos? '; d.append(q); const b = document.createElement('button'); b.className = 'btn'; b.innerHTML = I('check-lg') + ' Estoy listo'; b.onclick = () => { send({ t: 'ready' }); d.remove(); toast('Avisaste que estás listo'); }; d.append(b); document.body.append(d); setTimeout(() => d.remove(), 20000); }
          break;
        case 'ready-state': toast('Listos: ' + m.n + ' de ' + m.total); break;
        case 'ready-all': toast('¡Están todos listos!'); if (m.by === myId) send({ t: 'countdown' }); break;
        case 'error': toast(m.code ? HT.msg(m.code, m.msg) : m.msg); break;
      }
    };
  }
  function leaveRoom() {
    leaving = true;
    try { leaveCall(); stopShare(); } catch { /* seguir saliendo */ }
    send({ t: 'leave' }); sessionStorage.removeItem('rj_' + code);
    setTimeout(() => { try { ws && ws.close(); } catch { /* ya cerrado */ } location.href = '/'; }, 150);
  }

  // ---------- cola de videos ----------
  const titles = new Map();
  function ytTitle(id, el) {
    if (titles.has(id)) { el.textContent = titles.get(id); return; }
    el.textContent = 'youtu.be/' + id;
    fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id)).then((r) => r.json()).then((j) => { if (j.title) { titles.set(id, j.title); el.textContent = j.title; } }).catch(() => {});
  }
  function renderQueue(q) {
    $('qbox').style.display = q.length ? '' : 'none'; $('queue').innerHTML = '';
    q.forEach((v, i) => {
      const row = document.createElement('div'); row.className = 'qrow';
      const t = document.createElement('span'); t.className = 'qt'; ytTitle(v.videoId, t);
      const by = document.createElement('small'); by.className = 'mut'; by.textContent = ' · ' + v.by;
      row.append((i + 1) + '. ', t, by);
      if (isOwner || v.by === myName) { const b = document.createElement('button'); b.type = 'button'; b.className = 'chipbtn'; b.innerHTML = I('x-lg'); b.title = 'Sacar de la cola'; b.onclick = () => send({ t: 'yt-queue-del', index: i }); row.append(' ', b); }
      $('queue').append(row);
    });
  }

  // ---------- cuenta regresiva, ¿listos? y reacciones ----------
  function runCountdown(mine) {
    if (mine && mode === 'youtube' && ytReady && player) { lock(800); player.pauseVideo(); }
    let n = 3; const el = $('cd'); el.style.display = 'grid'; el.textContent = n; beep();
    const iv = setInterval(() => {
      n--;
      if (n > 0) { el.textContent = n; beep(); return; }
      clearInterval(iv); el.innerHTML = I('play-fill'); setTimeout(() => (el.style.display = 'none'), 700);
      if (mine && mode === 'youtube' && ytReady && player) player.playVideo(); // quien la inició da play y todos lo siguen
    }, 1000);
  }
  function floatEmoji(emoji) {
    const e = document.createElement('span'); e.className = 'fl'; e.innerHTML = I(REACT[emoji] || 'star-fill', 'r-' + emoji); e.style.left = 8 + Math.random() * 80 + '%';
    $('floaty').append(e); setTimeout(() => e.remove(), 2600);
  }
  Object.keys(REACT).forEach((em) => { const b = document.createElement('button'); b.innerHTML = I(REACT[em], 'r-' + em); b.title = 'Reaccionar'; b.onclick = () => send({ t: 'react', emoji: em }); $('reacts').append(b); });
  $('count').onclick = () => send({ t: 'countdown' });
  $('ready').onclick = () => { send({ t: 'ready-ask' }); toast('Preguntaste si están listos'); };
  $('ytQ').onclick = () => { const id = ytId($('ytUrl').value.trim()); if (!id) return toast('Link de YouTube no válido'); send({ t: 'yt-queue', videoId: id }); $('ytUrl').value = ''; };

  // ---------- UI ----------
  if (!canShare) { // celulares: solo pueden ver
    $('share').style.opacity = '.55'; $('share').innerHTML = I('phone') + ' Desde el celular solo podés ver';
    $('share').title = 'Para transmitir usa Chrome, Edge, Brave o Firefox en una computadora';
  }
  $('gateForm').onsubmit = (e) => {
    e.preventDefault(); myName = $('nameIn').value.trim() || 'Invitado'; joinInfo = { password: $('pwIn').value };
    localStorage.setItem('nombre', myName); $('gateErr').textContent = ''; $('gateBtn').disabled = true; connect();
  };
  const copyText = (txt, ok) => navigator.clipboard.writeText(txt).then(() => toast(ok), () => prompt('Cópialo:', txt));
  $('copy').onclick = () => copyText(location.origin + '/sala/' + code, 'Link copiado');
  $('copyCode').onclick = () => copyText(code, 'Código ' + code + ' copiado');
  // el dueño que se va: cerrar la sala para todos, o irse y dejar a alguien a cargo
  function closeRoom() {
    leaving = true;
    try { leaveCall(); stopShare(); } catch { /* seguir */ }
    send({ t: 'close-room' }); sessionStorage.removeItem('rj_' + code); localStorage.removeItem('own_' + code);
    setTimeout(() => { try { ws && ws.close(); } catch { /* ya cerrado */ } location.href = '/'; }, 150);
  }
  function leaveDlg(title, text, btns) {
    $('ldTitle').textContent = title; $('ldText').textContent = text; $('ldBtns').innerHTML = '';
    btns.forEach(([label, cls, fn]) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn; $('ldBtns').append(b); });
    $('leaveDlg').style.display = 'grid';
  }
  const closeDlg = () => ($('leaveDlg').style.display = 'none');
  function ownerExit() {
    const others = [...peers.keys()], otherOwner = others.some((id) => owners.has(id));
    const askLeave = () => {
      if (!others.length || otherOwner) { closeDlg(); return leaveRoom(); }
      leaveDlg('¿Quién queda a cargo?', 'Antes de irte, elegí a quién dejás como dueño. Va a poder aceptar gente, silenciar y expulsar.',
        [...others.map((id) => [peers.get(id), 'sec', () => { send({ t: 'promote', id }); closeDlg(); leaveRoom(); }]), ['Volver', 'sec', () => ownerExit()]]);
    };
    leaveDlg('¿Qué querés hacer?', 'Sos dueño de la sala. Podés irte vos solo o cerrarla para todos.',
      [['Irme yo solo', '', askLeave], ['Cerrar la sala para todos', 'red', () => { closeDlg(); closeRoom(); }], ['Cancelar', 'sec', closeDlg]]);
  }
  $('exit').onclick = () => (isOwner ? ownerExit() : leaveRoom());
  $('lobbyLeave').onclick = () => { leaving = true; pvStop(false); try { ws && ws.close(); } catch { /* ya cerrado */ } location.href = '/'; };
  $('muteAll').onclick = () => { send({ t: 'mute-all' }); toast('Silenciaste el micrófono de todos'); };
  $('ytGo').onclick = () => {
    const id = ytId($('ytUrl').value.trim());
    if (!id) return toast('Link de YouTube no válido');
    send({ t: 'yt-load', videoId: id }); $('ytUrl').value = '';
  };
  $('ytUrl').onkeydown = (e) => e.key === 'Enter' && $('ytGo').click();
  $('share').onclick = () => (localStream ? stopShare() : startShare());
  $('chatForm').onsubmit = (e) => { e.preventDefault(); const t = $('chatIn').value.trim(); if (t) send({ t: 'chat', text: t }); $('chatIn').value = ''; };

  // Arranque: ¿existe la sala? ¿necesita clave? Dueño y quien ya estaba dentro vuelven sin pasar por la compuerta.
  (async function init() {
    let info;
    try { info = await (await fetch('/api/rooms/' + code)).json(); } catch { return showBlock(HT.msg(500, 'El cebador tuvo un problema interno. No es tu culpa: probá de nuevo en unos segundos.'), HT.tag(500)); }
    if (!info.exists) return showBlock(HT.msg(432, 'No hay yerba en esta sala: no existe o ya terminó. Revisá el código.'), HT.tag(432));
    roomName = info.name; $('gateRoom').textContent = info.name + ' · ' + code; document.title = info.name + ' · Peli y Mate';
    const tok = localStorage.getItem('own_' + code), rj = sessionStorage.getItem('rj_' + code), needPw = info.hasPassword && !tok && !rj;
    $('pwIn').style.display = needPw ? '' : 'none'; $('pwIn').required = needPw;
    $('nameIn').value = localStorage.getItem('nombre') || '';
    const flash = sessionStorage.getItem('flash_' + code); if (flash) { sessionStorage.removeItem('flash_' + code); $('gateErr').textContent = flash; }
    if ((tok || rj) && $('nameIn').value) { myName = $('nameIn').value; $('gate').style.display = 'none'; connect(); }
  })();
  setCallUI(); setShareBtn(); setPvBtns();
})();
