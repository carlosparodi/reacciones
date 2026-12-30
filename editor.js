// Editor de video de la versión móvil: recortar, subtítulos automáticos, texto, velocidad, filtros y volumen.
// Los subtítulos se crean solos al abrir el editor con Whisper (reconocimiento de voz que corre en el
// mismo celular, en segundo plano): la primera vez se descarga y después funciona sin internet.
// Al guardar, el video se vuelve a grabar con todo puesto y queda en "Tus grabaciones" (el original no se toca).
'use strict';

const ecv = $('edLienzo'), ectx = ecv.getContext('2d', { alpha: false });
const ev = document.createElement('video');          // el video que se edita
ev.playsInline = true; ev.setAttribute('playsinline', ''); ev.preload = 'auto';
if ('preservesPitch' in ev) ev.preservesPitch = true; else if ('webkitPreservesPitch' in ev) ev.webkitPreservesPitch = true;
const mv = document.createElement('video');          // otro, mudo, solo para sacar las miniaturas de la tira
mv.muted = true; mv.playsInline = true; mv.setAttribute('playsinline', ''); mv.preload = 'auto';

const PRED_ED = { subsEstilo: 'amarillo', subsPos: 0.78, subsTam: 1, textoEstilo: 'titulo' };
const EP = Object.assign({}, PRED_ED);
try { Object.assign(EP, JSON.parse(localStorage.getItem('editor-v1') || '{}')); } catch (e){}
const guardarEP = () => { try { localStorage.setItem('editor-v1', JSON.stringify(EP)); } catch (e){} };

const E = {
  toma: null, url: null, dur: 0, ini: 0, fin: 0, vel: 1, filtro: 'ninguno', vol: 100,
  marco: { x: 0, y: 0, w: 1, h: 1 },   // recorte del marco
  subs: { on: true, lista: [], estado: 'nada', p: 0 },
  texto: { on: false, txt: '', pos: 0.14 },
  audio: null, rec: null, exportando: false, cancelado: false, tab: 'recortar', gen: 0,
};

/* ---------- Sonido del editor ---------- */
function edAudio(){
  if (E.audio) return E.audio;
  const a = audioBase();
  const gain = a.ac.createGain(), dest = a.ac.createMediaStreamDestination();
  a.ac.createMediaElementSource(ev).connect(gain);
  gain.connect(a.ac.destination); gain.connect(dest);
  E.audio = { gain, dest };
  gain.gain.value = E.vol / 100;
  return E.audio;
}
const esperar = (el, evento, ms) => new Promise(ok => {
  const f = () => { clearTimeout(t); el.removeEventListener(evento, f); ok(); };
  const t = setTimeout(f, ms); el.addEventListener(evento, f);
});
async function irEd(t){
  t = limitar(t, 0, Math.max(0, E.dur - 0.03));
  const listo = esperar(ev, 'seeked', 1200);
  ev.currentTime = t;
  await listo;
}

/* ---------- Abrir y cerrar ---------- */
async function abrirEditor(t){
  if (E.exportando) return;
  E.gen++;
  const gen = E.gen;
  ev.pause();
  E.toma = t;
  if (E.url) URL.revokeObjectURL(E.url);
  E.url = URL.createObjectURL(t.blob);
  Object.assign(E, { dur: 0, ini: 0, fin: 0, vel: 1, filtro: 'ninguno', vol: 100, marco: MARCO_ENTERO() });
  E.texto.on = false; E.texto.txt = '';
  E.subs.lista = []; E.subs.estado = 'nada'; E.subs.on = true;
  ev.src = E.url; ev.load();
  mv.src = E.url; mv.load();
  mostrar('editor'); ajustarEdMarco(); elegirHerr(E.tab === 'subs' ? 'subs' : 'recortar');
  edAudio(); despertarAudio();
  pintarEd();
  await esperar(ev, 'loadedmetadata', 8000);
  // Las grabaciones .webm de Chrome no dicen cuánto duran hasta llegar al final: se averigua una vez
  if (!isFinite(ev.duration)){
    const listo = esperar(ev, 'durationchange', 4000);
    ev.currentTime = 1e7; await listo;
  }
  if (gen !== E.gen) return;
  E.dur = isFinite(ev.duration) ? ev.duration : 0;
  E.fin = E.dur;
  await irEd(0.01);
  pintarEd(); miniaturas(gen);
  // Subtítulos: si ya se crearon antes se usan; si no, se crean solos desde el principio
  let guardados = null;
  if (t.id){ try { guardados = await Archivos.leer('subs:' + t.id); } catch (e){} }
  if (gen !== E.gen) return;
  if (Array.isArray(guardados)){ E.subs.lista = guardados; E.subs.estado = 'listo'; pintarSubs(); }
  else crearSubs();
}
function cerrarEditor(){
  E.gen++;
  ev.pause(); trabajo && trabajo.cancelar();
  mostrar('inicio'); cargarLista();
}
$('edVolver').onclick = () => {
  if (E.exportando){ if (!confirm('Se está guardando el video. ¿Cancelar y salir?')) return; pararExport(true); }
  cerrarEditor();
};

