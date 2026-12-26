import { describe, it, expect } from 'vitest';
import type { Card, GameState, Meld } from '../src/core/types';
import { createGame, applyAction, legalActions } from '../src/core/game';

const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
  id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
  color: [2, 7, 10].includes(r) ? 'red' : 'black',
} as Card);

// 比区已有一个「开舵」（四张同牌）
const fourKindMeld = (c: 'lower' | 'upper', r: number): Meld => ({
  type: 'kaiduo', concealed: false,
  cards: [mk(c, r, 1), mk(c, r, 2), mk(c, r, 3), mk(c, r, 4)],
});

// 构造：seat0 比区若干比、手牌若干，seat2 打出 target 触发响应
function responseState(hand0: Card[], melds0: Meld[], target: Card): GameState {
  const base = createGame(
    { seed: 11, playerCount: 3, oilThreshold: 10, wakeMode: 'none' },
    { fixedDealer: 0 },
  );
  return {
    ...base,
    phase: 'response',
    currentSeat: 2,
    lastDiscard: { seat: 2, card: target },
    discards: [{ seat: 2, card: target }],
    lastDraw: undefined,
    players: base.players.map((p) =>
      p.seat === 0 ? { ...p, hand: hand0, melds: melds0 } : p,
    ),
  };
}

