import { describe, it, expect } from 'vitest';
import type { GameState, Action, Card } from '../src/core/types';
import { createGame, applyAction, legalActions } from '../src/core/game';
import { analyzeHand, chooseAction, staleFaces } from '../src/ai/ai';
import { buildDeck, sortHand } from '../src/core/cards';
import { sumOil } from '../src/core/melds';
import type { Meld } from '../src/core/types';

// 用 AI 驱动所有座位，验证一局能从头打到尾、牌数守恒、不会死循环
function playOne(seed: number): { rounds: number; steps: number; result: GameState; conserved: boolean } {
  let state = createGame({ seed });
  const allCards = (s: GameState) => {
    const cards = [
      ...s.players.flatMap((p) => [...p.hand, ...p.melds.flatMap((m) => m.cards)]),
      ...s.wall,
      ...s.discards.map((d) => d.card),
      ...(s.lastDraw ? [s.lastDraw.card] : []), // D-074：摸到的牌不入手牌，单独在摸牌区
    ];
    // 翻醒醒牌不计入牌数守恒；海底时醒牌就是手牌里的胡牌张，避免重复计入
    const seen = new Set(cards.map((c) => c.id));
    for (const w of s.settleResult?.wakeCards ?? []) {
      if (!seen.has(w.id)) {
        cards.push(w);
        seen.add(w.id);
      }
    }
    return cards;
  };
  const conserved = () => {
    const cards = allCards(state);
    return cards.length === 80 && new Set(cards.map((c) => c.id)).size === 80;
  };

  let steps = 0;
  let ok = conserved();
  while (state.phase !== 'game-over' && steps < 2000) {
    let action: Action | null = null;

    if (state.phase === 'response' || state.phase === 'draw-response') {
      // 让每个非出牌 / 非摸牌座位依次响应
      const sourceSeat = state.phase === 'response' ? state.lastDiscard?.seat : state.lastDraw?.seat;
      const responders = state.players.filter(
        (p) => p.seat !== sourceSeat && legalActions(state, p.seat).length > 0,
      );
      if (responders.length === 0) {
        // 无人可响应：手动推进
        const anySeat = state.players.find((p) => p.seat !== sourceSeat)?.seat ?? 0;
        action = legalActions(state, anySeat).find((a) => a.type === 'pass') ?? null;
      } else {
        action = chooseAction(state, responders[0].seat, 'normal');
      }
    } else {
      action = chooseAction(state, state.currentSeat, 'normal');
    }

    if (!action) {
      // 兜底：找一个合法动作
      const seat = state.phase === 'response' ? (state.players.find((p) => p.seat !== state.lastDiscard?.seat)?.seat ?? 0) : state.currentSeat;
      action = legalActions(state, seat)[0];
    }
    if (!action) break;
    const result = applyAction(state, action);
    if (result.error) break;
    state = result.state;
    steps++;
    if (!conserved()) ok = false;
  }

  return { rounds: state.round, steps, result: state, conserved: ok };
}

