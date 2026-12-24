import { describe, it, expect } from 'vitest';
import type { Card, GameState, Meld } from '../src/core/types';
import { createGame, applyAction, legalActions, DEFAULT_CONFIG } from '../src/core/game';
import { buildDeck, sortHand } from '../src/core/cards';
import { checkWin } from '../src/core/winning';
import { chiOptions, findXiaohuoMelds } from '../src/core/melds';

const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
  id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
  color: [2, 7, 10].includes(r) ? 'red' : 'black',
} as Card);

// 互不相同的大字散牌：不会与小字弃牌组成吃 / 碰 / 胡
function loose(variant: 0 | 1 | 2): Card[] {
  if (variant === 0) return [mk('upper', 1, 1), mk('upper', 1, 2), mk('upper', 3, 1), mk('upper', 3, 2), mk('upper', 4, 1), mk('upper', 4, 2)];
  if (variant === 1) return [mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 6, 1), mk('upper', 6, 2), mk('upper', 8, 1), mk('upper', 8, 2)];
  return [mk('upper', 9, 1), mk('upper', 9, 2), mk('upper', 10, 1), mk('upper', 10, 2), mk('upper', 3, 3), mk('upper', 3, 4)];
}

interface CraftOpts {
  phase?: GameState['phase'];
  currentSeat?: number;
  lastDraw?: { seat: number; card: Card };
  lastDiscard?: { seat: number; card: Card };
  melds?: Meld[][];
  discards?: { seat: number; card: Card }[];
}

