import { describe, it, expect } from 'vitest';
import type { Card, GameState, Meld } from '../src/core/types';
import { createGame, applyAction, legalActions } from '../src/core/game';
import { sumOil } from '../src/core/melds';
import { checkWin } from '../src/core/winning';
import { DEFAULT_CONFIG } from '../src/core/game';

const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
  id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
  color: [2, 7, 10].includes(r) ? 'red' : 'black',
} as Card);

const ids = (cards: Card[]) => cards.map((c) => c.id).sort();
const flat = (melds: Meld[]) => melds.flatMap((m) => m.cards);

describe('胡牌展示：结算结果携带胡家整套牌', () => {
  it('自摸胡：桌上比 + 手牌拆出的比完整覆盖所有牌，油数对得上', () => {
    // 桌上：碰大字9（3油）；手牌（含摸到的 L3-3）：一二三小字（3油）+ 坎大字5（6油）+ 一对小字7 → 共 12 油
    const peng: Meld = {
      type: 'peng', concealed: false, fromSeat: 1,
      cards: [mk('upper', 9, 1), mk('upper', 9, 2), mk('upper', 9, 3)],
    };
    const drawn = mk('lower', 3, 3);
    const hand = [
      mk('lower', 1, 1), mk('lower', 2, 1),
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3),
      mk('lower', 7, 1), mk('lower', 7, 2),
    ];
    let state: GameState = createGame({ seed: 9, oilThreshold: 10, wakeMode: 'none' });
    state = {
      ...state,
      phase: 'discard',
      currentSeat: 0,
      // D-074：摸到的牌不入手牌，只在 lastDraw（结算时并入计分）
      lastDraw: { seat: 0, card: drawn },
      players: state.players.map((p) => (p.seat === 0 ? { ...p, hand, melds: [peng] } : p)),
    };
    const hu = legalActions(state, 0).find((a) => a.type === 'hu');
    expect(hu).toBeDefined();
    const r = applyAction(state, hu!);
    expect(r.error).toBeUndefined();
    const sr = r.state.settleResult!;

    // 整套牌：桌上 3 张 + 手牌 8 张，全部出现且不重不漏
    expect(sr.tableMelds).toHaveLength(1);
    expect(sr.tableMelds[0].type).toBe('peng');
    expect(flat(sr.tableMelds)).toHaveLength(3);
    expect(sr.handMelds.map((m) => m.type).sort()).toEqual(['kan', 'one-two-three', 'pair']);
    const shown = [...flat(sr.tableMelds), ...flat(sr.handMelds)];
    expect(shown).toHaveLength(11);
    expect(ids(shown)).toEqual(ids([...peng.cards, ...hand, drawn]));

    // 每组油数之和 = 底牌胡数；自摸胡牌张标记为刚摸到的那张
    expect(sumOil(sr.tableMelds) + sumOil(sr.handMelds)).toBe(sr.baseOil);
    expect(sr.baseOil).toBe(12);
    expect(sr.totalOil).toBe(12);
    expect(sr.winningCard?.id).toBe(drawn.id);
    expect(ids(flat(sr.handMelds))).toContain(drawn.id);
    // 结算按子：12 油折算 1 子，自摸 +1 子 → 每家付 2 子（不再按 12 油直接赔付）
    expect(sr.baseDuo).toBe(1);
    expect(sr.wakeDuo).toBe(0);
    expect(sr.totalDuo).toBe(1);
    expect(sr.selfDrawDuo).toBe(1);
    expect(sr.settleDuo).toBe(2);
    expect(sr.payouts).toHaveLength(2);
    for (const p of sr.payouts) expect(p.amount).toBe(2);
  });

  it('立体换算：15 油底牌 + 3 张醒 = 30 油折 5 子，自摸 +1 子 → 每家付 6 子', () => {
    // 手牌：大字5×3 坎(6) + 大字8×3 坎(6) + 小6×3 坎(3) = 15 油；一对小7 作将
    // 牌墙首张放小5 → 上醒小6、下醒小4 → 手中有 3 张小6 = 3 醒 = 15 油（+3 子）
    // D-074：摸到的牌（大字5坎的第 3 张）不入手牌，只在 lastDraw
    const drawn = mk('upper', 5, 3);
    const hand = [
      mk('upper', 5, 1), mk('upper', 5, 2),
      mk('upper', 8, 1), mk('upper', 8, 2), mk('upper', 8, 3),
      mk('lower', 6, 1), mk('lower', 6, 2), mk('lower', 6, 3),
      mk('lower', 7, 1), mk('lower', 7, 2),
    ];
    const wakeCard = mk('lower', 5, 1);
    let state: GameState = createGame({ seed: 3, oilThreshold: 10, wakeMode: 'up-down' });
    state = {
      ...state,
      phase: 'discard',
      currentSeat: 0,
      lastDraw: { seat: 0, card: drawn },
      wall: [wakeCard, ...state.wall],
      players: state.players.map((p) => (p.seat === 0 ? { ...p, hand, melds: [] } : p)),
    };
    const hu = legalActions(state, 0).find((a) => a.type === 'hu');
    expect(hu).toBeDefined();
    const r = applyAction(state, hu!);
    const sr = r.state.settleResult!;
    expect(sr.baseOil).toBe(15);
    expect(sr.wakeOil).toBe(15);
    expect(sr.totalOil).toBe(30);
    expect(sr.baseDuo).toBe(2);
    expect(sr.wakeDuo).toBe(3);
    expect(sr.totalDuo).toBe(5);
    expect(sr.selfDrawDuo).toBe(1);
    expect(sr.settleDuo).toBe(6);
    expect(sr.payouts).toHaveLength(2);
    for (const p of sr.payouts) expect(p.amount).toBe(6);
    // 醒牌明细：翻出小5 → 上醒 6、下醒 4；手中 3 张小6 全部命中上醒（+3 子），与胡牌张分别标记
    expect(sr.wakeRounds).toHaveLength(1);
    const rd = sr.wakeRounds[0];
    expect(rd.wakeCard.id).toBe(wakeCard.id);
    expect(rd.upRank).toBe(6);
    expect(rd.downRank).toBe(4);
    expect(rd.hits).toHaveLength(3);
    expect(rd.hits.every((h) => h.side === 'up' && h.rank === 6)).toBe(true);
    const hitIds = rd.hits.map((h) => h.cardId).sort();
    expect(hitIds).toEqual([hand[5].id, hand[6].id, hand[7].id].sort());
    expect(hitIds).not.toContain(sr.winningCard!.id);
  });

  it('最后一张牌摸出即胡：牌墙已空时，醒牌就是最后一张摸出来的牌', () => {
    // 手牌：一对小5作将（其中 drawn 为最后摸到的牌）+ 大字5坎(6) + 大字8坎(6) + 小6坎(3) = 15 胡
    const drawn = mk('lower', 5, 2);
    const hand = [
      mk('lower', 5, 1),
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3),
      mk('upper', 8, 1), mk('upper', 8, 2), mk('upper', 8, 3),
      mk('lower', 6, 1), mk('lower', 6, 2), mk('lower', 6, 3),
    ];
    let state: GameState = createGame({ seed: 11, oilThreshold: 10, wakeMode: 'up-down' });
    state = {
      ...state,
      phase: 'discard',
      currentSeat: 0,
      // D-074：摸到的牌（一对小5的另一张）不入手牌，只在 lastDraw
      lastDraw: { seat: 0, card: drawn },
      wall: [],
      players: state.players.map((p) => (p.seat === 0 ? { ...p, hand, melds: [] } : p)),
    };
    const hu = legalActions(state, 0).find((a) => a.type === 'hu');
    expect(hu).toBeDefined();
    const r = applyAction(state, hu!);
    expect(r.error).toBeUndefined();
    const sr = r.state.settleResult!;
    expect(sr.winningCard?.id).toBe(drawn.id);
    // 无牌可翻：以最后摸出来并胡牌的这张作醒牌；小5 → 上醒小6、下醒小4
    expect(sr.wakeRounds).toHaveLength(1);
    const rd = sr.wakeRounds[0];
    expect(rd.wakeCard.id).toBe(drawn.id);
    expect(rd.upRank).toBe(6);
    expect(rd.downRank).toBe(4);
    // 手牌 3 张小6全部命中上醒，下醒小4 未中
    expect(rd.hits).toHaveLength(3);
    expect(rd.hits.map((h) => h.cardId).sort()).toEqual([hand[7].id, hand[8].id, hand[9].id].sort());
    expect(sr.wakeOil).toBe(15);
    expect(sr.baseOil).toBe(15);
    expect(sr.totalOil).toBe(30);
    expect(sr.totalDuo).toBe(5);
    expect(sr.selfDrawDuo).toBe(1);
    expect(sr.settleDuo).toBe(6);
    expect(sr.payouts).toHaveLength(2);
    for (const p of sr.payouts) expect(p.amount).toBe(6);
    // 不凭空多出牌：牌墙仍为空
    expect(r.state.wall).toHaveLength(0);
  });

  it('自摸翻倍（开局可选）：30 胡折 5 子，自摸 ×2 → 每家付 10 子', () => {
    // D-074：摸到的牌（大字5坎的第 3 张）不入手牌，只在 lastDraw
    const drawn = mk('upper', 5, 3);
    const hand = [
      mk('upper', 5, 1), mk('upper', 5, 2),
      mk('upper', 8, 1), mk('upper', 8, 2), mk('upper', 8, 3),
      mk('lower', 6, 1), mk('lower', 6, 2), mk('lower', 6, 3),
      mk('lower', 7, 1), mk('lower', 7, 2),
    ];
    const wakeCard = mk('lower', 5, 1);
    let state: GameState = createGame({ seed: 3, oilThreshold: 10, wakeMode: 'up-down', selfDrawMode: 'double' });
    state = {
      ...state,
      phase: 'discard',
      currentSeat: 0,
      lastDraw: { seat: 0, card: drawn },
      wall: [wakeCard, ...state.wall],
      players: state.players.map((p) => (p.seat === 0 ? { ...p, hand, melds: [] } : p)),
    };
    const hu = legalActions(state, 0).find((a) => a.type === 'hu');
    expect(hu).toBeDefined();
    const r = applyAction(state, hu!);
    const sr = r.state.settleResult!;
    expect(sr.totalDuo).toBe(5);
    expect(sr.selfDrawMode).toBe('double');
    expect(sr.selfDrawDuo).toBe(5); // 翻倍多出的部分 = totalDuo
    expect(sr.settleDuo).toBe(10);
    expect(sr.payouts).toHaveLength(2);
    for (const p of sr.payouts) expect(p.amount).toBe(10);
    expect(r.events[0].text).toContain('自摸翻倍');
  });

  it('自摸默认 +1 子；点炮胡：胡牌张并入胡家手牌参与拆解并标记为胡牌张', () => {
    // 带一对将（小一×2）构成合法胡牌结构（D-034）
    const hand = [
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3),
      mk('upper', 8, 1), mk('upper', 8, 2),
      mk('lower', 1, 1), mk('lower', 1, 2),
    ];
    const pao = mk('upper', 8, 3);
    let state: GameState = createGame({ seed: 5, oilThreshold: 10, wakeMode: 'none' });
    state = {
      ...state,
      phase: 'response',
      players: state.players.map((p) => (p.seat === 0 ? { ...p, hand, melds: [] } : p)),
      lastDiscard: { seat: 1, card: pao },
      discards: [{ seat: 1, card: pao }],
    };
    const hu = legalActions(state, 0).find((a) => a.type === 'hu');
    const r = applyAction(state, hu!);
    const sr = r.state.settleResult!;

    expect(sr.fromSeat).toBe(1);
    expect(sr.winningCard?.id).toBe(pao.id);
    expect(ids(flat(sr.handMelds))).toEqual(ids([...hand, pao]));
    expect(sr.handMelds.map((m) => m.type).sort()).toEqual(['kan', 'kan', 'pair']);
    expect(sumOil(sr.tableMelds) + sumOil(sr.handMelds)).toBe(sr.baseOil);
    expect(sr.baseOil).toBe(12);
    // 点炮结算：12 油折 1 子，无自摸加分；放炮者双倍付 2 子
    expect(sr.totalDuo).toBe(1);
    expect(sr.selfDrawDuo).toBe(0);
    expect(sr.settleDuo).toBe(1);
    expect(sr.payouts).toEqual([{ from: 1, to: 0, amount: 2 }]);
    // 不翻醒：无醒牌明细与命中标记
    expect(sr.wakeRounds).toEqual([]);
  });
});