describe('完整对局模拟', () => {
  it('T-01 连打 50 局：牌数守恒、不死循环、都能结束', () => {
    let finished = 0;
    for (let seed = 1; seed <= 50; seed++) {
      const r = playOne(seed);
      expect(r.conserved).toBe(true);
      expect(r.steps).toBeLessThan(2000);
      if (r.result.phase === 'game-over') finished++;
    }
    expect(finished).toBeGreaterThanOrEqual(45); // 允许极少数进入荒牌兜底
  });

  it('多个种子都能正常结束且守恒（荒牌也是合法结局）', () => {
    for (let seed = 100; seed < 130; seed++) {
      const r = playOne(seed);
      expect(r.result.phase).toBe('game-over');
      expect(r.conserved).toBe(true);
      if (r.result.settleResult) {
        expect(r.result.settleResult.totalOil).toBeGreaterThanOrEqual(10);
      }
    }
  });

  it('构造必胜局面：点炮胡走完整结算（含翻醒与赔付）', () => {
    const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
      id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
      color: [2, 7, 10].includes(r) ? 'red' : 'black',
    } as Card);
    // 胡家手牌：大字坎(6) + 一对大字8 + 一对将(小一×2)；点炮牌为第3张8 → 组成第二个坎(6)，共12胡达标（D-034 必须有将）
    const hand = [
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3),
      mk('upper', 8, 1), mk('upper', 8, 2),
      mk('lower', 1, 1), mk('lower', 1, 2),
    ];
    const paoCard = mk('upper', 8, 3);
    let state = createGame({ seed: 5, oilThreshold: 10, wakeMode: 'up-down' });
    state = {
      ...state,
      phase: 'response',
      players: state.players.map((p) => (p.seat === 0 ? { ...p, hand } : p)),
      lastDiscard: { seat: 1, card: paoCard },
    };
    const hu = legalActions(state, 0).find((a) => a.type === 'hu');
    expect(hu).toBeDefined();
    const r = applyAction(state, hu!);
    expect(r.error).toBeUndefined();
    expect(r.state.phase).toBe('game-over');
    expect(r.state.settleResult).toBeDefined();
    expect(r.state.settleResult!.totalOil).toBeGreaterThanOrEqual(10);
    // 点炮按舵结算：只有点炮者赔付，且金额 = 结算舵数(totalDuo) × 2
    const sr = r.state.settleResult!;
    expect(sr.totalDuo).toBe(Math.max(0, Math.floor((sr.totalOil - 5) / 5)));
    expect(sr.selfDrawDuo).toBe(0);
    expect(sr.settleDuo).toBe(sr.totalDuo);
    const payouts = sr.payouts;
    expect(payouts.length).toBe(1);
    expect(payouts[0].from).toBe(1);
    expect(payouts[0].amount).toBe(sr.settleDuo * 2);
    expect(payouts[0].amount).toBeLessThan(sr.totalOil * 2); // 不再直接按胡数赔付
  });

  it('自己摸到并亮出的牌，别人胡它不算放炮，按自摸结算（D-069）', () => {
    const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
      id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
      color: [2, 7, 10].includes(r) ? 'red' : 'black',
    } as Card);
    const hand = [
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3),
      mk('upper', 8, 1), mk('upper', 8, 2),
      mk('lower', 1, 1), mk('lower', 1, 2),
    ];
    const drawn = mk('upper', 8, 3);
    let state = createGame({ seed: 5, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' });
    state = {
      ...state,
      phase: 'discard',
      currentSeat: 1,
      lastDraw: { seat: 1, card: drawn },
      lastDiscard: undefined,
      players: state.players.map((p) => {
        if (p.seat === 0) return { ...p, hand };
        if (p.seat === 1) return { ...p, hand: [mk('lower', 3, 1)] };
        return { ...p, hand: [mk('lower', 9, 1)] };
      }),
    };
    // D-074：座位 1 摸到牌后先亮牌（不入手牌）；座位 0 能胡这张亮出的牌（按自摸结算）
    const reveal = legalActions(state, 1).find((a) => a.type === 'reveal');
    expect(reveal).toBeDefined();
    const afterReveal = applyAction(state, reveal!);
    expect(afterReveal.error).toBeUndefined();
    expect(afterReveal.state.phase).toBe('draw-response');
    const hu = legalActions(afterReveal.state, 0).find((a) => a.type === 'hu');
    expect(hu).toBeDefined();
    const r = applyAction(afterReveal.state, hu!);
    expect(r.error).toBeUndefined();
    const sr = r.state.settleResult!;
    // 摸出的牌不是点炮：按自摸结算
    expect(sr.winType).toBe('self-draw');
    expect(sr.fromSeat).toBeUndefined();
    expect(sr.selfDrawDuo).toBe(1);
    expect(sr.payouts.length).toBe(2);
    expect(sr.payouts.map((p) => p.from).sort()).toEqual([1, 2]);
    for (const p of sr.payouts) expect(p.amount).toBe(sr.settleDuo);
    expect(sr.winningCard?.id).toBe(drawn.id);
    expect(r.events[0].text).toContain('自摸');
  });

  it('都不要后弃掉摸到的牌：fromDraw 标记成立，响应阶段照常推进', () => {
    const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
      id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
      color: [2, 7, 10].includes(r) ? 'red' : 'black',
    } as Card);
    const drawn = mk('lower', 3, 9);
    let state = createGame({ seed: 7, oilThreshold: 10, wakeMode: 'none' });
    state = {
      ...state,
      phase: 'discard',
      currentSeat: 1,
      lastDraw: { seat: 1, card: drawn },
      lastDiscard: undefined,
      players: state.players.map((p) => {
        if (p.seat === 0) return { ...p, hand: [mk('upper', 5, 1), mk('upper', 5, 2)], melds: [] };
        if (p.seat === 1) return { ...p, hand: [mk('lower', 9, 1)], melds: [] };
        return { ...p, hand: [mk('lower', 9, 2)], melds: [] };
      }),
    };
    const reveal = legalActions(state, 1).find((a) => a.type === 'reveal')!;
    let cur = applyAction(state, reveal);
    // 内核在无人可响应时自动推进：能要的座位表态后（或无人能要）直接进入 draw-claim
    if (cur.state.phase === 'draw-response') {
      const pass0 = legalActions(cur.state, 0).find((a) => a.type === 'pass');
      if (pass0) cur = applyAction(cur.state, pass0);
      if (cur.state.phase === 'draw-response') {
        const pass2 = legalActions(cur.state, 2).find((a) => a.type === 'pass');
        if (pass2) cur = applyAction(cur.state, pass2);
      }
    }
    expect(cur.state.phase).toBe('draw-claim');
    const discard = legalActions(cur.state, 1).find((a) => a.type === 'discard' && a.cardId === drawn.id);
    expect(discard).toBeDefined();
    const afterDiscard = applyAction(cur.state, discard!);
    expect(afterDiscard.error).toBeUndefined();
    // 无人能响应：直接由下家摸牌，弃牌（摸到的那张）留在出牌区
    expect(afterDiscard.state.phase).toBe('discard');
    expect(afterDiscard.state.currentSeat).toBe(2);
    expect(afterDiscard.state.discards.at(-1)?.card.id).toBe(drawn.id);
    expect(afterDiscard.state.lastDraw?.seat).toBe(2);
  });

  it('从手牌打出的弃牌仍算点炮（D-069 回归）', () => {
    const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
      id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
      color: [2, 7, 10].includes(r) ? 'red' : 'black',
    } as Card);
    const hand = [
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3),
      mk('upper', 8, 1), mk('upper', 8, 2),
      mk('lower', 1, 1), mk('lower', 1, 2),
    ];
    const paoCard = mk('upper', 8, 3);
    // 直接构造响应阶段：paoCard 是座位 1 从手牌打出的（fromDraw=false）
    let state = createGame({ seed: 5, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' });
    state = {
      ...state,
      phase: 'response',
      players: state.players.map((p) => (p.seat === 0 ? { ...p, hand } : p)),
      lastDiscard: { seat: 1, card: paoCard, fromDraw: false },
      discards: [{ seat: 1, card: paoCard }],
    };
    const hu = legalActions(state, 0).find((a) => a.type === 'hu');
    expect(hu).toBeDefined();
    const r = applyAction(state, hu!);
    const sr = r.state.settleResult!;
    expect(sr.winType).toBe('discard');
    expect(sr.fromSeat).toBe(1);
    expect(sr.payouts.length).toBe(1);
    expect(sr.payouts[0]).toMatchObject({ from: 1, amount: sr.settleDuo * 2 });
  });
});

