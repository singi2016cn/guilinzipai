// 打牌音效与背景音乐（D-068）：Web Audio API 实时合成，无需外部音频文件。
// 背景音乐内置 3 首五声音阶小调，按播放列表依次播放，全部播完再从头循环；
// 音效覆盖选牌、出牌、摸牌、碰、吃、扫/开舵、过、胡牌、荒牌等牌桌动作（参考斗地主手感）。
// 浏览器自动播放策略：首次用户手势（pointerdown / keydown）时 unlock() 创建并恢复 AudioContext，
// 之后开始播放背景音乐；玩家可在开局页或牌桌 HUD 分别开关音乐与音效，设置持久化到 localStorage。

export type SfxName =
  | 'click' | 'select' | 'draw' | 'discard' | 'pass'
  | 'peng' | 'chi' | 'meld' | 'chongduo' | 'hu' | 'lose'
  | 'start' | 'reveal';

const MUSIC_KEY = 'guilin-audio-music';
const SFX_KEY = 'guilin-audio-sfx';

function readToggle(key: string): boolean {
  try {
    return localStorage.getItem(key) !== 'off';
  } catch {
    return true;
  }
}

function writeToggle(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? 'on' : 'off');
  } catch {
    /* 隐私模式 / 无 localStorage 时忽略 */
  }
}

const midiToFreq = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

interface TrackNote {
  step: number;
  midi: number;
  len: number;   // 以八分音符步长为 1
  gain?: number;
}

interface Track {
  name: string;
  bpm: number;
  steps: number;
  lead: TrackNote[];
  bass: TrackNote[];
  arp?: TrackNote[];
  drums?: number[];
}

const n = (step: number, midi: number, len = 1, gain = 1): TrackNote => ({ step, midi, len, gain });