function craft(hands: Card[][], opts: CraftOpts = {}): GameState {
  const base = createGame(
    { seed: 41, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' },
    { fixedDealer: 0 },
  );
  const used = new Set<string>();
  hands.forEach((h) => h.forEach((c) => used.add(c.id)));
  (opts.melds ?? []).forEach((ms) => ms.forEach((m) => m.cards.forEach((c) => used.add(c.id))));
  (opts.discards ?? []).forEach((d) => used.add(d.card.id));
  if (opts.lastDraw) used.add(opts.lastDraw.card.id);
  if (opts.lastDiscard) used.add(opts.lastDiscard.card.id);
  // D-074：摸到的牌绝不入手牌
  const handsNoDraw = opts.lastDraw
    ? hands.map((h, seat) => seat === opts.lastDraw!.seat
      ? h.filter((c) => c.id !== opts.lastDraw!.card.id) : h)
    : hands;
  return {
    ...base,
    phase: opts.phase ?? 'discard',
    currentSeat: opts.currentSeat ?? 0,
    players: [0, 1, 2].map((seat) => ({
      seat,
      hand: sortHand(handsNoDraw[seat] ?? []),
      melds: opts.melds?.[seat] ?? [],
      online: true,
      isHost: seat === 0,
      isDealer: seat === 0,
    })),
    wall: buildDeck().filter((c) => !used.has(c.id)),
    discards: opts.discards ?? [],
    lastDraw: opts.lastDraw,
    lastDiscard: opts.lastDiscard,
    dealerDraw: undefined,
    passedSeats: [],
    log: [],
  };
}

describe('同牌组不可拆开：手上有三张一样的不能拆，四张更不能拆', () => {
  it('发牌时手里三张同牌：自动成坎（盖）放进比区，这三张不在手牌里', () => {
    const g = createGame({ seed: 1 });
    const kans = g.players.flatMap((p) => p.melds.filter((m) => m.type === 'kan'));
    expect(kans.length).toBeGreaterThan(0);
    for (const kan of kans) {
      expect(kan.concealed).toBe(true);
      expect(kan.cards).toHaveLength(3);
      // 这三张已经从手牌里移走，不会再被拆开打出去
      const owner = g.players.find((p) => p.melds.includes(kan))!;
      expect(owner.hand.some((c) => c.id === kan.cards[0].id)).toBe(false);
    }
  });

  it('发牌时手里四张同牌：直接留在手上（不自动扫穿），整组锁住不可拆', () => {
    const g = createGame({ seed: 1 });
    // 起手不再自动成扫穿：比区里没有扫穿（盖）
    expect(g.players.flatMap((p) => p.melds.filter((m) => m.type === 'saochuan'))).toHaveLength(0);
    // 找一组起手就在手上的四张同牌
    const byFace = new Map<string, Card[]>();
    for (const p of g.players) {
      for (const c of p.hand) {
        const k = `${c.case}-${c.rank}`;
        byFace.set(k, [...(byFace.get(k) ?? []), c]);
      }
    }
    const four = [...byFace.values()].find((arr) => arr.length === 4);
    expect(four).toBeDefined();
    // 这四张还在手上，没有进任何人的比区
    const owner = g.players.find((p) => p.hand.some((c) => c.id === four![0].id))!;
    expect(owner.melds.some((m) => m.cards.some((c) => c.id === four![0].id))).toBe(false);
    // 整组锁住：一张都打不出去
    const state = craft(
      [[...four!, ...loose(0)], loose(1), loose(2)],
      { phase: 'discard', currentSeat: 0 },
    );
    const acts = legalActions(state, 0);
    expect(acts.some((a) => a.type === 'discard' && four!.some((c) => c.id === a.cardId))).toBe(false);
  });

  it('手上有三张同牌：必须整组成坎，不能把其中一张单独打出去', () => {
    const state = craft(
      [[mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3), ...loose(0)], loose(1), loose(2)],
      { phase: 'discard', currentSeat: 0 },
    );
    const acts = legalActions(state, 0);
    expect(acts.map((a) => a.type)).toEqual(['kan']);
    expect(acts.some((a) => a.type === 'discard')).toBe(false);

    const r = applyAction(state, acts[0]);
    expect(r.error).toBeUndefined();
    const meld = r.state.players[0].melds[0];
    expect(meld.type).toBe('kan');
    expect(meld.cards).toHaveLength(3);
    // 三张整组进比区，手里一张都不剩
    expect(r.state.players[0].hand.some((c) => c.id === 'lower5-1')).toBe(false);
  });

  it('手上有四张同牌：不能拆开打（整组锁住），但不会被自动扫穿', () => {
    const four = [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3), mk('lower', 5, 4)];
    const state = craft(
      [[...four, ...loose(0)], loose(1), loose(2)],
      { phase: 'discard', currentSeat: 0 },
    );
    const acts = legalActions(state, 0);
    // 四张一张都打不出去
    expect(acts.some((a) => a.type === 'discard' && four.some((c) => c.id === a.cardId))).toBe(false);
    // 也不会被强制扫穿：可以一直拿在手上（胡牌时整组算扫穿）
    expect(acts.some((a) => a.type === 'saochuan')).toBe(false);
    // 别的散牌照打
    expect(acts.some((a) => a.type === 'discard')).toBe(true);
  });

  it('手上三张，摸到第四张 → 强制扫穿（四张全盖）', () => {
    const fourth = mk('lower', 5, 4);
    const state = craft(
      [[mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3), fourth, ...loose(0)], loose(1), loose(2)],
      { phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: fourth } },
    );
    const acts = legalActions(state, 0);
    expect(acts.map((a) => a.type)).toEqual(['saochuan']);
    const r = applyAction(state, acts[0]);
    expect(r.error).toBeUndefined();
    const meld = r.state.players[0].melds[0];
    expect(meld.type).toBe('saochuan');
    expect(meld.concealed).toBe(true);
    expect(meld.cards).toHaveLength(4);
  });

  it('三张同牌不能拆去吃：吃法里不会出现用到锁定牌的那一组', () => {
    // 手牌：小二×3（锁定）、小一、小四、小五；别人打出小三
    const hand = [
      mk('lower', 2, 1), mk('lower', 2, 2), mk('lower', 2, 3),
      mk('lower', 1, 1), mk('lower', 4, 1), mk('lower', 5, 1),
    ];
    const target = mk('lower', 3, 1);
    const options = chiOptions(hand, target);
    // 小一二三要用到锁定的小二 → 不给；小三四五不涉及锁定牌 → 可以
    expect(options.some((o) => o.cards.some((c) => c.id === 'lower2-1'))).toBe(false);
    expect(options.some((o) => o.type === 'sequence' && o.cards.some((c) => c.id === 'lower4-1'))).toBe(true);
  });

  it('三张同牌不能拆去下火：下火组合里不会出现锁定牌', () => {
    const target = mk('lower', 4, 4);
    // 手里小四×3（锁定）+ 小三、小五：能凑出小三四五，但这会拆开同牌组 → 不下火
    const locked = [mk('lower', 4, 1), mk('lower', 4, 2), mk('lower', 4, 3), mk('lower', 3, 1), mk('lower', 5, 1)];
    expect(findXiaohuoMelds(locked, target)).toHaveLength(0);
    // 只有两张小四（不足三张，不锁定）时就能下火
    const free = [mk('lower', 4, 1), mk('lower', 4, 2), mk('lower', 3, 1), mk('lower', 5, 1)];
    const melds = findXiaohuoMelds(free, target);
    expect(melds).toHaveLength(1);
    expect(melds[0].cards.some((c) => c.id === 'lower4-1')).toBe(true);
  });

  it('胡牌拆解：三张同牌只能整组成坎，不能拆成「一对 + 一张散牌」', () => {
    const cfg = { ...DEFAULT_CONFIG, oilThreshold: 0 };
    const player = (hand: Card[]) => ({ seat: 0, hand, melds: [], online: true, isHost: true, isDealer: true });
    // 均带一对将（小九×2）构成合法胡牌结构（D-034）
    // 小四×3 + 大四 + 小五 + 小六 + 将：拆开可以凑「大小搭 + 顺子」，但小四三张不可拆 → 拆不出来
    const hand = [
      mk('lower', 4, 1), mk('lower', 4, 2), mk('lower', 4, 3),
      mk('upper', 4, 1), mk('lower', 5, 1), mk('lower', 6, 1),
      mk('lower', 9, 1), mk('lower', 9, 2),
    ];
    expect(checkWin(player(hand), cfg).canWin).toBe(false);
    // 只有两张小四时就可以拆（大小搭 + 顺子 + 将）
    const ok = [
      mk('lower', 4, 1), mk('lower', 4, 2),
      mk('upper', 4, 1), mk('lower', 5, 1), mk('lower', 6, 1), mk('lower', 7, 1),
      mk('lower', 9, 1), mk('lower', 9, 2),
    ];
    expect(checkWin(player(ok), cfg).canWin).toBe(true);
  });

  it('胡牌拆解：四张同牌只能整组成扫穿（不能拆成坎 + 一张）', () => {
    const cfg = { ...DEFAULT_CONFIG, oilThreshold: 0 };
    const player = (hand: Card[]) => ({ seat: 0, hand, melds: [], online: true, isHost: true, isDealer: true });
    const hand = [
      mk('lower', 4, 1), mk('lower', 4, 2), mk('lower', 4, 3), mk('lower', 4, 4),
      mk('upper', 4, 1),
    ];
    const r = checkWin(player(hand), cfg);
    expect(r.canWin).toBe(false); // 大四剩一张，凑不成比
  });
});

