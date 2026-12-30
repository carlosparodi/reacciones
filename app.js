// Estudio de Reacciones — versión móvil web (PWA). Se abre con un link y se instala desde
// Safari (iPhone) o Chrome (Android) con "Añadir a pantalla de inicio". No usa App Store.
// Trae las opciones del estudio de escritorio: introducción, pausa en pantalla completa o con el
// video quieto, ponerte arriba o abajo, encuadre, sonido, fondo y recorte del video, fondo detrás
// de ti (recorte de silueta), marca de agua y subtítulos en vivo.
'use strict';
const $ = id => document.getElementById(id);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const limitar = (v, a, b) => Math.max(a, Math.min(b, v));
const RECO = window.SpeechRecognition || window.webkitSpeechRecognition;   // reconocimiento de voz (subtítulos)

const W = 1080, H = 1920;
const cv = $('lienzo'), ctx = cv.getContext('2d', { alpha: false });
const vid = document.createElement('video');
vid.playsInline = true; vid.setAttribute('playsinline', ''); vid.preload = 'auto';
const cam = document.createElement('video');
cam.playsInline = true; cam.setAttribute('playsinline', ''); cam.muted = true; cam.autoplay = true;
// Dentro de la página (invisible): suelta, el iPhone la frena y la imagen parpadea
cam.className = 'cam-viva'; cam.setAttribute('aria-hidden', 'true'); $('estudio').append(cam);

/* ---------------- Ajustes (se guardan en el teléfono) ---------------- */
const PRED = {
  intro: true,              // empezar tú en pantalla completa
  pausa: 'completa',        // al pausar: 'completa' (sales tú solo) o 'quieto' (el video se queda)
  arriba: false,            // tú arriba y el video abajo
  facing: 'user', espejo: true,
  split: 0.5,               // alto del video en pantalla dividida (0..1)
  soloEncuadre: 'normal',
  cT: { z: 1, x: 0, y: 0 }, // tu cámara en pantalla dividida
  cF: { z: 1, x: 0, y: 0 }, // tu cámara cuando sales tú solo
  volVideo: 80, volVoz: 100, ruido: false,
  eco: false,               // quitar el eco apaga tu voz mientras suena el video: solo si se pide
  prioridad: true,          // bajar el video mientras hablas
  volParlante: 60,          // qué tan duro suena el video en el celular (no cambia la grabación)
  vFondo: 'lleno', vTam: 92,
  fondo: 'ninguno',
  marca: { on: false, tipo: 'texto', texto: '', estilo: 'sombra', pos: 'br', tam: 24, op: 85 },
  subs: { on: false, estilo: 'blanco' },
};
const copia = o => JSON.parse(JSON.stringify(o));
function mezclar(base, extra){
  for (const k in extra){
    if (!(k in base)) continue;
    if (base[k] && typeof base[k] === 'object') mezclar(base[k], extra[k] || {});
    else if (typeof extra[k] === typeof base[k]) base[k] = extra[k];
  }
  return base;
}
let A = copia(PRED);
try { const g = JSON.parse(localStorage.getItem('ajustes-v2') || 'null'); if (g) mezclar(A, g); } catch (e){}
// Antes "quitar el eco" venía encendido y borraba la voz: se apaga una sola vez en los celulares que ya tenían la app
try { if (!localStorage.getItem('voz-v13')){ A.eco = false; localStorage.setItem('voz-v13', '1'); localStorage.setItem('ajustes-v2', JSON.stringify(A)); } } catch (e){}
let guardarT;
function guardar(){
  clearTimeout(guardarT);
  guardarT = setTimeout(() => { try { localStorage.setItem('ajustes-v2', JSON.stringify(A)); } catch (e){} }, 250);
}
const leer = k => k.split('.').reduce((o, p) => o && o[p], A);
function poner(k, v){
  const ps = k.split('.'); let o = A;
  while (ps.length > 1) o = o[ps.shift()];
  o[ps[0]] = v; guardar(); alCambiar(k, v);
}

const s = {
  topH: 0, camStream: null, hasVideo: false, ended: false, solo: false,
  vT: { z: 1, x: 0, y: 0 },
  marcoV: { x: 0, y: 0, w: 1, h: 1 },   // recorte del marco del video (fracciones)
  rec: null, recStart: 0, saver: null, lienzoPista: null, audio: null, wake: null, sub: null,
};

/* ---------------- Utilidades ---------------- */
let toastT;
function toast(msg, ms = 2600){
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms);
}
const fmt = sec => { sec = Math.max(0, sec | 0); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); };
function mostrar(id){ ['inicio', 'enlace', 'estudio', 'visor', 'editor'].forEach(p => $(p).hidden = p !== id); if (id === 'inicio') pintarEliminar(); }
const enEstudio = () => !$('estudio').hidden;

// Imagen o video guardado (logo, fondos): se carga desde un Blob
function medio(blob){
  const m = { el: null, ok: false, url: URL.createObjectURL(blob), video: (blob.type || '').startsWith('video') };
  if (m.video){
    const v = document.createElement('video');
    v.muted = true; v.loop = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.src = m.url;
    v.onloadeddata = () => { m.ok = true; v.play().catch(() => {}); };
    m.el = v;
  } else { const i = new Image(); i.onload = () => { m.ok = true; }; i.src = m.url; m.el = i; }
  return m;
}
function soltarMedio(m){
  if (!m) return;
  if (m.video){ m.el.pause(); m.el.removeAttribute('src'); m.el.load(); }
  URL.revokeObjectURL(m.url);
}
const tamDe = el => [el.videoWidth || el.naturalWidth || el.width || 0, el.videoHeight || el.naturalHeight || el.height || 0];
const extras = { logo: null, fondoVideo: null, fondoCam: null };

/* ---------------- Cámara y audio ---------------- */
// Una sola apertura a la vez: dos pedidos juntos se quitan la cámara uno al otro y la imagen parpadea.
let camAbriendo = null;
function abrirCamara(){
  const clave = [A.facing, A.eco, A.ruido].join(), en = camAbriendo;
  if (en && en.clave === clave && Date.now() - en.desde < 20000) return en.p;
  const yo = camAbriendo = { clave, desde: Date.now(), p: null };
  yo.p = abrirUna(yo).finally(() => { if (camAbriendo === yo) camAbriendo = null; });
  return yo.p;
}
const espera = ms => new Promise(ok => setTimeout(ok, ms));
async function abrirUna(yo){
  const vigente = () => camAbriendo === yo && enEstudio();
  const habia = !!s.camStream, facing = A.facing;
  if (foto.facing !== facing){ foto.hay = false; seg.hay = false; foto.facing = facing; }
  pararCamara(); cam.srcObject = null;
  if (habia) await espera(150);   // el celular necesita un momento para soltar la cámara
  if (!vigente()) return;
  const pedir = c => navigator.mediaDevices.getUserMedia(c);
  const ref = refCam();
  // 4:3 usa todo el sensor (como la cámara del teléfono en modo foto). Pedir 9:16 recorta los lados y se ve como con zoom.
  // resizeMode 'none': que el navegador no recorte la imagen para ajustarla al tamaño pedido.
  const video = { facingMode: facing, width: { ideal: 1440 }, height: { ideal: 1080 }, frameRate: { ideal: 30 }, resizeMode: 'none' };
  if (ref.id) video.deviceId = { ideal: ref.id };   // al reabrir, el mismo lente de antes
  const audio = { echoCancellation: A.eco, noiseSuppression: A.ruido, autoGainControl: true };
  let st = null;
  for (let intento = 0; !st; intento++){
    try { st = await pedir({ video, audio }); }
    catch (e){
      try { st = await pedir({ video }); if (vigente()) toast(s.tuvoMic ? 'El micrófono está ocupado. Se vuelve a conectar cuando grabes.' : 'No se pudo usar el micrófono. Revisa los permisos del navegador.'); }
      catch (e2){
        if (!vigente()) return;
        const permiso = e2.name === 'NotAllowedError' && !ref.id;
        if (!permiso && intento < 3 && !document.hidden){ await espera(1200); if (!vigente()) return; continue; }   // durante una llamada la cámara está ocupada
        $('aviso').textContent = permiso ? 'Permite la cámara y el micrófono para usar el estudio. En iPhone: Ajustes › Safari › Cámara y Micrófono › Permitir.'
          : 'La cámara está ocupada, por ejemplo por una llamada. Toca la pantalla para volver a abrirla.';
        throw e2;
      }
    }
  }
  if (!vigente()){ st.getTracks().forEach(t => t.stop()); return; }
  s.camStream = st; cam.srcObject = st;
  const tv = st.getVideoTracks()[0], ta = st.getAudioTracks()[0];
  const aj = tv.getSettings ? tv.getSettings() : {};
  if (!ref.id) ref.id = aj.deviceId;
  // Si el celular volvió con otro zoom del lente, se le pone el que tenía
  if (ref.zoom === undefined) ref.zoom = aj.zoom;
  else if (aj.zoom !== undefined && Math.abs(aj.zoom - ref.zoom) > 0.01) tv.applyConstraints({ advanced: [{ zoom: ref.zoom }] }).catch(() => {});
  // Si el celular corta la cámara (llamada, otra app), se vuelve a abrir sola
  let mudaDesde = 0;
  tv.addEventListener('ended', () => reabrirPronto(st));
  tv.addEventListener('mute', () => { mudaDesde = Date.now(); });
  tv.addEventListener('unmute', () => { const m = mudaDesde; mudaDesde = 0; if (m && Date.now() - m > 1000) reabrirPronto(st); });
  if (ta){ s.tuvoMic = true; vigilarMic(st, ta); }
  s.faltaMic = !ta && !!s.tuvoMic;
  if (AVISO_CAM.test($('aviso').textContent)) $('aviso').textContent = '';
  try { await cam.play(); } catch (e){}
  if (s.camStream !== st) return;
  conectarMic();
  actualizar();
}
const AVISO_CAM = /^(Permite|La cámara está)/;
let ultimaReapertura = 0;
function reabrirPronto(st){
  const falta = Math.max(400, 3000 - (Date.now() - ultimaReapertura));   // nunca en ráfaga
  setTimeout(() => {
    if (s.camStream !== st || !enEstudio() || document.hidden) return;
    ultimaReapertura = Date.now(); abrirCamara().catch(() => {});
  }, falta);
}
// Si solo se corta el micrófono, se reconecta solo él: la imagen no se toca
function vigilarMic(st, pista){
  pista.addEventListener('ended', () => setTimeout(() => {
    if (s.camStream !== st || !enEstudio() || document.hidden || !st.getAudioTracks().includes(pista)) return;
    reconectarMic(st);
  }, 2000));
}
async function reconectarMic(st){
  if (voz.ocupado) return true;
  voz.ocupado = true;
  try {
    st.getAudioTracks().forEach(t => t.stop());
    const n = (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: A.eco, noiseSuppression: A.ruido, autoGainControl: true } })).getAudioTracks()[0];
    if (s.camStream !== st){ n.stop(); return true; }
    st.getAudioTracks().forEach(t => st.removeTrack(t));
    st.addTrack(n); s.faltaMic = false; vigilarMic(st, n); conectarMic();
    return true;
  } catch (e){ s.faltaMic = true; return false; }
  finally { voz.ocupado = false; }
}
function pararCamara(){
  if (s.camStream) s.camStream.getTracks().forEach(t => t.stop());
  s.camStream = null;
}
// iPhone a veces pausa la cámara sin avisar
cam.addEventListener('pause', () => { if (s.camStream && enEstudio() && !document.hidden) cam.play().catch(() => {}); });

/* Última imagen buena de la cámara. Se dibuja siempre desde esta copia: si el celular se salta un cuadro o
   la cámara se está reabriendo, se queda la imagen anterior en vez de parpadear en negro. */
