// Crea los subtítulos en segundo plano (así la app no se traba) con Whisper, que corre en el mismo celular.
// La primera vez descarga el modelo (unos 77 MB) y queda guardado: después funciona sin internet.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

env.allowLocalModels = false;
env.useBrowserCache = true;

const MODELO = 'onnx-community/whisper-base';
let asr = null;
const archivos = {};

async function modelo(){
  if (asr) return asr;
  asr = await pipeline('automatic-speech-recognition', MODELO, {
    dtype: 'q8', device: 'wasm',
    progress_callback: p => {
      if (p.status !== 'progress' || !p.total) return;
      archivos[p.file] = { l: p.loaded, t: p.total };
      let l = 0, t = 0;
      for (const k in archivos){ l += archivos[k].l; t += archivos[k].t; }
      postMessage({ tipo: 'carga', p: t ? l / t : 0, mb: t / 1048576 });
    },
  });
  return asr;
}

const rms = (a, i, j) => { let s = 0; for (let k = i; k < j; k++) s += a[k] * a[k]; return Math.sqrt(s / Math.max(1, j - i)); };

// Corta el audio en trozos de hasta 28 s, buscando un silencio para no partir una palabra
function trozos(audio, sr){
  const out = [], largo = 28 * sr, min = 20 * sr, paso = Math.round(0.1 * sr);
  let ini = 0;
  while (ini < audio.length){
    let fin = Math.min(audio.length, ini + largo);
    if (fin < audio.length){
      let mejor = fin, menor = Infinity;
      for (let k = ini + min; k + paso <= fin; k += paso){ const v = rms(audio, k, k + paso); if (v < menor){ menor = v; mejor = k + (paso >> 1); } }
      fin = mejor;
    }
    out.push([ini, fin]); ini = fin;
  }
  return out;
}

onmessage = async e => {
  const { audio, sr } = e.data;
  try {
    const a = await modelo();
    postMessage({ tipo: 'escuchando' });
    const partes = trozos(audio, sr);
    for (let i = 0; i < partes.length; i++){
      const [ini, fin] = partes[i], off = ini / sr, largo = (fin - ini) / sr;
      let chunks = [];
      if (rms(audio, ini, fin) > 0.003){   // en silencio no se busca nada (Whisper inventa frases)
        const r = await a(audio.subarray(ini, fin), { language: 'spanish', task: 'transcribe', return_timestamps: true });
        const cs = r.chunks && r.chunks.length ? r.chunks : [{ timestamp: [0, largo], text: r.text || '' }];
        chunks = cs.map(c => ({
          text: c.text,
          timestamp: [c.timestamp[0] == null ? null : Math.min(largo, c.timestamp[0]) + off,
                      c.timestamp[1] == null ? largo + off : Math.min(largo, c.timestamp[1]) + off],
        }));
      }
      postMessage({ tipo: 'avance', p: (i + 1) / partes.length, chunks });
    }
    postMessage({ tipo: 'fin' });
  } catch (err){
    postMessage({ tipo: 'error', msg: String((err && err.message) || err) });
  }
};