describe('比接第四张：同牌组不能被拆散', () => {
  it('比区已有坎（盖）+ 别人打出第四张 → 扫穿（四张全盖），原坎被接替', () => {
    const target = mk('lower', 5, 4);
    const kanCards = [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3)];
    const kan: Meld = { type: 'kan', cards: kanCards, concealed: true };
    const state = craft(
      [[...loose(0)], loose(1), loose(2)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }],
        melds: [[kan], [], []],
      },
    );
    const acts = legalActions(state, 0);
    const sao = acts.find((a) => a.type === 'saochuan');
    expect(sao).toBeDefined();
    expect(acts.some((a) => a.type === 'peng')).toBe(false);
    const r = applyAction(state, sao!);
    expect(r.error).toBeUndefined();
    const melds = r.state.players[0].melds;
    expect(melds).toHaveLength(1);
    expect(melds[0].type).toBe('saochuan');
    expect(melds[0].concealed).toBe(true);
    expect(melds[0].cards).toHaveLength(4);
    expect(melds[0].cards.some((c) => c.id === target.id)).toBe(true);
  });

  it('比区已有碰（亮）+ 别人打出第四张 → 开舵（牌型名「舵」，四张全亮）', () => {
    const target = mk('lower', 5, 4);
    const pengCards = [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3)];
    const peng: Meld = { type: 'peng', cards: pengCards, concealed: false };
    const state = craft(
      [[...loose(0)], loose(1), loose(2)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }],
        melds: [[peng], [], []],
      },
    );
    const kai = legalActions(state, 0).find((a) => a.type === 'kaiduo');
    expect(kai).toBeDefined();
    const r = applyAction(state, kai!);
    const melds = r.state.players[0].melds;
    expect(melds).toHaveLength(1);
    expect(melds[0].type).toBe('kaiduo');
    expect(melds[0].concealed).toBe(false);
    expect(melds[0].cards).toHaveLength(4);
    expect(melds[0].fromPeng).toBe(true); // 碰 + 第 4 张 → 开舵
  });

  it('像「一二三」这种混合比不能接第四张（只有整组同牌面的比才行）', () => {
    const target = mk('lower', 1, 9);
    const trio: Meld = { type: 'one-two-three', cards: [mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1)], concealed: false };
    const state = craft(
      [[...loose(0)], loose(1), loose(2)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }],
        melds: [[trio], [], []],
      },
    );
    const acts = legalActions(state, 0);
    expect(acts.some((a) => a.type === 'saochuan')).toBe(false);
    expect(acts.some((a) => a.type === 'kaiduo')).toBe(false);
  });
});
