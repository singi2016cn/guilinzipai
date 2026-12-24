import { describe, it, expect } from 'vitest';
import type { Card, GameState, Meld } from '../src/core/types';
import { createGame, applyAction, legalActions } from '../src/core/game';
import { buildDeck, sortHand } from '../src/core/cards';
import { LocalGame } from '../src/game/localGame';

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
    { seed: 31, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' },
    { fixedDealer: 0 },
  );
  const used = new Set<string>();
  hands.forEach((h) => h.forEach((c) => used.add(c.id)));
  (opts.melds ?? []).forEach((ms) => ms.forEach((m) => m.cards.forEach((c) => used.add(c.id))));
  (opts.discards ?? []).forEach((d) => used.add(d.card.id));
  if (opts.lastDraw) used.add(opts.lastDraw.card.id);
  if (opts.lastDiscard) used.add(opts.lastDiscard.card.id);
  // D-074：摸到的牌绝不入手牌，构造时自动从该座位手牌中剔除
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

function localWith(state: GameState): LocalGame {
  const g = new LocalGame(
    { seed: 31, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' },
    'normal',
  );
  g.state = state;
  return g;
}

describe('强制动作：能扫一定扫、能开舵一定开舵（不能碰）', () => {
  it('摸到第三张同牌：只剩「扫」这一个动作，不能打牌（也就不能把牌打出去让别人碰）', () => {
    const drawn = mk('lower', 5, 3);
    const state = craft(
      [[mk('lower', 5, 1), mk('lower', 5, 2), drawn, ...loose(0)], loose(1), loose(2)],
      { phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: drawn } },
    );
    const acts = legalActions(state, 0);
    expect(acts.map((a) => a.type)).toEqual(['kan']);
    expect(acts.some((a) => a.type === 'discard')).toBe(false);

    const r = applyAction(state, acts[0]);
    expect(r.error).toBeUndefined();
    const meld = r.state.players[0].melds[0];
    expect(meld.type).toBe('kan');
    expect(meld.concealed).toBe(true);
    expect(meld.cards).toHaveLength(3);
    expect(meld.claimedId).toBe(drawn.id);
    // 扫完仍在自己的出牌阶段：再打一张牌
    expect(r.state.phase).toBe('discard');
    expect(r.state.currentSeat).toBe(0);
  });

  it('摸到第四张同牌（手上四张）：强制「扫穿」，四张全盖', () => {
    const drawn = mk('lower', 5, 4);
    const state = craft(
      [[mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3), drawn, ...loose(0)], loose(1), loose(2)],
      { phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: drawn } },
    );
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['saochuan']);
    const r = applyAction(state, legalActions(state, 0)[0]);
    const meld = r.state.players[0].melds[0];
    expect(meld.type).toBe('saochuan');
    expect(meld.concealed).toBe(true);
    expect(meld.cards).toHaveLength(4);
  });

  it('比区已有碰（亮）又摸到第四张：强制「开舵」（牌型名「舵」），四张全亮并入原比', () => {
    const drawn = mk('lower', 5, 4);
    const pengCards = [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3)];
    const peng: Meld = { type: 'peng', cards: pengCards, concealed: false, claimedId: pengCards[2].id };
    const state = craft(
      [[drawn, ...loose(0)], loose(1), loose(2)],
      {
        phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: drawn },
        melds: [[peng], [], []],
      },
    );
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['kaiduo']);
    const r = applyAction(state, legalActions(state, 0)[0]);
    expect(r.error).toBeUndefined();
    const melds = r.state.players[0].melds;
    expect(melds).toHaveLength(1); // 原碰比被并入，不再单独保留
    expect(melds[0].type).toBe('kaiduo');
    expect(melds[0].concealed).toBe(false);
    expect(melds[0].cards).toHaveLength(4);
    expect(melds[0].cards.some((c) => c.id === drawn.id)).toBe(true);
    expect(melds[0].fromPeng).toBe(true); // 碰 + 第 4 张 → 开舵
  });

  it('比区已有扫（盖）又摸到第四张：强制「扫穿」，四张全盖', () => {
    const drawn = mk('lower', 5, 4);
    const kanCards = [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3)];
    const kan: Meld = { type: 'kan', cards: kanCards, concealed: true, claimedId: kanCards[2].id };
    const state = craft(
      [[drawn, ...loose(0)], loose(1), loose(2)],
      {
        phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: drawn },
        melds: [[kan], [], []],
      },
    );
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['saochuan']);
    const r = applyAction(state, legalActions(state, 0)[0]);
    const melds = r.state.players[0].melds;
    expect(melds).toHaveLength(1);
    expect(melds[0].type).toBe('saochuan');
    expect(melds[0].concealed).toBe(true);
    expect(melds[0].cards).toHaveLength(4);
  });

  it('响应别人弃牌：手牌三张同牌 → 只能开招（四张亮），不给碰', () => {
    const target = mk('lower', 5, 9);
    const state = craft(
      [[mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3), ...loose(0)], loose(1), loose(2)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }],
      },
    );
    const acts = legalActions(state, 0);
    expect(acts.some((a) => a.type === 'peng')).toBe(false);
    const kai = acts.find((a) => a.type === 'kaiduo')!;
    expect(kai).toBeDefined();
    expect(kai.fromPeng).toBe(false); // 手牌三张 + 别人打出第 4 张 → 开招
    const r = applyAction(state, kai);
    expect(r.error).toBeUndefined();
    const meld = r.state.players[0].melds[0];
    expect(meld.type).toBe('kaiduo');
    expect(meld.concealed).toBe(false);
    expect(meld.fromPeng).toBeFalsy(); // 开招（不是舵）
    expect(meld.cards).toHaveLength(4);
    expect(meld.cards.some((c) => c.id === target.id)).toBe(true);
  });

  it('响应别人弃牌：比区已有碰再接第 4 张 → 只能开舵（四张亮），不给过 / 吃 / 碰', () => {
    const target = mk('lower', 5, 9);
    const pengCards = [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3)];
    const peng: Meld = { type: 'peng', cards: pengCards, concealed: false, claimedId: pengCards[2].id };
    const state = craft(
      [[mk('lower', 4, 1), mk('lower', 6, 1), ...loose(0)], loose(1), loose(2)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }], melds: [[peng], [], []],
      },
    );
    const acts = legalActions(state, 0);
    expect(acts.map((a) => a.type)).toEqual(['kaiduo']);
    expect(acts[0].fromPeng).toBe(true);
    const r = applyAction(state, acts[0]);
    expect(r.error).toBeUndefined();
    const meld = r.state.players[0].melds[0];
    expect(meld.type).toBe('kaiduo');
    expect(meld.fromPeng).toBe(true); // 碰 + 第 4 张 → 开舵（舵）
    expect(meld.cards).toHaveLength(4);
  });

  it('响应别人弃牌：手牌两张同牌 → 只能碰，没有开舵', () => {
    const target = mk('lower', 5, 9);
    const state = craft(
      [[mk('lower', 5, 1), mk('lower', 5, 2), ...loose(0)], loose(1), loose(2)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }],
      },
    );
    const acts = legalActions(state, 0);
    expect(acts.some((a) => a.type === 'peng')).toBe(true);
    expect(acts.some((a) => a.type === 'kaiduo')).toBe(false);
  });

  it('开招优先于碰：别人摸到并亮出小五，手牌三张小五的那家强制开招（不能碰）', () => {
    const drawn = mk('lower', 5, 8);
    // 玩家 0 摸到小五不扫 → 亮牌；座位 1 手牌三张小五（能开招）；座位 2 手牌两张小五（只能碰）
    const state = craft(
      [
        [...loose(0)],
        [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3), ...loose(1)],
        [mk('lower', 5, 4), mk('lower', 5, 5), ...loose(2)],
      ],
      { phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: drawn } },
    );
    const g = localWith(state);
    g.submit({ type: 'reveal', seat: 0, cardId: drawn.id }, false);
    expect(g.state.phase).toBe('draw-response');
    expect(legalActions(g.state, 1).map((a) => a.type)).toEqual(['kaiduo']);
    const r = applyAction(g.state, legalActions(g.state, 1)[0]);
    expect(r.error).toBeUndefined();
    expect(r.state.players[1].melds).toHaveLength(1);
    expect(r.state.players[1].melds[0]).toMatchObject({ type: 'kaiduo', fromPeng: false });
    // 座位 1 开招拿走摸牌后，座位 2 再无碰的机会；接下来由座位 1 打一张手牌
    expect(r.state.phase).toBe('discard');
    expect(r.state.currentSeat).toBe(1);
    expect(r.state.lastDraw).toBeUndefined();
    expect(r.state.players[2].melds.some((m) => m.type === 'peng')).toBe(false);
  });

  it('强制扫时不会给玩家留下「打出去让别人碰」的选择', () => {
    const drawn = mk('lower', 5, 3);
    const state = craft(
      [[mk('lower', 5, 1), mk('lower', 5, 2), drawn, ...loose(0)], loose(1), loose(2)],
      { phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: drawn } },
    );
    const g = localWith(state);
    const acts = g.humanActions();
    expect(acts.every((a) => a.type === 'kan')).toBe(true);
    expect(acts.some((a) => a.type === 'discard')).toBe(false);
  });

  // 响应别人弃牌时，扫穿 / 开舵同样是强制动作：只给这一个选项，不能过、不能吃、不能碰
  it('响应弃牌：比区已有坎 → 只能扫穿，不能过也不能吃', () => {
    const target = mk('lower', 5, 9);
    const kan: Meld = {
      type: 'kan', concealed: true,
      cards: [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3)],
    };
    // 上家（座位 2）打出小五；我是下家，手里有小四、小六本来可以吃，但扫穿强制
    const state = craft(
      [[mk('lower', 4, 1), mk('lower', 6, 1), ...loose(0)], loose(1), loose(2)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }], melds: [[kan], [], []],
      },
    );
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['saochuan']);
  });

  it('响应弃牌：手牌三张同牌 → 只能开招，不能过也不能吃', () => {
    const target = mk('lower', 5, 9);
    const state = craft(
      [[mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3), mk('lower', 4, 1), mk('lower', 6, 1), ...loose(0)], loose(1), loose(2)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }],
      },
    );
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['kaiduo']);
  });

  it('响应弃牌：能胡时只给「胡」，不给过 / 吃 / 强制比（有胡必胡）', () => {
    const target = mk('lower', 5, 9);
    const kan: Meld = {
      type: 'kan', concealed: true,
      cards: [mk('upper', 3, 1), mk('upper', 3, 2), mk('upper', 3, 3)],
    };
    // 大三坎 6 油 + 大一二三 6 油 = 12 油；小四小六接上家打出的小五成顺子，小八对作将
    const hand0 = [
      mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 4),
      mk('lower', 4, 1), mk('lower', 6, 1),
      mk('lower', 8, 1), mk('lower', 8, 2),
    ];
    const state = craft(
      [hand0, loose(1), loose(1)],
      {
        phase: 'response', currentSeat: 2, lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }], melds: [[kan], [], []],
      },
    );
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['hu']);
  });
});