describe('重舵免弃牌（D-037）', () => {
  it('响应开舵形成第二个四张比 → 重舵免打，下家直接摸牌', () => {
    // 比区已有一个开舵（大玖×4）；手里三张小五，别人打出第四张小五 → 开舵
    const target = mk('lower', 5, 4);
    const hand0 = [
      mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('lower', 8, 1), mk('lower', 9, 1),
    ];
    const state = responseState(hand0, [fourKindMeld('upper', 9)], target);
    const kai = legalActions(state, 0).find((a) => a.type === 'kaiduo');
    expect(kai).toBeDefined();
    const r = applyAction(state, kai!);
    expect(r.error).toBeUndefined();
    // 关键：不进入 seat0 的 discard，而是下家 seat1 摸牌
    expect(r.state.currentSeat).toBe(1);
    expect(r.state.phase).toBe('discard');
    expect(r.state.lastDraw?.seat).toBe(1);
    expect(r.events.some((e) => e.type === 'chongduo')).toBe(true);
    // seat0 比区有两个四张比
    const p0 = r.state.players[0];
    expect(p0.melds.filter((m) => m.cards.length === 4)).toHaveLength(2);
  });

  it('只有一个四张比（单舵）时照常打牌，不免弃牌', () => {
    // 比区已有一个开舵；手里三张小五 + 别人打第四张 → 开舵后就是第二个四张比 = 重舵
    // 这里改为：比区无四张比，手里三张小五开舵 → 只有 1 个四张比 → 照常打
    const target = mk('lower', 5, 4);
    const hand0 = [
      mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
    ];
    const state = responseState(hand0, [], target);
    const kai = legalActions(state, 0).find((a) => a.type === 'kaiduo');
    expect(kai).toBeDefined();
    const r = applyAction(state, kai!);
    // 单舵：仍是 seat0 的 discard 阶段，没有 chongduo 事件
    expect(r.state.currentSeat).toBe(0);
    expect(r.state.phase).toBe('discard');
    expect(r.events.some((e) => e.type === 'chongduo')).toBe(false);
  });

  it('起手自带重舵（chongduoFromStart）：非听牌时照常打牌', () => {
    // 比区已有两个开舵 → 重舵；但座位在 chongduoFromStart 中 → 需听牌才免打
    const target = mk('lower', 5, 4);
    const hand0 = [
      mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('lower', 8, 1), mk('lower', 9, 1),
    ];
    const state = responseState(hand0, [fourKindMeld('upper', 9), fourKindMeld('lower', 6)], target);
    state.chongduoFromStart = [0];
    const kai = legalActions(state, 0).find((a) => a.type === 'kaiduo');
    expect(kai).toBeDefined();
    const r = applyAction(state, kai!);
    // 起手自带重舵、非听牌 → 照常打牌（seat0 继续 discard）
    expect(r.state.currentSeat).toBe(0);
    expect(r.events.some((e) => e.type === 'chongduo')).toBe(false);
  });

  it('非起手自带的重舵：响应阶段比区接第四张成扫穿也免弃牌', () => {
    // 比区已有一个开舵（大玖×4）+ 一个坎（小三×3 盖）；别人打出第四张小三 → 扫穿
    const target = mk('lower', 3, 4);
    const kan: Meld = { type: 'kan', concealed: true, cards: [mk('lower', 3, 1), mk('lower', 3, 2), mk('lower', 3, 3)] };
    const hand0 = [
      mk('lower', 8, 1), mk('lower', 9, 1),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
    ];
    const state = responseState(hand0, [fourKindMeld('upper', 9), kan], target);
    const sao = legalActions(state, 0).find((a) => a.type === 'saochuan');
    expect(sao).toBeDefined();
    const r = applyAction(state, sao!);
    expect(r.state.currentSeat).toBe(1);
    expect(r.events.some((e) => e.type === 'chongduo')).toBe(true);
  });

  it('自摸成比形成重舵（摸第四张成扫穿）→ 免弃牌，下家直接摸牌', () => {
    const drawn = mk('lower', 5, 4);
    const base = createGame(
      { seed: 11, playerCount: 3, oilThreshold: 10, wakeMode: 'none' },
      { fixedDealer: 0 },
    );
    // D-074：摸到的牌不入手牌，仅放在 lastDraw
    const hand0 = [
      mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
    ];
    const state: GameState = {
      ...base,
      phase: 'discard', currentSeat: 0,
      lastDraw: { seat: 0, card: drawn },
      players: base.players.map((p) =>
        p.seat === 0 ? { ...p, hand: hand0, melds: [fourKindMeld('upper', 9)] } : p,
      ),
    };
    const sao = legalActions(state, 0).find((a) => a.type === 'saochuan');
    expect(sao).toBeDefined();
    const r = applyAction(state, sao!);
    expect(r.state.currentSeat).toBe(1);
    expect(r.state.phase).toBe('discard');
    expect(r.events.some((e) => e.type === 'chongduo')).toBe(true);
  });

  it('起手自带重舵 + 听牌：听牌时免弃牌，下家直接摸牌', () => {
    // 比区两个扫穿（大字，油数充足）；手牌小一、小二（听小三成一二三）+ 小九对将 → 听牌
    const target = mk('lower', 5, 4);
    const hand0 = [
      mk('lower', 1, 1), mk('lower', 2, 1),
      mk('lower', 9, 1), mk('lower', 9, 2),
      mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3),
    ];
    const saochuan1: Meld = { type: 'saochuan', concealed: true, cards: [mk('upper', 8, 1), mk('upper', 8, 2), mk('upper', 8, 3), mk('upper', 8, 4)] };
    const saochuan2: Meld = { type: 'saochuan', concealed: true, cards: [mk('upper', 6, 1), mk('upper', 6, 2), mk('upper', 6, 3), mk('upper', 6, 4)] };
    const state = responseState(hand0, [saochuan1, saochuan2], target);
    state.chongduoFromStart = [0];
    // 用开舵动作触发：接第四张小五成第二个... 这里比区已有两个四张比，开舵后是第三个
    const kai = legalActions(state, 0).find((a) => a.type === 'kaiduo');
    expect(kai).toBeDefined();
    const r = applyAction(state, kai!);
    // 起手自带重舵 + 听牌 → 免弃牌
    expect(r.state.currentSeat).toBe(1);
    expect(r.events.some((e) => e.type === 'chongduo')).toBe(true);
  });

  // issue #9：手上锁着一组四张同牌，自摸另成扫穿时即构成重舵 → 当场免打
  it('手上锁住四张同牌 + 自摸成扫穿 → 形成重舵免打（issue #9）', () => {
    const drawn = mk('lower', 1, 4);
    const base = createGame(
      { seed: 11, playerCount: 3, oilThreshold: 10, wakeMode: 'none' },
      { fixedDealer: 0 },
    );
    const hand0 = [
      mk('lower', 1, 1), mk('lower', 1, 2), mk('lower', 1, 3),
      mk('lower', 7, 1), mk('lower', 7, 2), mk('lower', 7, 3), mk('lower', 7, 4),
      mk('lower', 8, 1), mk('upper', 2, 1),
    ];
    const state: GameState = {
      ...base,
      phase: 'discard', currentSeat: 0,
      lastDraw: { seat: 0, card: drawn },
      players: base.players.map((p) => p.seat === 0 ? { ...p, hand: hand0, melds: [] } : p),
    };
    const sao = legalActions(state, 0).find((a) => a.type === 'saochuan');
    expect(sao).toBeDefined();
    const r = applyAction(state, sao!);
    // 形成重舵的这一手免打，下家直接摸牌
    expect(r.state.currentSeat).toBe(1);
    expect(r.state.phase).toBe('discard');
    expect(r.state.lastDraw?.seat).toBe(1);
    expect(r.events.some((e) => e.type === 'chongduo')).toBe(true);
  });

  // issue #13：重舵已经形成之后，碰 / 吃 / 扫这些都仍要继续打牌
  it('已重舵后再碰 → 照常打牌，不再免弃牌（issue #13）', () => {
    const target = mk('lower', 6, 3);
    const saochuan: Meld = {
      type: 'saochuan', concealed: true,
      cards: [mk('lower', 1, 1), mk('lower', 1, 2), mk('lower', 1, 3), mk('lower', 1, 4)],
    };
    // 手上：小六两张（够碰）+ 四张小七（锁住的四张组）+ 散牌；比区已有一个扫穿 → 本就重舵
    const hand0 = [
      mk('lower', 6, 1), mk('lower', 6, 2),
      mk('lower', 7, 1), mk('lower', 7, 2), mk('lower', 7, 3), mk('lower', 7, 4),
      mk('lower', 8, 1), mk('upper', 2, 1),
    ];
    const state = responseState(hand0, [saochuan], target);
    const peng = legalActions(state, 0).find((a) => a.type === 'peng');
    expect(peng).toBeDefined();
    const r = applyAction(state, peng!);
    expect(r.state.currentSeat).toBe(0);
    expect(r.state.phase).toBe('discard');
    expect(r.events.some((e) => e.type === 'chongduo')).toBe(false);
  });

  it('已重舵后再吃 / 自摸坎 → 照常打牌（issue #13）', () => {
    const s1 = fourKindMeld('upper', 8);
    const s2 = fourKindMeld('lower', 1);
    const base = createGame(
      { seed: 11, playerCount: 3, oilThreshold: 10, wakeMode: 'none' },
      { fixedDealer: 0 },
    );
    // 吃：上家打小六，手有小四小五
    const chiState: GameState = {
      ...responseState([mk('lower', 4, 1), mk('lower', 5, 1)], [s1, s2], mk('lower', 6, 1)),
      lastDiscard: { seat: 2, card: mk('lower', 6, 1) },
    };
    const chi = legalActions(chiState, 0).find((a) => a.type === 'chi');
    expect(chi).toBeDefined();
    const chiRes = applyAction(chiState, chi!);
    expect(chiRes.state.currentSeat).toBe(0);
    expect(chiRes.state.phase).toBe('discard');
    expect(chiRes.events.some((e) => e.type === 'chongduo')).toBe(false);

    // 自摸坎：手有小三×2，摸到第三张小三
    const drawn = mk('lower', 3, 3);
    const kanState: GameState = {
      ...base,
      phase: 'discard', currentSeat: 0,
      lastDraw: { seat: 0, card: drawn },
      players: base.players.map((p) =>
        p.seat === 0
          ? { ...p, hand: [mk('lower', 3, 1), mk('lower', 3, 2)], melds: [s1, s2] }
          : p),
    };
    const kan = legalActions(kanState, 0).find((a) => a.type === 'kan');
    expect(kan).toBeDefined();
    const kanRes = applyAction(kanState, kan!);
    expect(kanRes.state.currentSeat).toBe(0);
    expect(kanRes.state.phase).toBe('discard');
    expect(kanRes.events.some((e) => e.type === 'chongduo')).toBe(false);
  });

  it('只有手上锁住的四张同牌、比区没有四张比 → 不算重舵，照常打牌', () => {
    const target = mk('lower', 6, 3);
    const kan: Meld = {
      type: 'kan', concealed: true,
      cards: [mk('upper', 8, 1), mk('upper', 8, 2), mk('upper', 8, 3)],
    };
    const hand0 = [
      mk('lower', 6, 1), mk('lower', 6, 2),
      mk('lower', 7, 1), mk('lower', 7, 2), mk('lower', 7, 3), mk('lower', 7, 4),
      mk('lower', 9, 1), mk('upper', 2, 1),
    ];
    const state = responseState(hand0, [kan], target);
    const peng = legalActions(state, 0).find((a) => a.type === 'peng');
    expect(peng).toBeDefined();
    const r = applyAction(state, peng!);
    expect(r.state.currentSeat).toBe(0);
    expect(r.state.phase).toBe('discard');
    expect(r.events.some((e) => e.type === 'chongduo')).toBe(false);
  });
});