/* ---------- Tamaño del lienzo (9:16 en cualquier pantalla) ---------- */
function ajustarEdMarco(){
  const e = $('edEscenario'); if (!e.clientHeight) return;
  const cs = getComputedStyle(e);
  const aw = e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const ah = e.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  let w = aw, h = w * 16 / 9;
  if (h > ah){ h = ah; w = h * 9 / 16; }
  $('edMarco').style.width = Math.max(0, Math.floor(w)) + 'px';
  $('edMarco').style.height = Math.max(0, Math.floor(h)) + 'px';
}
if (window.ResizeObserver) new ResizeObserver(() => { ajustarEdMarco(); pintarTira(); }).observe($('edEscenario'));

/* ---------- Dibujo ---------- */
const eborr = document.createElement('canvas'), ebctx = eborr.getContext('2d');
// Parte del video que se usa (según el marco recortado): [x, y, ancho, alto] en píxeles del video
function parteDelVideo(){ const m = E.marco, w = ev.videoWidth, h = ev.videoHeight; return [w * m.x, h * m.y, w * m.w, h * m.h]; }
function videoEnLienzo(){
  if (!ev.videoWidth) return null;
  const [, , vw, vh] = parteDelVideo();
  const k = Math.min(W / vw, H / vh), dw = vw * k, dh = vh * k;
  // Si casi llena la pantalla, se llena entera (las tomas del estudio ya son 9:16)
  if (Math.abs(vw / vh - W / H) < 0.03) return [0, 0, W, H];
  return [(W - dw) / 2, (H - dh) / 2, dw, dh];
}
function dibujarFuente(r){ ectx.drawImage(ev, ...parteDelVideo(), r[0], r[1], r[2], r[3]); }
function dibujarEd(){
  ectx.globalCompositeOperation = 'source-over'; ectx.globalAlpha = 1;
  ectx.fillStyle = '#000'; ectx.fillRect(0, 0, W, H);
  const r = videoEnLienzo();
  if (r){
    if (r[2] < W - 1 || r[3] < H - 1){
      // Fondo desenfocado con el mismo video (para videos horizontales o cuadrados)
      const tw = 40, th = 72; if (eborr.width !== tw){ eborr.width = tw; eborr.height = th; }
      const [px, py, vw, vh] = parteDelVideo(), k = Math.max(tw / vw, th / vh);
      ebctx.drawImage(ev, px, py, vw, vh, (tw - vw * k) / 2, (th - vh * k) / 2, vw * k, vh * k);
      ectx.imageSmoothingEnabled = true; ectx.drawImage(eborr, 0, 0, W, H);
      ectx.fillStyle = 'rgba(0,0,0,.35)'; ectx.fillRect(0, 0, W, H);
    }
    dibujarFuente(r);
    filtro(E.filtro, r);
  }
  dibujarTextoEd();
  dibujarSubsEd(ev.currentTime);
}
// Filtros hechos con mezclas de color: funcionan igual en iPhone y Android
function filtro(f, r){
  if (f === 'ninguno') return;
  const c = ectx;
  const capa = (modo, alfa, color) => { c.globalCompositeOperation = modo; c.globalAlpha = alfa; c.fillStyle = color; c.fillRect(r[0], r[1], r[2], r[3]); };
  const otraVez = (modo, alfa) => { c.globalCompositeOperation = modo; c.globalAlpha = alfa; dibujarFuente(r); };
  c.save();
  switch (f){
    case 'vivido': otraVez('soft-light', 0.6); break;
    case 'calido': capa('soft-light', 0.42, '#ff9440'); capa('screen', 0.05, '#ffd9a0'); break;
    case 'frio': capa('soft-light', 0.42, '#3d8bff'); break;
    case 'brillo': capa('screen', 0.14, '#ffffff'); capa('soft-light', 0.25, '#ffffff'); break;
    case 'vintage': capa('saturation', 0.5, '#808080'); capa('soft-light', 0.5, '#d29a5a'); capa('screen', 0.08, '#ffe6c0'); break;
    case 'drama': {
      capa('saturation', 0.35, '#808080'); otraVez('soft-light', 0.7);
      c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1;
      const g = c.createRadialGradient(W / 2, H / 2, H * 0.25, W / 2, H / 2, H * 0.62);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.6)');
      c.fillStyle = g; c.fillRect(r[0], r[1], r[2], r[3]);
      break;
    }
    case 'byn': capa('saturation', 1, '#808080'); capa('soft-light', 0.2, '#000'); break;
  }
  c.restore();
}
function partirLineas(txt, maxW){
  const palabras = txt.split(/\s+/).filter(Boolean), lineas = [];
  let l = '';
  for (const p of palabras){
    const prueba = l ? l + ' ' + p : p;
    if (ectx.measureText(prueba).width > maxW && l){ lineas.push(l); l = p; } else l = prueba;
  }
  if (l) lineas.push(l);
  return lineas;
}
function cajaRedonda(x, y, w, h, r){
  const c = ectx; c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}