// 五声音阶（宫商角徵羽）旋律，MIDI：C4=60 D4=62 E4=64 G4=67 A4=69 C5=72 D5=74 E5=76 G5=79 A5=81
const MUSIC_TRACKS: Track[] = [
  {
    name: '山水小调',
    bpm: 96,
    steps: 64,
    lead: [
      n(0, 76, 2), n(2, 79), n(3, 81), n(4, 79, 2), n(6, 76, 2),
      n(8, 74, 2), n(10, 76), n(11, 79), n(12, 76, 2), n(14, 74, 2),
      n(16, 72, 2), n(18, 74), n(19, 76), n(20, 79, 2), n(22, 81, 2),
      n(24, 79, 2), n(26, 76, 2), n(28, 74, 2), n(30, 72, 2),
      n(32, 69, 2), n(34, 72, 2), n(36, 74, 2), n(38, 76, 2),
      n(40, 79, 2), n(42, 76, 2), n(44, 74, 2), n(46, 72, 2),
      n(48, 74, 2), n(50, 76, 2), n(52, 79, 2), n(54, 76, 2),
      n(56, 74, 2), n(58, 72, 2), n(60, 69, 4),
    ],
    bass: [
      n(0, 48, 4), n(4, 48, 4), n(8, 45, 4), n(12, 45, 4),
      n(16, 43, 4), n(20, 43, 4), n(24, 50, 4), n(28, 50, 4),
      n(32, 45, 4), n(36, 45, 4), n(40, 43, 4), n(44, 43, 4),
      n(48, 48, 4), n(52, 48, 4), n(56, 45, 4), n(60, 45, 4),
    ],
    drums: [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60],
  },
  {
    name: '牌桌欢歌',
    bpm: 112,
    steps: 64,
    lead: [
      n(0, 72), n(1, 74), n(2, 76, 2), n(4, 79), n(5, 76), n(6, 74, 2),
      n(8, 72), n(9, 74), n(10, 76), n(11, 79), n(12, 81, 2), n(14, 79, 2),
      n(16, 76), n(17, 74), n(18, 72, 2), n(20, 74), n(21, 76), n(22, 79, 2),
      n(24, 81), n(25, 79), n(26, 76), n(27, 74), n(28, 72, 2), n(30, 69, 2),
      n(32, 74), n(33, 76), n(34, 79, 2), n(36, 76), n(37, 74), n(38, 72, 2),
      n(40, 69), n(41, 72), n(42, 74, 2), n(44, 76, 2), n(46, 79, 2),
      n(48, 81, 2), n(50, 79), n(51, 76), n(52, 74, 2), n(54, 76, 2),
      n(56, 72, 2), n(58, 74, 2), n(60, 76, 4),
    ],
    bass: [
      n(0, 48, 2), n(2, 55, 2), n(4, 48, 2), n(6, 55, 2),
      n(8, 45, 2), n(10, 52, 2), n(12, 45, 2), n(14, 52, 2),
      n(16, 43, 2), n(18, 50, 2), n(20, 43, 2), n(22, 50, 2),
      n(24, 48, 2), n(26, 55, 2), n(28, 48, 2), n(30, 55, 2),
      n(32, 50, 2), n(34, 57, 2), n(36, 50, 2), n(38, 57, 2),
      n(40, 43, 2), n(42, 50, 2), n(44, 43, 2), n(46, 50, 2),
      n(48, 48, 2), n(50, 55, 2), n(52, 48, 2), n(54, 55, 2),
      n(56, 45, 2), n(58, 52, 2), n(60, 45, 2), n(62, 52, 2),
    ],
    arp: [
      n(0, 72, 1, 0.8), n(2, 76, 1, 0.8), n(4, 79, 1, 0.8), n(6, 76, 1, 0.8),
      n(8, 72, 1, 0.8), n(10, 76, 1, 0.8), n(12, 79, 1, 0.8), n(14, 76, 1, 0.8),
      n(16, 69, 1, 0.8), n(18, 74, 1, 0.8), n(20, 76, 1, 0.8), n(22, 74, 1, 0.8),
      n(24, 72, 1, 0.8), n(26, 76, 1, 0.8), n(28, 79, 1, 0.8), n(30, 76, 1, 0.8),
      n(32, 74, 1, 0.8), n(34, 76, 1, 0.8), n(36, 79, 1, 0.8), n(38, 76, 1, 0.8),
      n(40, 69, 1, 0.8), n(42, 72, 1, 0.8), n(44, 74, 1, 0.8), n(46, 72, 1, 0.8),
      n(48, 72, 1, 0.8), n(50, 76, 1, 0.8), n(52, 79, 1, 0.8), n(54, 76, 1, 0.8),
      n(56, 69, 1, 0.8), n(58, 72, 1, 0.8), n(60, 74, 1, 0.8), n(62, 72, 1, 0.8),
    ],
    drums: Array.from({ length: 32 }, (_, i) => i * 2),
  },
  {
    name: '轻舟晚唱',
    bpm: 80,
    steps: 64,
    lead: [
      n(0, 79, 4), n(4, 81, 2), n(6, 79, 2), n(8, 76, 4), n(12, 74, 4),
      n(16, 72, 2), n(18, 74, 2), n(20, 76, 4), n(24, 79, 2), n(26, 76, 2), n(28, 74, 4),
      n(32, 69, 4), n(36, 72, 2), n(38, 74, 2), n(40, 76, 4), n(44, 79, 4),
      n(48, 81, 2), n(50, 79, 2), n(52, 76, 2), n(54, 74, 2), n(56, 72, 4), n(60, 69, 4),
    ],
    bass: [
      n(0, 48, 8), n(8, 45, 8), n(16, 43, 8), n(24, 50, 8),
      n(32, 45, 8), n(40, 43, 8), n(48, 48, 8), n(56, 45, 8),
    ],
    arp: [
      n(0, 72, 1), n(2, 76, 1), n(4, 79, 1), n(6, 76, 1),
      n(8, 72, 1), n(10, 76, 1), n(12, 79, 1), n(14, 76, 1),
      n(16, 69, 1), n(18, 72, 1), n(20, 76, 1), n(22, 72, 1),
      n(24, 74, 1), n(26, 79, 1), n(28, 81, 1), n(30, 79, 1),
      n(32, 69, 1), n(34, 72, 1), n(36, 76, 1), n(38, 72, 1),
      n(40, 69, 1), n(42, 72, 1), n(44, 76, 1), n(46, 72, 1),
      n(48, 72, 1), n(50, 76, 1), n(52, 79, 1), n(54, 76, 1),
      n(56, 69, 1), n(58, 72, 1), n(60, 76, 1), n(62, 72, 1),
    ],
    drums: [0, 8, 16, 24, 32, 40, 48, 56],
  },
];

export const AUDIO_TRACK_NAMES = MUSIC_TRACKS.map((t) => t.name);

class AudioManager {
  musicEnabled = readToggle(MUSIC_KEY);
  sfxEnabled = readToggle(SFX_KEY);

  private ctx: AudioContext | null = null;
  private musicGain: GainNode | null = null;
  private musicBus: BiquadFilterNode | null = null;
  private sfxGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private musicTimer: number | undefined;
  private trackIndex = 0;
  private stepIndex = 0;
  private nextStepTime = 0;