// issue #4：能胡的时候可以不开发招，直接胡；胡牌优先级高于强制比
describe('胡优先于强制比：能胡就能不开舵直接胡', () => {
  // 比区：碰大写七 + 坎大写九；手牌：大写一二三 + 小顺子 + 大小搭 + 小九一对（3 比 + 1 将）
  const pengCards = [mk('upper', 7, 1), mk('upper', 7, 2), mk('upper', 7, 3)];
  const peng: Meld = { type: 'peng', cards: pengCards, concealed: false, claimedId: pengCards[2].id };
  const kanCards = [mk('upper', 9, 1), mk('upper', 9, 2), mk('upper', 9, 3)];
  const kan: Meld = { type: 'kan', cards: kanCards, concealed: true, claimedId: kanCards[2].id };
  const winHand = (): Card[] => [
    mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
    mk('lower', 4, 1), mk('lower', 5, 1), mk('lower', 6, 1),
    mk('upper', 5, 1), mk('upper', 5, 2), mk('lower', 5, 2),
    mk('lower', 9, 1), mk('lower', 9, 2),
  ];

  it('摸到第四张同牌本该开舵，但并进原碰比后手牌正好成胡：只给「胡」', () => {
    const drawn = mk('upper', 7, 4);
    const state = craft([[...winHand(), drawn], loose(1), loose(2)], {
      phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: drawn },
      melds: [[peng, kan], [], []],
    });
    const acts = legalActions(state, 0);
    expect(acts.map((a) => a.type)).toEqual(['hu']);
    expect(acts.some((a) => a.type === 'kaiduo' || a.type === 'discard')).toBe(false);
  });

  it('不开舵胡牌也照算：摸到的第四张并入原碰比，油数含开舵、按自摸结算', () => {
    const drawn = mk('upper', 7, 4);
    const state = craft([[...winHand(), drawn], loose(1), loose(2)], {
      phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: drawn },
      melds: [[peng, kan], [], []],
    });
    const r = applyAction(state, legalActions(state, 0)[0]);
    expect(r.error).toBeUndefined();
    expect(r.state.phase).toBe('game-over');
    expect(r.state.settleResult?.winType).toBe('self-draw');
    const kai = r.state.settleResult?.tableMelds.find((m) => m.type === 'kaiduo');
    expect(kai).toBeDefined();
    expect(kai!.cards).toHaveLength(4);
    // 开舵大写七 9 胡 + 坎大写九 6 胡 + 大写一二三 6 胡 = 21 胡
    expect(r.state.settleResult?.baseOil).toBe(21);
  });

  it('手牌本身已成胡（刚开完舵 / 扫，没有摸牌）时也只给「胡」，不能打牌', () => {
    const state = craft([winHand(), loose(1), loose(2)], {
      phase: 'discard', currentSeat: 0,
      melds: [[peng, kan], [], []],
    });
    const acts = legalActions(state, 0);
    expect(acts.map((a) => a.type)).toEqual(['hu']);
  });
});