describe('AI 出牌决策', () => {
  it('出牌排除自身重复计数：孤张比能成搭的牌更该打，且不会把「一对小写+一张大写」误算成大小搭', () => {
    const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
      id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
      color: [2, 7, 10].includes(r) ? 'red' : 'black',
    } as Card);
    // 手牌：小写三×2 + 大写三×1（合法大小搭）+ 两张孤张（小写八、大写九）
    // 无三张同牌、无强制比、无胡，进入纯出牌决策
    const hand = [
      mk('lower', 3, 1), mk('lower', 3, 2), mk('upper', 3, 1),
      mk('lower', 8, 1), mk('upper', 9, 1),
    ];
    const base = createGame({ seed: 1, oilThreshold: 10 }, { fixedDealer: 0 });
    const state: GameState = {
      ...base,
      phase: 'discard', currentSeat: 0,
      players: base.players.map((p, i) => (i === 0 ? { ...p, hand } : p)),
    };
    const action = chooseAction(state, 0, 'normal');
    expect(action?.type).toBe('discard');
    // 应打出孤张之一（小写八 / 大写九），而不是拆掉能成大小搭的三张
    expect(['lower8-1', 'upper9-1']).toContain(action!.cardId);
  });
});

const mkCard = (c: 'lower' | 'upper', r: number, i: number): Card => ({
  id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
  color: [2, 7, 10].includes(r) ? 'red' : 'black',
} as Card);

