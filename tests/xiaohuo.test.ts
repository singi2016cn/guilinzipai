import { describe, it, expect } from 'vitest';
import type { Card, GameState } from '../src/core/types';
import { createGame, applyAction, legalActions } from '../src/core/game';
import { findXiaohuoMelds, sumOil } from '../src/core/melds';

const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
  id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
  color: [2, 7, 10].includes(r) ? 'red' : 'black',
} as Card);

// 构造“上家（座位 2）打出 target，轮到座位 0 响应吃牌”的局面
function chiState(hand0: Card[], target: Card): GameState {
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
      p.seat === 0 ? { ...p, hand: hand0, melds: [] } : p,
    ),
  };
}

const fillers = (): Card[] => [
  mk('lower', 1, 1), mk('lower', 1, 2),
  mk('upper', 9, 1), mk('upper', 9, 2), mk('upper', 9, 3),
];

describe('下火（吃牌后同牌面组合一并亮出）', () => {
  it('吃小四后，手中另一组小四顺子（小四小五小六）被找出来下火', () => {
    const target = mk('lower', 4, 4);
    const extra = [mk('lower', 4, 1), mk('lower', 5, 2), mk('lower', 6, 2)];
    const melds = findXiaohuoMelds([...extra, ...fillers()], target);
    expect(melds).toHaveLength(1);
    expect(melds[0].type).toBe('sequence');
    expect(melds[0].cards.map((c) => c.id).sort()).toEqual(extra.map((c) => c.id).sort());
  });

  it('吃小四后，手中的「一小两大」（小四 + 大四 + 大四）也要下火', () => {
    const target = mk('lower', 4, 4);
    const extra = [mk('lower', 4, 1), mk('upper', 4, 1), mk('upper', 4, 2)];
    const melds = findXiaohuoMelds([...extra, ...fillers()], target);
    expect(melds).toHaveLength(1);
    expect(melds[0].type).toBe('big-small-pair');
    expect(melds[0].cards.some((c) => c.case === 'lower' && c.rank === 4)).toBe(true);
    expect(melds[0].cards.filter((c) => c.case === 'upper' && c.rank === 4)).toHaveLength(2);
  });

  it('两小一大（小四小四大四）同样属于大小搭，也可下火', () => {
    const target = mk('lower', 4, 4);
    const extra = [mk('lower', 4, 1), mk('lower', 4, 2), mk('upper', 4, 1)];
    const melds = findXiaohuoMelds([...extra, ...fillers()], target);
    expect(melds).toHaveLength(1);
    expect(melds[0].type).toBe('big-small-pair');
  });

  it('吃牌比记下 claimedId：吃进来的牌 + 下火比中同牌面的那张（界面压在最下面）', () => {
    const target = mk('lower', 4, 4);
    const eatenHand = [mk('lower', 5, 1), mk('lower', 6, 1)];
    const xiaohuoCards = [mk('lower', 4, 1), mk('lower', 5, 2), mk('lower', 6, 2)];
    const state = chiState([...eatenHand, ...xiaohuoCards, ...fillers()], target);
    const chi = legalActions(state, 0).find((a) => a.type === 'chi' && a.meldType === 'sequence');
    expect(chi).toBeDefined();

    const res = applyAction(state, chi!);
    expect(res.error).toBeUndefined();
    const p0 = res.state.players[0];
    expect(p0.melds).toHaveLength(2);
    expect(p0.melds[0].claimedId).toBe(target.id);
    expect(p0.melds[1].xiahuo).toBe(true);
    expect(p0.melds[1].claimedId).toBe(xiaohuoCards[0].id);
  });

  it('碰牌、自摸成比也记下 claimedId（凑成比的那张牌）', () => {
    // 碰：对家打出的牌是 target
    const target = mk('lower', 8, 9);
    const pengState = chiState([mk('lower', 8, 1), mk('lower', 8, 2), ...fillers()], target);
    const peng = legalActions(pengState, 0).find((a) => a.type === 'peng');
    expect(peng).toBeDefined();
    const pengRes = applyAction(pengState, peng!);
    expect(pengRes.error).toBeUndefined();
    const pengMeld = pengRes.state.players[0].melds[0];
    expect(pengMeld.type).toBe('peng');
    expect(pengMeld.claimedId).toBe(target.id);
    expect(pengMeld.cards.find((c) => c.id === pengMeld.claimedId)).toBeDefined();

    // 自摸成比（扫/坎）：摸到的牌是 drawn
    const base = createGame(
      { seed: 5, playerCount: 3, oilThreshold: 10, wakeMode: 'none' },
      { fixedDealer: 0 },
    );
    const drawn = mk('upper', 7, 9);
    // 余牌刻意不成胡：否则「有胡必胡」（D-047）会让扫变成「胡」，测不到比的 claimedId
    const rest = [
      mk('lower', 1, 1), mk('lower', 1, 2),
      mk('upper', 9, 1), mk('upper', 9, 2), mk('upper', 8, 1),
    ];
    // D-074：摸到的牌不入手牌，只在 lastDraw
    const hand = [mk('upper', 7, 1), mk('upper', 7, 2), ...rest];
    const drawState: GameState = {
      ...base,
      phase: 'discard',
      currentSeat: 0,
      lastDraw: { seat: 0, card: drawn },
      players: base.players.map((p) => (p.seat === 0 ? { ...p, hand, melds: [] } : p)),
    };
    const kan = legalActions(drawState, 0).find((a) => a.type === 'kan');
    expect(kan).toBeDefined();
    const kanRes = applyAction(drawState, kan!);
    expect(kanRes.error).toBeUndefined();
    const kanMeld = kanRes.state.players[0].melds[0];
    expect(kanMeld.type).toBe('kan');
    expect(kanMeld.claimedId).toBe(drawn.id);
  });

  it('吃进小四并完成下火：主比 + 下火比都进桌面，对应手牌移出，牌数不丢', () => {
    const target = mk('lower', 4, 4);
    const eatenHand = [mk('lower', 5, 1), mk('lower', 6, 1)];
    const xiaohuoCards = [mk('lower', 4, 1), mk('lower', 5, 2), mk('lower', 6, 2)];
    const rest = fillers();
    const hand = [...eatenHand, ...xiaohuoCards, ...rest];
    const state = chiState(hand, target);
    const chi = legalActions(state, 0).find((a) =>
      a.type === 'chi'
      && a.meldType === 'sequence'
      && (a.cardIds ?? []).slice().sort().join(',') === eatenHand.map((c) => c.id).sort().join(','));
    expect(chi).toBeDefined();

    const res = applyAction(state, chi!);
    expect(res.error).toBeUndefined();
    const p0 = res.state.players[0];
    expect(res.state.phase).toBe('discard');
    expect(res.state.currentSeat).toBe(0);
    expect(p0.melds).toHaveLength(2);
    expect(p0.melds[0].xiahuo).toBeUndefined();
    expect(p0.melds[0].type).toBe('sequence');
    expect(p0.melds[1].xiahuo).toBe(true);
    expect(p0.melds[1].type).toBe('sequence');
    expect(p0.melds[1].cards.map((c) => c.id).sort()).toEqual(xiaohuoCards.map((c) => c.id).sort());
    // 被吃掉的弃牌与下火组合都不再留在手里
    const remaining = p0.hand.map((c) => c.id).sort();
    expect(remaining).toEqual(rest.map((c) => c.id).sort());
    expect(res.state.discards).toHaveLength(0);
    expect(res.events[0].text).toContain('下火');
  });

  it('吃小四后手里同时有顺子和一小两大：两组都下火，且都带下火标记', () => {
    const target = mk('lower', 4, 4);
    const eatenHand = [mk('lower', 5, 1), mk('lower', 6, 1)];
    const seq = [mk('lower', 4, 1), mk('lower', 5, 2), mk('lower', 6, 2)];
    const pair = [mk('lower', 4, 2), mk('upper', 4, 1), mk('upper', 4, 2)];
    const rest = fillers();
    const hand = [...eatenHand, ...seq, ...pair, ...rest];
    const state = chiState(hand, target);
    const chi = legalActions(state, 0).find((a) => a.type === 'chi'
      && a.meldType === 'sequence'
      && (a.cardIds ?? []).slice().sort().join(',') === eatenHand.map((c) => c.id).sort().join(','));
    expect(chi).toBeDefined();

    const res = applyAction(state, chi!);
    expect(res.error).toBeUndefined();
    const p0 = res.state.players[0];
    // 主比 1 组 + 下火 2 组
    expect(p0.melds).toHaveLength(3);
    const xh = p0.melds.filter((m) => m.xiahuo);
    expect(xh).toHaveLength(2);
    expect(xh.map((m) => m.type).sort()).toEqual(['big-small-pair', 'sequence']);
    const xhIds = xh.flatMap((m) => m.cards.map((c) => c.id)).sort();
    expect(xhIds).toEqual([...seq, ...pair].map((c) => c.id).sort());
    expect(p0.hand.map((c) => c.id).sort()).toEqual(rest.map((c) => c.id).sort());
  });

  it('吃进的是别的牌面时，手里的小四组合不下火', () => {
    // 吃小五：用小四 + 小六接成四五六，手里还剩另一张小四 + 大四 + 大四（小四大小搭）
    const target = mk('lower', 5, 4);
    const used = [mk('lower', 4, 1), mk('lower', 6, 1)];
    const handPairs = [mk('lower', 4, 2), mk('upper', 4, 1), mk('upper', 4, 2)];
    const rest = fillers();
    const state = chiState([...used, ...handPairs, ...rest], target);
    const chi = legalActions(state, 0).find((a) => a.type === 'chi' && a.meldType === 'sequence');
    expect(chi).toBeDefined();
    const res = applyAction(state, chi!);
    expect(res.error).toBeUndefined();
    const p0 = res.state.players[0];
    expect(p0.melds).toHaveLength(1);
    expect(p0.melds[0].xiahuo).toBeUndefined();
    expect(p0.hand.map((c) => c.id).sort()).toEqual([...handPairs, ...rest].map((c) => c.id).sort());
  });

  it('手里剩余的同牌面牌下火不出去时，不给这个吃法（不能吃一张同牌、又打一张同牌）', () => {
    const target = mk('lower', 4, 4);
    const eatenHand = [mk('lower', 5, 1), mk('lower', 6, 1)];
    const lone = mk('lower', 4, 1);
    const rest = fillers();
    const state = chiState([...eatenHand, lone, ...rest], target);
    // 吃小四后手里还剩一张小四，凑不成任何吃的牌型 → 这个吃法不给（D-048）
    expect(legalActions(state, 0).some((a) => a.type === 'chi')).toBe(false);
  });

  it('手上已有大写一二三时，再来一个大一不给吃（issue #8）', () => {
    const target = mk('upper', 1, 4);
    const hand = [
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('lower', 5, 1), mk('lower', 6, 1), mk('lower', 7, 1),
      mk('upper', 9, 1), mk('upper', 9, 2), mk('upper', 9, 3),
    ];
    const state = chiState(hand, target);
    // 吃大一要用贰叁，手里那张大一既用不上也下火不出去 → 只能「吃大一又打大一」，不给吃
    expect(legalActions(state, 0).some((a) => a.type === 'chi')).toBe(false);
  });

  it('下火的一二三也按比计油（小字 3 油）', () => {
    const target = mk('lower', 1, 4);
    // 手里的同牌面小一只有两张（不足三张不锁），可以拿去下火
    const extra = [mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1)];
    const melds = findXiaohuoMelds([...extra, mk('lower', 1, 2), mk('upper', 9, 1), mk('upper', 9, 2)], target);
    expect(melds).toHaveLength(1);
    expect(melds[0].type).toBe('one-two-three');
    expect(sumOil([{ type: melds[0].type, cards: melds[0].cards, concealed: false }])).toBe(3);
  });

  it('同一张牌可落在多个组合里时只下火一组，不重复用牌', () => {
    const target = mk('lower', 4, 4);
    const hand = [
      mk('lower', 3, 1), mk('lower', 4, 1), mk('lower', 5, 1), mk('lower', 6, 1),
      ...fillers(),
    ];
    const melds = findXiaohuoMelds(hand, target);
    expect(melds).toHaveLength(1);
    const usedIds = melds.flatMap((m) => m.cards.map((c) => c.id));
    expect(new Set(usedIds).size).toBe(usedIds.length);
  });
});