  // 首次用户手势：创建 / 恢复 AudioContext，并开始播放背景音乐
  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      try {
        const Ctor = window.AudioContext
          ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        const ctx = new Ctor();
        this.ctx = ctx;
        const master = ctx.createGain();
        master.gain.value = 0.9;
        master.connect(ctx.destination);

        const musicGain = ctx.createGain();
        musicGain.gain.value = this.musicEnabled ? 1 : 0;
        musicGain.connect(master);
        this.musicGain = musicGain;

        const musicBus = ctx.createBiquadFilter();
        musicBus.type = 'lowpass';
        musicBus.frequency.value = 2600;
        musicBus.Q.value = 0.5;
        musicBus.connect(musicGain);
        this.musicBus = musicBus;

        const sfxGain = ctx.createGain();
        sfxGain.gain.value = 0.9;
        sfxGain.connect(master);
        this.sfxGain = sfxGain;

        this.noiseBuffer = this.makeNoise(ctx);
      } catch {
        this.ctx = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    if (this.musicEnabled) this.startMusic();
  }

  toggleMusic(): boolean {
    this.musicEnabled = !this.musicEnabled;
    writeToggle(MUSIC_KEY, this.musicEnabled);
    if (this.musicEnabled) {
      this.unlock();
      this.startMusic();
    } else {
      this.stopMusic();
    }
    return this.musicEnabled;
  }

  toggleSfx(): boolean {
    this.sfxEnabled = !this.sfxEnabled;
    writeToggle(SFX_KEY, this.sfxEnabled);
    if (this.sfxEnabled) this.unlock();
    return this.sfxEnabled;
  }

  private makeNoise(ctx: AudioContext): AudioBuffer {
    const len = Math.floor(ctx.sampleRate);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return buf;
  }

  // ===== 背景音乐：3 首循环播放列表 =====
  private startMusic(): void {
    const ctx = this.ctx;
    if (!ctx || !this.musicEnabled || !this.musicGain) return;
    this.musicGain.gain.setTargetAtTime(1, ctx.currentTime, 0.04);
    if (this.musicTimer !== undefined) return;
    this.stepIndex = 0;
    this.nextStepTime = ctx.currentTime + 0.08;
    this.musicTimer = window.setInterval(() => this.musicTick(), 80);
    this.musicTick();
  }

  private stopMusic(): void {
    if (this.musicTimer !== undefined) {
      window.clearInterval(this.musicTimer);
      this.musicTimer = undefined;
    }
    if (this.ctx && this.musicGain) {
      this.musicGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
    }
  }

  private musicTick(): void {
    const ctx = this.ctx;
    if (!ctx || !this.musicEnabled) return;
    while (this.nextStepTime < ctx.currentTime + 0.3) {
      const track = MUSIC_TRACKS[this.trackIndex];
      this.scheduleMusicStep(track, this.stepIndex, this.nextStepTime);
      const stepDur = 60 / track.bpm / 2;
      this.nextStepTime += stepDur;
      this.stepIndex++;
      if (this.stepIndex >= track.steps) {
        this.stepIndex = 0;
        this.trackIndex = (this.trackIndex + 1) % MUSIC_TRACKS.length;
      }
    }
  }

  private scheduleMusicStep(track: Track, step: number, time: number): void {
    const stepDur = 60 / track.bpm / 2;
    for (const note of track.lead) {
      if (note.step !== step) continue;
      this.musicNote(time, note.midi, stepDur * note.len * 0.92, 'triangle', 0.09 * (note.gain ?? 1));
    }
    for (const note of track.bass) {
      if (note.step !== step) continue;
      this.musicNote(time, note.midi, stepDur * note.len * 0.95, 'sine', 0.12 * (note.gain ?? 1));
    }
    for (const note of track.arp ?? []) {
      if (note.step !== step) continue;
      this.musicNote(time, note.midi, stepDur * note.len * 0.8, 'sine', 0.04 * (note.gain ?? 1));
    }
    if (track.drums?.includes(step)) {
      this.percussion(time, step % 8 === 0 ? 'low' : 'tick');
    }
  }

