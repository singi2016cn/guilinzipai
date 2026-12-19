import { describe, it, expect } from 'vitest';
import type { Card, GameState, Meld } from '../src/core/types';
import { applyAction, createGame, legalActions } from '../src/core/game';
import { buildDeck, sortHand } from '../src/core/cards';
import { meldStackCards } from '../src/core/grouping';

const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
  id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
  color: [2, 7, 10].includes(r) ? 'red' : 'black',
} as Card);

// 手工构造局面（三人局，座位 0 是玩家；牌墙用剩下的真牌补齐）
function craft(hands: Card[][], opts: { phase?: GameState['phase']; currentSeat?: number; lastDiscard?: { seat: number; card: Card } } = {}): GameState {
  const base = createGame(
    { seed: 21, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' },
    { fixedDealer: 0 },
  );
  const used = new Set<string>();
  hands.forEach((h) => h.forEach((c) => used.add(c.id)));
  if (opts.lastDiscard) used.add(opts.lastDiscard.card.id);
  return {
    ...base,
    phase: opts.phase ?? 'discard',
    currentSeat: opts.currentSeat ?? 0,
    players: [0, 1, 2].map((seat) => ({
      seat,
      hand: sortHand(hands[seat] ?? []),
      melds: [],
      online: true,
      isHost: seat === 0,
      isDealer: seat === 0,
    })),
    wall: buildDeck().filter((c) => !used.has(c.id)),
    discards: opts.lastDiscard ? [{ seat: opts.lastDiscard.seat, card: opts.lastDiscard.card }] : [],
    lastDiscard: opts.lastDiscard,
    lastDraw: undefined,
    dealerDraw: undefined,
    passedSeats: [],
    log: [],
  };
}

// 对家（座位 2）打出 target，玩家 0 作为下家吃
function chiAndStack(target: Card, hand: Card[]): { stacks: string[][]; melds: Meld[] } {
  const state = craft(
    [hand, [mk('upper', 1, 9), mk('upper', 3, 9)], [mk('upper', 5, 9), mk('upper', 6, 9)]],
    { phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target } },
  );
  const chi = legalActions(state, 0).find((a) => a.type === 'chi');
  expect(chi, '该局面应当能吃').toBeTruthy();
  const res = applyAction(state, chi!);
  const melds = (res.state ?? res).players[0].melds;
  return { stacks: melds.map((m) => meldStackCards(m).map((c) => c.id)), melds };
}

describe('门子堆叠顺序（D-033）', () => {
  it('吃顺子：吃进来的那张排在第一张（视觉上压在最下面）', () => {
    const target = mk('lower', 4, 1);
    const { stacks, melds } = chiAndStack(target, [mk('lower', 3, 1), mk('lower', 5, 1), mk('upper', 9, 1)]);
    expect(stacks.length).toBe(1);
    expect(melds[0].claimedId).toBe(target.id);
    expect(stacks[0][0]).toBe(target.id);          // 第一张 = 吃进来的那张
    expect(stacks[0]).toHaveLength(3);
  });

  it('吃二七十：吃进来的那张排在第一张', () => {
    const target = mk('lower', 2, 1);
    const { stacks, melds } = chiAndStack(target, [mk('lower', 7, 1), mk('lower', 10, 1), mk('upper', 9, 1)]);
    expect(melds[0].type).toBe('two-seven-ten');
    expect(stacks[0][0]).toBe(target.id);
  });

  it('吃大小搭：吃进来的那张排在第一张', () => {
    const target = mk('lower', 4, 1);
    const { stacks, melds } = chiAndStack(target, [mk('upper', 4, 1), mk('upper', 4, 2), mk('upper', 9, 1)]);
    expect(melds[0].type).toBe('big-small-pair');
    expect(stacks[0][0]).toBe(target.id);
  });

  it('下火：主门子与下火门子里，同牌面的那张都排在第一张', () => {
    const target = mk('lower', 4, 1);
    const { stacks, melds } = chiAndStack(target, [
      mk('lower', 3, 1), mk('lower', 5, 1),
      mk('lower', 4, 2), mk('lower', 5, 2), mk('lower', 6, 2),
      mk('upper', 9, 1),
    ]);
    const xh = melds.find((m) => m.xiahuo);
    expect(xh, '应当有下火门子').toBeTruthy();
    const main = melds.find((m) => !m.xiahuo)!;
    expect(meldStackCards(main)[0].id).toBe(target.id);      // 主门子：吃进来的那张
    expect(meldStackCards(xh!)[0].id).toBe(xh!.claimedId);   // 下火门子：同牌面的那张
    expect(stacks.length).toBe(2);
  });

  it('没有 claimedId（或它不在门子里）时回退成按牌面排序', () => {
    const cards = [mk('lower', 3, 1), mk('lower', 5, 1), mk('lower', 6, 1)];
    const noClaim = meldStackCards({ type: 'sequence', cards, concealed: false });
    expect(noClaim.map((c) => c.id)).toEqual(['lower3-1', 'lower5-1', 'lower6-1']);
    const badClaim = meldStackCards({ type: 'sequence', cards, concealed: false, claimedId: 'lower9-9' });
    expect(badClaim.map((c) => c.id)).toEqual(['lower3-1', 'lower5-1', 'lower6-1']);
  });
});