function dibujarTextoEd(){
  const T = E.texto, txt = T.txt.trim(); if (!T.on || !txt) return;
  const c = ectx, est = EP.textoEstilo, fs = 86;
  c.save();
  c.font = `${est === 'comic' ? 900 : 800} ${fs}px Manrope, system-ui, sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
  const lineas = partirLineas(txt, W - 160).slice(0, 3), lh = fs * 1.15;
  const y0 = limitar(T.pos * H, lh, H - lh * lineas.length) - (lineas.length - 1) * lh / 2;
  lineas.forEach((l, i) => {
    const y = y0 + i * lh;
    if (est === 'caja'){
      const tw = c.measureText(l).width + 56;
      c.fillStyle = 'rgba(0,0,0,.78)'; cajaRedonda(W / 2 - tw / 2, y - lh / 2, tw, lh, 18); c.fill();
      c.fillStyle = '#fff'; c.fillText(l, W / 2, y);
    } else if (est === 'neon'){
      c.shadowColor = '#ecd19a'; c.shadowBlur = 34; c.lineWidth = 6; c.strokeStyle = '#d8b46a'; c.strokeText(l, W / 2, y);
      c.shadowBlur = 18; c.fillStyle = '#fffaf0'; c.fillText(l, W / 2, y); c.shadowBlur = 0;
    } else if (est === 'comic'){
      c.lineJoin = 'round'; c.lineWidth = 20; c.strokeStyle = '#000'; c.strokeText(l, W / 2, y);
      c.fillStyle = '#ffd83a'; c.fillText(l, W / 2, y);
    } else {
      c.lineJoin = 'round'; c.lineWidth = 14; c.strokeStyle = '#000'; c.strokeText(l, W / 2, y);
      c.fillStyle = '#fff'; c.fillText(l, W / 2, y);
    }
  });
  c.restore();
}
function subEn(t){
  const l = E.subs.lista;
  for (let i = 0; i < l.length; i++) if (t >= l[i].a && t < l[i].b) return l[i];
  return null;
}
function dibujarSubsEd(t){
  if (!E.subs.on) return;
  const sg = subEn(t); if (!sg || !sg.texto.trim()) return;
  const c = ectx, est = EP.subsEstilo, fs = Math.round(66 * EP.subsTam);
  c.save();
  c.font = `800 ${fs}px Manrope, system-ui, sans-serif`; c.textBaseline = 'middle';
  const lineas = partirLineas(sg.texto.trim(), W - 170).slice(0, 2), lh = fs * 1.2;
  const y0 = limitar(EP.subsPos * H, lh, H - lh * 2) - (lineas.length - 1) * lh / 2;
  // Karaoke: la palabra que estás diciendo se pinta de amarillo
  const total = sg.texto.trim().split(/\s+/).length;
  const actual = Math.floor((t - sg.a) / Math.max(0.01, sg.b - sg.a) * total);
  let n = 0;
  lineas.forEach((l, i) => {
    const y = y0 + i * lh;
    if (est === 'caja'){
      c.textAlign = 'center';
      const tw = c.measureText(l).width + 44;
      c.fillStyle = 'rgba(0,0,0,.75)'; cajaRedonda(W / 2 - tw / 2, y - lh / 2, tw, lh, 14); c.fill();
      c.fillStyle = '#fff'; c.fillText(l, W / 2, y);
      return;
    }
    c.lineJoin = 'round'; c.lineWidth = Math.round(fs * 0.2); c.strokeStyle = '#000';
    if (est === 'karaoke'){
      const ps = l.split(' '), esp = c.measureText(' ').width;
      let x = W / 2 - c.measureText(l).width / 2;
      c.textAlign = 'left';
      for (const p of ps){
        c.strokeText(p, x, y);
        c.fillStyle = n === actual ? '#ffd83a' : '#fff'; c.fillText(p, x, y);
        x += c.measureText(p).width + esp; n++;
      }
      return;
    }
    c.textAlign = 'center';
    c.strokeText(l, W / 2, y);
    c.fillStyle = est === 'amarillo' ? '#ffd83a' : '#fff'; c.fillText(l, W / 2, y);
  });
  c.restore();
}

/* ---------- Bucle: dibuja, mueve el cabezal y para al final del recorte ---------- */
let edUltimo = 0, edSeg = -1;
function cuadroEd(ahora){
  requestAnimationFrame(cuadroEd);
  if ($('editor').hidden || (document.hidden && !E.exportando)) return;
  if (ahora - edUltimo < 1000 / 30 - 3) return;
  edUltimo = ahora;
  revisarFin();
  dibujarEd();
  const t = ev.currentTime, sg = t | 0;
  if (sg !== edSeg){ edSeg = sg; $('edT').textContent = fmt(Math.max(0, t - E.ini)); }
  if (E.dur) $('edCabezal').style.left = (t / E.dur * 100) + '%';
  if (E.exportando){
    const p = limitar((t - E.ini) / Math.max(0.1, E.fin - E.ini), 0, 1);
    $('edExportBarra').style.width = Math.round(p * 100) + '%';
  }
}
requestAnimationFrame(cuadroEd);
function revisarFin(){
  if (!E.dur || ev.paused) return;
  if (ev.currentTime >= E.fin - 0.03 || ev.ended){
    if (E.exportando){ pararExport(false); return; }
    ev.pause(); ev.currentTime = E.ini;   // el próximo ▶ empieza desde el principio
  }
}
ev.addEventListener('timeupdate', revisarFin);   // por si la pantalla no está dibujando
ev.addEventListener('play', () => pintarPlay());
ev.addEventListener('pause', () => pintarPlay());
ev.addEventListener('ended', () => { if (!E.exportando){ ev.currentTime = E.ini; } pintarPlay(); });
function pintarPlay(){
  const sonando = !ev.paused && !ev.ended;
  $('edPlayIco').setAttribute('href', sonando ? '#i-pausa' : '#i-play');
  $('edPlay').setAttribute('aria-label', sonando ? 'Pausar' : 'Reproducir');
  $('edPlayGrande').hidden = sonando || E.exportando;
}

/* ---------- Reproducir ---------- */
let edAlternando = false;
async function edAlternar(){
  if (E.exportando || edAlternando || !E.dur) return;
  if (!ev.paused){ ev.pause(); return; }
  edAlternando = true;
  try {
    if (ev.currentTime < E.ini || ev.currentTime >= E.fin - 0.1) await irEd(E.ini);
    ev.playbackRate = E.vel; ev.defaultPlaybackRate = E.vel;
    await despertarAudio();
    try { await ev.play(); }
    catch (e){ try { await new Promise(ok => setTimeout(ok, 150)); await ev.play(); } catch (e2){ toast('No se pudo reproducir. Toca otra vez.'); } }
  } finally { edAlternando = false; }
}
$('edPlay').onclick = edAlternar;
ecv.addEventListener('click', edAlternar);
$('edPlayGrande').addEventListener('click', edAlternar);

/* ---------- Tira con miniaturas y recorte ---------- */
async function miniaturas(gen){
  const cv2 = $('edMinis'), tira = $('edTira');
  const w = Math.max(200, Math.round(tira.clientWidth * (window.devicePixelRatio || 1)));
  const h = Math.max(40, Math.round(tira.clientHeight * (window.devicePixelRatio || 1)));
  cv2.width = w; cv2.height = h;
  const c = cv2.getContext('2d');
  c.fillStyle = '#18171a'; c.fillRect(0, 0, w, h);
  if (!E.dur) return;
  await esperar(mv, 'loadeddata', 5000);
  const n = Math.max(4, Math.ceil(w / (h * 9 / 16)));
  const cw = w / n;
  for (let i = 0; i < n; i++){
    if (gen !== E.gen) return;
    const listo = esperar(mv, 'seeked', 1500);
    mv.currentTime = Math.min(E.dur - 0.05, (i + 0.5) * E.dur / n);
    await listo;
    const vw = mv.videoWidth, vh = mv.videoHeight; if (!vw) continue;
    const k = Math.max(cw / vw, h / vh);
    c.save(); c.beginPath(); c.rect(i * cw, 0, cw, h); c.clip();
    c.drawImage(mv, i * cw + (cw - vw * k) / 2, (h - vh * k) / 2, vw * k, vh * k);
    c.restore();
  }
}
function pintarTira(){
  if (!E.dur) return;
  const pi = E.ini / E.dur * 100, pf = E.fin / E.dur * 100;
  $('edSombraIni').style.cssText = `left:0;width:${pi}%`;
  $('edSombraFin').style.cssText = `left:${pf}%;right:0`;
  $('edMarcoRec').style.cssText = `left:${pi}%;width:${pf - pi}%`;
  $('edAsaIni').style.left = pi + '%';
  $('edAsaFin').style.left = pf + '%';
  $('edDur').textContent = fmt(Math.round((E.fin - E.ini) / E.vel));
}
(() => {
  const tira = $('edTira');
  let modo = null;
  const tiempo = e => { const r = tira.getBoundingClientRect(); return limitar((e.clientX - r.left) / r.width, 0, 1) * E.dur; };
  const ir = t => { if (ev.fastSeek) ev.fastSeek(t); else ev.currentTime = t; };
  tira.addEventListener('pointerdown', e => {
    if (!E.dur || E.exportando) return;
    tira.setPointerCapture(e.pointerId);
    const r = tira.getBoundingClientRect(), x = e.clientX - r.left;
    const xi = E.ini / E.dur * r.width, xf = E.fin / E.dur * r.width;
    const di = Math.abs(x - xi), df = Math.abs(x - xf);
    ev.pause();
    if (Math.min(di, df) < 28) modo = di <= df ? 'ini' : 'fin';
    else modo = 'cabezal';
    mover(e);
  });
  const mover = e => {
    if (!modo) return;
    const t = tiempo(e);
    if (modo === 'ini'){ E.ini = limitar(t, 0, E.fin - 0.5); ir(E.ini); }
    else if (modo === 'fin'){ E.fin = limitar(t, E.ini + 0.5, E.dur); ir(Math.max(E.ini, E.fin - 0.05)); }
    else ir(limitar(t, E.ini, E.fin - 0.05));
    pintarTira();
  };
  tira.addEventListener('pointermove', mover);
  const fin = () => { if (modo && modo !== 'cabezal' && ev.currentTime > E.fin - 0.05) ev.currentTime = E.ini; modo = null; };
  tira.addEventListener('pointerup', fin); tira.addEventListener('pointercancel', fin);
})();
$('edCortarIni').onclick = () => {
  if (!E.dur) return;
  if (ev.currentTime > E.fin - 0.5){ toast('Pon el video antes del final para cortar ahí.'); return; }
  E.ini = ev.currentTime; pintarTira(); toast('Ahora el video empieza aquí.', 1400);
};
$('edCortarFin').onclick = () => {
  if (!E.dur) return;
  if (ev.currentTime < E.ini + 0.5){ toast('Pon el video después del inicio para cortar ahí.'); return; }
  E.fin = ev.currentTime; ev.pause(); pintarTira(); toast('Ahora el video termina aquí.', 1400);
};
$('edSinRecorte').onclick = () => { E.ini = 0; E.fin = E.dur; pintarTira(); toast('Recorte quitado.', 1200); };

/* ---------- Recortar el marco ---------- */
$('edRecMarco').onclick = () => {
  if (E.exportando || !E.dur) return;
  abrirRecorte(ev, E.marco, m => { E.marco = m; toast(marcoEsEntero(m) ? 'El video se ve entero.' : 'Marco recortado ✔ Toca Guardar para crear el video.', 2000); });
};
$('edSinMarco').onclick = () => { E.marco = MARCO_ENTERO(); toast('El video se ve entero.', 1200); };

/* ---------- Herramientas ---------- */
function elegirHerr(h){
  E.tab = h;
  $$('#edHerr button').forEach(b => b.classList.toggle('on', b.dataset.ed === h));
  $$('[data-edp]').forEach(p => p.hidden = p.dataset.edp !== h);
  if (h === 'subs') pintarSubs();
}
$$('#edHerr button').forEach(b => b.onclick = () => elegirHerr(b.dataset.ed));
function segmento(id, valor, alElegir){
  $$('button', $(id)).forEach(b => {
    b.classList.toggle('on', b.dataset.v === String(valor));
    b.onclick = () => { alElegir(b.dataset.v); $$('button', $(id)).forEach(x => x.classList.toggle('on', x === b)); };
  });
}
function pintarEd(){
  pintarTira(); pintarPlay();
  segmento('edVel', E.vel, v => { E.vel = +v; ev.playbackRate = E.vel; ev.defaultPlaybackRate = E.vel; pintarTira(); });
  segmento('edFiltro', E.filtro, v => { E.filtro = v; });
  segmento('edSubsEstilo', EP.subsEstilo, v => { EP.subsEstilo = v; guardarEP(); });
  segmento('edSubsPos', EP.subsPos, v => { EP.subsPos = +v; guardarEP(); });
  segmento('edSubsTam', EP.subsTam, v => { EP.subsTam = +v; guardarEP(); });
  segmento('edTextoEstilo', EP.textoEstilo, v => { EP.textoEstilo = v; guardarEP(); if (!E.texto.on && E.texto.txt.trim()){ E.texto.on = true; $('edTextoOn').checked = true; } });
  $('edVol').value = E.vol; $('edVolTxt').textContent = E.vol + '%';
  $('edTextoOn').checked = E.texto.on; $('edTextoTxt').value = E.texto.txt;
  $('edTextoPos').value = Math.round(E.texto.pos * 100); $('edTextoPosTxt').textContent = alturaTxt(E.texto.pos);
  $('edSubsOn').checked = E.subs.on;
  pintarSubs();
}
const alturaTxt = p => p < 0.33 ? 'arriba' : p > 0.66 ? 'abajo' : 'al medio';
$('edVol').oninput = e => { E.vol = +e.target.value; $('edVolTxt').textContent = E.vol + '%'; if (E.audio) E.audio.gain.gain.value = E.vol / 100; };
$('edTextoOn').onchange = e => { E.texto.on = e.target.checked; if (E.texto.on && !E.texto.txt.trim()) $('edTextoTxt').focus(); };
$('edTextoTxt').oninput = e => { E.texto.txt = e.target.value; E.texto.on = !!e.target.value.trim(); $('edTextoOn').checked = E.texto.on; };
$('edTextoPos').oninput = e => { E.texto.pos = e.target.value / 100; $('edTextoPosTxt').textContent = alturaTxt(E.texto.pos); };
$('edSubsOn').onchange = e => {
  E.subs.on = e.target.checked;
  if (E.subs.on && E.subs.estado !== 'listo' && E.subs.estado !== 'creando') crearSubs();
  pintarSubs();
};
$('edSubsOtraVez').onclick = () => { E.subs.on = true; $('edSubsOn').checked = true; crearSubs(true); };

/* ---------- Lista de subtítulos para corregir ---------- */
let guardarSubsT = null;
function guardarSubs(){
  clearTimeout(guardarSubsT);
  guardarSubsT = setTimeout(() => { if (E.toma && E.toma.id) Archivos.poner('subs:' + E.toma.id, E.subs.lista).catch(() => {}); }, 500);
}
function pintarSubs(){
  const est = $('edSubsEstado'), prog = $('edSubsProg'), chip = $('edEstadoSubs');
  const s2 = E.subs;
  let txt = '', err = false, chipTxt = '';
  if (s2.estado === 'cargando'){ txt = `Preparando el reconocedor de voz… ${Math.round(s2.p * 100)}%` + (s2.mb ? ` (${Math.round(s2.mb)} MB, solo la primera vez)` : ''); chipTxt = 'Preparando subtítulos…'; }
  else if (s2.estado === 'audio'){ txt = 'Sacando el audio del video…'; chipTxt = 'Creando subtítulos…'; }
  else if (s2.estado === 'creando'){ txt = `Escuchando lo que dices… ${Math.round(s2.p * 100)}%`; chipTxt = `Creando subtítulos ${Math.round(s2.p * 100)}%`; }
  else if (s2.estado === 'error'){ txt = s2.msg || 'No se pudieron crear los subtítulos.'; err = true; }
  else if (s2.estado === 'listo' && !s2.lista.length){ txt = 'No se escuchó ninguna voz en este video.'; }
  est.hidden = !txt; est.textContent = txt; est.classList.toggle('err', err);
  const enCurso = s2.estado === 'cargando' || s2.estado === 'creando';
  prog.hidden = !enCurso; $('edSubsBarra').style.width = Math.round(s2.p * 100) + '%';
  chip.hidden = !chipTxt || !s2.on; chip.textContent = chipTxt;
  $('edSubsOtraVez').hidden = enCurso || s2.estado === 'audio' || s2.estado === 'nada';
  if (E.tab !== 'subs') return;
  const caja = $('edSubsLista');
  if (caja.contains(document.activeElement)) return;   // no se repinta mientras escribes
  caja.innerHTML = '';
  if (!s2.lista.length){ caja.innerHTML = `<p class="nota">${enCurso || s2.estado === 'audio' ? 'Los subtítulos aparecerán aquí.' : 'Sin subtítulos todavía.'}</p>`; return; }
  for (const sg of s2.lista){
    const fila = document.createElement('div'); fila.className = 'sub-fila';
    const hora = document.createElement('button'); hora.className = 'sub-t'; hora.textContent = fmt(sg.a);
    hora.onclick = () => { ev.pause(); irEd(sg.a + 0.02); };
    const inp = document.createElement('input'); inp.className = 'texto'; inp.value = sg.texto; inp.autocomplete = 'off';
    inp.oninput = () => { sg.texto = inp.value; guardarSubs(); };
    inp.onfocus = () => { ev.pause(); irEd(sg.a + 0.02); };
    const x = document.createElement('button'); x.className = 'sub-x'; x.setAttribute('aria-label', 'Quitar este subtítulo');
    x.innerHTML = '<svg><use href="#i-x"/></svg>';
    x.onclick = () => { s2.lista.splice(s2.lista.indexOf(sg), 1); guardarSubs(); pintarSubs(); };
    fila.append(hora, inp, x); caja.append(fila);
  }
}

/* ---------- Subtítulos automáticos (Whisper en el celular) ---------- */
let trabajador = null, trabajo = null;
// Saca el audio del video, en una sola voz y a 16 000 muestras por segundo (lo que pide Whisper)
async function audioPara(blob){
  const buf = await blob.arrayBuffer();
  const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const oac = new Off(1, 1, 44100);
  const dec = await new Promise((ok, mal) => { const p = oac.decodeAudioData(buf, ok, mal); if (p && p.then) p.then(ok, mal); });
  const n = dec.length, canales = dec.numberOfChannels, mono = new Float32Array(n);
  for (let c = 0; c < canales; c++){ const d = dec.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / canales; }
  const k = dec.sampleRate / 16000, m = Math.floor(n / k), out = new Float32Array(m);
  for (let i = 0; i < m; i++){
    const x = i * k, j = x | 0, f = x - j;
    out[i] = mono[j] * (1 - f) + (mono[j + 1] || 0) * f;
  }
  return out;
}
// Frases que Whisper a veces "inventa" en los silencios
const INVENTOS = /amara\.org|subt[ií]tulos? (realizados|por|hechos)|suscr[ií]bete|gracias por ver|^¡?(muchas )?gracias[.!]*$/i;
function aSegmentos(chunks, dur){
  const out = [];
  for (const c of chunks){
    const texto = (c.text || '').replace(/\s+/g, ' ').trim();
    if (!texto || INVENTOS.test(texto) && texto.length < 45) continue;
    let [a, b] = c.timestamp || [];
    if (a == null) continue;
    if (b == null || b <= a) b = Math.min(dur || a + 4, a + Math.max(1.2, texto.length * 0.07));
    const palabras = texto.split(' ');
    // Frases cortas (máximo 5 palabras): se leen mejor en el celular, como en CapCut
    const grupos = []; let g = [];
    for (const p of palabras){
      if (g.length && (g.length >= 5 || (g.join(' ') + ' ' + p).length > 30)){ grupos.push(g.join(' ')); g = []; }
      g.push(p);
    }
    if (g.length) grupos.push(g.join(' '));
    const total = grupos.reduce((s3, x) => s3 + x.length + 1, 0);
    let t = a;
    for (const x of grupos){ const d = (b - a) * (x.length + 1) / total; out.push({ a: +t.toFixed(2), b: +(t + d).toFixed(2), texto: x }); t += d; }
  }
  return out;
}
function crearSubs(otraVez){
  if (!E.toma) return;
  if (trabajo) trabajo.cancelar();
  const gen = E.gen, toma = E.toma;
  let cancelado = false;
  trabajo = { cancelar(){ cancelado = true; if (trabajador){ trabajador.terminate(); trabajador = null; } trabajo = null; } };
  const yo = trabajo;
  const vivo = () => !cancelado && gen === E.gen && trabajo === yo;
  const fallo = msg => { if (!vivo()) return; E.subs.estado = 'error'; E.subs.msg = msg; trabajo = null; pintarSubs(); };
  E.subs.lista = otraVez ? [] : E.subs.lista; E.subs.estado = 'audio'; E.subs.p = 0; pintarSubs();
  (async () => {
    let audio;
    try { audio = await audioPara(toma.blob); }
    catch (e){ return fallo('No se pudo leer el sonido de este video.'); }
    if (!vivo()) return;
    if (!window.Worker || !window.WebAssembly) return fallo('Este celular no puede crear subtítulos automáticos. Actualízalo o prueba en Chrome.');
    try { trabajador = new Worker('subtitulos-worker.js?v=10', { type: 'module' }); }
    catch (e){ return fallo('Este celular no puede crear subtítulos automáticos. Actualízalo o prueba en Chrome.'); }
    const parciales = [];
    trabajador.onmessage = m => {
      if (!vivo()) return;
      const d = m.data;
      if (d.tipo === 'carga'){ E.subs.estado = 'cargando'; E.subs.p = d.p; E.subs.mb = d.mb; pintarSubs(); }
      else if (d.tipo === 'escuchando'){ E.subs.estado = 'creando'; E.subs.p = 0; pintarSubs(); try { localStorage.setItem('whisper-listo', '1'); } catch (e){} }
      else if (d.tipo === 'avance'){
        // Van apareciendo desde el principio mientras se crean los demás
        if (d.chunks) parciales.push(...d.chunks);
        E.subs.estado = 'creando'; E.subs.p = d.p; E.subs.lista = aSegmentos(parciales, E.dur); pintarSubs();
      } else if (d.tipo === 'fin'){
        E.subs.lista = aSegmentos(parciales, E.dur); E.subs.estado = 'listo'; E.subs.p = 1;
        trabajador.terminate(); trabajador = null; trabajo = null;
        if (toma.id) Archivos.poner('subs:' + toma.id, E.subs.lista).catch(() => {});
        pintarSubs();
        if (E.subs.lista.length) toast('Subtítulos listos ✔ Puedes corregirlos en Subtítulos.', 2400);
      } else if (d.tipo === 'error'){
        fallo(/fetch|network|load/i.test(d.msg) ? 'No se pudo descargar el reconocedor de voz. Revisa tu internet y toca "Volver a crear".' : 'No se pudieron crear los subtítulos. Toca "Volver a crear" para intentarlo otra vez.');
      }
    };
    trabajador.onerror = () => fallo('No se pudo iniciar el reconocedor de voz. Revisa tu internet y toca "Volver a crear".');
    E.subs.estado = 'cargando'; E.subs.p = 0; pintarSubs();
    trabajador.postMessage({ audio, sr: 16000 }, [audio.buffer]);
  })();
}

/* ---------- Guardar (exportar) ---------- */
async function exportar(){
  if (E.exportando || !E.dur) return;
  if (E.subs.on && (E.subs.estado === 'creando' || E.subs.estado === 'cargando' || E.subs.estado === 'audio')){
    toast('Espera a que terminen los subtítulos, o apágalos en Subtítulos.', 2800); elegirHerr('subs'); return;
  }
  if (!window.MediaRecorder || !ecv.captureStream){ toast('Este celular no permite guardar videos editados. Actualízalo.'); return; }
  ev.pause();
  E.exportando = true; E.cancelado = false;
  $('edExport').hidden = false; $('edExportBarra').style.width = '0';
  pintarPlay();
  try {
    await despertarAudio();
    const au = edAudio();
    await irEd(E.ini);
    ev.playbackRate = E.vel; ev.defaultPlaybackRate = E.vel;
    const pista = ecv.captureStream(30).getVideoTracks()[0];
    const stream = new MediaStream([pista, ...au.dest.stream.getAudioTracks()]);
    const mime = elegirFormato();
    let rec;
    try { rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 192_000 }); }
    catch (e){ rec = new MediaRecorder(stream); }
    const partes = [];
    rec.ondataavailable = e => { if (e.data && e.data.size) partes.push(e.data); };
    const terminado = new Promise(ok => { rec.onstop = ok; });
    E.rec = rec;
    dibujarEd();
    rec.start(1000);
    try { await ev.play(); }
    catch (e){ try { await new Promise(ok => setTimeout(ok, 200)); await ev.play(); } catch (e2){ pararExport(true); E.fallo = true; } }
    await terminado;
    pista.stop();
    if (E.cancelado){ toast(E.fallo ? 'No se pudo reproducir el video para guardarlo. Intenta otra vez.' : 'Guardado cancelado.', 2200); return; }
    const blob = new Blob(partes, { type: rec.mimeType || mime || 'video/mp4' });
    if (blob.size < 1000){ toast('No se pudo guardar el video. Intenta otra vez.'); return; }
    const id = await Almacen.guardarBlob(blob, { editado: true });
    await cargarLista();
    const t = tomas.find(x => x.id === id);
    E.gen++;
    toast('Video editado guardado ✔ Está en Tus grabaciones.', 2600);
    if (t) abrirVisor(t); else mostrar('inicio');
  } catch (e){
    toast('No se pudo guardar el video. Intenta otra vez.');
  } finally {
    E.exportando = false; E.rec = null; E.fallo = false;
    $('edExport').hidden = true; pintarPlay();
  }
}
function pararExport(cancelar){
  if (cancelar) E.cancelado = true;
  ev.pause();
  if (E.rec && E.rec.state !== 'inactive') E.rec.stop();
}
$('edGuardar').onclick = exportar;
$('edCancelar').onclick = () => pararExport(true);
// En iPhone la app se congela en segundo plano: si sales mientras se guarda, se cancela en vez de quedar a medias
document.addEventListener('visibilitychange', () => {
  if (document.hidden && E.exportando){ pararExport(true); toast('Se canceló el guardado porque saliste de la app. Vuelve a tocar Guardar.', 3500); }
  if (document.hidden && !ev.paused) ev.pause();
});