function craftState(hand: Card[], opts: {
  phase?: GameState['phase'];
  currentSeat?: number;
  lastDraw?: { seat: number; card: Card };
  lastDiscard?: { seat: number; card: Card };
  melds?: Meld[];
} = {}): GameState {
  const base = createGame(
    { seed: 31, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' },
    { fixedDealer: 0 },
  );
  const melds = opts.melds ?? [];
  const used = new Set<string>([
    ...hand.map((c) => c.id),
    ...melds.flatMap((m) => m.cards.map((c) => c.id)),
    ...(opts.lastDiscard ? [opts.lastDiscard.card.id] : []),
  ]);
  // D-074：摸到的牌绝不入手牌
  const ownHand = opts.lastDraw?.seat === 0
    ? hand.filter((c) => c.id !== opts.lastDraw!.card.id)
    : hand;
  return {
    ...base,
    phase: opts.phase ?? 'discard',
    currentSeat: opts.currentSeat ?? 0,
    players: [0, 1, 2].map((seat) => ({
      seat,
      hand: sortHand(seat === 0 ? ownHand : [mkCard('upper', 9, 10 + seat)]),
      melds: seat === 0 ? melds : [],
      online: true,
      isHost: seat === 0,
      isDealer: seat === 0,
    })),
    wall: buildDeck().filter((c) => !used.has(c.id)),
    discards: opts.lastDiscard ? [{ seat: opts.lastDiscard.seat, card: opts.lastDiscard.card }] : [],
    lastDiscard: opts.lastDiscard,
    lastDraw: opts.lastDraw,
    dealerDraw: undefined,
    passedSeats: [],
    log: [],
  };
}

function visibleOf(state: GameState, seat: number): number[] {
  const seen = new Set<string>();
  const counts = new Array(20).fill(0);
  const add = (c: Card) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    counts[(c.case === 'upper' ? 10 : 0) + c.rank - 1]++;
  };
  const me = state.players[seat];
  me.hand.forEach(add);
  me.melds.forEach((m) => m.cards.forEach(add));
  state.discards.forEach((d) => add(d.card));
  if (state.lastDiscard) add(state.lastDiscard.card);
  for (const p of state.players) {
    if (p.seat === seat) continue;
    for (const m of p.melds) if (!m.concealed) m.cards.forEach(add);
  }
  return counts;
}

