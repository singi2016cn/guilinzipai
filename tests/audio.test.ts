import { describe, expect, it } from 'vitest';
import { audio, AUDIO_TRACK_NAMES } from '../src/ui/audio';

describe('音效与背景音乐（D-068）', () => {
  it('内置至少 3 首背景音乐，名称不重复（播放列表循环）', () => {
    expect(AUDIO_TRACK_NAMES.length).toBeGreaterThanOrEqual(3);
    expect(new Set(AUDIO_TRACK_NAMES).size).toBe(AUDIO_TRACK_NAMES.length);
  });

  it('音乐与音效默认开启，可分别关闭再开启', () => {
    expect(audio.musicEnabled).toBe(true);
    expect(audio.sfxEnabled).toBe(true);

    expect(audio.toggleMusic()).toBe(false);
    expect(audio.musicEnabled).toBe(false);
    expect(audio.toggleMusic()).toBe(true);
    expect(audio.musicEnabled).toBe(true);

    expect(audio.toggleSfx()).toBe(false);
    expect(audio.sfxEnabled).toBe(false);
    expect(audio.toggleSfx()).toBe(true);
    expect(audio.sfxEnabled).toBe(true);
  });

  it('未解锁 / 无 AudioContext 时播放音效安全跳过', () => {
    expect(() => audio.playSfx('discard')).not.toThrow();
    expect(() => audio.playSfx('hu')).not.toThrow();
  });
});
