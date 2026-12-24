import { describe, it, expect } from 'vitest';
import type { Card, GameState, Meld } from '../src/core/types';
import { createGame, applyAction, legalActions, nextSeat } from '../src/core/game';
import { buildDeck, sortHand } from '../src/core/cards';
import { LocalGame } from '../src/game/localGame';

const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
  id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
  color: [2, 7, 10].includes(r) ? 'red' : 'black',
} as Card);

// 每个座位各用一组互不相同的大字散牌：不会与小写牌弃牌组成吃/碰/胡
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

// 手工构造局面（三人局：座位 0 是玩家，1/2 是电脑）；牌墙用剩下的真牌补齐
function craft(hands: Card[][], opts: CraftOpts = {}): GameState {
  const base = createGame(
    { seed: 21, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' },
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

// 用给定局面驱动本地对局（玩家 0，电脑 1/2）
function localWith(state: GameState): LocalGame {
  const g = new LocalGame(
    { seed: 21, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' },
    'normal',
  );
  g.state = state;
  return g;
}

describe('出牌后的响应窗口（过牌 / 碰吃优先级）', () => {
  it('issue #11：无 4 张比、无将的 7 组三张比可胡上家弃牌（二七十）', () => {
    const target = mk('lower', 7, 9);
    const melds: Meld[] = [
      { type: 'kan', cards: [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3)], concealed: true },
      { type: 'peng', cards: [mk('lower', 4, 1), mk('lower', 4, 2), mk('lower', 4, 3)], concealed: false },
      { type: 'two-seven-ten', cards: [mk('upper', 2, 1), mk('upper', 7, 1), mk('upper', 10, 1)], concealed: false },
      { type: 'peng', cards: [mk('upper', 9, 1), mk('upper', 9, 2), mk('upper', 9, 3)], concealed: false },
      { type: 'peng', cards: [mk('lower', 9, 1), mk('lower', 9, 2), mk('lower', 9, 3)], concealed: false },
    ];
    const hand = [
      mk('lower', 2, 1), mk('lower', 10, 1),
      mk('upper', 4, 1), mk('upper', 5, 1), mk('upper', 6, 1),
    ];
    const state = craft([hand, loose(1), loose(2)], {
      phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
      melds: [melds, [], []],
    });
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['hu']);
  });

  it('不吃直接弃掉摸到的牌：无人响应时由下家摸牌，弃牌留在出牌区', () => {
    const disc = mk('lower', 9, 4);
    const state = craft([[disc, ...loose(0)], loose(1), loose(2)], {
      phase: 'draw-claim', currentSeat: 0, lastDraw: { seat: 0, card: disc },
    });
    const r = applyAction(state, { type: 'discard', seat: 0, cardId: disc.id });
    expect(r.error).toBeUndefined();
    expect(r.state.phase).toBe('discard');
    expect(r.state.currentSeat).toBe(1);
    expect(r.state.lastDiscard).toBeUndefined();
    expect(r.state.discards.map((d) => d.card.id)).toEqual([disc.id]);
    expect(r.state.lastDraw?.seat).toBe(1);
    expect(r.state.players[0].hand).toHaveLength(6); // 摸到的牌从未入手牌
    expect(r.state.players[1].hand).toHaveLength(6); // D-074：下家摸到的牌也不入手牌，在 lastDraw
    expect(r.state.lastDraw?.card.id).toBeDefined();
    expect(r.state.passedSeats).toEqual([]);
    expect(r.events.map((e) => e.type)).toEqual(['discard', 'draw']);
  });

  it('一家「过」不等于整轮结束：下家过牌后，能碰的别家仍然可以碰', () => {
    const target = mk('lower', 5, 9);
    const pair = [mk('lower', 5, 1), mk('lower', 5, 2)];
    // 座位 2 打出小五；座位 0 是下家但没牌可吃/碰；座位 1 手里有一对，可以碰
    const state = craft([loose(0), [...pair, ...loose(1)], loose(2)], {
      phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
      discards: [{ seat: 2, card: target }],
    });
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['pass']);
    expect(legalActions(state, 1).some((a) => a.type === 'peng')).toBe(true);

    const passed = applyAction(state, { type: 'pass', seat: 0 });
    expect(passed.error).toBeUndefined();
    expect(passed.state.phase).toBe('response');
    expect(passed.state.passedSeats).toEqual([0]);
    expect(passed.state.lastDiscard?.card.id).toBe(target.id);
    // 过了的座位不能再表态（也不能重复过）
    expect(legalActions(passed.state, 0)).toEqual([]);
    expect(applyAction(passed.state, { type: 'pass', seat: 0 }).error).toBeDefined();

    const peng = legalActions(passed.state, 1).find((a) => a.type === 'peng')!;
    const claimed = applyAction(passed.state, peng);
    expect(claimed.error).toBeUndefined();
    expect(claimed.state.phase).toBe('discard');
    expect(claimed.state.currentSeat).toBe(1);
    expect(claimed.state.discards).toHaveLength(0);
    expect(claimed.state.players[1].melds).toHaveLength(1);
    expect(claimed.state.players[1].melds[0].type).toBe('peng');
    expect(claimed.state.players[1].melds[0].cards.some((c) => c.id === target.id)).toBe(true);
  });

  it('所有能响应的座位都过牌后，才由出牌者的下家摸牌、弃牌保留', () => {
    const target = mk('lower', 5, 9);
    const state = craft([loose(0), [mk('lower', 5, 1), mk('lower', 5, 2), ...loose(1)], loose(2)], {
      phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
      discards: [{ seat: 2, card: target }],
    });
    const p0 = applyAction(state, { type: 'pass', seat: 0 });
    expect(p0.state.phase).toBe('response');
    const p1 = applyAction(p0.state, { type: 'pass', seat: 1 });
    expect(p1.state.phase).toBe('discard');
    expect(p1.state.currentSeat).toBe(nextSeat(2, 3));
    expect(p1.state.lastDiscard).toBeUndefined();
    expect(p1.state.passedSeats).toEqual([]);
    expect(p1.state.discards.map((d) => d.card.id)).toEqual([target.id]);
    expect(p1.events.map((e) => e.type)).toEqual(['pass', 'draw']);
  });

  it('摸到牌亮出时：对家能碰则碰走，下家不能吃别人摸到的牌（D-074）', () => {
    const disc = mk('lower', 5, 8);
    // 玩家 0 摸到小五不扫 → 亮牌；下家 1 有小六小七（摸牌亮出时别家不能吃）；对家 2 有一对小五要碰
    const state = craft(
      [
        [...loose(0)],
        [mk('lower', 6, 1), mk('lower', 7, 1), ...loose(1)],
        [mk('lower', 5, 1), mk('lower', 5, 2), ...loose(2)],
      ],
      { phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: disc } },
    );
    const g = localWith(state);
    g.submit({ type: 'reveal', seat: 0, cardId: disc.id }, false);
    expect(g.state.phase).toBe('draw-response');
    expect(legalActions(g.state, 1).some((a) => a.type === 'chi')).toBe(false);
    const peng = legalActions(g.state, 2).find((a) => a.type === 'peng')!;
    const r = applyAction(g.state, peng);
    expect(r.state.players[2].melds).toHaveLength(1);
    expect(r.state.players[2].melds[0].type).toBe('peng');
    expect(r.state.players[2].melds[0].cards.some((c) => c.id === disc.id)).toBe(true);
    expect(r.state.players[1].melds).toHaveLength(0);
  });

  it('其他家都不要时，摸牌者自己可吃成特殊比（D-074）', () => {
    const disc = mk('lower', 2, 8);
    // 玩家 0 摸到小二 + 手里小一小三 → 可吃成一二三
    const state = craft(
      [
        [mk('lower', 1, 1), mk('lower', 3, 1), ...loose(0)],
        loose(1), loose(2),
      ],
      { phase: 'draw-claim', currentSeat: 0, lastDraw: { seat: 0, card: disc } },
    );
    const chi = legalActions(state, 0).find((a) => a.type === 'chi')!;
    expect(chi).toBeDefined();
    const r = applyAction(state, chi);
    expect(r.error).toBeUndefined();
    expect(r.state.players[0].melds).toHaveLength(1);
    expect(r.state.players[0].melds[0].type).toBe('one-two-three');
    expect(r.state.players[0].melds[0].cards.some((c) => c.id === disc.id)).toBe(true);
  });

  it('摸牌亮出后下家过牌不会吞掉对家的碰', () => {
    const disc = mk('lower', 5, 8);
    // 玩家 0 摸到小五亮出；下家 1 过牌；对家 2 有一对小五要碰
    const state = craft(
      [
        [...loose(0)],
        loose(1),
        [mk('lower', 5, 1), mk('lower', 5, 2), ...loose(2)],
      ],
      { phase: 'draw-response', currentSeat: 0, lastDraw: { seat: 0, card: disc } },
    );
    const p1 = applyAction(state, { type: 'pass', seat: 1 });
    expect(p1.state.phase).toBe('draw-response');
    const peng = legalActions(p1.state, 2).find((a) => a.type === 'peng')!;
    const r = applyAction(p1.state, peng);
    expect(r.state.players[2].melds).toHaveLength(1);
    expect(r.state.players[2].melds[0].type).toBe('peng');
  });

  it('电脑出牌后玩家真的能拿到响应机会：别家先过，玩家仍可碰', () => {
    const target = mk('lower', 5, 9);
    // 对家 2 打出小五；玩家 0（下家）有一对小五可碰；座位 1 没牌可响应
    const state = craft(
      [[mk('lower', 5, 1), mk('lower', 5, 2), ...loose(0)], loose(1), loose(2)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }],
      },
    );
    const g = localWith(state);
    g.autoPlayAI();
    expect(g.state.phase).toBe('response');
    const acts = g.humanActions();
    expect(acts.some((a) => a.type === 'peng')).toBe(true);
    const peng = acts.find((a) => a.type === 'peng')!;
    g.submitHumanResponse(peng);
    expect(g.state.players[0].melds).toHaveLength(1);
    expect(g.state.players[0].melds[0].type).toBe('peng');
    expect(g.state.players[0].melds[0].cards.some((c) => c.id === target.id)).toBe(true);
  });

  it('玩家能吃时被询问；决定不吃（过）后弃牌保留，玩家作为下家摸牌', () => {
    const disc = mk('lower', 2, 9);
    // 对家 2 打出小二，玩家 0（下家）有小一、小三可吃成一二三
    const state = craft([[mk('lower', 1, 1), mk('lower', 3, 1), ...loose(0)], loose(1), loose(2)], {
      phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: disc },
      discards: [{ seat: 2, card: disc }],
    });
    const g = localWith(state);
    g.autoPlayAI();
    expect(g.state.phase).toBe('response');
    expect(g.humanActions().some((a) => a.type === 'chi')).toBe(true);
    expect(g.humanActions().some((a) => a.type === 'pass')).toBe(true);

    g.submitHumanResponse(g.humanActions().find((a) => a.type === 'pass')!);
    // 弃牌还在出牌区；轮到玩家（下家）摸牌后出牌
    expect(g.state.discards.map((d) => d.card.id)).toContain(disc.id);
    expect(g.state.players[0].melds).toHaveLength(0);
    expect(g.state.lastDiscard).toBeUndefined();
    expect(g.state.lastDraw?.seat).toBe(0);
    expect(g.state.phase).toBe('discard');
    expect(g.state.currentSeat).toBe(0);
  });

  it('玩家能碰时先等玩家表态：玩家过了电脑下家才吃', () => {
    const target = mk('lower', 2, 9);
    // 下家 1 打出小二；座位 2（1 的下家）有小一、小三可吃一二三；玩家 0 有一对小二要碰
    const state = craft(
      [[mk('lower', 2, 1), mk('lower', 2, 2), ...loose(0)], loose(1), [mk('lower', 1, 1), mk('lower', 3, 1), ...loose(2)]],
      {
        phase: 'response', currentSeat: 1, lastDiscard: { seat: 1, card: target },
        discards: [{ seat: 1, card: target }],
      },
    );
    const g = localWith(state);
    g.autoPlayAI();
    // 电脑下家虽然排在前面的座位顺序，但「吃」优先级低于玩家的「碰」→ 先停下等玩家
    expect(g.state.phase).toBe('response');
    expect(g.state.players[2].melds).toHaveLength(0);
    expect(g.humanActions().some((a) => a.type === 'peng')).toBe(true);

    g.submitHumanResponse(g.humanActions().find((a) => a.type === 'pass')!);
    // 玩家不碰 → 电脑下家吃成 一二三
    expect(g.state.players[2].melds).toHaveLength(1);
    expect(g.state.players[2].melds[0].type).toBe('one-two-three');
    expect(g.state.players[2].melds[0].cards.some((c) => c.id === target.id)).toBe(true);
  });

  // 问题 #2：摸到八、手里有七九时能吃成「小七小八小九」顺子
  it('自摸吃：摸到八、手里有七九 → 可吃成顺子比，吃后仍能打牌', () => {
    const eight = mk('lower', 8, 9);
    const seven = mk('lower', 7, 1);
    const nine = mk('lower', 9, 1);
    const state = craft([[seven, nine, ...loose(0)], loose(1), loose(2)], {
      phase: 'draw-claim', currentSeat: 0, lastDraw: { seat: 0, card: eight },
    });
    const acts = legalActions(state, 0);
    const chi = acts.find((a) => a.type === 'chi');
    expect(chi).toBeDefined();
    expect(chi!.meldType).toBe('sequence');
    expect(chi!.cardId).toBe(eight.id);
    expect((chi!.cardIds ?? []).slice().sort()).toEqual([seven.id, nine.id].sort());
    // 吃是可选的：打牌动作仍在
    expect(acts.some((a) => a.type === 'discard')).toBe(true);

    const r = applyAction(state, chi!);
    expect(r.error).toBeUndefined();
    const p0 = r.state.players[0];
    expect(p0.melds).toHaveLength(1);
    expect(p0.melds[0].type).toBe('sequence');
    expect(p0.melds[0].cards.map((c) => c.id).sort())
      .toEqual([seven.id, eight.id, nine.id].sort());
    expect(p0.melds[0].claimedId).toBe(eight.id);
    // 吃进的三张从手牌移除，其余保留
    expect(p0.hand.some((c) => [seven.id, eight.id, nine.id].includes(c.id))).toBe(false);
    // 自摸吃后回到自己的出牌阶段，仍可打牌
    expect(r.state.phase).toBe('discard');
    expect(r.state.currentSeat).toBe(0);
    expect(r.state.lastDraw).toBeUndefined();
    expect(legalActions(r.state, 0).some((a) => a.type === 'discard')).toBe(true);
  });

  // issue #10：吃是可选的，可以「过」不吃直接打牌；只有舵 / 扫 / 扫穿 / 开招才是强制的
  it('自摸吃可以过：不吃直接打牌也能成功，不会被强制吃（issue #10）', () => {
    const eight = mk('lower', 8, 9);
    const seven = mk('lower', 7, 1);
    const nine = mk('lower', 9, 1);
    // 其余家手牌避免与 l8 成大小搭 / 碰（不要 u8、l8），保证弃牌后无人响应
    const others1 = [mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 6, 1), mk('upper', 6, 2), mk('upper', 10, 1), mk('upper', 10, 2)];
    const others2 = [mk('upper', 9, 1), mk('upper', 9, 2), mk('upper', 3, 1), mk('upper', 3, 2), mk('upper', 4, 1), mk('upper', 4, 2)];
    const state = craft([[seven, nine, ...loose(0)], others1, others2], {
      phase: 'draw-claim', currentSeat: 0, lastDraw: { seat: 0, card: eight },
    });
    const acts = legalActions(state, 0);
    expect(acts.some((a) => a.type === 'chi')).toBe(true);
    const discard = acts.find((a) => a.type === 'discard');
    expect(discard).toBeDefined();
    // 不吃、直接打出一张牌（过）：合法且成功，不会被迫成吃比
    const r = applyAction(state, discard!);
    expect(r.error).toBeUndefined();
    expect(r.state.players[0].melds).toHaveLength(0);
    expect(r.state.phase).toBe('discard');
    expect(r.state.currentSeat).toBe(1);
  });

  it('自摸吃同样会触发下火：手里还有同牌面能成搭的组合一并亮出', () => {
    const eight = mk('lower', 8, 9);
    // 摸到小八；手里有小七小九可吃成七八九，另有一组「小八 大八 大八」大小搭（同牌面小八）
    const big8a = mk('upper', 8, 1), big8b = mk('upper', 8, 2);
    const another8 = mk('lower', 8, 1);
    const seven = mk('lower', 7, 1), nine = mk('lower', 9, 1);
    const state = craft(
      [[seven, nine, another8, big8a, big8b, ...loose(0)], loose(1), loose(2)],
      { phase: 'draw-claim', currentSeat: 0, lastDraw: { seat: 0, card: eight } },
    );
    const chi = legalActions(state, 0).find((a) => a.type === 'chi')!;
    expect(chi).toBeDefined();
    const r = applyAction(state, chi);
    expect(r.error).toBeUndefined();
    const melds = r.state.players[0].melds;
    // 主比（七八九顺子）+ 下火比（小八 大八 大八）
    expect(melds.length).toBeGreaterThanOrEqual(2);
    expect(melds.some((m) => m.type === 'sequence')).toBe(true);
    expect(melds.some((m) => m.xiahuo === true && m.cards.some((c) => c.id === another8.id))).toBe(true);
    // 下火用到的牌也全部从手牌移除
    const usedIds = new Set(melds.flatMap((m) => m.cards.map((c) => c.id)));
    expect(r.state.players[0].hand.some((c) => usedIds.has(c.id))).toBe(false);
  });
});

// D-050：界面按节奏逐手播放 AI，不用一口气跳到玩家出牌；这里验证步进接口
describe('AI 逐手推进（stepAI）', () => {
  it('submit(action, false) 只走玩家这一手；stepAI 每次只推进一步，直到轮到自己', () => {
    const disc = mk('lower', 5, 9);
    // 座位 1 有一对小五：玩家亮出摸到的 l5-9 后，AI 会碰 → 打牌 → 继续推进直到轮到玩家
    const state = craft(
      [loose(0), [mk('lower', 5, 1), mk('lower', 5, 2), ...loose(1)], loose(2)],
      { phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: disc } },
    );
    const g = localWith(state);
    g.submit({ type: 'reveal', seat: 0, cardId: disc.id }, false);
    // 只记了玩家这一手，电脑一步都还没走
    expect(g.state.log).toHaveLength(1);

    let steps = 0;
    while (steps < 80 && g.stepAI()) steps++;
    expect(steps).toBeGreaterThan(0);
    // 每一步恰好一条动作记录，推完停在轮到自己（或等自己响应）
    expect(g.state.log).toHaveLength(1 + steps);
    expect(g.humanActions().length).toBeGreaterThan(0);
  });
});
