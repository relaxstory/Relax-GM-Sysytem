// 筆電上的播放器。BGM 以串流播放，音效預先解碼以縮短延遲。
const FADE = 1.5;
const clamp = (v) => Math.min(1, Math.max(0, Number(v) || 0));
const url = (kind, file) => `/media/${kind}/${encodeURIComponent(file)}`;

export class Player {
  constructor(onChange) {
    this.onChange = onChange;
    this.volume = { bgm: 0.7, sfx: 0.9 };
    this.current = null; // { file, audio, gain, paused }
    this.fading = new Set(); // 淡出中的舊曲目
    this.effects = new Set();
    this.buffers = new Map();
  }

  get state() {
    return {
      started: this.ctx?.state === 'running',
      file: this.current?.file ?? null,
      paused: this.current?.paused ?? false,
      volume: this.volume,
    };
  }

  /** 必須由使用者點擊觸發，瀏覽器才允許發出聲音。 */
  async start() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.ctx.onstatechange = () => this.onChange();
      this.bus = {};
      for (const name of ['bgm', 'sfx']) {
        this.bus[name] = this.ctx.createGain();
        this.bus[name].gain.value = this.volume[name];
        this.bus[name].connect(this.ctx.destination);
      }
    }
    await this.ctx.resume();
    this.onChange();
  }

  async run({ action, file, bus, value }) {
    if (!this.state.started) throw new Error('請先在筆電上按「開場」');
    switch (action) {
      case 'play': await this.play(file); break;
      case 'pause': this.pause(); break;
      case 'resume': await this.resume(); break;
      case 'stop': this.fadeOut(FADE); break;
      case 'sfx': await this.effect(file); break;
      case 'stopAll': this.stopAll(); break;
      case 'volume': this.setVolume(bus, value); break;
      default: throw new Error('不支援的指令');
    }
    this.onChange();
  }

  ramp(gain, to, seconds) {
    const now = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(to, now + seconds);
  }

  async play(file) {
    const audio = new Audio(url('bgm', file));
    audio.loop = true;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    this.ctx.createMediaElementSource(audio).connect(gain).connect(this.bus.bgm);
    const track = { file, audio, gain, paused: false };
    this.fadeOut(FADE);
    this.current = track;
    try {
      await audio.play();
    } catch (error) {
      if (this.current !== track) return; // 播放前又換了別首
      this.current = null;
      this.onChange();
      throw new Error(`無法播放：${file}`, { cause: error });
    }
    if (this.current === track) this.ramp(gain, 1, FADE);
  }

  pause() {
    if (!this.current) return;
    this.current.paused = true;
    this.current.audio.pause();
  }

  async resume() {
    if (!this.current) return;
    this.current.paused = false;
    await this.current.audio.play();
  }

  fadeOut(seconds) {
    const old = this.current;
    this.current = null;
    if (!old) return;
    this.fading.add(old);
    this.ramp(old.gain, 0, seconds);
    setTimeout(() => this.dispose(old), seconds * 1000 + 50);
  }

  dispose(track) {
    if (!this.fading.delete(track)) return;
    track.audio.pause();
    track.audio.removeAttribute('src');
    track.gain.disconnect();
  }

  loadEffect(file) {
    if (!this.buffers.has(file)) {
      const loading = fetch(url('sfx', file))
        .then((r) => { if (!r.ok) throw new Error(r.statusText); return r.arrayBuffer(); })
        .then((data) => this.ctx.decodeAudioData(data));
      loading.catch(() => this.buffers.delete(file));
      this.buffers.set(file, loading);
    }
    return this.buffers.get(file);
  }

  async effect(file) {
    const generation = this.generation;
    const buffer = await this.loadEffect(file).catch(() => { throw new Error(`無法播放：${file}`); });
    if (generation !== this.generation) return; // 載入期間按了全部停止
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.bus.sfx);
    source.onended = () => this.effects.delete(source);
    this.effects.add(source);
    source.start();
  }

  stopAll() {
    this.generation = (this.generation ?? 0) + 1;
    for (const track of [...this.fading]) this.dispose(track);
    this.fadeOut(0.1);
    for (const source of this.effects) source.stop();
    this.effects.clear();
  }

  setVolume(bus, value) {
    if (!Object.hasOwn(this.volume, bus)) throw new Error('不支援的音量');
    this.volume = { ...this.volume, [bus]: clamp(value) };
    this.ramp(this.bus[bus], this.volume[bus], 0.05);
  }
}