const foto = { c: document.createElement('canvas'), x: null, hay: false, n: 0, facing: null };
foto.x = foto.c.getContext('2d');
// Cómo venía la cámara la primera vez (lente, zoom y forma), por cámara y por posición del teléfono
const refs = {};
function refCam(){
  const o = screen.orientation && screen.orientation.type, acostado = o ? o.startsWith('landscape') : Math.abs(window.orientation || 0) === 90;
  const k = A.facing + acostado;
  return refs[k] || (refs[k] = {});
}
const otraForma = (a, b) => Math.abs(Math.log(a / b)) > 0.03;
// Después de una llamada o un bloqueo, el iPhone puede devolver la cámara con otra forma (recortada o girada) y te
// ves muy cerca. Esa imagen no se muestra: se reabre la cámara. Si insiste, dibujarCam compensa el acercamiento.
const forma = { intentos: 0, t: null, vista: 0, veces: 0 };
function arreglarForma(){
  if (forma.t || camAbriendo) return;
  forma.t = setTimeout(() => {
    forma.t = null;
    const ref = refCam();
    if (!enEstudio() || document.hidden || !cam.videoWidth || !ref.ar || !otraForma(cam.videoWidth / cam.videoHeight, ref.ar)) return;
    forma.intentos++; abrirCamara().catch(() => {});
  }, 500);
}
function camCuadro(){
  const w = cam.videoWidth, h = cam.videoHeight;
  if (!s.camStream || cam.readyState < 2 || !w || !h) return foto.hay;
  const tv = s.camStream.getVideoTracks()[0];
  if (foto.hay && (!tv || tv.muted || tv.readyState === 'ended')) return true;
  const ref = refCam(), ar = w / h;
  if (!ref.ar){
    // La forma normal se toma cuando lleva un segundo estable (los primeros cuadros a veces llegan girados)
    if (forma.vista && !otraForma(ar, forma.vista)) forma.veces++; else { forma.vista = ar; forma.veces = 0; }
    if (forma.veces >= 30) ref.ar = ar;
  }
  else if (otraForma(ar, ref.ar) && forma.intentos < 2){ arreglarForma(); return foto.hay; }
  if (foto.c.width !== w || foto.c.height !== h){ foto.c.width = w; foto.c.height = h; }
  foto.x.drawImage(cam, 0, 0, w, h);
  foto.hay = true; foto.n++;
  return true;
}
function audioBase(){
  if (s.audio) return s.audio;
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  const dest = ac.createMediaStreamDestination();
  // Video: baja (baja) mientras hablas; de ahí va a la grabación y, con su propio volumen, al parlante
  const baja = ac.createGain(), vidGain = ac.createGain(), parlante = ac.createGain();
  ac.createMediaElementSource(vid).connect(baja); baja.connect(vidGain);
  vidGain.connect(dest); vidGain.connect(parlante); parlante.connect(ac.destination);
  // Tu voz: sin retumbos, con su volumen y emparejada para que lo que dices bajito también se oiga
  const graves = ac.createBiquadFilter(); graves.type = 'highpass'; graves.frequency.value = 85;
  const micGain = ac.createGain(), nivelar = ac.createDynamicsCompressor();
  nivelar.threshold.value = -26; nivelar.knee.value = 12; nivelar.ratio.value = 4; nivelar.attack.value = 0.005; nivelar.release.value = 0.2;
  graves.connect(micGain); micGain.connect(nivelar); nivelar.connect(dest);
  const medidor = ac.createAnalyser(); medidor.fftSize = 512; micGain.connect(medidor);
  // Para saber si hablas: el micrófono tal como llega, comparado con lo que sale por el parlante
  const oidoMic = ac.createAnalyser(), oidoVid = ac.createAnalyser(); oidoMic.fftSize = oidoVid.fftSize = 2048;
  parlante.connect(oidoVid);
  s.audio = { ac, dest, baja, vidGain, parlante, graves, micGain, medidor, oidoMic, oidoVid, muestras: new Float32Array(2048), datos: new Uint8Array(512), micSrc: null };
  aplicarVolumen();
  return s.audio;
}
function aplicarVolumen(){
  if (!s.audio) return;
  s.audio.vidGain.gain.value = A.volVideo / 100;
  s.audio.micGain.gain.value = A.volVoz / 100;
  s.audio.parlante.gain.value = A.volParlante / 100;
}
// Tu voz primero: mientras hablas, el video baja, y vuelve cuando te callas. El micrófono también oye el parlante,
// así que se aprende cuánto se cuela (fuga) y solo cuenta como voz lo que pasa claramente de ahí.
const voz = { mic: 0, vid: 0, fuga: 0.3, hasta: 0, hablando: false, mudoDesde: 0, vivo: false, intentos: 0, ultimo: 0, ocupado: false };
function nivel(an){
  const d = s.audio.muestras; an.getFloatTimeDomainData(d);
  let t = 0; for (let i = 0; i < d.length; i++) t += d[i] * d[i];
  return Math.sqrt(t / d.length);
}
function vigilarVoz(){
  const a = s.audio;
  if (!a || !enEstudio() || document.hidden || a.ac.state !== 'running') { voz.mudoDesde = 0; return; }
  const ahora = performance.now(), mic = a.micSrc ? nivel(a.oidoMic) : 0, v = nivel(a.oidoVid);
  // El sonido del parlante tarda en volver por el micrófono: se recuerda el nivel un momento
  voz.vid = Math.max(v, voz.vid * 0.85); voz.mic = Math.max(mic, voz.mic * 0.7);
  if (voz.vid > 0.01){
    const r = voz.mic / voz.vid;
    voz.fuga = r < voz.fuga ? voz.fuga + (r - voz.fuga) * 0.15 : Math.min(2, voz.fuga * 1.003);
  }
  if (mic > 0.012 + voz.fuga * voz.vid * 2) voz.hasta = ahora + 700;
  const hablando = A.prioridad && ahora < voz.hasta;
  if (hablando !== voz.hablando){
    voz.hablando = hablando;
    a.baja.gain.setTargetAtTime(hablando ? 0.3 : 1, a.ac.currentTime, hablando ? 0.05 : 0.3);
  }
  // Micrófono mudo mientras grabas (silencio total o cortado por el celular): se reconecta solo
  if (!s.rec || !s.camStream || camAbriendo || voz.ocupado){ voz.mudoDesde = 0; if (!s.rec) voz.intentos = 0; return; }
  if (mic > 0) voz.vivo = true;
  const p = s.camStream.getAudioTracks()[0], cortado = !p || p.muted || p.readyState !== 'live';
  if (p && !p.muted && p.readyState === 'live' && mic > 0){ voz.mudoDesde = 0; return; }
  if (!voz.mudoDesde){ voz.mudoDesde = ahora; return; }
  // Si ya se te oyó y no está cortado, un silencio total puede ser solo que estás callado: se espera más
  if (ahora - voz.mudoDesde > (cortado || !voz.vivo ? 2000 : 12000) && ahora - voz.ultimo > 5000 && voz.intentos < 3){
    voz.intentos++; voz.ultimo = ahora; voz.mudoDesde = 0;
    reconectarMic(s.camStream).then(ok => {
      if (!ok || voz.intentos === 3) toast('⚠ No se está oyendo tu micrófono. Termina la grabación, cierra otras apps que lo usen y abre la app otra vez.', 7000);
    });
  }
}
setInterval(vigilarVoz, 50);
function conectarMic(){
  const a = audioBase(); voz.vivo = false;
  if (a.micSrc){ try { a.micSrc.disconnect(); } catch (e){} a.micSrc = null; }
  if (s.camStream && s.camStream.getAudioTracks().length){
    a.micSrc = a.ac.createMediaStreamSource(new MediaStream(s.camStream.getAudioTracks()));
    a.micSrc.connect(a.graves); a.micSrc.connect(a.oidoMic);
  }
}
// iPhone deja el audio "suspendido" o "interrumpido" al salir de la app, con una llamada o al bloquear la
// pantalla. Mientras no se reactiva, el video no avanza (por eso a veces había que cerrar toda la app).
async function despertarAudio(){
  const a = audioBase();
  if (a.ac.state !== 'running'){ try { await Promise.race([a.ac.resume(), new Promise(ok => setTimeout(ok, 800))]); } catch (e){} }
}
// Cualquier toque reactiva el audio si quedó dormido
document.addEventListener('pointerdown', () => { if (s.audio && s.audio.ac.state !== 'running') s.audio.ac.resume().catch(() => {}); }, true);

// La pantalla no se apaga mientras estás en el estudio
async function pantallaEncendida(si){
  try {
    if (si && 'wakeLock' in navigator && !s.wake){ s.wake = await navigator.wakeLock.request('screen'); s.wake.onrelease = () => { s.wake = null; }; }
    else if (!si && s.wake){ await s.wake.release(); s.wake = null; }
  } catch (e){}
}

/* ---------------- Recorte de tu silueta (para poner un fondo detrás de ti) ---------------- */
// Modelo de MediaPipe: se descarga la primera vez que eliges un fondo y luego queda guardado.
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const SEG_MODELO = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';
const seg = { estado: 'off', obj: null, mask: null, mctx: null, img: null, prev: null,
  persona: document.createElement('canvas'), pctx: null, ultimoT: -1, ultimo: 0, hay: false };
seg.pctx = seg.persona.getContext('2d');
seg.chica = document.createElement('canvas'); seg.cctx = seg.chica.getContext('2d', { willReadFrequently: false });
function segAviso(txt, error){
  const e = $('segEstado'); e.hidden = !txt; e.textContent = txt || ''; e.classList.toggle('err', !!error);
}
async function asegurarSeg(){
  if (seg.estado === 'cargando' || seg.estado === 'listo') return;
  seg.estado = 'cargando'; segAviso('Preparando el recorte de tu silueta…');
  try {
    const mp = await import(MP + '/vision_bundle.mjs');
    const archivos = await mp.FilesetResolver.forVisionTasks(MP + '/wasm');
    const op = d => ({ baseOptions: { modelAssetPath: SEG_MODELO, delegate: d }, runningMode: 'VIDEO', outputCategoryMask: false, outputConfidenceMasks: true });
    try { seg.obj = await mp.ImageSegmenter.createFromOptions(archivos, op('GPU')); }
    catch (e){ seg.obj = await mp.ImageSegmenter.createFromOptions(archivos, op('CPU')); }
    seg.estado = 'listo'; segAviso('');
  } catch (e){
    seg.estado = 'error';
    segAviso('No se pudo preparar el recorte. Revisa tu internet y vuelve a elegir el fondo.', true);
  }
}
function actualizarPersona(){
  if (seg.estado !== 'listo' || !foto.hay) return false;
  const ahora = performance.now();
  if (ahora - seg.ultimo < 60 || foto.n === seg.ultimoT) return seg.hay;   // unas 18 veces por segundo
  seg.ultimoT = foto.n; seg.ultimo = ahora;
  const cw = foto.c.width, ch = foto.c.height;
  // Se analiza una copia pequeña de la cámara: mucho más liviano para el celular
  const k = Math.min(1, 384 / Math.max(cw, ch)), ew = Math.round(cw * k), eh = Math.round(ch * k);
  if (seg.chica.width !== ew || seg.chica.height !== eh){ seg.chica.width = ew; seg.chica.height = eh; }
  seg.cctx.drawImage(foto.c, 0, 0, ew, eh);
  try {
    seg.obj.segmentForVideo(seg.chica, ahora, res => {
      const ms = res.confidenceMasks; if (!ms || !ms.length) return;
      const m = ms[0], mw = m.width, mh = m.height, d = m.getAsFloat32Array();
      const fondoPrimero = ms.length > 1;
      if (!seg.mask || seg.mask.width !== mw || seg.mask.height !== mh){
        seg.mask = document.createElement('canvas'); seg.mask.width = mw; seg.mask.height = mh;
        seg.mctx = seg.mask.getContext('2d'); seg.img = seg.mctx.createImageData(mw, mh); seg.prev = new Float32Array(mw * mh);
      }
      const px = seg.img.data, prev = seg.prev;
      for (let i = 0, j = 3; i < d.length; i++, j += 4){
        let v = fondoPrimero ? 1 - d[i] : d[i];
        v = prev[i] * 0.35 + v * 0.65; prev[i] = v;           // suaviza el parpadeo del borde
        v = (v - 0.3) / 0.45; px[j] = v <= 0 ? 0 : v >= 1 ? 255 : v * 255;
      }
      seg.mctx.putImageData(seg.img, 0, 0);
      if (seg.persona.width !== cw || seg.persona.height !== ch){ seg.persona.width = cw; seg.persona.height = ch; }
      const p = seg.pctx;
      p.globalCompositeOperation = 'copy'; p.drawImage(foto.c, 0, 0, cw, ch);
      p.globalCompositeOperation = 'destination-in'; p.imageSmoothingEnabled = true; p.drawImage(seg.mask, 0, 0, cw, ch);
      p.globalCompositeOperation = 'source-over';
      seg.hay = true;
    });
  } catch (e){ /* un cuadro que falla no detiene nada */ }
  return seg.hay;
}