describe('AI 默认策略：油够前提下最短胡牌（D-061）', () => {
  const mk = mkCard;
  const craft = craftState;

  // 20 张听牌手牌：四张同牌（锁定的扫穿）+ 4 个三张比 + 一对将 + 2 张搭子（听大写七 / 十）
  const tenpaiHand = (): Card[] => [
    mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3), mk('upper', 5, 4),
    mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
    mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
    mk('lower', 2, 2), mk('lower', 7, 1), mk('lower', 10, 1),
    mk('upper', 2, 2), mk('upper', 7, 1), mk('upper', 10, 1),
    mk('lower', 9, 1), mk('lower', 9, 2),
    mk('upper', 8, 1), mk('upper', 9, 2),
  ];

  it('听牌评估：还差 1 次摸牌，油数达标', () => {
    const hand = tenpaiHand();
    const state = craft(hand, {
      phase: 'response', currentSeat: 1,
      lastDiscard: { seat: 1, card: mk('lower', 4, 9) },
    });
    const ev = analyzeHand(hand, [], state.config, visibleOf(state, 0), 1);
    expect(ev.missing).toBe(1);
    expect(ev.oil).toBeGreaterThanOrEqual(10);
    expect(ev.feasible).toBe(true);
    expect(ev.discardFaces).toEqual([]);
  });

  it('听牌时直接打出多余的那张牌，不拆听牌结构', () => {
    const junk = mk('upper', 4, 1);
    const hand = [...tenpaiHand(), junk];
    // D-074：打手牌发生在吃 / 碰等动作之后（discard 阶段无摸牌）
    const state = craft(hand, { phase: 'discard', currentSeat: 0 });
    const action = chooseAction(state, 0, 'normal');
    expect(action?.type).toBe('discard');
    expect(action?.cardId).toBe(junk.id);
  });

  it('油数优先：更短的路径油不够时不走，宁可多换一张保油数达标', () => {
    // 8 张手牌：两个大写一二三（各 6 油）需要留对子做坎才能凑到 12 油；
    // 只求最短（缺 1 张）的结构只有 6 油 < 10，油数达标的最短路径是缺 2 张、12 油
    const hand = [
      mk('upper', 1, 1), mk('upper', 1, 2), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('upper', 7, 1), mk('upper', 7, 2), mk('upper', 8, 1), mk('upper', 9, 1),
    ];
    const state = craft(hand, { phase: 'discard', currentSeat: 0 });
    const ev = analyzeHand(hand, [], state.config, visibleOf(state, 0), 0);
    expect(ev.feasible).toBe(true);
    expect(ev.missing).toBe(2);
    expect(ev.oil).toBe(12);
    // 同一手牌把门槛降到 6 油：最短路径变为缺 1 张（但只有 6 油，默认 10 油起胡不达标）
    const cheap = analyzeHand(hand, [], { ...state.config, oilThreshold: 6 }, visibleOf(state, 0), 0);
    expect(cheap.missing).toBe(1);
    expect(cheap.oil).toBe(6);
    const action = chooseAction(state, 0, 'normal');
    expect(action?.type).toBe('discard');
    // 打掉的必须是低油结构里的散牌（大写九 或 多余的大写一），保留做坎的对子与一二三
    expect(['upper9-1', 'upper1-1', 'upper1-2']).toContain(action!.cardId);
  });

  it('响应：碰能缩短胡牌路径时碰', () => {
    const quadL6: Meld = {
      type: 'saochuan',
      cards: [mk('lower', 6, 1), mk('lower', 6, 2), mk('lower', 6, 3), mk('lower', 6, 4)],
      concealed: true,
    };
    // 桌上已有 1 组四张比（9 油）；手牌 16 张：4 个比 + 小五对 + 大写八九搭子
    // 不碰：4 比 + 搭子 + 将，缺 1 张；碰后打掉搭子一张、留另一张做将胚，同样缺 1 张但多 1 油
    const hand = [
      mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('lower', 2, 2), mk('lower', 7, 1), mk('lower', 10, 1),
      mk('upper', 2, 2), mk('upper', 7, 1), mk('upper', 10, 1),
      mk('lower', 5, 1), mk('lower', 5, 2),
      mk('upper', 8, 1), mk('upper', 9, 1),
    ];
    const target = mk('lower', 5, 9);
    const state = craft(hand, {
      phase: 'response', currentSeat: 1,
      lastDiscard: { seat: 1, card: target },
      melds: [quadL6],
    });
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['peng', 'pass']);
    expect(chooseAction(state, 0, 'normal')?.type).toBe('peng');
  });

  it('响应：碰不能让胡牌更快或油更高时选择过', () => {
    const quadU10: Meld = {
      type: 'saochuan',
      cards: [mk('upper', 10, 1), mk('upper', 10, 2), mk('upper', 10, 3), mk('upper', 10, 4)],
      concealed: true,
    };
    // 桌上已有大写十扫穿（12 油）；手牌 16 张：4 个比 + 小五对 + 大写二三搭子（可补成壹贰叁 6 油）
    // 不碰：4 比 + 搭子 + 小五将，缺 1 张、30 油；碰掉小五后只能留单张做将胚，同样缺 1 张但少 5 油
    const hand = [
      mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
      mk('lower', 2, 2), mk('lower', 7, 1), mk('lower', 10, 1),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('upper', 4, 1), mk('upper', 5, 1), mk('upper', 6, 1),
      mk('upper', 2, 2), mk('upper', 3, 2),
      mk('lower', 5, 1), mk('lower', 5, 2),
    ];
    const target = mk('lower', 5, 9);
    const state = craft(hand, {
      phase: 'response', currentSeat: 1,
      lastDiscard: { seat: 1, card: target },
      melds: [quadU10],
    });
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['peng', 'pass']);
    expect(chooseAction(state, 0, 'normal')?.type).toBe('pass');
  });
});

