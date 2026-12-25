/**
 * Música del viaje: seis variaciones del mismo tema (una por lugar y otra para la carta) en un solo archivo.
 * Suenan sincronizadas y se funden al cambiar de lugar. Partitura y sonidos hechos en código, sin samples de terceros.
 */
const SEG = 24.5, GUARD = 0.25, LOOP = 24;
let ctx = null, master = null, gains = [], loading = null, ducked = false, want = -1;
let muted = false;
try { muted = localStorage.getItem("cuadro-silencio") === "1"; } catch { /* sin almacenamiento */ }

export const music = {
  get muted() { return muted; },
  /** Llamar desde un toque: los celulares solo permiten sonido después de uno */
  unlock() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch { /* no soportado */ }
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0;
      master.connect(ctx.destination);
      loading = fetch("./audio/viaje.mp3").then((r) => r.arrayBuffer()).then(decode).then(begin).catch(() => {});
    }
    if (ctx.state !== "running") ctx.resume().catch(() => {});
    level();
  },
  /** 0..4 lugares, 5 carta, -1 silencio */
  track(i) { want = i; mix(2.6); },
  duck(on) { ducked = on; level(0.6); },
  toggle() {
    muted = !muted;
    try { localStorage.setItem("cuadro-silencio", muted ? "1" : "0"); } catch { /* sin almacenamiento */ }
    this.unlock();
    level(0.3);
    return muted;
  },
  pause() { ctx?.suspend?.().catch(() => {}); },
  resume() { if (ctx && want >= 0) ctx.resume().catch(() => {}); },
  get loaded() { return loading; }
};

async function decode(buf) {
  const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  try { return await new Off(2, 32000, 32000).decodeAudioData(buf.slice(0)); } catch { return ctx.decodeAudioData(buf); }
}
function begin(buffer) {
  const t = ctx.currentTime + 0.06;
  gains = [0, 1, 2, 3, 4, 5].map((i) => {
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = buffer; s.loop = true;
    s.loopStart = i * SEG + GUARD; s.loopEnd = s.loopStart + LOOP;
    g.gain.value = 0;
    s.connect(g).connect(master);
    s.start(t, s.loopStart);
    return g;
  });
  mix(1.2);
}
function mix(secs) {
  if (!ctx) return;
  const t = ctx.currentTime;
  gains.forEach((g, i) => { g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(i === want ? 0.9 : 0, t, secs / 3); });
}
function level(secs = 0.8) {
  if (!master) return;
  master.gain.cancelScheduledValues(ctx.currentTime);
  master.gain.setTargetAtTime(muted ? 0 : ducked ? 0.10 : 0.62, ctx.currentTime, secs / 3);
}
document.addEventListener("visibilitychange", () => (document.hidden ? music.pause() : music.resume()));