  private musicNote(time: number, midi: number, dur: number, type: OscillatorType, peak: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.musicBus) return;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(midiToFreq(midi), time);
    const g = ctx.createGain();
    const attack = Math.min(0.025, dur * 0.25);
    g.gain.setValueAtTime(0.0001, time);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), time + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    osc.connect(g);
    g.connect(this.musicBus);
    osc.start(time);
    osc.stop(time + dur + 0.03);
  }

  private percussion(time: number, kind: 'low' | 'tick'): void {
    const ctx = this.ctx;
    if (!ctx || !this.musicGain) return;
    if (kind === 'low') {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(95, time);
      osc.frequency.exponentialRampToValueAtTime(55, time + 0.09);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, time);
      g.gain.exponentialRampToValueAtTime(0.06, time + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, time + 0.12);
      osc.connect(g);
      g.connect(this.musicGain);
      osc.start(time);
      osc.stop(time + 0.14);
    } else {
      this.noiseBurst(time, 0.025, 0.018, 'highpass', 3500, undefined, this.musicGain);
    }
  }

  // ===== 打牌音效 =====
  playSfx(name: SfxName): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ctx;
    if (!ctx || !this.sfxGain) return;
    if (ctx.state === 'suspended') void ctx.resume();
    switch (name) {
      case 'click':
        this.sfxTone(0, 760, 0.045, 'triangle', 0.12, 620);
        break;
      case 'select':
        this.sfxTone(0, 620, 0.05, 'sine', 0.12, 820);
        break;
      case 'draw':
        this.sfxNoise(0, 0.06, 0.14, 'bandpass', 900, 1500);
        this.sfxTone(0, 520, 0.04, 'sine', 0.06, 440);
        break;
      case 'discard':
        this.sfxNoise(0, 0.14, 0.26, 'bandpass', 1800, 500);
        this.sfxTone(0.02, 180, 0.09, 'triangle', 0.18, 110);
        break;
      case 'pass':
        this.sfxTone(0, 260, 0.1, 'triangle', 0.13, 200);
        break;
      case 'peng':
        this.sfxTone(0, 523.25, 0.12, 'triangle', 0.2);
        this.sfxTone(0.08, 783.99, 0.16, 'triangle', 0.2);
        this.sfxNoise(0, 0.05, 0.12, 'bandpass', 1400);
        break;
      case 'chi':
        [587.33, 698.46, 880].forEach((f, i) => {
          this.sfxTone(i * 0.06, f, 0.11, 'triangle', 0.16);
        });
        break;
      case 'meld':
        this.sfxNoise(0, 0.12, 0.22, 'lowpass', 700, 200);
        this.sfxTone(0, 150, 0.15, 'sine', 0.28, 85);
        [392, 587.33, 783.99].forEach((f, i) => {
          this.sfxTone(0.03 + i * 0.08, f, 0.16, 'triangle', 0.16);
        });
        break;
      case 'chongduo':
        [392, 523.25, 659.25, 783.99].forEach((f, i) => {
          this.sfxTone(i * 0.02, f, 0.35, 'triangle', 0.14);
        });
        this.sfxNoise(0, 0.25, 0.18, 'highpass', 2500);
        break;
      case 'hu': {
        const seq: [number, number, number][] = [
          [0, 523.25, 0.16], [0.12, 659.25, 0.16], [0.24, 783.99, 0.18],
          [0.38, 1046.5, 0.22], [0.56, 1318.5, 0.2], [0.7, 1568, 0.45],
        ];
        for (const [delay, freq, dur] of seq) {
          this.sfxTone(delay, freq, dur, 'triangle', 0.2);
          this.sfxTone(delay, freq * 0.5, dur, 'sine', 0.08);
        }
        this.sfxTone(0.7, 523.25, 0.5, 'triangle', 0.12);
        this.sfxNoise(0.68, 0.4, 0.12, 'highpass', 5000);
        break;
      }
      case 'lose':
        [[0, 440], [0.16, 392], [0.32, 329.63], [0.5, 261.63]].forEach(([delay, freq]) => {
          this.sfxTone(delay, freq, 0.32, 'triangle', 0.16);
        });
        break;
      case 'start':
        this.sfxNoise(0, 0.18, 0.16, 'bandpass', 1200, 400);
        [523.25, 659.25, 783.99].forEach((f, i) => {
          this.sfxTone(0.05 + i * 0.07, f, 0.16, 'triangle', 0.14);
        });
        break;
      case 'reveal':
        for (let i = 0; i < 6; i++) {
          this.sfxNoise(i * 0.035, 0.03, 0.08, 'bandpass', 1400 + i * 100);
        }
        this.sfxTone(0.24, 783.99, 0.25, 'triangle', 0.16);
        this.sfxTone(0.24, 1046.5, 0.25, 'sine', 0.08);
        break;
      default:
        break;
    }
  }

  private sfxTone(delay: number, freq: number, dur: number, type: OscillatorType, gain: number, slideTo?: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfxGain) return;
    const t = ctx.currentTime + 0.005 + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + Math.min(0.015, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + dur + 0.03);
  }

  private sfxNoise(
    delay: number,
    dur: number,
    gain: number,
    filterType: BiquadFilterType,
    f0: number,
    f1?: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.sfxGain) return;
    const t = ctx.currentTime + 0.005 + delay;
    this.noiseBurst(t, dur, gain, filterType, f0, f1, this.sfxGain);
  }

  private noiseBurst(
    time: number,
    dur: number,
    gain: number,
    filterType: BiquadFilterType,
    f0: number,
    f1: number | undefined,
    dest: AudioNode,
  ): void {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(f0, time);
    if (f1 !== undefined) filter.frequency.exponentialRampToValueAtTime(Math.max(20, f1), time + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, time);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), time + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(dest);
    src.start(time);
    src.stop(time + dur + 0.02);
  }
}

export const audio = new AudioManager();
