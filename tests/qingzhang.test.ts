import { describe, expect, it } from 'vitest';
import type { Card, GameState, Meld } from '../src/core/types';
import { sortHand } from '../src/core/cards';
import { createGame, legalActions } from '../src/core/game';
import { analyzeHand, chooseAction, isQingZhangAction, qingZhangActionSet } from '../src/ai/ai';

const mk = (cs: 'lower' | 'upper', rank: number, n: number): Card => ({
  id: `${cs === 'upper' ? 'U' : 'L'}${rank}-${n}`,
  case: cs, rank: rank as Card['rank'],
  color: rank === 2 || rank === 7 || rank === 10 ? 'red' : 'black',
});

function craft(hand: Card[], opts: {
  phase?: GameState['phase'];
  lastDraw?: { seat: number; card: Card };
  lastDiscard?: { seat: number; card: Card };
  melds?: Meld[];
} = {}): GameState {
  const base = createGame(
    { seed: 31, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' },
    { fixedDealer: 0 },
  );
  const used = new Set<string>([
    ...hand.map((c) => c.id),
    ...(opts.lastDiscard ? [opts.lastDiscard.card.id] : []),
  ]);
  // D-074：摸到的牌绝不入手牌
  const ownHand = opts.lastDraw?.seat === 0
    ? hand.filter((c) => c.id !== opts.lastDraw!.card.id)
    : hand;
  return {
    ...base,
    phase: opts.phase ?? 'discard',
    currentSeat: 0,
    players: [0, 1, 2].map((seat) => ({
      seat,
      hand: sortHand(seat === 0 ? ownHand : [mk('upper', 9, 10 + seat)]),
      melds: seat === 0 ? (opts.melds ?? []) : [],
      online: true,
      isHost: seat === 0,
      isDealer: seat === 0,
    })),
    wall: base.wall.filter((c) => !used.has(c.id)),
    lastDiscard: opts.lastDiscard,
    lastDraw: opts.lastDraw,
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
  state.players[seat].hand.forEach(add);
  state.players[seat].melds.forEach((m) => m.cards.forEach(add));
  state.discards.forEach((d) => add(d.card));
  if (state.lastDiscard) add(state.lastDiscard.card);
  return counts;
}

// 20 张听牌手牌（差一张成胡，油数达标）
const tenpaiHand = (): Card[] => [
  mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3), mk('upper', 5, 4),
  mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
  mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
  mk('lower', 2, 2), mk('lower', 7, 1), mk('lower', 10, 1),
  mk('upper', 2, 2), mk('upper', 7, 1), mk('upper', 10, 1),
  mk('lower', 9, 1), mk('lower', 9, 2),
  mk('upper', 8, 1), mk('upper', 9, 2),
];

// 5 组已成比（27 油）+ 吃四五六的两张 + 听牌前的三张散牌
const chiQingZhangHand = (): Card[] => [
  mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),  // 壹贰叁 6 油
  mk('upper', 2, 2), mk('upper', 7, 1), mk('upper', 10, 1), // 贰柒拾 6 油
  mk('lower', 2, 1), mk('lower', 7, 1), mk('lower', 10, 1), // 二七十 3 油
  mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3),  // 坎伍 6 油
  mk('upper', 6, 1), mk('upper', 6, 2), mk('upper', 6, 3),  // 坎陆 6 油
  mk('lower', 4, 1), mk('lower', 5, 1),                     // 吃四五六用
  mk('lower', 8, 1), mk('lower', 9, 1), mk('upper', 8, 2),  // 打上八后听小七/小十
];

describe('清张标记与优先级（D-072）', () => {
  it('打牌清张：打出多余牌进入听牌才是清张操作，拆散听牌结构不是', () => {
    const junk = mk('upper', 4, 1);
    const hand = [...tenpaiHand(), junk];
    // D-074：打手牌发生在吃 / 碰等动作之后（discard 阶段无摸牌）
    const state = craft(hand);
    const actions = legalActions(state, 0);
    const good = actions.find((a) => a.type === 'discard' && a.cardId === junk.id)!;
    const bad = actions.find((a) => a.type === 'discard' && a.cardId === mk('lower', 1, 1).id)!;
    expect(isQingZhangAction(state, 0, good)).toBe(true);
    expect(isQingZhangAction(state, 0, bad)).toBe(false);
    const set = qingZhangActionSet(state, 0, actions);
    expect(set.has(good)).toBe(true);
    expect(set.has(bad)).toBe(false);
  });

  it('听牌评估与清张判定一致：feasible && missing === 1', () => {
    const junk = mk('upper', 4, 1);
    const hand = [...tenpaiHand(), junk];
    const state = craft(hand, { lastDraw: { seat: 0, card: junk } });
    const ev = analyzeHand(hand, [], state.config, visibleOf(state, 0), 0);
    expect(ev.feasible && ev.missing === 1).toBe(true);
  });

  it('吃牌清张：响应上家打出小六，吃四五六后打上八即听牌', () => {
    const target = mk('lower', 6, 3);
    const hand = chiQingZhangHand();
    const state = craft(hand, {
      phase: 'response',
      lastDiscard: { seat: 2, card: target },
    });
    const actions = legalActions(state, 0);
    const chi = actions.find((a) => a.type === 'chi' && a.cardId === target.id);
    expect(chi).toBeDefined();
    expect(isQingZhangAction(state, 0, chi!)).toBe(true);
    // 过牌本身不算清张操作（清张标记只给主动操作）
    expect(isQingZhangAction(state, 0, actions.find((a) => a.type === 'pass')!)).toBe(false);
    // 胡尚未成立，过牌后也非听牌，AI 应选清张的吃而不是过
    expect(chooseAction(state, 0, 'normal')?.type).toBe('chi');
    expect(chooseAction(state, 0, 'easy')?.type).toBe('chi');
  });

  it('碰牌清张：碰上家打出的小六后打上八即听牌，过牌不算清张', () => {
    const target = mk('lower', 6, 3);
    const hand = [
      ...chiQingZhangHand().slice(0, 15), // 5 组已成比（27 油）
      mk('lower', 6, 1), mk('lower', 6, 2),
      mk('lower', 8, 1), mk('lower', 9, 1), mk('upper', 8, 2),
    ];
    const state = craft(hand, {
      phase: 'response',
      lastDiscard: { seat: 2, card: target },
    });
    const actions = legalActions(state, 0);
    const peng = actions.find((a) => a.type === 'peng');
    expect(peng).toBeDefined();
    expect(isQingZhangAction(state, 0, peng!)).toBe(true);
    expect(isQingZhangAction(state, 0, actions.find((a) => a.type === 'pass')!)).toBe(false);
    expect(chooseAction(state, 0, 'normal')?.type).toBe('peng');
  });
});
