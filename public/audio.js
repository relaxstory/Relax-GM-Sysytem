// 筆電上的播放器。BGM 以串流播放，音效預先解碼以縮短延遲。
const FADE = 1.5;
const clamp = (v) => Math.min(1, Math.max(0, Number(v) || 0));

export class Player {
  constructor(onChange) {
    this.onChange = onChange;
    this.volume = { bgm: 0.7, sfx: 0.9 };
    this.current = null; // { file, audio, gain, paused }
    this.fading = new Set(); // 淡出中的舊曲目
    this.effects = new Map(); // 播放中的音效 → 檔名
    this.tracks = []; // BGM 清單，供上一首／下一首使用
    this.revision = 0;
    this.last = null; // 停止後仍記得位置
    this.buffers = new Map();
  }

  get state() {
    return {
      started: this.ctx?.state === 'running',
      file: this.current?.file ?? null,
      paused: this.current?.paused ?? false,
      volume: this.volume,
      effects: [...new Set(this.effects.values())],
    };
  }

  url(kind, file) {
    return `/media/${kind}/${encodeURIComponent(file)}?r=${this.revision}`;
  }

  /** 劇本切換時停止播放；同一劇本更新檔案時只清掉已載入的音效。 */
  setScript({ script, revision, library }) {
    this.tracks = library.bgm;
    if (script !== this.script) {
      if (this.ctx && this.script !== undefined) this.stopAll();
      this.last = null;
      this.buffers.clear();
    } else if (revision !== this.revision) this.buffers.clear();
    const changed = script !== this.script;
    this.script = script;
    this.revision = revision;
    if (changed) this.onChange();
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
      case 'prev': await this.step(-1); break;
      case 'next': await this.step(1); break;
      case 'pause': this.pause(); break;
      case 'resume': await this.resume(); break;
      case 'stop': this.fadeOut(FADE); break;
      case 'sfx': await this.effect(file); break;
      case 'stopSfx': this.stopEffects(); break;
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

  /** 依清單順序切換，到頭尾時循環。 */
  async step(direction) {
    const count = this.tracks.length;
    if (!count) throw new Error('沒有可播放的 BGM');
    const index = this.tracks.indexOf(this.last);
    const next = index < 0 ? (direction > 0 ? 0 : count - 1) : (index + direction + count) % count;
    await this.play(this.tracks[next]);
  }

  async play(file) {
    this.last = file;
    const audio = new Audio(this.url('bgm', file));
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
      const loading = fetch(this.url('sfx', file))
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
    if (generation !== this.generation) return; // 載入期間按了停止
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.bus.sfx);
    source.onended = () => { if (this.effects.delete(source)) this.onChange(); };
    this.effects.set(source, file);
    source.start();
  }

  stopEffects() {
    this.generation = (this.generation ?? 0) + 1;
    for (const source of this.effects.keys()) source.stop();
    this.effects.clear();
  }

  stopAll() {
    this.stopEffects();
    for (const track of [...this.fading]) this.dispose(track);
    this.fadeOut(0.1);
  }

  setVolume(bus, value) {
    if (!Object.hasOwn(this.volume, bus)) throw new Error('不支援的音量');
    this.volume = { ...this.volume, [bus]: clamp(value) };
    this.ramp(this.bus[bus], this.volume[bus], 0.05);
  }
}