/* ---------------- Dibujo ---------------- */
// Dibuja src (recortado a sx,sy,sw,sh) dentro del rectángulo. 'llenar' recorta para llenar; 'entero' lo deja completo.
function encuadre(src, sx, sy, sw, sh, rx, ry, rw, rh, t, espejo, modo, escala = 1, libre = false){
  if (!sw || !sh || rw <= 0 || rh <= 0) return;
  const base = modo === 'entero' ? Math.min(rw / sw, rh / sh) : Math.max(rw / sw, rh / sh);
  const k = base * t.z * escala, dw = sw * k, dh = sh * k;
  const mx = Math.abs(dw - rw) / 2, my = Math.abs(dh - rh) / 2;
  if (libre){ t.x = moverLibre(t.x, mx, (dw + rw) / 2 - Math.min(dw, rw) * 0.2); t.y = moverLibre(t.y, my, (dh + rh) / 2 - Math.min(dh, rh) * 0.2); }
  else { t.x = limitar(t.x, -mx, mx); t.y = limitar(t.y, -my, my); }
  const dx = rx + (rw - dw) / 2 + t.x, dy = ry + (rh - dh) / 2 + t.y;
  ctx.save();
  ctx.beginPath(); ctx.rect(rx, ry, rw, rh); ctx.clip();
  if (espejo){ ctx.translate(rx * 2 + rw, 0); ctx.scale(-1, 1); }
  ctx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
  ctx.restore();
}
// El video se mueve hacia cualquier lado; siempre queda visible al menos una quinta parte para poder agarrarlo.
// Cerca del borde se pega solo, para que no quede una rendija sin querer.
function moverLibre(v, borde, tope){
  const a = Math.abs(v), sg = v < 0 ? -1 : 1;
  if (a > borde && a < borde + 45) return borde * sg;
  return Math.min(a, Math.max(borde, tope)) * sg;
}
function cubrir(el, rx, ry, rw, rh){
  const [w, h] = tamDe(el); if (!w || !h) return;
  encuadre(el, 0, 0, w, h, rx, ry, rw, rh, { z: 1, x: 0, y: 0 }, false, 'llenar');
}
// Desenfoque que funciona en cualquier navegador: se achica mucho la imagen y se vuelve a estirar
const borr = document.createElement('canvas'), bctx = borr.getContext('2d');
function borroso(src, sx, sy, sw, sh, rx, ry, rw, rh, espejo, oscurecer = 0.3){
  if (!sw || !sh) return;
  const tw = Math.max(6, Math.round(rw / 28)), th = Math.max(6, Math.round(rh / 28));
  if (borr.width !== tw || borr.height !== th){ borr.width = tw; borr.height = th; }
  const k = Math.max(tw / sw, th / sh);
  bctx.imageSmoothingEnabled = true;
  bctx.drawImage(src, sx, sy, sw, sh, (tw - sw * k) / 2, (th - sh * k) / 2, sw * k, sh * k);
  ctx.save();
  ctx.beginPath(); ctx.rect(rx, ry, rw, rh); ctx.clip();
  if (espejo){ ctx.translate(rx * 2 + rw, 0); ctx.scale(-1, 1); }
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(borr, rx, ry, rw, rh);
  ctx.restore();
  if (oscurecer){ ctx.fillStyle = `rgba(0,0,0,${oscurecer})`; ctx.fillRect(rx, ry, rw, rh); }
}
// Fondos listos (degradados)
const DEGRADADOS = { grafito: ['#3a3733', '#0d0d0e'], dorado: ['#8a6c34', '#1a1408'], noche: ['#2c4170', '#07090f'] };
const degCache = {};
function degradado(nombre){
  if (degCache[nombre]) return degCache[nombre];
  const c = document.createElement('canvas'); c.width = 540; c.height = 960;
  const g = c.getContext('2d'), [a, b] = DEGRADADOS[nombre];
  const r = g.createRadialGradient(270, 330, 20, 270, 420, 820);
  r.addColorStop(0, a); r.addColorStop(1, b);
  g.fillStyle = r; g.fillRect(0, 0, 540, 960);
  return degCache[nombre] = c;
}

function dibujarVideo(x, y, w, h){
  const vw = vid.videoWidth, vh = vid.videoHeight; if (!vw) return;
  const m = s.marcoV, sx = vw * m.x, sw = vw * m.w, sy = vh * m.y, sh = vh * m.h;
  if (A.vFondo === 'lleno'){
    // Si lo moviste y ya no tapa todo su espacio, lo que sobra se rellena con el mismo video borroso
    const k = Math.max(w / sw, h / sh) * s.vT.z;
    if (Math.abs(s.vT.x) > (sw * k - w) / 2 + 0.5 || Math.abs(s.vT.y) > (sh * k - h) / 2 + 0.5) borroso(vid, sx, sy, sw, sh, x, y, w, h, false, 0.25);
    encuadre(vid, sx, sy, sw, sh, x, y, w, h, s.vT, false, 'llenar', 1, true); return;
  }
  if (A.vFondo === 'desenfocado') borroso(vid, sx, sy, sw, sh, x, y, w, h, false, 0.25);
  else if (A.vFondo === 'imagen' && extras.fondoVideo && extras.fondoVideo.ok) cubrir(extras.fondoVideo.el, x, y, w, h);
  else { ctx.fillStyle = '#000'; ctx.fillRect(x, y, w, h); }
  encuadre(vid, sx, sy, sw, sh, x, y, w, h, s.vT, false, 'entero', A.vTam / 100, true);
}
function fondoCam(x, y, w, h){
  const f = A.fondo;
  if (f === 'desenfocado') borroso(foto.c, 0, 0, foto.c.width, foto.c.height, x, y, w, h, A.espejo, 0.1);
  else if (DEGRADADOS[f]) cubrir(degradado(f), x, y, w, h);
  else if (f === 'galeria' && extras.fondoCam && extras.fondoCam.ok) cubrir(extras.fondoCam.el, x, y, w, h);
  else { ctx.fillStyle = '#000'; ctx.fillRect(x, y, w, h); }
}
// Cuánto se amplía una imagen de forma ar para llenar un espacio, comparado con verla entera
const ampliacion = (ar, w, h) => Math.max(ar * h / w, w / h / ar);
// Encuadre con el que se dibujó: se calcula aparte para no cambiar nunca el zoom que tú elegiste
const uCam = { z: 1, x: 0, y: 0 };
function dibujarCam(x, y, w, h, t){
  const cw = foto.c.width, ch = foto.c.height; if (h <= 0) return;
  const ar = cw / ch, ref = refCam().ar || ar;
  // Si la cámara volvió con otra forma, se aleja lo necesario para que no te veas más cerca que antes
  const comp = otraForma(ar, ref) ? Math.min(1, ampliacion(ref, w, h) / ampliacion(ar, w, h)) : 1;
  // Se puede alejar hasta verte completo; lo que sobra se rellena con tu misma imagen desenfocada
  const zMin = 1 / ampliacion(ar, w, h);
  uCam.z = Math.max(t.z * comp, zMin); uCam.x = t.x; uCam.y = t.y;
  const conFondo = A.fondo !== 'ninguno' && actualizarPersona();
  if (!conFondo && uCam.z < 0.999) borroso(foto.c, 0, 0, cw, ch, x, y, w, h, A.espejo, 0.2);
  if (conFondo){
    fondoCam(x, y, w, h);
    encuadre(seg.persona, 0, 0, seg.persona.width, seg.persona.height, x, y, w, h, uCam, A.espejo, 'llenar');
  } else {
    encuadre(foto.c, 0, 0, cw, ch, x, y, w, h, uCam, A.espejo, 'llenar');
  }
  if (gesto && gesto.t === t){ t.z = uCam.z / comp; t.x = uCam.x; t.y = uCam.y; }
}
// Lo más lejos que se puede poner tu cámara ahora mismo
function zMinCam(){
  const h = s.topH > 20 ? H - s.topH : H, ar = refCam().ar;
  return ar ? 1 / ampliacion(ar, W, h) : 0.3;
}
// Mientras el video aparece o se va, tu encuadre pasa suave del de "tú solo" al de pantalla dividida
const camTmp = { z: 1, x: 0, y: 0 };
function camT(th){
  const f = A.split > 0 ? th / (A.split * H) : 0;
  if (f <= 0.001) return A.cF;
  if (f >= 0.999) return A.cT;
  camTmp.z = A.cF.z + (A.cT.z - A.cF.z) * f;
  camTmp.x = A.cF.x + (A.cT.x - A.cF.x) * f;
  camTmp.y = A.cF.y + (A.cT.y - A.cF.y) * f;
  return camTmp;
}
function altoMeta(){
  if (!s.hasVideo || s.ended) return 0;
  if (!vid.paused) return A.split * H;
  return s.solo ? 0 : A.split * H;
}

