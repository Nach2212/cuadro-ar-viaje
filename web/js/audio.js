/**
 * Controlador de música ambiental suave.
 * - Intenta cargar `./audio/musica.mp3` (opcional).
 * - Si no existe, genera automáticamente una melodía pentatónica japonesa serena
 *   (escala Yo / caja de música cálida) usando Web Audio API, sin archivos externos.
 * - Respeta las políticas de iOS Safari: solo arranca tras una interacción del usuario.
 */

export class AmbientAudioController {
  constructor(mp3Url = "./audio/musica.mp3") {
    this.mp3Url = mp3Url;
    this.playing = false;
    this.mode = null; // "mp3" | "synth"
    this.audioEl = null;
    this.ctx = null;
    this.masterGain = null;
    this.synthTimer = null;
    this.noteIndex = 0;

    // Escala pentatónica japonesa cálida (D4, E4, G4, A4, B4, D5, E5, G5)
    this.scale = [293.66, 329.63, 392.0, 440.0, 493.88, 587.33, 659.25, 783.99];
    this.pattern = [0, 2, 3, 5, 4, 2, 1, 3, 6, 5, 3, 2];
  }

  isPlaying() {
    return this.playing;
  }

  async start() {
    if (this.playing) return true;

    // Intentar primero MP3 personalizado si existe
    try {
      const head = await fetch(this.mp3Url, { method: "HEAD" });
      if (head.ok) {
        if (!this.audioEl) {
          this.audioEl = new Audio(this.mp3Url);
          this.audioEl.loop = true;
          this.audioEl.volume = 0.35;
          this.audioEl.playsInline = true;
        }
        await this.audioEl.play();
        this.mode = "mp3";
        this.playing = true;
        return true;
      }
    } catch {
      // Fallback silencioso a síntesis Web Audio
    }

    return this._startSynth();
  }

  _startSynth() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;

      if (!this.ctx) {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = 0.14;
        this.masterGain.connect(this.ctx.destination);
      }

      if (this.ctx.state === "suspended") {
        this.ctx.resume();
      }

      this.mode = "synth";
      this.playing = true;
      this._playNextNote();
      this.synthTimer = setInterval(() => this._playNextNote(), 1750);
      return true;
    } catch {
      return false;
    }
  }

  _playNextNote() {
    if (!this.playing || !this.ctx || this.ctx.state !== "running") return;

    const now = this.ctx.currentTime;
    const freq = this.scale[this.pattern[this.noteIndex % this.pattern.length]];
    this.noteIndex += 1;

    const osc = this.ctx.createOscillator();
    const harmonic = this.ctx.createOscillator();
    const env = this.ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);

    harmonic.type = "triangle";
    harmonic.frequency.setValueAtTime(freq * 2, now);

    const harmGain = this.ctx.createGain();
    harmGain.gain.value = 0.15;

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.45, now + 0.08);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 2.4);

    osc.connect(env);
    harmonic.connect(harmGain);
    harmGain.connect(env);
    env.connect(this.masterGain);

    osc.start(now);
    harmonic.start(now);
    osc.stop(now + 2.5);
    harmonic.stop(now + 2.5);
  }

  pause() {
    this.playing = false;
    if (this.audioEl) {
      this.audioEl.pause();
    }
    if (this.synthTimer) {
      clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
    if (this.ctx && this.ctx.state === "running") {
      this.ctx.suspend().catch(() => {});
    }
  }

  async toggle() {
    if (this.playing) {
      this.pause();
      return false;
    }
    return this.start();
  }
}