describe('手牌拆解：顺子 / 二七十 / 大小搭 / 将的位置 / 4 张的比', () => {
  const cfg = { ...DEFAULT_CONFIG, oilThreshold: 6 };
  const player = (hand: Card[]) => ({ seat: 0, hand, melds: [], online: true, isHost: true, isDealer: true });

  it('一对将排在手牌最前也能拆出顺子成胡（将不要求在末尾）', () => {
    // 小1小1（将） + 大字一二三（6 胡） + 大字四五六顺子（0 胡）
    const hand = [
      mk('lower', 1, 1), mk('lower', 1, 2),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('upper', 4, 1), mk('upper', 5, 1), mk('upper', 6, 1),
    ];
    const r = checkWin(player(hand), cfg);
    expect(r.canWin).toBe(true);
    expect(r.oil).toBe(6);
    expect(r.melds.map((m) => m.type).sort()).toEqual(['one-two-three', 'pair', 'sequence']);
    expect(flat(r.melds)).toHaveLength(8);
  });

  it('二七十计入 6 胡（大字）并可成胡', () => {
    // 小5小5（将） + 大字二七十（6 胡） + 大字三四五顺子（0 胡）
    const hand = [
      mk('lower', 5, 1), mk('lower', 5, 2),
      mk('upper', 2, 1), mk('upper', 7, 1), mk('upper', 10, 1),
      mk('upper', 3, 1), mk('upper', 4, 1), mk('upper', 5, 1),
    ];
    const r = checkWin(player(hand), cfg);
    expect(r.canWin).toBe(true);
    expect(r.oil).toBe(6);
    expect(r.melds.map((m) => m.type).sort()).toEqual(['pair', 'sequence', 'two-seven-ten']);
  });

  it('大小搭可作比（0 油），与坎、将组合成胡', () => {
    // 小3小3大3（大小搭，0 胡） + 大字坎6（6 胡） + 小9小9（将）
    const hand = [
      mk('lower', 3, 1), mk('lower', 3, 2), mk('upper', 3, 1),
      mk('upper', 6, 1), mk('upper', 6, 2), mk('upper', 6, 3),
      mk('lower', 9, 1), mk('lower', 9, 2),
    ];
    const r = checkWin(player(hand), cfg);
    expect(r.canWin).toBe(true);
    expect(r.oil).toBe(6);
    expect(r.melds.map((m) => m.type).sort()).toEqual(['big-small-pair', 'kan', 'pair']);
  });

  it('4 张扫穿 + 三张比 + 将可以拆出并计油', () => {
    // 大字 5×4（扫穿 12 胡） + 大字一二三（6 胡） + 小7小7（将） = 18 胡
    const hand = [
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3), mk('upper', 5, 4),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('lower', 7, 1), mk('lower', 7, 2),
    ];
    const r = checkWin(player(hand), { ...cfg, oilThreshold: 18 });
    expect(r.canWin).toBe(true);
    expect(r.oil).toBe(18);
    expect(r.melds.map((m) => m.type).sort()).toEqual(['one-two-three', 'pair', 'saochuan']);
    expect(flat(r.melds)).toHaveLength(9);
  });
});