/* Marca de agua */
function dibujarMarca(){
  const m = A.marca; if (!m.on) return;
  const pad = 56;
  let w, h, dibuja;
  if (m.tipo === 'logo'){
    const l = extras.logo; if (!l || !l.ok) return;
    const [iw, ih] = tamDe(l.el); if (!iw) return;
    w = W * m.tam / 100; h = w * ih / iw;
    dibuja = (x, y) => ctx.drawImage(l.el, x, y, w, h);
  } else {
    const txt = (m.texto || '').trim(); if (!txt) return;
    const fs = Math.round(18 + m.tam * 2);
    ctx.font = `800 ${fs}px Manrope, system-ui, sans-serif`;
    const tw = ctx.measureText(txt).width, cx = m.estilo === 'caja' ? fs * 0.5 : 0, cy = m.estilo === 'caja' ? fs * 0.3 : 0;
    w = tw + cx * 2; h = fs * 1.25 + cy * 2;
    dibuja = (x, y) => {
      ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      const ty = y + h / 2;
      if (m.estilo === 'caja'){ ctx.fillStyle = 'rgba(0,0,0,.6)'; redondeado(x, y, w, h, fs * 0.3); ctx.fill(); }
      if (m.estilo === 'contorno'){ ctx.lineJoin = 'round'; ctx.lineWidth = fs * 0.16; ctx.strokeStyle = '#000'; ctx.strokeText(txt, x + cx, ty); }
      if (m.estilo === 'sombra'){ ctx.shadowColor = 'rgba(0,0,0,.75)'; ctx.shadowBlur = fs * 0.25; ctx.shadowOffsetY = fs * 0.06; }
      ctx.fillStyle = '#fff'; ctx.fillText(txt, x + cx, ty);
    };
  }
  const p = m.pos;
  const x = p.endsWith('l') ? pad : p.endsWith('r') ? W - pad - w : (W - w) / 2;
  const y = p.startsWith('t') ? pad + 40 : p.startsWith('b') ? H - pad - h - 40 : (H - h) / 2;
  ctx.save(); ctx.globalAlpha = m.op / 100; dibuja(x, y); ctx.restore();
}
function redondeado(x, y, w, h, r){
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/* Subtítulos en vivo */
function dibujarSubs(camY, camH){
  if (!s.sub || Date.now() > s.sub.hasta) return;
  const fs = 62, maxW = W - 150;
  ctx.save();
  ctx.font = `800 ${fs}px Manrope, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const palabras = s.sub.texto.split(/\s+/), lineas = [];
  let l = '';
  for (const p of palabras){
    const prueba = l ? l + ' ' + p : p;
    if (ctx.measureText(prueba).width > maxW && l){ lineas.push(l); l = p; } else l = prueba;
  }
  if (l) lineas.push(l);
  const ver = lineas.slice(-2), lh = fs * 1.18;
  const base = camY + camH * 0.8 - (ver.length - 1) * lh / 2;
  const est = A.subs.estilo;
  ver.forEach((t, i) => {
    const y = base + i * lh;
    if (est === 'caja'){
      const tw = ctx.measureText(t).width + 40;
      ctx.fillStyle = 'rgba(0,0,0,.72)'; redondeado(W / 2 - tw / 2, y - lh / 2, tw, lh, 14); ctx.fill();
    } else { ctx.lineJoin = 'round'; ctx.lineWidth = 12; ctx.strokeStyle = '#000'; ctx.strokeText(t, W / 2, y); }
    ctx.fillStyle = est === 'amarillo' ? '#ffd83a' : '#fff'; ctx.fillText(t, W / 2, y);
  });
  ctx.restore();
}

let arrastrandoBarra = false, ultimoSeg = -1, ultimoRec = -1, ultimoCuadro = 0, ultimaBarra = 0;
// 30 cuadros por segundo: igual que la cámara y la grabación. Dibujar a 60 o 120 (pantallas rápidas)
// solo gastaba batería y hacía que todo se sintiera lento.
function dibujar(ahora){
  requestAnimationFrame(dibujar);
  if (!enEstudio() || document.hidden) return;   // en el inicio o en el visor no se dibuja nada
  if (ahora - ultimoCuadro < 1000 / 30 - 3) return;
  ultimoCuadro = ahora;
  const meta = altoMeta();
  s.topH += (meta - s.topH) * 0.22;
  if (Math.abs(meta - s.topH) < 1) s.topH = meta;
  const th = Math.round(s.topH);
  const vy = A.arriba ? H - th : 0, cy = A.arriba ? 0 : th, ch = H - th;

  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  if (th > 0 && s.hasVideo) dibujarVideo(0, vy, W, th);
  if (camCuadro()) dibujarCam(0, cy, W, ch, camT(th));
  if (th > 4 && th < H - 4){ ctx.fillStyle = '#ffffff'; ctx.fillRect(0, (A.arriba ? H - th : th) - 2, W, 4); }
  dibujarSubs(cy, ch);
  dibujarMarca();

  // Lo de la pantalla (fuera del lienzo) se toca solo cuando cambia: tocarlo en cada cuadro traba al celular
  if (s.rec){ const sr = ((Date.now() - s.recStart) / 1000) | 0; if (sr !== ultimoRec){ ultimoRec = sr; $('tiempo').textContent = fmt(sr); } }
  if (s.hasVideo && vid.duration){
    if (!arrastrandoBarra && !buscando && ahora - ultimaBarra > 200){ ultimaBarra = ahora; barra.value = Math.round(vid.currentTime / vid.duration * 1000); }
    const sg = vid.currentTime | 0;
    if (sg !== ultimoSeg){ ultimoSeg = sg; $('tAct').textContent = fmt(vid.currentTime); $('tDur').textContent = fmt(vid.duration); }
  }
  medirMic();
}
function medirMic(){
  if (!s.audio || $('hoja').hidden || tabActual !== 'sonido') return;
  const a = s.audio; a.medidor.getByteTimeDomainData(a.datos);
  let pico = 0; for (const v of a.datos) pico = Math.max(pico, Math.abs(v - 128));
  const n = Math.min(1, pico / 110), m = $('medidor');
  m.style.width = (n * 100) + '%';
  m.style.background = n > 0.92 ? '#ff5c5c' : n > 0.7 ? '#e9cb5a' : '#5fd38d';
}

/* ---------------- Gestos: mover, zoom y línea del medio ---------------- */
const dedos = new Map();
let gesto = null, ultimoToque = 0;
function aLienzo(e){
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
}
function zonaEn(p){
  const th = s.topH;
  if (th <= 20) return 'cam';
  const linea = A.arriba ? H - th : th;
  if (Math.abs(p.y - linea) < 70) return 'linea';
  return (A.arriba ? p.y > H - th : p.y < th) ? 'video' : 'cam';
}
const camActual = () => s.topH > 20 ? A.cT : A.cF;
function iniciarGesto(){
  const pts = [...dedos.values()];
  const zona = gesto ? gesto.zona : zonaEn(pts[0]);
  const t = zona === 'video' ? s.vT : camActual();
  if (t !== s.vT && foto.hay){ t.x = uCam.x; t.y = uCam.y; }   // desde donde se ve ahora
  gesto = { zona, t, z0: t.z, x0: t.x, y0: t.y, c0: centro(pts), d0: dist(pts) };
}
const centro = p => p.length > 1 ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 } : p[0];
const dist = p => p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;

cv.addEventListener('pointerdown', e => {
  if (!s.camStream && !camAbriendo) abrirCamara().catch(() => {});
  cv.setPointerCapture(e.pointerId);
  dedos.set(e.pointerId, aLienzo(e));
  if (dedos.size === 1){
    gesto = null;
    const ahora = Date.now();
    if (ahora - ultimoToque < 300){
      const z = zonaEn(aLienzo(e));
      if (z === 'video') s.vT = { z: 1, x: 0, y: 0 };
      if (z === 'cam'){ if (s.topH > 20) A.cT = { z: 1, x: 0, y: 0 }; else A.cF = { z: zoomSolo(A.soloEncuadre), x: 0, y: 0 }; }
      if (z === 'linea') A.split = 0.5;
      guardar(); pintarControles();
    }
    ultimoToque = ahora;
  }
  iniciarGesto();
});
cv.addEventListener('pointermove', e => {
  if (!dedos.has(e.pointerId) || !gesto) return;
  dedos.set(e.pointerId, aLienzo(e));
  const pts = [...dedos.values()], c = centro(pts);
  if (gesto.zona === 'linea'){
    A.split = limitar(A.arriba ? 1 - c.y / H : c.y / H, 0.2, 0.8); s.topH = A.split * H; return;
  }
  const t = gesto.t, esVideo = t === s.vT;
  const zMin = esVideo ? (A.vFondo === 'lleno' ? 1 : 0.5) : 0.3;
  if (pts.length > 1 && gesto.d0) t.z = limitar(gesto.z0 * dist(pts) / gesto.d0, zMin, esVideo ? 5 : 6);
  const espejo = !esVideo && A.espejo ? -1 : 1;
  t.x = gesto.x0 + (c.x - gesto.c0.x) * espejo; t.y = gesto.y0 + (c.y - gesto.c0.y);
});
const soltar = e => {
  dedos.delete(e.pointerId);
  if (dedos.size) iniciarGesto(); else { gesto = null; guardar(); pintarControles(); }
};
cv.addEventListener('pointerup', soltar);
cv.addEventListener('pointercancel', soltar);

/* ---------------- Video que comentas ---------------- */
function cargarVideo(f){
  s.vidBlob = f;
  ponerFuente();
  s.hasVideo = true; s.ended = false; s.solo = false; s.vT = { z: 1, x: 0, y: 0 }; s.marcoV = { x: 0, y: 0, w: 1, h: 1 }; ocultarFin();
  audioBase();
  actualizar();
}
// Pone (o vuelve a poner) el archivo en el reproductor. Si el celular lo "pierde", se recarga sin cerrar la app.
function ponerFuente(){
  if (vid.src) URL.revokeObjectURL(vid.src);
  vid.src = URL.createObjectURL(s.vidBlob);
  vid.onloadedmetadata = () => { if (vid.currentTime < 0.01) vid.currentTime = 0.01; };
  vid.load();
}
function listoPara(ev, ms){
  return new Promise(ok => {
    const f = () => { clearTimeout(t); vid.removeEventListener(ev, f); ok(); };
    const t = setTimeout(f, ms); vid.addEventListener(ev, f);
  });
}
async function recargarVideo(){
  if (!s.vidBlob) return;
  const t = vid.currentTime || 0;
  ponerFuente();
  await listoPara('loadeddata', 3000);
  if (t > 0.05){ vid.currentTime = t; await listoPara('seeked', 1500); }
}
// El celular solo deja sonar un video si se le da play en el mismo instante del toque. Al grabar hay esperas antes
// (cámara, audio, volver al inicio), así que el permiso se toma aquí, apenas tocas.
function permisoDelToque(){
  const a = audioBase();
  if (a.ac.state !== 'running') a.ac.resume().catch(() => {});
  if (s.hasVideo && vid.paused){ const p = vid.play(); if (p) p.catch(() => {}); vid.pause(); }
}
// El audio puede decir "running" y estar trabado (iPhone, al encender el micrófono): se apaga y se vuelve a prender
async function reiniciarAudio(){
  const { ac } = audioBase();
  try { await Promise.race([ac.suspend(), espera(400)]); } catch (e){}
  await despertarAudio();
}
// Da play y comprueba que de verdad avance: a veces el celular acepta el play y deja el video quieto, o nunca responde
async function playSeguro(sigue){
  let fallo = false;
  const t0 = vid.currentTime, p = vid.play();
  if (p) p.catch(() => { fallo = true; });
  for (let i = 0; i < 30 && sigue(); i++){
    await espera(50);
    if (fallo) return false;
    if (vid.ended || (!vid.paused && !vid.seeking && vid.currentTime > t0 + 0.02)) return true;
  }
  return false;
}
// Reproduce aunque el celular se haya trabado: reactiva el audio, reintenta y, si hace falta, recarga el video.
// Devuelve false solo si no se pudo; si mientras tanto pausaste, terminaste o saliste, deja de insistir.
let turnoPlay = 0;
async function reproducir(){
  const yo = ++turnoPlay, rec = s.rec;
  const sigue = () => yo === turnoPlay && s.rec === rec && s.hasVideo && enEstudio() && !document.hidden;
  for (const arreglo of [despertarAudio, reiniciarAudio, recargarVideo]){
    await arreglo();
    if (!sigue()) return true;
    if (await playSeguro(sigue)) return true;
    if (!sigue()) return true;
  }
  vid.pause();
  return false;
}
$('archivo').onchange = e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  cargarVideo(f);
  toast('Video listo. Toca ▶ para reproducirlo.');
};
vid.onended = () => { s.ended = true; actualizar(); };
vid.onplay = vid.onpause = () => actualizar();

function quitarVideo(){
  vid.pause();
  if (vid.src) URL.revokeObjectURL(vid.src);
  vid.removeAttribute('src'); vid.load();
  s.hasVideo = false; s.ended = false; s.solo = false; s.vidBlob = null;
  actualizar();
}
$('quitar').onclick = () => {
  if (s.rec){ toast('Termina la grabación para quitar el video.'); return; }
  quitarVideo(); toast('Video quitado. Toca Video para elegir otro.');
};

let alternando = false;
async function alternarVideo(){
  if (!s.hasVideo || alternando) return;
  alternando = true;
  try {
    if (vid.paused || vid.ended){
      // Si ya terminó (o quedó pegado al final), vuelve a empezar desde el principio
      if (vid.ended || s.ended || (vid.duration && vid.currentTime >= vid.duration - 0.25)){ await alInicio(); }
      s.ended = false; s.solo = false;
      if (!await reproducir()) toast('No se pudo reproducir este video. Vuelve a elegirlo.');
    } else {
      turnoPlay++; vid.pause();
      s.solo = A.pausa === 'completa';
    }
  } finally { alternando = false; actualizar(); }
}
$('play').onclick = alternarVideo;
// Lleva el video al principio y espera a que esté listo
async function alInicio(){
  pendiente = null;
  if (vid.currentTime < 0.05 && !vid.seeking) return;
  const listo = listoPara('seeked', 1200);
  vid.currentTime = 0;
  barra.value = 0; $('tAct').textContent = fmt(0); ultimoSeg = 0;
  await listo;
}
$('solo').onclick = () => {
  if (!s.hasVideo || !vid.paused || s.ended) return;
  s.solo = !s.solo; actualizar();
};

// Ir a un momento del video.
// Botones (inicio, −5 s, +5 s): van directo, siempre, aunque el celular siga buscando el punto anterior.
// Barra arrastrada: si el celular todavía está buscando, se guarda solo el último pedido y se hace al terminar,
// así la barra responde al instante en vez de amontonar búsquedas.
let buscando = false, pendiente = null, buscandoT = null;
function irA(t, arrastre){
  if (!s.hasVideo) return;
  if (!vid.duration){ vid.addEventListener('loadedmetadata', () => irA(t), { once: true }); return; }
  t = limitar(t, 0, Math.max(0, vid.duration - 0.05));
  if (s.ended){ s.ended = false; actualizar(); }
  $('tAct').textContent = fmt(t); ultimoSeg = t | 0;
  if (!arrastrandoBarra) barra.value = Math.round(t / vid.duration * 1000);
  if (!arrastre){ pendiente = null; vid.currentTime = t; return; }
  if (buscando){ pendiente = t; return; }
  buscando = true;
  clearTimeout(buscandoT); buscandoT = setTimeout(finBusqueda, 1200);   // por si el celular nunca avisa
  if (vid.fastSeek) vid.fastSeek(t); else vid.currentTime = t;
}
function finBusqueda(){
  buscando = false; clearTimeout(buscandoT);
  if (pendiente !== null){ const p = pendiente; pendiente = null; irA(p, true); }
}
vid.addEventListener('seeked', finBusqueda);
// Salto relativo (−5 s / +5 s). Si el video ya había terminado y estaba sonando, sigue sonando desde ahí.
function saltar(seg){
  if (!s.hasVideo || !vid.duration) return;
  const base = vid.ended || s.ended ? vid.duration : vid.currentTime;
  irA(base + seg);
}
const barra = $('barra');
barra.addEventListener('pointerdown', () => { arrastrandoBarra = true; });
['pointerup', 'pointercancel', 'change'].forEach(ev => barra.addEventListener(ev, () => {
  if (!arrastrandoBarra) return;
  arrastrandoBarra = false;
  if (vid.duration) irA(barra.value / 1000 * vid.duration);   // al soltar, el cuadro exacto
}));
barra.oninput = () => { if (vid.duration) irA(barra.value / 1000 * vid.duration, true); };
$('aInicio').onclick = () => { if (!s.rec && !vid.paused) vid.pause(); irA(0); toast('Video al inicio', 1100); };
$('atras5').onclick = () => saltar(-5);
$('adelante5').onclick = () => saltar(5);
// Si el video dice que está sonando pero no avanza (pasa en iPhone después de bloquear la pantalla), se destraba solo
let vigiaT = 0, vigiaPos = -1, vigiaDesde = 0;
setInterval(() => {
  if (!enEstudio() || document.hidden || !s.hasVideo || vid.paused || vid.ended || vid.seeking) { vigiaPos = -1; return; }
  const ahora = performance.now();
  if (vid.currentTime !== vigiaPos){ vigiaPos = vid.currentTime; vigiaDesde = ahora; return; }
  if (ahora - vigiaDesde > 1800 && ahora - vigiaT > 4000){ vigiaT = ahora; despertarAudio().then(() => vid.play().catch(() => recargarVideo().then(() => vid.play()).catch(() => {}))); }
}, 700);

function actualizar(){
  const sonando = s.hasVideo && !vid.paused && !vid.ended;
  $('playIco').setAttribute('href', sonando ? '#i-pausa' : s.ended ? '#i-repetir' : '#i-play');
  $('playTxt').textContent = sonando ? 'Pausar' : (s.ended ? 'Repetir' : 'Reproducir');
  $('play').disabled = !s.hasVideo;
  $('filaVideo').hidden = !s.hasVideo;
  const enPausa = s.hasVideo && !sonando && !s.ended;
  $('solo').disabled = !enPausa;
  $('solo').classList.toggle('on', enPausa && s.solo);
  $('soloIco').setAttribute('href', enPausa && s.solo ? '#i-dividir' : '#i-solo');
  $('solo').setAttribute('aria-label', enPausa && s.solo ? 'Ver el video' : 'Salir yo solo');
  $('soloTxt').textContent = enPausa && s.solo ? 'Ver video' : 'Yo solo';
  $('quitar').disabled = !!s.rec;
  $('ladoVideo').hidden = !!s.rec; $('repetirToma').hidden = !s.rec;
  $('recortar').classList.toggle('on', s.marcoV.w < 0.995 || s.marcoV.h < 0.995);

  let aviso = '';
  if (!s.camStream && enEstudio() && !cam.srcObject) aviso = 'Abriendo la cámara…';
  else if (!s.hasVideo && !s.rec) aviso = 'Toca Video para elegir de tu galería el video que vas a comentar.';
  if (!AVISO_CAM.test($('aviso').textContent)) $('aviso').textContent = aviso;

  // Etiqueta: así sabes qué está pasando sin leer instrucciones
  let et = '';
  if (s.hasVideo && !s.rec && !sonando) et = 'Vista previa';
  if (s.rec && s.hasVideo && !sonando && !s.ended && s.solo) et = vid.currentTime < 0.2 ? 'Introducción' : 'Opinando';
  if (s.rec && s.ended) et = 'Tu conclusión';
  $('etiqueta').textContent = et; $('etiqueta').hidden = !et;

  // Riel
  $('rEspejo').classList.toggle('on', A.espejo);
  $('rLugarIco').setAttribute('href', A.arriba ? '#i-arriba' : '#i-abajo');
  $('rLugarTxt').textContent = A.arriba ? 'Yo arriba' : 'Yo abajo';
  $('rIntro').classList.toggle('on', A.intro); $('rIntro').classList.toggle('off', !A.intro);
  $('rFondo').classList.toggle('on', A.fondo !== 'ninguno');

  let pista = 'Arrastra el video o tu cámara para cualquier lado y haz zoom con los dedos. Arrastra la línea blanca para cambiar el tamaño. Doble toque restablece.';
  if (s.rec && s.hasVideo){
    pista = sonando ? 'Toca ▶ para pausar y opinar.' : s.ended ? 'Cierra con tu conclusión y toca el botón rojo para terminar.' : 'Toca ▶ para que aparezca el video.';
  } else if (s.rec) pista = 'Grabando. Toca el botón rojo para terminar.';
  if (s.rec) pista += ' ¿Te equivocaste? Toca Empezar de nuevo.';
  $('pista').textContent = pista;
}

/* ---------------- Grabación ---------------- */
function elegirFormato(){
  const op = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4',
              'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return op.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}
let empezando = false;
async function empezar(){
  if (empezando || s.rec) return;   // un segundo toque mientras arranca no abre otra grabación
  empezando = true;
  try { permisoDelToque(); await empezarToma(); }
  catch (e){
    if (s.lienzoPista && !s.rec){ s.lienzoPista.stop(); s.lienzoPista = null; }
    toast(`No se pudo empezar a grabar (${e.name || 'error'}). Cierra la app y vuelve a abrirla.`, 5000);
  } finally { empezando = false; }
}
async function empezarToma(){
  if (!window.MediaRecorder){ toast('Este teléfono no permite grabar desde el navegador. Actualiza a iOS 15 o más nuevo.'); return; }
  if (s.camStream && s.faltaMic){ try { await abrirCamara(); } catch (e){} }   // el micrófono quedó suelto por una llamada
  if (!s.camStream){ toast('Abriendo la cámara…'); try { await abrirCamara(); } catch (e){} if (!s.camStream) return; }
  await despertarAudio();
  const a = audioBase();
  if (s.hasVideo){ vid.pause(); s.ended = false; await alInicio(); }   // cada toma empieza con el video desde el principio
  if (!enEstudio()) return;
  if (s.lienzoPista) s.lienzoPista.stop();   // la captura anterior se cierra: dejarlas abiertas volvía lenta la app
  s.lienzoPista = cv.captureStream(30).getVideoTracks()[0];
  const stream = new MediaStream([s.lienzoPista, ...a.dest.stream.getAudioTracks()]);
  const mime = elegirFormato();
  let rec;
  try { rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 192_000 }); }
  catch (e){ rec = new MediaRecorder(stream); }
  const tipo = rec.mimeType || mime || 'video/mp4';
  s.saver = await Almacen.nueva(tipo.includes('webm') ? 'webm' : 'mp4', tipo);
  const saver = s.saver;
  rec.ondataavailable = ev => { if (ev.data && ev.data.size) saver.agregar(ev.data); };
  rec.onstop = async () => {
    if (rec.descartar) return;   // "Empezar de nuevo": esta toma no se guarda
    const id = await saver.terminar().catch(() => false);
    if (id){ ultimaToma = id; if (enEstudio() && !s.rec) mostrarFin(); else toast('Grabación guardada ✔ Está en Tus grabaciones.'); }
    else toast('No se pudo guardar la grabación.');
    cargarLista();
  };
  rec.start(1000);
  s.rec = rec; s.recStart = Date.now();
  ocultarFin();
  if (s.hasVideo){
    if (A.intro){ vid.pause(); s.solo = true; }           // empiezas tú en pantalla completa
    else {                                                // sin introducción: el video arranca de una vez
      s.solo = false;
      reproducir().then(ok => { if (!ok) toast('El celular no dejó arrancar el video. Toca ▶ para intentarlo otra vez.', 5000); });
    }
  }
  $('grabar').classList.add('on'); $('grabar').setAttribute('aria-label', 'Terminar grabación');
  $('rec').hidden = false; $('estudio').classList.add('grabando');
  actualizar();
}
function detener(descartar){
  if (!s.rec) return;
  s.rec.descartar = !!descartar;
  s.rec.stop(); s.rec = null; vid.pause(); s.solo = false;
  // El video vuelve al principio: al tocar ▶ otra vez empieza desde el inicio
  if (s.hasVideo){ s.ended = false; pendiente = null; try { vid.currentTime = 0; } catch (e){} }
  if (s.lienzoPista){ s.lienzoPista.stop(); s.lienzoPista = null; }
  repetirListo(false);
  $('grabar').classList.remove('on'); $('grabar').setAttribute('aria-label', 'Grabar');
  $('rec').hidden = true; $('estudio').classList.remove('grabando');
  actualizar();
}
$('grabar').onclick = () => s.rec ? detener() : empezar();

// "Empezar de nuevo" mientras grabas: el primer toque pide confirmar; el segundo borra la toma y vuelve a empezar
let repetirT = null;
function repetirListo(si){
  clearTimeout(repetirT);
  $('repetirToma').classList.toggle('confirmar', si);
  $('repetirTxt').textContent = si ? '¿Seguro? Toca otra vez' : 'Empezar de nuevo';
  if (si) repetirT = setTimeout(() => repetirListo(false), 3000);
}
$('repetirToma').onclick = async () => {
  if (!s.rec) return;
  if (!$('repetirToma').classList.contains('confirmar')){ repetirListo(true); return; }
  detener(true);
  toast('Toma descartada. Empezamos otra vez.', 1600);
  await empezar();
};

// Tarjeta al terminar: ver, borrar o grabar otra vez
let ultimaToma = null;
function mostrarFin(){ $('fin').hidden = false; }
function ocultarFin(){ $('fin').hidden = true; }
$('finCerrar').onclick = ocultarFin;
$('finEditar').onclick = async () => {
  ocultarFin();
  let t = tomas.find(x => x.id === ultimaToma);
  if (!t){ await cargarLista(); t = tomas.find(x => x.id === ultimaToma); }
  if (!t) return;
  salirEstudio(); abrirEditor(t);
};
$('finOtra').onclick = () => { ocultarFin(); empezar(); };
$('finVer').onclick = async () => {
  ocultarFin();
  let t = tomas.find(x => x.id === ultimaToma);
  if (!t){ await cargarLista(); t = tomas.find(x => x.id === ultimaToma); }
  if (!t) return;
  salirEstudio(); abrirVisor(t);
};
$('finBorrar').onclick = async () => {
  if (!ultimaToma) return;
  await Almacen.borrar({ id: ultimaToma }).catch(() => {});
  ultimaToma = null; ocultarFin(); cargarLista();
  irA(0); s.ended = false; actualizar();
  toast('Toma borrada. Toca el botón rojo para grabar otra.', 2200);
};

/* ---------------- Almacenamiento en el teléfono (IndexedDB) ---------------- */
// Pide que el navegador no borre las grabaciones para liberar espacio
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
let urls = [];
const db = new Promise((ok, mal) => {
  const r = indexedDB.open('estudio-movil', 2);
  r.onupgradeneeded = () => {
    const d = r.result;
    if (!d.objectStoreNames.contains('tomas')) d.createObjectStore('tomas', { keyPath: 'id' });
    if (!d.objectStoreNames.contains('archivos')) d.createObjectStore('archivos');
  };
  r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error);
});
const tx = async (almacen, modo, fn) => { const d = await db; return new Promise((ok, mal) => {
  const t = d.transaction(almacen, modo), q = fn(t.objectStore(almacen));
  t.oncomplete = () => ok(q && q.result); t.onerror = () => mal(t.error);
}); };
const Archivos = {
  leer: k => tx('archivos', 'readonly', st => st.get(k)),
  poner: (k, blob) => tx('archivos', 'readwrite', st => st.put(blob, k)),
};
const Almacen = {
  async nueva(ext, tipo){
    const partes = [];
    return {
      agregar(b){ partes.push(b); },
      async terminar(){
        const fecha = Date.now();
        const id = `reaccion-${fecha}.${ext}`;
        await tx('tomas', 'readwrite', st => st.put({ id, fecha, blob: new Blob(partes, { type: tipo }) }));
        return id;
      },
    };
  },
  async listar(){
    const todas = (await tx('tomas', 'readonly', st => st.getAll())) || [];
    urls.forEach(u => URL.revokeObjectURL(u));
    const r = todas.map(t => ({ ...t, src: URL.createObjectURL(t.blob) })).sort((a, b) => b.fecha - a.fecha);
    urls = r.map(t => t.src);
    return r;
  },
  async compartir(t){
    const f = new File([t.blob], t.id, { type: t.blob.type });
    if (navigator.canShare && navigator.canShare({ files: [f] })) return navigator.share({ files: [f], title: 'Mi reacción' });
    const a = document.createElement('a'); a.href = t.src; a.download = t.id; a.click();
  },
  async borrar(t){
    await tx('tomas', 'readwrite', st => st.delete(t.id));
    await tx('archivos', 'readwrite', st => st.delete('subs:' + t.id)).catch(() => {});
  },
  // Guarda un video ya hecho (por ejemplo, el que sale del editor)
  async guardarBlob(blob, extra = {}){
    const fecha = Date.now(), ext = (blob.type || '').includes('webm') ? 'webm' : 'mp4';
    const id = `${extra.editado ? 'editado' : 'reaccion'}-${fecha}.${ext}`;
    await tx('tomas', 'readwrite', st => st.put({ id, fecha, blob, ...extra }));
    return id;
  },
  // Borra todas las grabaciones (y los subtítulos guardados de cada una). Tus ajustes, logo y fondos se quedan.
  async borrarTodas(){
    await tx('tomas', 'readwrite', st => st.clear());
    const d = await db;
    await new Promise(ok => {
      const t = d.transaction('archivos', 'readwrite'), st = t.objectStore('archivos');
      const q = st.openCursor();
      q.onsuccess = () => { const c = q.result; if (!c) return; if (String(c.key).startsWith('subs:')) c.delete(); c.continue(); };
      t.oncomplete = t.onerror = t.onabort = () => ok();
    });
  },
};

/* ---------------- Descargar el video desde un link ---------------- */
// TikTok: tikwm entrega el video original sin marca de agua.
// YouTube, Instagram y Facebook (y TikTok si tikwm falla): servidor público de cobalt.
// Esos servidores fallan a ratos con el mismo link que al segundo sí funciona: por eso se reintenta solo.
const COBALT = ['https://rue-cobalt.xenon.zone/'];
const INTENTOS = 5;
const SITIOS = [
  { nombre: 'TikTok', re: /(^|\.)tiktok\.com$/ },
  { nombre: 'Instagram', re: /(^|\.)instagram\.com$/ },
  { nombre: 'Facebook', re: /(^|\.)(facebook\.com|fb\.watch|fb\.com)$/ },
  { nombre: 'YouTube', re: /(^|\.)(youtube\.com|youtu\.be)$/ },
];
function sitioDe(texto){
  const m = (texto || '').match(/https?:\/\/[^\s"'<>]+/i);   // sirve aunque peguen el texto completo de "compartir"
  if (!m) return null;
  try {
    const u = new URL(m[0]), sitio = SITIOS.find(x => x.re.test(u.hostname.toLowerCase()));
    if (!sitio) return null;
    if (sitio.nombre === 'YouTube') ['list', 'index', 'pp', 'si', 't'].forEach(k => u.searchParams.delete(k));   // solo ese video, no la lista
    return { url: u.href, sitio: sitio.nombre };
  } catch (e){ return null; }
}
function enlaceEstado(txt, error){ const e = $('enlaceEstado'); e.hidden = !txt; e.textContent = txt || ''; e.classList.toggle('err', !!error); }
function progreso(f){
  const p = $('progreso'); p.hidden = f === null;
  p.classList.toggle('indef', f === -1);
  $('progresoBarra').style.width = f > 0 ? Math.round(f * 100) + '%' : '0';
}
// Pide una respuesta JSON con tiempo límite; se corta también si cancelas la descarga
async function pedirJson(url, op, ms, senal){
  const c = new AbortController(), cortar = () => c.abort();
  const reloj = setTimeout(cortar, ms); senal.addEventListener('abort', cortar);
  try { const r = await fetch(url, { ...op, signal: c.signal }); return await r.json(); }
  finally { clearTimeout(reloj); senal.removeEventListener('abort', cortar); }
}
async function porTikwm(url, senal){
  const j = await pedirJson('https://www.tikwm.com/api/', { method: 'POST', body: new URLSearchParams({ url, hd: '1' }) }, 20000, senal);
  if (j.code !== 0 || !j.data) throw new Error(j.msg || 'tikwm');
  if (j.data.images && j.data.images.length && !j.data.duration) throw new Error('fotos');
  // "play" y "hdplay" son sin marca de agua ("wmplay" es con marca). "play" pesa menos: baja rápido y el celular lo mueve fluido
  const v = j.data.play || j.data.hdplay;
  if (!v) throw new Error('sin video');
  return v.startsWith('http') ? v : 'https://www.tikwm.com' + v;
}
async function porCobalt(d, intento, senal){
  const api = COBALT[intento % COBALT.length];
  const j = await pedirJson(api, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    // Primero a través del servidor: el archivo directo de Facebook e Instagram casi siempre lo bloquea el navegador (CORS)
    body: JSON.stringify({ url: d.url, videoQuality: d.sitio === 'YouTube' ? '720' : '1080', downloadMode: 'auto', alwaysProxy: d.sitio === 'TikTok' || intento % 2 === 0 }) }, 25000, senal);
  if ((j.status === 'tunnel' || j.status === 'redirect') && j.url) return j.url;
  if (j.status === 'picker'){
    const v = (j.picker || []).find(x => x.type === 'video');
    if (v) return v.url;
    throw new Error('fotos');
  }
  throw new Error((j.error && j.error.code) || j.status || 'cobalt');
}
// Baja el archivo mostrando cuánto falta. Si pasan 25 segundos sin recibir nada, se da por trabada y se reintenta
async function bajar(url, senal){
  const c = new AbortController(), cortar = () => c.abort();
  let reloj = setTimeout(cortar, 40000); senal.addEventListener('abort', cortar);
  const sigueVivo = () => { clearTimeout(reloj); reloj = setTimeout(cortar, 25000); };
  try {
    const r = await fetch(url, { signal: c.signal });
    if (!r.ok) throw new Error('http ' + r.status);
    const tipo = r.headers.get('content-type') || '';
    if (/json|html|text/.test(tipo)) throw new Error('archivo raro');
    const partes = []; let llevo = 0;
    if (!r.body || !r.body.getReader){ clearTimeout(reloj); reloj = setTimeout(cortar, 180000); progreso(-1); partes.push(await r.blob()); llevo = partes[0].size; }
    else {
      const total = +r.headers.get('content-length') || 0, lector = r.body.getReader();
      progreso(total ? 0.001 : -1);
      for (;;){
        sigueVivo();
        const { done, value } = await lector.read();
        if (done) break;
        partes.push(value); llevo += value.length;
        if (total) progreso(Math.min(1, llevo / total));
        enlaceEstado(`Descargando… ${(llevo / 1048576).toFixed(1)} MB`);
      }
      if (total && llevo < total) throw new Error('incompleto');
    }
    if (llevo < 20000) throw new Error('vacio');
    const blob = new Blob(partes, { type: tipo.startsWith('video/') ? tipo : 'video/mp4' });
    // A veces mandan solo la portada (una foto) con nombre de video: se mira el comienzo del archivo
    const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const esMp4 = String.fromCharCode(...b.slice(4, 8)) === 'ftyp', esWebm = b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
    if (!esMp4 && !esWebm) throw new Error('content.solo_portada');
    return blob;
  } finally { clearTimeout(reloj); senal.removeEventListener('abort', cortar); }
}
// Errores que no cambian por más que se insista
const SIN_REMEDIO = /^fotos$|video\.(private|age|region|live|unavailable)|post\.(private|age|unavailable)|link\.(invalid|unsupported)|service\.unsupported|too_long/i;
let bajada = null;   // la descarga en curso (se puede cancelar con la X o con "volver")
function cancelarDescarga(){
  if (!bajada) return;
  bajada.abort(); bajada = null;
  progreso(null); enlaceEstado(''); $('descargar').disabled = false;
}
async function conseguirVideo(d, yo){
  let ultimo = null;
  for (let i = 0; i < INTENTOS; i++){
    if (i){
      enlaceEstado(`${d.sitio} no respondió. Reintentando (${i + 1} de ${INTENTOS})…`); progreso(-1);
      await espera(/rate/.test(ultimo.message) ? 6000 : 1200 * i);
      if (yo.signal.aborted) throw ultimo;
    }
    try {
      const fuente = d.sitio === 'TikTok' && i % 2 === 0 ? await porTikwm(d.url, yo.signal) : await porCobalt(d, i, yo.signal);
      enlaceEstado('Descargando…');
      return await bajar(fuente, yo.signal);
    } catch (e){
      ultimo = e;
      if (yo.signal.aborted || SIN_REMEDIO.test(e.message || '')) throw e;
    }
  }
  throw ultimo;
}
async function descargarLink(){
  if (bajada) return;
  const d = sitioDe($('link').value);
  if (!d){ enlaceEstado('Pega un link de TikTok, Instagram, Facebook o YouTube.', true); $('link').focus(); return; }
  const yo = bajada = new AbortController(); $('descargar').disabled = true;
  try {
    enlaceEstado(`Buscando el video de ${d.sitio}…`); progreso(-1);
    const blob = await conseguirVideo(d, yo);
    if (bajada !== yo) return;   // la cancelaron mientras bajaba
    progreso(1); enlaceEstado('¡Listo! Abriendo la cámara…');
    cargarVideo(blob);
    setTimeout(() => { if (!bajada){ progreso(null); enlaceEstado(''); } }, 600);
    $('link').value = ''; pintarX();
    await entrarEstudio();
    toast('Video listo. Toca el botón rojo para grabar o ▶ para verlo.', 3000);
  } catch (e){
    if (bajada !== yo) return;
    progreso(null);
    const m = e.message || '', galeria = 'Toca la X para probar otro link, o descárgalo y elígelo de tu galería.';
    enlaceEstado(m === 'fotos' ? 'Ese link es de fotos, no de video.'
      : !navigator.onLine ? 'No hay internet. Conéctate y vuelve a tocar Descargar.'
      : /private|\.age|region|unavailable/i.test(m) ? `Ese video es privado, restringido o ya no existe. ${galeria}`
      : /live/i.test(m) ? 'Ese video es una transmisión en vivo y no se puede descargar.'
      : /invalid|unsupported/i.test(m) ? 'Ese link no es de un video. Abre el video, toca Compartir y luego Copiar enlace.'
      : /login|content|empty/i.test(m) ? `${d.sitio} no entregó el video después de ${INTENTOS} intentos: puede ser privado o estar bloqueado por ahora. ${galeria}`
      : /rate/i.test(m) ? 'El servidor de descargas está muy ocupado. Espera un minuto y vuelve a tocar Descargar.'
      : `No se pudo descargar de ${d.sitio} después de ${INTENTOS} intentos. ${galeria}`, true);
  } finally { if (bajada === yo){ bajada = null; $('descargar').disabled = false; } }
}
// La X borra el link (y cancela la descarga si iba en camino) para poner otro
function pintarX(){ $('borrarLink').hidden = !$('link').value; }
$('borrarLink').onclick = () => { cancelarDescarga(); $('link').value = ''; pintarX(); enlaceEstado(''); $('link').focus(); };
$('descargar').onclick = descargarLink;
$('link').addEventListener('keydown', e => { if (e.key === 'Enter') descargarLink(); });
$('link').addEventListener('input', () => { cancelarDescarga(); enlaceEstado(''); pintarX(); });
// Pegar: un toque pega el link y empieza a descargar de una vez (sin tener que tocar "Descargar")
function usarTexto(t){
  t = (t || '').trim();
  if (!t){ enlaceEstado('No hay ningún link copiado. Copia el link del video y vuelve a tocar Pegar.', true); return; }
  const d = sitioDe(t);
  $('link').value = d ? d.url : t; pintarX();
  if (d) descargarLink();
  else enlaceEstado('Eso no parece un link de TikTok, Instagram, Facebook o YouTube.', true);
}
$('pegar').onclick = async () => {
  if (bajada) return;
  if (!navigator.clipboard || !navigator.clipboard.readText){ $('link').focus(); toast('Mantén el dedo en el cuadro y elige Pegar.', 2200); return; }
  try { usarTexto(await navigator.clipboard.readText()); }
  catch (e){ $('link').focus(); toast('Mantén el dedo en el cuadro y elige Pegar.', 2200); }
};
// Si pegan el link a mano en el cuadro, también empieza solo
$('link').addEventListener('paste', () => setTimeout(() => { if (sitioDe($('link').value) && !bajada) descargarLink(); }, 50));
// Android: "Compartir → Reacciones" desde TikTok, Instagram, Facebook o YouTube abre la app con el link y descarga solo
(() => {
  const q = new URLSearchParams(location.search);
  const t = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
  if (!t) return;
  history.replaceState(null, '', location.pathname);
  if (sitioDe(t)){ mostrar('enlace'); setTimeout(() => usarTexto(t), 300); }
})();
$('enlaceVolver').onclick = () => { cancelarDescarga(); progreso(null); mostrar('inicio'); };
$('archivoInicio').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  cargarVideo(f); await entrarEstudio();
  toast('Video listo. Toca el botón rojo para grabar o ▶ para verlo.', 3000);
};
$('sinVideo').onclick = async () => { if (s.hasVideo) quitarVideo(); await entrarEstudio(); };

/* ---------------- Inicio: lista de grabaciones ---------------- */
let tomas = [], actual = null;
async function cargarLista(){
  const ul = $('lista');
  $$('video', ul).forEach(v => { v.removeAttribute('src'); v.load(); });   // suelta las miniaturas viejas antes de liberar sus archivos
  ul.innerHTML = '';
  try { tomas = await Almacen.listar(); } catch (e){ tomas = []; }
  $('vacio').hidden = tomas.length > 0;
  pintarEliminar();
  for (const t of tomas){
    const li = document.createElement('li');
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'metadata'; v.src = t.src + '#t=0.1';
    const info = document.createElement('div'); info.className = 'info';
    info.textContent = t.fecha ? new Date(t.fecha).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : t.id;
    if (t.editado){ const e = document.createElement('span'); e.className = 'sello'; e.textContent = 'Editado'; li.append(e); }
    li.append(v, info); li.onclick = () => abrirVisor(t);
    ul.append(li);
  }
}
// "Eliminar todo": grabaciones, videos editados, sus subtítulos, el video que comentaste y los links. No toca tus ajustes,
// tu logo ni tus fondos. Lo que guardaste en la galería está fuera de la app: ninguna página web puede borrarlo.
function pintarEliminar(){ $('borrarTodas').hidden = !tomas.length && !s.vidBlob && !$('link').value; }
$('borrarTodas').onclick = async () => {
  const n = tomas.length;
  const que = n ? `${n === 1 ? 'la grabación' : `las ${n} grabaciones`} y el video original` : 'el video original';
  if (!confirm(`¿Eliminar de la app ${que}? No se puede deshacer.\n\nLo que ya guardaste en tu galería no se borra. Si te falta guardar alguna, toca Cancelar.`)) return;
  cancelarDescarga(); quitarVideo();
  $('link').value = ''; pintarX();
  const v = $('visorVideo'); v.pause(); v.removeAttribute('src'); v.load();
  try { await Almacen.borrarTodas(); } catch (e){ toast('No se pudo eliminar todo. Intenta otra vez.'); await cargarLista(); return; }
  try { localStorage.removeItem('ultimo-link'); } catch (e){}
  // Links recibidos con "Compartir → Reacciones" que quedaron en la copia sin internet
  try { for (const k of await caches.keys()){ const c = await caches.open(k); for (const q of await c.keys()) if (new URL(q.url).origin === location.origin && /[?&](url|text|title)=/.test(q.url)) await c.delete(q); } } catch (e){}
  ultimaToma = null; actual = null;
  await cargarLista();
  toast('Todo eliminado. La app quedó limpia.', 2600);
};
function abrirVisor(t){
  actual = t;
  $('visorTitulo').textContent = t.editado ? 'Video editado' : 'Tu reacción';
  const v = $('visorVideo');
  v.src = t.src; v.currentTime = 0;
  mostrar('visor');
}
// Al terminar, el próximo ▶ empieza desde el principio
$('visorVideo').addEventListener('ended', e => { e.target.currentTime = 0; });
$('editarToma').onclick = () => { if (!actual) return; $('visorVideo').pause(); abrirEditor(actual); };
$('editarArchivo').onchange = e => {
  const f = e.target.files[0]; e.target.value = '';
  if (f) abrirEditor({ id: null, blob: f, nombre: f.name });
};
$('cerrarVisor').onclick = () => { $('visorVideo').pause(); mostrar('inicio'); };
$('compartir').onclick = async () => {
  try { await Almacen.compartir(actual); } catch (e){ if (e && e.name !== 'AbortError') toast('No se pudo compartir.'); }
};
$('borrar').onclick = async () => {
  if (!actual || !confirm('¿Borrar esta grabación? No se puede deshacer.')) return;
  $('visorVideo').pause(); await Almacen.borrar(actual); actual = null;
  await cargarLista(); mostrar('inicio');
};

/* ---------------- Hoja de ajustes ---------------- */
let tabActual = 'grabar';
function abrirHoja(tab){
  const h = $('hoja'); h.hidden = false; $('estudio').classList.add('con-hoja');
  elegirTab(tab || tabActual); pintarControles();
  requestAnimationFrame(() => requestAnimationFrame(() => h.classList.add('abierta')));
}
function cerrarHoja(){
  const h = $('hoja'); h.classList.remove('abierta'); $('estudio').classList.remove('con-hoja');
  $('hoja').querySelector('.hoja-caja').style.transform = '';
  setTimeout(() => { if (!h.classList.contains('abierta')) h.hidden = true; }, 300);
}
function elegirTab(tab){
  tabActual = tab;
  $$('#pestanas button').forEach(b => {
    const on = b.dataset.tab === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on);
    if (on) b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  });
  $$('[data-panel]').forEach(p => p.hidden = p.dataset.panel !== tab);
  $('hoja').querySelector('.hoja-cuerpo').scrollTop = 0;
}
$$('#pestanas button').forEach(b => b.onclick = () => elegirTab(b.dataset.tab));
$$('[data-cerrar]').forEach(b => b.onclick = cerrarHoja);
// Deslizar hacia abajo para cerrar
(() => {
  const cab = $('hojaCab'), caja = $('hoja').querySelector('.hoja-caja');
  let y0 = null, dy = 0;
  cab.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; y0 = e.clientY; dy = 0; caja.style.transition = 'none'; cab.setPointerCapture(e.pointerId); });
  cab.addEventListener('pointermove', e => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); caja.style.transform = `translateY(${dy}px)`; });
  const fin = () => { if (y0 === null) return; y0 = null; caja.style.transition = ''; if (dy > 70) cerrarHoja(); else caja.style.transform = ''; };
  cab.addEventListener('pointerup', fin); cab.addEventListener('pointercancel', fin);
})();

const FORMATO = { volVideo: v => v + '%', volParlante: v => v + '%', volVoz: v => v + '%', vTam: v => v + '%', 'marca.tam': v => v, 'marca.op': v => v + '%' };
function pintarControles(){
  $$('[data-a]').forEach(el => {
    const v = leer(el.dataset.a);
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.type === 'range' || el.type === 'text'){ if (document.activeElement !== el) el.value = v; }
    else if (el.classList.contains('seg')) $$('button', el).forEach(b => b.classList.toggle('on', b.dataset.v === String(v)));
  });
  $$('output[data-de]').forEach(o => { const k = o.dataset.de; o.textContent = (FORMATO[k] || (v => v))(leer(k)); });
  // Encuadre
  const esp = Math.round((1 - A.split) * 100); $('espacio').value = esp; $('vEspacio').textContent = esp + '%';
  $('zVid').min = A.vFondo === 'lleno' ? 100 : 50;
  $('zVid').value = Math.round(s.vT.z * 100); $('vZVid').textContent = Math.round(s.vT.z * 100) + '%';
  $('zTxt').textContent = Math.round(camActual().z * 100) + '%';
  const ct = camActual(); $('zCam').value = Math.round(ct.z * 100); $('vZCam').textContent = Math.round(ct.z * 100) + '%';
  // Lo que depende de otras opciones
  $('campoTam').hidden = A.vFondo === 'lleno';
  $('cambiarFondoVideo').hidden = A.vFondo !== 'imagen' || !extras.fondoVideo;
  $('cambiarFondoCam').hidden = A.fondo !== 'galeria' || !extras.fondoCam;
  $('marcaTexto').hidden = A.marca.tipo !== 'texto';
  $('marcaLogo').hidden = A.marca.tipo !== 'logo';
  $('elegirLogo').textContent = extras.logo ? 'Cambiar imagen…' : 'Elegir imagen…';
  const mg = $('miniGaleria');
  if (extras.fondoCam && !extras.fondoCam.video){ mg.style.backgroundImage = `url("${extras.fondoCam.url}")`; mg.textContent = ''; }
  else { mg.style.backgroundImage = ''; mg.textContent = extras.fondoCam ? '🎞' : '＋'; }
  if (!RECO) $('subsNota').textContent = 'Este navegador no tiene reconocimiento de voz. Prueba en Chrome (Android) o en Safari actualizado (iPhone).';
}
const convertir = v => v === 'true' ? true : v === 'false' ? false : v;
$$('[data-a]').forEach(el => {
  const k = el.dataset.a;
  if (el.classList.contains('seg')) $$('button', el).forEach(b => b.onclick = () => { poner(k, convertir(b.dataset.v)); pintarControles(); });
  else if (el.type === 'checkbox') el.onchange = () => { poner(k, el.checked); pintarControles(); };
  else if (el.type === 'range') el.oninput = () => { poner(k, +el.value); pintarControles(); };
  else el.oninput = () => poner(k, el.value);
});
$('espacio').oninput = e => { A.split = 1 - e.target.value / 100; guardar(); pintarControles(); };
$('zVid').oninput = e => { s.vT.z = e.target.value / 100; pintarControles(); };
$('zCam').oninput = e => { camActual().z = Math.max(e.target.value / 100, zMinCam()); guardar(); pintarControles(); };
$('centrarVid').onclick = () => { s.vT = { z: 1, x: 0, y: 0 }; pintarControles(); };
$('centrarCam').onclick = () => { A.cT = { z: 1, x: 0, y: 0 }; A.cF = { z: zoomSolo(A.soloEncuadre), x: 0, y: 0 }; guardar(); pintarControles(); };
// Recortar el marco del video que comentas
function recortarVideo(){
  if (!s.hasVideo){ toast('Primero elige un video.'); return; }
  abrirRecorte(vid, s.marcoV, m => {
    s.marcoV = m; s.vT = { z: 1, x: 0, y: 0 }; pintarControles(); actualizar();
    toast(marcoEsEntero(m) ? 'El video se ve entero.' : 'Marco recortado ✔', 1400);
  });
}
$('recortar').onclick = $('recortarVideo').onclick = recortarVideo;
$('restablecer').onclick = () => {
  if (!confirm('¿Volver todos los ajustes a como venían? Tus grabaciones no se borran.')) return;
  const facingAntes = A.facing, ecoAntes = A.eco, ruidoAntes = A.ruido;
  A = copia(PRED); s.vT = { z: 1, x: 0, y: 0 }; s.marcoV = { x: 0, y: 0, w: 1, h: 1 }; guardar(); aplicarVolumen();
  if (!A.subs.on) subsParar();
  if (enEstudio() && (facingAntes !== A.facing || ecoAntes !== A.eco || ruidoAntes !== A.ruido)) abrirCamara().catch(() => {});
  pintarControles(); actualizar(); toast('Ajustes restablecidos.');
};

// Zoom de tu cámara cuando sales tú solo
const zoomSolo = k => k === 'cerca' ? 1.6 : 1;

// Botones − y + sobre la imagen: acercan o alejan tu cámara
function zoomCam(f){
  const t = camActual(); t.z = limitar(Math.round(t.z * f * 100) / 100, zMinCam(), 6);
  if (Math.abs(t.z - 1) < 0.04) t.z = 1;
  guardar(); pintarControles();
}
$('zMenos').onclick = () => zoomCam(1 / 1.15);
$('zMas').onclick = () => zoomCam(1.15);

function alCambiar(k, v){
  switch (k){
    case 'facing':
      A.espejo = v === 'user';
      if (enEstudio()) abrirCamara().catch(() => {});
      break;
    case 'eco': case 'ruido':
      if (enEstudio()){ abrirCamara().catch(() => {}); toast(s.rec ? 'Cambiado. La cámara se reinicia un momento.' : 'Cambiado.'); }
      break;
    case 'volVideo': case 'volVoz': case 'volParlante': aplicarVolumen(); break;
    case 'soloEncuadre': A.cF = { z: zoomSolo(v), x: 0, y: 0 }; if (s.topH > 20) toast('Lo verás cuando salgas tú solo.'); break;
    case 'vFondo':
      if (v === 'lleno') s.vT.z = Math.max(1, s.vT.z);
      if (v === 'imagen' && !extras.fondoVideo) $('fondoVideoArchivo').click();
      break;
    case 'fondo':
      if (v !== 'ninguno') asegurarSeg();
      if (v === 'galeria' && !extras.fondoCam) $('fondoCamArchivo').click();
      break;
    case 'marca.tipo': if (v === 'logo' && !extras.logo) $('logoArchivo').click(); break;
    case 'marca.on': if (v && A.marca.tipo === 'texto' && !A.marca.texto.trim()) setTimeout(() => $$('[data-a="marca.texto"]')[0].focus(), 50); break;
    case 'subs.on':
      if (v && !RECO){ A.subs.on = false; guardar(); toast('Este celular no tiene reconocimiento de voz en el navegador.'); }
      else if (v && enEstudio()) subsIniciar();
      else if (!v) subsParar();
      break;
  }
  actualizar();
}

// Archivos elegidos de la galería: se guardan para la próxima vez
function elegirArchivo(input, clave, alListo){
  input.onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    soltarMedio(extras[clave]); extras[clave] = medio(f);
    try { await Archivos.poner(clave, f); } catch (er){}
    alListo(); pintarControles();
  };
}
elegirArchivo($('fondoVideoArchivo'), 'fondoVideo', () => { A.vFondo = 'imagen'; guardar(); });
elegirArchivo($('fondoCamArchivo'), 'fondoCam', () => { A.fondo = 'galeria'; guardar(); asegurarSeg(); actualizar(); });
elegirArchivo($('logoArchivo'), 'logo', () => { A.marca.tipo = 'logo'; A.marca.on = true; guardar(); });
$('cambiarFondoVideo').onclick = () => $('fondoVideoArchivo').click();
$('cambiarFondoCam').onclick = () => $('fondoCamArchivo').click();
$('elegirLogo').onclick = () => $('logoArchivo').click();
(async () => {
  for (const k of ['logo', 'fondoVideo', 'fondoCam']){
    try { const b = await Archivos.leer(k); if (b) extras[k] = medio(b); } catch (e){}
  }
  pintarControles();
})();

/* ---------------- Subtítulos en vivo ---------------- */
let reco = null, recoActivo = false;
function subsIniciar(){
  if (!RECO || reco) return;
  recoActivo = true;
  const r = new RECO();
  const idioma = navigator.language || 'es-ES';
  r.lang = idioma.toLowerCase().startsWith('es') ? idioma : 'es-ES';
  r.continuous = true; r.interimResults = true;
  r.onresult = e => {
    const res = e.results[e.results.length - 1], txt = (res[0].transcript || '').trim();
    if (txt) s.sub = { texto: txt.split(/\s+/).slice(-14).join(' '), hasta: Date.now() + (res.isFinal ? 2200 : 3000) };
  };
  r.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed'){
      recoActivo = false; toast('El celular no dio permiso para reconocer la voz.');
    }
  };
  r.onend = () => { reco = null; if (recoActivo && enEstudio() && A.subs.on) setTimeout(() => { if (recoActivo) subsIniciar(); }, 300); };
  reco = r;
  try { r.start(); } catch (e){ reco = null; }
}
function subsParar(){
  recoActivo = false;
  if (reco){ try { reco.stop(); } catch (e){} reco = null; }
  s.sub = null;
}

/* ---------------- Riel de herramientas ---------------- */
$('rGirar').onclick = () => { poner('facing', A.facing === 'user' ? 'environment' : 'user'); };
$('rEspejo').onclick = () => { poner('espejo', !A.espejo); toast(A.espejo ? 'Espejo activado' : 'Espejo desactivado', 1400); };
$('rLugar').onclick = () => { poner('arriba', !A.arriba); toast(A.arriba ? 'Tú arriba, el video abajo' : 'Tú abajo, el video arriba', 1600); };
$('rIntro').onclick = () => {
  poner('intro', !A.intro);
  toast(A.intro ? 'Con introducción: al grabar sales tú primero en pantalla completa.' : 'Sin introducción: el video empieza apenas grabas.', 2800);
};
$('rFondo').onclick = () => abrirHoja('fondo');
$('rAjustes').onclick = () => abrirHoja(tabActual === 'fondo' ? 'grabar' : tabActual);

/* ---------------- Tamaño del lienzo (9:16 en cualquier pantalla) ---------------- */
function ajustarMarco(){
  const e = $('escenario'), cs = getComputedStyle(e);
  const aw = e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const ah = e.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  let w = aw, h = w * 16 / 9;
  if (h > ah){ h = ah; w = h * 9 / 16; }
  $('marco').style.width = Math.max(0, Math.floor(w)) + 'px';
  $('marco').style.height = Math.max(0, Math.floor(h)) + 'px';
}
if (window.ResizeObserver) new ResizeObserver(ajustarMarco).observe($('escenario'));
window.addEventListener('resize', ajustarMarco);

/* ---------------- Navegación ---------------- */
$('nueva').onclick = () => {
  mostrar('enlace'); enlaceEstado(''); $('descargar').disabled = false;
};
async function entrarEstudio(){
  mostrar('estudio'); ajustarMarco(); actualizar();
  pantallaEncendida(true);
  for (const k of ['fondoVideo', 'fondoCam']) if (extras[k] && extras[k].video) extras[k].el.play().catch(() => {});
  if (A.fondo !== 'ninguno') asegurarSeg();
  try { await abrirCamara(); } catch (e){}
  if (A.subs.on) subsIniciar();
}
function salirEstudio(){
  detener(); vid.pause(); pararCamara(); cam.srcObject = null; foto.hay = false; seg.hay = false; subsParar(); cerrarHoja(); ocultarFin(); pantallaEncendida(false);
  mostrar('inicio');
}
$('volver').onclick = () => {
  if (s.rec && !confirm('Estás grabando. ¿Detener y guardar?')) return;
  salirEstudio();
};

// Si la app pasa a segundo plano mientras graba, se detiene y guarda para no perder la toma
document.addEventListener('visibilitychange', () => {
  if (document.hidden && s.rec) detener();
  if (document.hidden && s.hasVideo && !vid.paused){ vid.pause(); s.solo = false; actualizar(); }
  if (!document.hidden){
    if (s.audio) despertarAudio();
    if (enEstudio()){
      pantallaEncendida(true);
      // Tras una llamada o un bloqueo la cámara puede volver apagada o más cerca: se abre de nuevo desde cero,
      // igual que si cerraras y abrieras la app, con el zoom que tú tenías
      forma.intentos = 0; abrirCamara().catch(() => {});
    }
  }
});
window.addEventListener('pageshow', e => { if (e.persisted && s.audio) despertarAudio(); });

/* ---------------- Instalar en la pantalla de inicio ---------------- */
const instalada = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const esIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const esSafari = esIOS && !/CriOS|FxiOS|EdgiOS|GSA|FBAN|FBAV|Instagram|WhatsApp/.test(navigator.userAgent);
let avisoAndroid = null;
function mostrarInstalar(){
  let cerrado = false; try { cerrado = !!localStorage.getItem('instalar-cerrado'); } catch (e){}
  if (instalada || cerrado) return;
  const caja = $('instalar'), txt = $('instalarTxt'), btn = $('instalarBtn');
  if (esIOS && esSafari){
    txt.innerHTML = 'Instálala como app: toca <b>Compartir</b> <span class="ico-compartir">⬆︎</span> abajo y luego <b>Añadir a pantalla de inicio</b>.';
  } else if (esIOS){
    txt.innerHTML = 'Para instalarla, abre este link en <b>Safari</b>: toca <b>⋯</b> y elige <b>Abrir en Safari</b> (o copia el link y pégalo en Safari).';
  } else if (avisoAndroid){
    txt.innerHTML = 'Instálala en tu teléfono para usarla como una app.'; btn.hidden = false;
  } else return;
  caja.hidden = false;
}
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); avisoAndroid = e; mostrarInstalar(); });
$('instalarBtn').onclick = async () => {
  if (!avisoAndroid) return;
  avisoAndroid.prompt(); await avisoAndroid.userChoice.catch(() => {}); avisoAndroid = null; $('instalar').hidden = true;
};
$('instalarCerrar').onclick = () => { $('instalar').hidden = true; try { localStorage.setItem('instalar-cerrado', '1'); } catch (e){} };
mostrarInstalar();

// Funciona sin internet una vez abierta
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

pintarControles();
actualizar();
requestAnimationFrame(dibujar);
cargarLista();