describe('吃牌策略：有利才吃 + 下火（D-063）', () => {
  const mk = mkCard;

  // 造一个「下家（座位 2）打出 target」的响应局面，让座位 0（下下家，可吃）决策
  function responseState(hand: Card[], target: Card, melds: Meld[] = []): GameState {
    return craftState(hand, {
      phase: 'response',
      currentSeat: 2,
      lastDiscard: { seat: 2, card: target },
      melds,
    });
  }

  it('吃牌无利时不吃：吃后同样缺 1 张但油更低，选择过', () => {
    const quadU10: Meld = {
      type: 'saochuan',
      cards: [mk('upper', 10, 1), mk('upper', 10, 2), mk('upper', 10, 3), mk('upper', 10, 4)],
      concealed: true,
    };
    // 桌上大写十扫穿（12 油）；手牌 16 张：4 个比 + 小五将 + 大写二三搭子
    // 过牌：缺 1 张、油 30；吃小四成顺子：同样缺 1 张但油只有 27 / 15，不如不吃
    const hand = [
      mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
      mk('lower', 2, 2), mk('lower', 7, 1), mk('lower', 10, 1),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('upper', 4, 1), mk('upper', 5, 1), mk('upper', 6, 1),
      mk('upper', 2, 2), mk('upper', 3, 2),
      mk('lower', 5, 1), mk('lower', 5, 2),
    ];
    const state = responseState(hand, mk('lower', 4, 9), [quadU10]);
    const legal = legalActions(state, 0);
    expect(legal.some((a) => a.type === 'chi')).toBe(true);
    expect(legal.some((a) => a.type === 'pass')).toBe(true);
    expect(chooseAction(state, 0, 'normal')?.type).toBe('pass');
  });

  it('吃牌可以得油：吃后触发下火二七十计油，且路径不慢于过牌 → 吃', () => {
    const hand = [
      mk('lower', 3, 1), mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 6, 1),
      mk('lower', 9, 1), mk('lower', 10, 1), mk('lower', 10, 2),
      mk('upper', 2, 1), mk('upper', 2, 2), mk('upper', 3, 1), mk('upper', 4, 1),
      mk('upper', 5, 1), mk('upper', 6, 1), mk('upper', 6, 2), mk('upper', 7, 1),
      mk('upper', 7, 2), mk('upper', 8, 1), mk('upper', 8, 2), mk('upper', 9, 1),
      mk('upper', 10, 3),
    ];
    const state = responseState(hand, mk('upper', 10, 9));
    const choice = chooseAction(state, 0, 'normal');
    expect(choice?.type).toBe('chi');
    const applied = applyAction(state, choice!);
    // 下火二七十 6 油（主比大小搭 0 油；若主比吃二七十则主比 + 下火共 12 油）
    const melds = applied.state.players[0].melds;
    expect(melds.some((m) => m.xiahuo && m.type === 'two-seven-ten')).toBe(true);
    expect(sumOil(melds)).toBeGreaterThanOrEqual(6);
  });

  it('吃牌缩短胡牌路径：吃后比不吃少摸 1 张 → 吃', () => {
    const quadL6: Meld = {
      type: 'saochuan',
      cards: [mk('lower', 6, 1), mk('lower', 6, 2), mk('lower', 6, 3), mk('lower', 6, 4)],
      concealed: true,
    };
    const hand = [
      mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
      mk('lower', 2, 2), mk('lower', 7, 1), mk('lower', 10, 1),
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
      mk('lower', 9, 1), mk('lower', 9, 2),
      mk('upper', 2, 2), mk('upper', 7, 2),
      mk('lower', 8, 1), mk('upper', 8, 1), mk('lower', 4, 1),
    ];
    const state = responseState(hand, mk('upper', 10, 9), [quadL6]);
    const choice = chooseAction(state, 0, 'normal');
    expect(choice?.type).toBe('chi');
    expect(choice?.meldType).toBe('two-seven-ten');
  });

  it('吃牌自动下火：吃大写三成壹贰叁，手里另一组壹贰叁一并下火并计油', () => {
    const hand = [
      mk('upper', 1, 1), mk('upper', 2, 1),
      mk('upper', 1, 2), mk('upper', 2, 2), mk('upper', 3, 2),
      mk('lower', 9, 1), mk('lower', 9, 2),
      mk('lower', 4, 1), mk('upper', 6, 1), mk('lower', 8, 1),
    ];
    const state = responseState(hand, mk('upper', 3, 9));
    const legal = legalActions(state, 0);
    expect(legal.some((a) => a.type === 'chi')).toBe(true);
    const choice = chooseAction(state, 0, 'normal');
    expect(choice?.type).toBe('chi');
    const applied = applyAction(state, choice!);
    const melds = applied.state.players[0].melds;
    expect(melds).toHaveLength(2);
    expect(melds.filter((m) => m.xiahuo).length).toBe(1);
    expect(sumOil(melds)).toBe(12);
    // 下火用到的同牌面（大写三）已全部离手，没有违规残留
    expect(applied.state.players[0].hand.some((c) => c.case === 'upper' && c.rank === 3)).toBe(false);
  });

  it('自摸吃无利时不吃：吃与直接弃掉摸到的牌等价时选择弃牌', () => {
    const drawn = mk('upper', 4, 9);
    const hand = [
      mk('upper', 2, 1), mk('upper', 3, 1),
      mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
      mk('lower', 7, 1), mk('lower', 8, 1), mk('lower', 9, 1),
    ];
    // D-074：自摸吃发生在 draw-claim（其他家都不要后），不吃则直接弃掉摸到的牌
    const state = craftState(hand, {
      phase: 'draw-claim',
      currentSeat: 0,
      lastDraw: { seat: 0, card: drawn },
    });
    const legal = legalActions(state, 0);
    expect(legal.some((a) => a.type === 'chi')).toBe(true);
    const action = chooseAction(state, 0, 'normal');
    expect(action?.type).toBe('discard');
    expect(action?.cardId).toBe(drawn.id);
  });

});

