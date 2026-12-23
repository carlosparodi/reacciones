// Recortar el marco: se ve el video entero y con los dedos se elige qué parte se queda.
// Lo usan el estudio (video que comentas) y el editor (video terminado).
// El marco se guarda en fracciones del video: { x, y, w, h } de 0 a 1.
'use strict';
const MARCO_ENTERO = () => ({ x: 0, y: 0, w: 1, h: 1 });
const marcoEsEntero = m => m.w > 0.995 && m.h > 0.995;
const R = { src: null, m: MARCO_ENTERO(), prop: 0, alListo: null, arr: null };

function abrirRecorte(src, marco, alListo){
  if (!src.videoWidth){ toast('Espera a que el video cargue y vuelve a tocar.'); return; }
  Object.assign(R, { src, m: { ...marco }, prop: 0, alListo, arr: null });
  const k = Math.min(1, 900 / Math.max(src.videoWidth, src.videoHeight));
  $('recLienzo').width = Math.round(src.videoWidth * k); $('recLienzo').height = Math.round(src.videoHeight * k);
  $('recorte').hidden = false;
  ajustarRecorte(); pintarRecorte();
  requestAnimationFrame(cuadroRecorte);
}
function cerrarRecorte(){ $('recorte').hidden = true; R.src = null; R.alListo = null; R.arr = null; }

let recUltimo = 0;
function cuadroRecorte(ahora){
  if (!R.src) return;
  requestAnimationFrame(cuadroRecorte);
  if (ahora - recUltimo < 60) return;
  recUltimo = ahora;
  const c = $('recLienzo');
  if (R.src.readyState >= 2) c.getContext('2d').drawImage(R.src, 0, 0, c.width, c.height);
}
function ajustarRecorte(){
  if (!R.src) return;
  const e = $('recEscenario'), cs = getComputedStyle(e);
  const aw = e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const ah = e.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const k = Math.min(aw / R.src.videoWidth, ah / R.src.videoHeight);
  $('recMarco').style.width = Math.floor(R.src.videoWidth * k) + 'px';
  $('recMarco').style.height = Math.floor(R.src.videoHeight * k) + 'px';
}
if (window.ResizeObserver) new ResizeObserver(ajustarRecorte).observe($('recEscenario'));

function pintarRecorte(){
  const m = R.m, c = $('recCaja');
  c.style.left = m.x * 100 + '%'; c.style.top = m.y * 100 + '%';
  c.style.width = m.w * 100 + '%'; c.style.height = m.h * 100 + '%';
  c.classList.toggle('fija', !!R.prop);
  $$('#recProp button').forEach(b => b.classList.toggle('on', +b.dataset.v === R.prop));
}
// Proporción elegida, medida en fracciones del video
const propFraccion = () => R.prop * R.src.videoHeight / R.src.videoWidth;
$$('#recProp button').forEach(b => b.onclick = () => {
  R.prop = +b.dataset.v;
  if (R.prop){
    const p = propFraccion(), w = Math.min(1, p), h = w / p;
    R.m = { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
  }
  pintarRecorte();
});

(() => {
  const marco = $('recMarco'), MIN = 0.1;
  marco.addEventListener('pointerdown', e => {
    if (!R.src || R.arr) return;
    marco.setPointerCapture(e.pointerId);
    R.arr = { id: e.pointerId, h: e.target.dataset.h || 'mover', x: e.clientX, y: e.clientY, m: { ...R.m } };
  });
  marco.addEventListener('pointermove', e => {
    const a = R.arr; if (!a || a.id !== e.pointerId) return;
    const r = marco.getBoundingClientRect(), dx = (e.clientX - a.x) / r.width, dy = (e.clientY - a.y) / r.height, o = a.m;
    if (a.h === 'mover'){
      R.m.x = limitar(o.x + dx, 0, 1 - o.w); R.m.y = limitar(o.y + dy, 0, 1 - o.h);
    } else {
      const izq = a.h.includes('o'), der = a.h.includes('e'), arr = a.h.includes('n'), aba = a.h.includes('s');
      let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
      if (izq) x0 = limitar(x0 + dx, 0, x1 - MIN);
      if (der) x1 = limitar(x1 + dx, x0 + MIN, 1);
      if (arr) y0 = limitar(y0 + dy, 0, y1 - MIN);
      if (aba) y1 = limitar(y1 + dy, y0 + MIN, 1);
      if (R.prop){
        // La esquina contraria queda fija y se respeta la proporción sin salirse del video
        const p = propFraccion(), cabeW = izq ? x1 : 1 - x0, cabeH = arr ? y1 : 1 - y0;
        const w = Math.min(Math.max(x1 - x0, (y1 - y0) * p), cabeW, cabeH * p), h = w / p;
        if (izq) x0 = x1 - w; else x1 = x0 + w;
        if (arr) y0 = y1 - h; else y1 = y0 + h;
      }
      R.m = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    pintarRecorte();
  });
  const fin = e => { if (R.arr && R.arr.id === e.pointerId) R.arr = null; };
  marco.addEventListener('pointerup', fin); marco.addEventListener('pointercancel', fin);
})();
$('recCancelar').onclick = cerrarRecorte;
$('recQuitar').onclick = () => { R.prop = 0; R.m = MARCO_ENTERO(); pintarRecorte(); };
$('recListo').onclick = () => { const f = R.alListo, m = R.m; cerrarRecorte(); if (f) f(m); };
