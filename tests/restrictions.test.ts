import { describe, it, expect } from 'vitest';
import type { Card, GameState, Meld, Phase } from '../src/core/types';
import { applyAction, createGame, legalActions, nextSeat } from '../src/core/game';
import { buildDeck, sortHand } from '../src/core/cards';
import { meldLabel } from '../src/core/grouping';

const DECK = new Map(buildDeck().map((c) => [c.id, c]));
const c = (side: 'L' | 'U', rank: number, copy: number): Card => DECK.get(`${side}${rank}-${copy}`)!;
const face = (card: Card) => `${card.case}-${card.rank}`;

interface CraftOpts {
  phase?: Phase;
  currentSeat?: number;
  lastDiscard?: { seat: number; card: Card; fromDraw?: boolean };
  lastDraw?: { seat: number; card: Card };
  discards?: { seat: number; card: Card }[];
  melds?: Meld[][];
  staleClaimFaces?: Record<number, string[]>;
  passedPengFaces?: Record<number, string[]>;
}

// 手工构造三人局，牌墙用剩余真牌补齐（保证 80 张守恒）
function craft(hands: Card[][], opts: CraftOpts = {}): GameState {
  const base = createGame(
    { seed: 7, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' },
    { fixedDealer: 0 },
  );
  const used = new Set<string>();
  hands.forEach((h) => h.forEach((x) => used.add(x.id)));
  (opts.melds ?? []).forEach((ms) => ms.forEach((m) => m.cards.forEach((x) => used.add(x.id))));
  (opts.discards ?? []).forEach((d) => used.add(d.card.id));
  if (opts.lastDraw) used.add(opts.lastDraw.card.id);
  if (opts.lastDiscard) used.add(opts.lastDiscard.card.id);
  // D-074：摸到的牌不入手牌
  const cleanHands = opts.lastDraw
    ? hands.map((h, seat) => seat === opts.lastDraw!.seat
      ? h.filter((x) => x.id !== opts.lastDraw!.card.id) : h)
    : hands;
  return {
    ...base,
    phase: opts.phase ?? 'discard',
    currentSeat: opts.currentSeat ?? 0,
    players: [0, 1, 2].map((seat) => ({
      seat,
      hand: sortHand(cleanHands[seat] ?? []),
      melds: opts.melds?.[seat] ?? [],
      online: true,
      isHost: seat === 0,
      isDealer: seat === 0,
    })),
    wall: buildDeck().filter((x) => !used.has(x.id)),
    discards: opts.discards ?? [],
    lastDraw: opts.lastDraw,
    lastDiscard: opts.lastDiscard,
    passedSeats: [],
    staleClaimFaces: opts.staleClaimFaces,
    passedPengFaces: opts.passedPengFaces,
    dealerDraw: undefined,
    log: [],
  };
}

const filler = (variant: 0 | 1 | 2): Card[] =>
  variant === 0 ? [c('U', 1, 1), c('U', 1, 2)]
    : variant === 1 ? [c('U', 3, 3), c('U', 4, 3)]
      : [c('U', 8, 3), c('U', 9, 3)];

describe('限制性规则检查（issue #12 / D-076）', () => {
  it('臭牌：本来可吃或可碰却「过」，此后同牌面不能再吃/碰，只能胡', () => {
    const target = c('L', 6, 3); // 座位 2 打出小六，座位 0 是下家
    let state = craft(
      [
        // 小四小五 + 一对小六 + 大六：既能吃小六（余下两小六靠「小六小六 大六」下火），也能碰小六
        [...filler(0), c('L', 4, 1), c('L', 5, 1), c('L', 6, 1), c('L', 6, 2), c('U', 6, 1)],
        filler(1),
        [...filler(2), c('L', 6, 4)],
      ],
      { phase: 'response', lastDiscard: { seat: 2, card: target }, discards: [{ seat: 2, card: target }] },
    );
    // 既能碰（手有一对小六）也能吃（小四小五）
    expect(legalActions(state, 0).some((a) => a.type === 'peng')).toBe(true);
    expect(legalActions(state, 0).some((a) => a.type === 'chi')).toBe(true);
    const passed = applyAction(state, { type: 'pass', seat: 0 });
    expect(passed.error).toBeUndefined();
    expect(passed.state.staleClaimFaces?.[0]).toContain(face(target));
    state = passed.state;

    // 座位 1 再打出同牌面小六，座位 0 不再获得碰/吃，只剩跳过
    const again = c('L', 6, 4);
    state = {
      ...state,
      phase: 'response',
      lastDiscard: { seat: 1, card: again },
      passedSeats: [],
      players: state.players.map((p) => p.seat === 2 ? { ...p, hand: [...p.hand, c('L', 6, 1)] } : p),
    };
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['pass']);
    expect(legalActions(state, 0).some((a) => a.type === 'peng')).toBe(false);
    expect(legalActions(state, 0).some((a) => a.type === 'chi')).toBe(false);
    expect(state.staleClaimFaces?.[0]).toContain(face(target));
  });

  it('臭牌后该牌面仍可用来胡牌（只能胡）', () => {
    const target = c('L', 6, 3);
    const kan5: Meld = { type: 'kan', cards: [c('U', 5, 1), c('U', 5, 2), c('U', 5, 3)], concealed: true };
    const kan9: Meld = { type: 'kan', cards: [c('U', 9, 1), c('U', 9, 2), c('U', 9, 3)], concealed: true };
    const state = craft(
      [[c('L', 4, 1), c('L', 5, 1), c('U', 8, 1), c('U', 8, 2)], filler(1), filler(2)],
      {
        phase: 'response',
        lastDiscard: { seat: 2, card: target },
        melds: [[kan5, kan9], [], []],
        staleClaimFaces: { 0: [face(target)] },
      },
    );
    // 小四大五小六成顺 + 一对小六作将，桌上两大字坎 12 油 → 胡
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['hu']);
    const hu = applyAction(state, legalActions(state, 0)[0]);
    expect(hu.error).toBeUndefined();
    expect(hu.state.phase).toBe('game-over');
    expect(hu.state.settleResult?.winner).toBe(0);
  });

  it('亮牌响应（draw-response）中忍碰后，后续同牌不能再碰，也不能自摸吃', () => {
    const drawn = c('L', 7, 3);
    let state = craft(
      [
        [c('L', 4, 1), c('L', 5, 1), c('L', 7, 1), c('L', 7, 2)],
        filler(1),
        filler(2),
      ],
      { phase: 'draw-response', lastDraw: { seat: 1, card: drawn } },
    );
    expect(legalActions(state, 0).some((a) => a.type === 'peng')).toBe(true);
    state = applyAction(state, { type: 'pass', seat: 0 }).state;
    expect(state.staleClaimFaces?.[0]).toContain(face(drawn));
    expect(state.passedPengFaces?.[0]).toContain(face(drawn));

    // 之后自己摸到同牌面小七 → 已忍碰过，不能自摸吃（只剩直接弃摸牌 / 强制比）
    const selfDraw = c('L', 7, 4);
    state = {
      ...state,
      phase: 'draw-claim',
      currentSeat: 0,
      lastDraw: { seat: 0, card: selfDraw },
      passedSeats: [],
    };
    // 手里有小四小五小七小七，本可吃小七成顺，但臭牌限制不给吃
    expect(legalActions(state, 0).map((a) => a.type)).toEqual(['discard']);
  });

  it('不能吃自己打过的牌：别家再打同牌不能吃（碰仍允许），自己摸到也不能自摸吃', () => {
    const own = c('L', 5, 1);
    const target = c('L', 5, 4);
    const base = craft(
      [[c('L', 4, 1), c('L', 6, 1), ...filler(0)], filler(1), []],
      { phase: 'response', lastDiscard: { seat: 2, card: target }, discards: [{ seat: 2, card: target }] },
    );
    // 对照组：没打过小五时，小四小六可以吃小五
    expect(legalActions(base, 0).some((a) => a.type === 'chi')).toBe(true);
    // 自己曾打出小五 → 同样手牌不再给吃
    const afterOwnDiscard: GameState = { ...base, discards: [...base.discards, { seat: 0, card: own }] };
    expect(legalActions(afterOwnDiscard, 0).some((a) => a.type === 'chi')).toBe(false);

    // 碰不受「不能吃自打牌」限制
    const pengState: GameState = {
      ...afterOwnDiscard,
      players: afterOwnDiscard.players.map((p) =>
        p.seat === 0 ? { ...p, hand: [c('L', 5, 2), c('L', 5, 3), ...filler(0)] } : p),
    };
    expect(legalActions(pengState, 0).some((a) => a.type === 'peng')).toBe(true);

    // 自己摸到小五 → draw-claim 也不给自摸吃
    const claim: GameState = {
      ...afterOwnDiscard,
      phase: 'draw-claim',
      currentSeat: 0,
      lastDraw: { seat: 0, card: c('L', 5, 4) },
      lastDiscard: undefined,
    };
    expect(legalActions(claim, 0).map((a) => a.type)).toEqual(['discard']);
  });

  it('不能白吃（D-048）：吃进后手里同牌面下火不出去不给吃，能下火时允许', () => {
    const target = c('L', 4, 3);
    // 手里另有小四无法组成顺子/搭子 → 不给吃小四
    const bad = craft(
      [
        [c('L', 3, 1), c('L', 5, 1), c('L', 4, 1), c('U', 9, 4)],
        filler(1),
        filler(2),
      ],
      { phase: 'response', lastDiscard: { seat: 2, card: target }, discards: [{ seat: 2, card: target }] },
    );
    expect(legalActions(bad, 0).some((a) => a.type === 'chi')).toBe(false);

    // 另有小四小五小六可下火 → 给吃
    const good = craft(
      [[c('L', 3, 1), c('L', 5, 1), c('L', 4, 1), c('L', 5, 2), c('L', 6, 1)], filler(1), filler(2)],
      { phase: 'response', lastDiscard: { seat: 2, card: target }, discards: [{ seat: 2, card: target }] },
    );
    const chi = legalActions(good, 0).find((a) => a.type === 'chi');
    expect(chi).toBeDefined();
    const applied = applyAction(good, chi!);
    expect(applied.error).toBeUndefined();
    expect(applied.state.players[0].melds.some((m) => m.xiahuo)).toBe(true);
  });

  it('忍碰的衍生后果：过扫 / 臭偎（盖二翻一），成比后清除忍碰记录', () => {
    const third = c('L', 4, 3); // 座位 2 打出小四，座位 0 有一对却忍碰
    let state = craft(
      [[c('L', 4, 1), c('L', 4, 2), c('U', 8, 4)], filler(1), [c('L', 4, 4)]],
      { phase: 'response', lastDiscard: { seat: 2, card: third }, discards: [{ seat: 2, card: third }] },
    );
    expect(legalActions(state, 0).some((a) => a.type === 'peng')).toBe(true);
    state = applyAction(state, { type: 'pass', seat: 0 }).state;
    expect(state.passedPengFaces?.[0]).toContain(face(third));

    // 推进到座位 0 自己摸到第三张小四
    const drawn = c('L', 4, 4);
    state = {
      ...state,
      phase: 'discard',
      currentSeat: 0,
      lastDiscard: undefined,
      lastDraw: { seat: 0, card: drawn },
    };
    state.players[2] = { ...state.players[2], hand: state.players[2].hand.filter((x) => x.id !== drawn.id) };
    const actions = legalActions(state, 0);
    expect(actions).toHaveLength(1);
    expect(actions[0].type).toBe('kan');
    expect(actions[0].guosao).toBe(true);

    const res = applyAction(state, actions[0]);
    expect(res.error).toBeUndefined();
    const guosao = res.state.players[0].melds.find((m) => m.guosao);
    expect(guosao).toBeDefined();
    expect(guosao!.cards).toHaveLength(3);
    expect(guosao!.concealed).toBe(true);
    expect(guosao!.revealedCardId).toBe(drawn.id); // 摸到的那张明示，另两张暗置
    expect(meldLabel(guosao!)).toBe('过扫');
    expect(res.state.passedPengFaces?.[0] ?? []).not.toContain(face(drawn));
  });

  it('桂林部分打法：自己摸到「二」补成三张必须臭偎（盖二翻一）', () => {
    const drawn = c('L', 2, 3);
    const state = craft(
      [[c('L', 2, 1), c('L', 2, 2), c('U', 8, 4)], filler(1), filler(2)],
      { phase: 'discard', currentSeat: 0, lastDraw: { seat: 0, card: drawn } },
    );
    const action = legalActions(state, 0)[0];
    expect(action.type).toBe('kan');
    expect(action.guosao).toBe(true);
    const res = applyAction(state, action);
    expect(res.state.players[0].melds[0].guosao).toBe(true);
    expect(res.state.players[0].melds[0].revealedCardId).toBe(drawn.id);
  });

  it('重舵例外与吃牌优先权仍成立（issue #12 第 5 条）', () => {
    const saochuan: Meld = {
      type: 'saochuan',
      cards: [c('U', 3, 1), c('U', 3, 2), c('U', 3, 3), c('U', 3, 4)],
      concealed: true,
    };
    const target = c('L', 5, 3);
    // 座位 0 手上已锁住四张小八（第二组四张），碰别家小五形成重舵 → 免弃牌，下家直接摸牌
    const state = craft(
      [
        [c('L', 5, 1), c('L', 5, 2), c('L', 8, 1), c('L', 8, 2), c('L', 8, 3), c('L', 8, 4), c('U', 9, 4)],
        filler(1),
        filler(2),
      ],
      {
        phase: 'response',
        lastDiscard: { seat: 2, card: target },
        melds: [[saochuan], [], []],
      },
    );
    const peng = legalActions(state, 0).find((a) => a.type === 'peng');
    expect(peng).toBeDefined();
    const res = applyAction(state, peng!);
    expect(res.events.some((e) => e.type === 'chongduo')).toBe(true);
    expect(res.state.currentSeat).toBe(nextSeat(0, 3));
    expect(res.state.lastDraw?.seat).toBe(nextSeat(0, 3));

    // 吃牌优先权：只有下家能吃，上家/对家不能吃
    const chiTarget = c('L', 6, 2);
    const chiState = craft(
      [[c('L', 4, 1), c('L', 5, 1), c('U', 9, 4)], [c('L', 4, 2), c('L', 5, 2)], filler(2)],
      { phase: 'response', lastDiscard: { seat: 2, card: chiTarget } },
    );
    expect(legalActions(chiState, 0).some((a) => a.type === 'chi')).toBe(true); // 下家
    expect(legalActions(chiState, 1).some((a) => a.type === 'chi')).toBe(false); // 对家
  });
});