describe('默认出牌策略：臭张优先（D-071）', () => {
  const mk = mkCard;
  const craft = craftState;
  // 20 张听牌手牌：四张同牌（锁定的扫穿）+ 4 个三张比 + 一对将 + 2 张搭子
  const tenpaiHand = (): Card[] => [
    mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3), mk('upper', 5, 4),
    mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
    mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
    mk('lower', 2, 2), mk('lower', 7, 1), mk('lower', 10, 1),
    mk('upper', 2, 2), mk('upper', 7, 1), mk('upper', 10, 1),
    mk('lower', 9, 1), mk('lower', 9, 2),
    mk('upper', 8, 1), mk('upper', 9, 2),
  ];

  it('臭张识别：牌河与末张弃牌按牌面（区分大小写）汇总', () => {
    const s = craft([], {
      lastDiscard: { seat: 1, card: mk('upper', 9, 2) },
    });
    s.discards = [
      { seat: 1, card: mk('lower', 8, 2) },
      { seat: 2, card: mk('upper', 9, 2) },
    ];
    const faces = staleFaces(s);
    expect(faces.has(7)).toBe(true);  // 小写八
    expect(faces.has(18)).toBe(true); // 大写九
    expect(faces.has(8)).toBe(false); // 小写九未出现
    expect(faces.size).toBe(2);
  });

  it('默认出牌优先打臭张：牌河已出现的牌优先于生张（降低点炮）', () => {
    const stale = mk('upper', 9, 1);
    const hand = [
      mk('lower', 3, 1), mk('lower', 3, 2), mk('upper', 3, 1),
      stale, mk('lower', 8, 1),
    ];
    // D-074：打手牌发生在吃 / 碰等动作之后（discard 阶段无摸牌）
    const state = craft(hand, {
      phase: 'discard', currentSeat: 0,
      lastDiscard: { seat: 1, card: mk('upper', 9, 2) },
    });
    // 原策略（有用度同分按 id）会打 lower8-1；臭张策略应打牌河见过的 uppercase 九
    expect(chooseAction(state, 0, 'normal')?.cardId).toBe(stale.id);
  });

  it('臭张不牺牲最短胡牌路径：听牌时仍打多余生张，不拆将去打臭张', () => {
    const junk = mk('upper', 4, 1);
    const hand = [...tenpaiHand(), junk];
    const riverCard = mk('lower', 9, 3); // 臭张，但对应手里一对将（小写九）
    const state = craft(hand, {
      phase: 'discard', currentSeat: 0,
      lastDiscard: { seat: 1, card: riverCard },
    });
    expect(chooseAction(state, 0, 'normal')?.cardId).toBe(junk.id);
  });
});
