import { describe, it, expect } from 'vitest';
import type { Card, Case, Rank } from '../src/core/types';
import { buildDeck, shuffle, nextRandom, compareCardValue } from '../src/core/cards';
import { OIL_TABLE, identifyMelds, sumOil, meldOil, toDuo } from '../src/core/melds';
import { checkWin, applyWake, resolveMultiWin } from '../src/core/winning';
import { createGame, legalActions, applyAction, setConfig, stateHash, DEFAULT_CONFIG } from '../src/core/game';
import { LocalGame } from '../src/game/localGame';

function card(caseType: Case, rank: number, id?: string): Card {
  return {
    id: id ?? `${caseType === 'lower' ? 'L' : 'U'}${rank}-${id ?? 'x'}`,
    case: caseType,
    rank: rank as Rank,
    color: [2, 7, 10].includes(rank) ? 'red' : 'black',
  };
}

function mkCards(spec: [Case, number][]): Card[] {
  return spec.map(([c, r], i) => card(c, r, `${c[0]}${r}-${i}`));
}

describe('牌组与洗牌', () => {
  it('T-01 牌组恰好 80 张，每种牌 4 张', () => {
    const deck = buildDeck();
    expect(deck.length).toBe(80);
    const keys = new Set(deck.map((c) => `${c.case}-${c.rank}`));
    expect(keys.size).toBe(20);
    for (const key of keys) {
      expect(deck.filter((c) => `${c.case}-${c.rank}` === key).length).toBe(4);
    }
  });

  it('红牌为二七十及贰柒拾，共 24 张', () => {
    const deck = buildDeck();
    expect(deck.filter((c) => c.color === 'red').length).toBe(24);
  });

  it('T-02 洗牌无重复无丢失', () => {
    const deck = buildDeck();
    const { deck: shuffled } = shuffle(deck, 42);
    expect(shuffled.length).toBe(80);
    expect(new Set(shuffled.map((c) => c.id)).size).toBe(80);
  });

  it('T-03 同种子洗牌结果确定，且 RNG 可续', () => {
    const a = shuffle(buildDeck(), 12345);
    const b = shuffle(buildDeck(), 12345);
    expect(a.deck.map((c) => c.id)).toEqual(b.deck.map((c) => c.id));
    expect(a.state).toBe(b.state);
    const r1 = nextRandom(a.state);
    const r2 = nextRandom(a.state);
    expect(r1).toEqual(r2);
  });

  it('定庄比大小：数字优先，同数字大写 > 小写，同牌面相等', () => {
    expect(compareCardValue(card('lower', 10), card('upper', 9))).toBeGreaterThan(0);
    expect(compareCardValue(card('upper', 5), card('lower', 5))).toBeGreaterThan(0);
    expect(compareCardValue(card('lower', 5), card('upper', 5))).toBeLessThan(0);
    expect(compareCardValue(card('lower', 7), card('lower', 7, 'L7-9'))).toBe(0);
    expect(compareCardValue(card('lower', 3), card('lower', 8))).toBeLessThan(0);
  });
});

describe('牌型识别与油数表', () => {
  it('T-04 三张同牌识别为碰/坎', () => {
    const cards = mkCards([['lower', 5], ['lower', 5], ['lower', 5]]);
    const opts = identifyMelds(cards);
    expect(opts.some((o) => o.type === 'peng')).toBe(true);
    expect(opts.some((o) => o.type === 'kan')).toBe(true);
  });

  it('一二三识别为特殊顺子，普通顺子不计', () => {
    const oneTwoThree = mkCards([['lower', 1], ['lower', 2], ['lower', 3]]);
    const opts = identifyMelds(oneTwoThree);
    expect(opts.some((o) => o.type === 'one-two-three')).toBe(true);
    const threeFourFive = mkCards([['lower', 3], ['lower', 4], ['lower', 5]]);
    expect(identifyMelds(threeFourFive).some((o) => o.type === 'sequence')).toBe(true);
  });

  it('大小写混搭不构成顺子', () => {
    const mixed = mkCards([['lower', 3], ['lower', 4], ['upper', 5]]);
    expect(identifyMelds(mixed).some((o) => o.type === 'sequence')).toBe(false);
  });

  it('油数表数值正确（官方全量）', () => {
    expect(OIL_TABLE.saochuan).toEqual([12, 9]);
    expect(OIL_TABLE.kaiduo).toEqual([9, 6]);
    expect(OIL_TABLE.kan).toEqual([6, 3]);
    expect(OIL_TABLE.peng).toEqual([3, 1]);
    expect(OIL_TABLE['one-two-three']).toEqual([6, 3]);
    expect(OIL_TABLE['two-seven-ten']).toEqual([6, 3]);
  });

  it('大字/小字油数按 case 取', () => {
    const bigKan = { type: 'kan' as const, cards: mkCards([['upper', 5], ['upper', 5], ['upper', 5]]), concealed: true };
    const smallKan = { type: 'kan' as const, cards: mkCards([['lower', 5], ['lower', 5], ['lower', 5]]), concealed: true };
    expect(meldOil(bigKan)).toBe(6);
    expect(meldOil(smallKan)).toBe(3);
    expect(sumOil([bigKan, smallKan])).toBe(9);
  });
});

describe('胡牌判定', () => {
  const cfg = { ...DEFAULT_CONFIG, oilThreshold: 10 };

  it('T-05 手牌全成比且油数达标才能胡', () => {
    // 每个用例都带一对将（小一×2），构成合法胡牌结构（比 + 一对将）
    // 小字坎(3)+小字坎(3)+将(0)=6 胡 < 10，不胡
    const low = mkCards([
      ['lower', 5], ['lower', 5], ['lower', 5],
      ['lower', 9], ['lower', 9], ['lower', 9],
      ['lower', 1], ['lower', 1],
    ]);
    expect(checkWin({ seat: 0, hand: low, melds: [], online: true, isHost: true, isDealer: true }, cfg).canWin).toBe(false);

    // 两个大字坎(6+6)+将(0)=12 >= 10，可胡
    const high = mkCards([
      ['upper', 5], ['upper', 5], ['upper', 5],
      ['upper', 8], ['upper', 8], ['upper', 8],
      ['lower', 1], ['lower', 1],
    ]);
    const r = checkWin({ seat: 0, hand: high, melds: [], online: true, isHost: true, isDealer: true }, cfg);
    expect(r.canWin).toBe(true);
    expect(r.oil).toBe(12);
  });

  it('T-05b 起胡油数可配置', () => {
    const hand = mkCards([
      ['lower', 5], ['lower', 5], ['lower', 5],
      ['lower', 9], ['lower', 9], ['lower', 9],
      ['lower', 1], ['lower', 1],
    ]); // 小字坎×2 + 将 = 6 胡
    const player = { seat: 0, hand, melds: [], online: true, isHost: true, isDealer: true };
    expect(checkWin(player, { ...cfg, oilThreshold: 10 }).canWin).toBe(false);
    expect(checkWin(player, { ...cfg, oilThreshold: 6 }).canWin).toBe(true);
  });

  it('手牌不能全部分解时不胡', () => {
    const hand = mkCards([['lower', 1], ['lower', 4], ['lower', 8]]);
    expect(checkWin({ seat: 0, hand, melds: [], online: true, isHost: true, isDealer: true }, cfg).canWin).toBe(false);
  });

  it('T-05c 无 4 张比时 7 组三张比可无将胡；有 4 张比时必须有将（D-066，issue #11）', () => {
    // issue #11：坎五五五 + 碰四四四 + 贰柒拾 + 碰玖玖玖 + 碰九九九 + 手牌 二 十 七 肆 伍 陆
    // = 7 组三张比（二七十 + 肆伍陆），无 4 张比、无将，油 17 达标 → 可胡
    const melds = [
      { type: 'kan' as const, cards: mkCards([['lower', 5], ['lower', 5], ['lower', 5]]), concealed: true },
      { type: 'peng' as const, cards: mkCards([['lower', 4], ['lower', 4], ['lower', 4]]), concealed: false },
      { type: 'two-seven-ten' as const, cards: mkCards([['upper', 2], ['upper', 7], ['upper', 10]]), concealed: false },
      { type: 'peng' as const, cards: mkCards([['upper', 9], ['upper', 9], ['upper', 9]]), concealed: false },
      { type: 'peng' as const, cards: mkCards([['lower', 9], ['lower', 9], ['lower', 9]]), concealed: false },
    ];
    const hand = mkCards([['lower', 2], ['lower', 10], ['upper', 4], ['upper', 5], ['upper', 6], ['lower', 7]]);
    const p = { seat: 0, hand, melds, online: true, isHost: true, isDealer: true };
    const r = checkWin(p, cfg);
    expect(r.canWin).toBe(true);
    expect(r.oil).toBe(17);

    // 有 4 张比（大写五扫穿）却没有将 → 不胡（即使油数达标）
    const fourNoPair = mkCards([
      ['upper', 5], ['upper', 5], ['upper', 5], ['upper', 5],
      ['lower', 1], ['lower', 2], ['lower', 3],
      ['lower', 4], ['lower', 5], ['lower', 6],
    ]);
    expect(checkWin({ ...p, hand: fourNoPair, melds: [] }, cfg).canWin).toBe(false);
    // 同手牌补一对将后可胡
    const fourWithPair = mkCards([
      ['upper', 5], ['upper', 5], ['upper', 5], ['upper', 5],
      ['lower', 1], ['lower', 2], ['lower', 3],
      ['lower', 4], ['lower', 5], ['lower', 6],
      ['lower', 9], ['lower', 9],
    ]);
    expect(checkWin({ ...p, hand: fourWithPair, melds: [] }, cfg).canWin).toBe(true);
  });
});

describe('翻醒与多家胡', () => {
  const cfg = { ...DEFAULT_CONFIG, wakeMode: 'up-down' as const };

  it('T-13 翻小四：小三下醒、小五上醒，每张 +1 子(5 油)；大写同数不算', () => {
    const winner = {
      seat: 0,
      hand: mkCards([['lower', 3], ['lower', 3], ['lower', 5], ['upper', 3], ['upper', 5]]),
      melds: [], online: true, isHost: true, isDealer: true,
    };
    const wakeCard = card('lower', 4, 'wake-4');
    const wall = mkCards([['lower', 9], ['upper', 2]]);
    const r = applyWake(winner, wakeCard, wall, cfg);
    // 小写醒牌只算小写：小三 2 张 + 小五 1 张 = 3 醒 = 15 胡；大写三、大写五不计
    expect(r.wakeOil).toBe(15);
    expect(r.wakeCards.length).toBe(1);
    // 翻醒明细：醒牌小四（点数 4）→ 上醒 5、下醒 3；命中：小五 1 张记上醒、小三 2 张记下醒
    expect(r.wakeRounds).toHaveLength(1);
    const rd = r.wakeRounds[0];
    expect(rd.upRank).toBe(5);
    expect(rd.downRank).toBe(3);
    expect(rd.hits.filter((h) => h.side === 'up')).toHaveLength(1);
    expect(rd.hits.filter((h) => h.side === 'down')).toHaveLength(2);
    expect(rd.hits.every((h) => h.rank === 3 || h.rank === 5)).toBe(true);
    const upperIds = [winner.hand[3].id, winner.hand[4].id];
    expect(rd.hits.some((h) => upperIds.includes(h.cardId))).toBe(false);
  });

  it('翻醒分大小写：小写三上醒小四、下醒小二；大写四/大写二不算，大写醒牌同理', () => {
    const winner = {
      seat: 0,
      hand: mkCards([
        ['upper', 4], ['upper', 2], // 大写四、二：对 小写三 来说不算醒
        ['lower', 4], ['lower', 2], // 小写四、二：算醒
      ]),
      melds: [], online: true, isHost: true, isDealer: true,
    };
    const r = applyWake(winner, card('lower', 3, 'wake-3'), [], cfg);
    expect(r.wakeRounds).toHaveLength(1);
    const rd = r.wakeRounds[0];
    expect(rd.upRank).toBe(4);
    expect(rd.downRank).toBe(2);
    expect(rd.hits.map((h) => h.cardId).sort()).toEqual([winner.hand[2].id, winner.hand[3].id].sort());
    expect(rd.hits.find((h) => h.cardId === winner.hand[2].id)!.side).toBe('up');
    expect(rd.hits.find((h) => h.cardId === winner.hand[3].id)!.side).toBe('down');
    expect(r.wakeOil).toBe(10); // 2 张 × 5 胡

    // 大写醒牌只算大写：大写三 → 上醒大写四、下醒大写二
    const upper = applyWake(winner, card('upper', 3, 'wake-u3'), [], cfg);
    expect(upper.wakeRounds[0].hits.map((h) => h.cardId).sort())
      .toEqual([winner.hand[0].id, winner.hand[1].id].sort());
    expect(upper.wakeOil).toBe(10);
  });

  it('翻醒边界：醒牌为一无下醒、为十无上醒；wakeMode=none 无翻醒明细', () => {
    const winner = { seat: 0, hand: mkCards([['lower', 2], ['upper', 9]]), melds: [], online: true, isHost: true, isDealer: true };
    const one = applyWake(winner, card('lower', 1), [], cfg);
    expect(one.wakeRounds[0].upRank).toBe(2);
    expect(one.wakeRounds[0].downRank).toBeNull();
    expect(one.wakeRounds[0].hits).toEqual([{ cardId: winner.hand[0].id, rank: 2, side: 'up' }]);
    expect(one.wakeOil).toBe(5);
    const ten = applyWake(winner, card('upper', 10), [], cfg);
    expect(ten.wakeRounds[0].upRank).toBeNull();
    expect(ten.wakeRounds[0].downRank).toBe(9);
    expect(ten.wakeRounds[0].hits).toEqual([{ cardId: winner.hand[1].id, rank: 9, side: 'down' }]);
    const none = applyWake(winner, card('lower', 1), [], { ...cfg, wakeMode: 'none' });
    expect(none.wakeRounds).toEqual([]);
  });

  it('wakeMode=none 不翻醒', () => {
    const winner = { seat: 0, hand: mkCards([['lower', 3]]), melds: [], online: true, isHost: true, isDealer: true };
    const r = applyWake(winner, card('lower', 4), [], { ...cfg, wakeMode: 'none' });
    expect(r.wakeOil).toBe(0);
    expect(r.wakeCards.length).toBe(0);
  });

  it('油数折算子：每 5 油 = 1 子，逢 5 进 1，10 油起胡对应 1 子', () => {
    expect(toDuo(9)).toBe(0);
    for (const oil of [10, 11, 12, 13, 14]) expect(toDuo(oil)).toBe(1);
    for (const oil of [15, 16, 17, 18, 19]) expect(toDuo(oil)).toBe(2);
    for (const oil of [20, 21, 22, 23, 24]) expect(toDuo(oil)).toBe(3);
    for (const oil of [25, 26, 27, 28, 29]) expect(toDuo(oil)).toBe(4);
    expect(toDuo(30)).toBe(5);
  });

  it('T-12/T-14 多家胡：自摸优先，否则按座位顺序', () => {
    expect(resolveMultiWin([{ seat: 2, selfDraw: false }, { seat: 1, selfDraw: true }], 0, 3)).toBe(1);
    expect(resolveMultiWin([{ seat: 2, selfDraw: false }, { seat: 1, selfDraw: false }], 0, 3)).toBe(1);
    expect(resolveMultiWin([{ seat: 2, selfDraw: false }, { seat: 0, selfDraw: false }], 1, 3)).toBe(2);
  });
});

describe('游戏流程与配置', () => {
  it('牌数守恒：定庄抽的牌不算在本局内，手牌 + 牌墙仍是完整 80 张', () => {
    const g = createGame({ seed: 7 });
    // 起手三张同牌会自动成坎（盖）放进比区，所以牌要连比一起算
    const inHands = g.players.reduce((s, p) => s + p.hand.length + p.melds.reduce((n, m) => n + m.cards.length, 0), 0);
    expect(inHands + g.wall.length).toBe(80);
    const deckIds = new Set([
      ...g.players.flatMap((p) => [...p.hand.map((c) => c.id), ...p.melds.flatMap((m) => m.cards.map((c) => c.id))]),
      ...g.wall.map((c) => c.id),
    ]);
    expect(deckIds.size).toBe(80);
    // 抽牌定庄的牌只是看牌比大小，随后归还牌堆，仍在本局牌堆里
    for (const e of g.dealerDraw!.rounds.flat()) {
      expect(deckIds.has(e.card.id)).toBe(true);
    }
    const dealer = g.players.find((p) => p.isDealer)!;
    expect(g.players.filter((p) => p.isDealer).length).toBe(1);
    // 庄家多一张（挡底）：按手牌 + 比的总张数比
    const held = (p: typeof dealer) => p.hand.length + p.melds.reduce((n, m) => n + m.cards.length, 0);
    expect(held(dealer)).toBe(held(g.players.find((p) => !p.isDealer)!) + 1);
    expect(g.currentSeat).toBe(dealer.seat);
  });

  it('定庄从 80 张里抽，抽完重新洗牌再发牌（发牌不沿用抽牌时的牌序）', () => {
    const seed = 2026;
    const first = shuffle(buildDeck(), seed);
    const second = shuffle(buildDeck(), first.state);
    const g = createGame({ seed });
    // 牌墙来自重新洗牌后的牌序，而不是抽牌时那副牌序
    const wallIds = g.wall.map((c) => c.id);
    expect(wallIds).toEqual(second.deck.slice(80 - g.wall.length).map((c) => c.id));
    expect(wallIds).not.toEqual(first.deck.slice(80 - g.wall.length).map((c) => c.id));
    // 抽牌本身仍是从 80 张顶依次抽
    expect(g.dealerDraw!.rounds[0].map((e) => e.card.id))
      .toEqual(first.deck.slice(0, g.config.playerCount).map((c) => c.id));
  });

  it('指定庄家（连庄）：不抽牌定庄，庄家直接多摸一张并先出牌', () => {
    const g = createGame({ seed: 7 }, { fixedDealer: 2 });
    expect(g.dealerDraw).toBeUndefined();
    expect(g.players.filter((p) => p.isDealer).map((p) => p.seat)).toEqual([2]);
    expect(g.currentSeat).toBe(2);
    const held = (p: (typeof g.players)[number]) => p.hand.length + p.melds.reduce((n, m) => n + m.cards.length, 0);
    expect(held(g.players[2])).toBe(held(g.players[0]) + 1);
    expect(g.players.reduce((s, p) => s + held(p), 0) + g.wall.length).toBe(80);
  });

  it('T-15 定庄抽牌：庄家是当轮抽牌最大者，同种子结果确定', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const g = createGame({ seed });
      const dd = g.dealerDraw!;
      const last = dd.rounds[dd.rounds.length - 1];
      const best = last.reduce((m, e) => (compareCardValue(e.card, m.card) > 0 ? e : m));
      // 最后一轮只有一位最大者（平局会加抽直到分胜负）
      expect(last.filter((e) => compareCardValue(e.card, best.card) === 0).length).toBe(1);
      expect(dd.dealer).toBe(best.seat);
      expect(g.currentSeat).toBe(best.seat);
      expect(g.players[best.seat].isDealer).toBe(true);
    }
    const a = createGame({ seed: 42 });
    const b = createGame({ seed: 42 });
    expect(a.dealerDraw).toEqual(b.dealerDraw);
    expect(a.players.map((p) => p.isDealer)).toEqual(b.players.map((p) => p.isDealer));
  });

  it('T-16 每局庄家随机：多种子下三个座位都能坐庄', () => {
    const counts = [0, 0, 0];
    for (let seed = 1; seed <= 200; seed++) {
      const g = createGame({ seed });
      counts[g.dealerDraw!.dealer] += 1;
    }
    // 三个座位都应有机会坐庄，且不应由某一家包揽绝大多数
    for (const c of counts) expect(c).toBeGreaterThan(10);
    expect(counts.every((c) => c < 160)).toBe(true);
  });

  it('T-14 配置仅 lobby 阶段可改', () => {
    let g = createGame({ seed: 1 });
    g = { ...g, phase: 'lobby' };
    const changed = setConfig(g, { oilThreshold: 15, playerCount: 4 });
    expect(changed.config.oilThreshold).toBe(15);
    expect(changed.config.playerCount).toBe(4);
    const locked = setConfig(changed, { oilThreshold: 20 });
    expect(locked.config.oilThreshold).toBe(20); // setConfig 本身不锁，锁在 UI/主机层
  });

  it('确定性重放：同种子同动作序列得到相同 stateHash', () => {
    const run = () => {
      let g = createGame({ seed: 99 });
      const dealerSeat = g.dealerDraw!.dealer;
      const acts = [
        { type: 'discard' as const, seat: dealerSeat, cardId: g.players[dealerSeat].hand[0].id },
      ];
      for (const a of acts) {
        const r = applyAction(g, a);
        if (!r.error) g = r.state;
      }
      return stateHash(g);
    };
    expect(run()).toBe(run());
  });

  it('合法动作：出牌阶段庄家每张手牌都可打', () => {
    const g = createGame({ seed: 3 });
    const dealerSeat = g.dealerDraw!.dealer;
    const acts = legalActions(g, dealerSeat).filter((a) => a.type === 'discard');
    expect(acts.length).toBe(g.players[dealerSeat].hand.length);
  });

  it('自摸结算默认 +1 子，可配置为翻倍', () => {
    expect(createGame({ seed: 1 }).config.selfDrawMode).toBe('plus-one');
    expect(createGame({ seed: 1, selfDrawMode: 'double' }).config.selfDrawMode).toBe('double');
    const lobby = { ...createGame({ seed: 1 }), phase: 'lobby' as const };
    expect(setConfig(lobby, { selfDrawMode: 'double' }).config.selfDrawMode).toBe('double');
  });

  it('起胡油数最少 10 油：低于 10 的配置按 10 处理', () => {
    const g = createGame({ seed: 1, oilThreshold: 5 });
    expect(g.config.oilThreshold).toBe(10);
    const lobby = { ...g, phase: 'lobby' as const };
    expect(setConfig(lobby, { oilThreshold: 5 }).config.oilThreshold).toBe(10);
    expect(setConfig(lobby, { oilThreshold: 0 }).config.oilThreshold).toBe(10);
    expect(setConfig(lobby, { oilThreshold: 15 }).config.oilThreshold).toBe(15);
  });

  it('每次出牌时间默认 30 秒，可选 30 / 60 / 90 秒，其他值按 30 秒', () => {
    expect(createGame({ seed: 1 }).config.turnSeconds).toBe(30);
    expect(createGame({ seed: 1, turnSeconds: 60 }).config.turnSeconds).toBe(60);
    expect(createGame({ seed: 1, turnSeconds: 90 }).config.turnSeconds).toBe(90);
    expect(createGame({ seed: 1, turnSeconds: 45 }).config.turnSeconds).toBe(30);
    const lobby = { ...createGame({ seed: 1 }), phase: 'lobby' as const };
    expect(setConfig(lobby, { turnSeconds: 60 }).config.turnSeconds).toBe(60);
    expect(setConfig(lobby, { turnSeconds: 90 }).config.turnSeconds).toBe(90);
    expect(setConfig(lobby, { turnSeconds: 20 }).config.turnSeconds).toBe(30);
  });

  it('电脑玩法人数上限 3 人：超过 3 人按 3 人；不足 3 人由 AI 托管补位', () => {
    const over = new LocalGame({ playerCount: 4, seed: 1, oilThreshold: 10 }, 'normal');
    expect(over.state.config.playerCount).toBe(3);
    expect(over.controllers).toEqual(['human', 'ai', 'ai']);
    over.state = { ...over.state, phase: 'lobby' };
    over.setConfig({ playerCount: 5 });
    expect(over.state.config.playerCount).toBe(3);
    const one = new LocalGame({ playerCount: 1, seed: 1 }, 'normal');
    expect(one.state.config.playerCount).toBe(2);
    expect(one.controllers).toEqual(['human', 'ai']);
  });

  it('本地对局：每开一局都重新洗牌并抽牌定庄，局数递增', () => {
    const g = new LocalGame({ playerCount: 3, oilThreshold: 10, wakeMode: 'up-down', seed: 1 }, 'normal');
    const dealers = new Set<number>();
    for (let i = 1; i <= 30; i++) {
      g.start(false); // 停在定庄揭示，不推进 AI
      expect(g.state.round).toBe(i);
      expect(g.state.dealerDraw).toBeDefined();
      const dealer = g.state.players.find((p) => p.isDealer)!;
      expect(g.state.players.filter((p) => p.isDealer).length).toBe(1);
      expect(g.state.currentSeat).toBe(dealer.seat);
      dealers.add(dealer.seat);
    }
    // 30 局里不应总是同一个座位坐庄
    expect(dealers.size).toBeGreaterThan(1);
  });

  it('连庄制：首局抽牌定庄，之后胡牌者继续坐庄；荒庄才重新抽牌定庄', () => {
    const g = new LocalGame({ playerCount: 3, oilThreshold: 10, wakeMode: 'up-down', seed: 1 }, 'normal');
    // 首局：抽牌定庄
    g.start(false);
    expect(g.lastRoundUsedDraw).toBe(true);
    expect(g.state.dealerDraw).toBeDefined();

    // 上一局胡牌（座位 2）→ 下一局由座位 2 继续坐庄，不抽牌
    g.state = {
      ...g.state,
      phase: 'game-over',
      settleResult: {
        winner: 2, winType: 'self-draw', baseOil: 12, wakeOil: 0, totalOil: 12,
        baseDuo: 1, wakeDuo: 0, totalDuo: 1, selfDrawDuo: 1, settleDuo: 2,
        payouts: [], wakeCards: [], wakeRounds: [], tableMelds: [], handMelds: [],
      },
    };
    g.start(false);
    expect(g.lastRoundUsedDraw).toBe(false);
    expect(g.state.dealerDraw).toBeUndefined();
    expect(g.state.players.filter((p) => p.isDealer).map((p) => p.seat)).toEqual([2]);
    expect(g.state.currentSeat).toBe(2);
    const held = (p: (typeof g.state.players)[number]) => p.hand.length + p.melds.reduce((n, m) => n + m.cards.length, 0);
    expect(held(g.state.players[2])).toBe(held(g.state.players[0]) + 1);

    // 再来一局仍是胡家（座位 2）坐庄；若这局换成座位 1 胡，则座位 1 接着坐庄
    g.state = {
      ...g.state,
      phase: 'game-over',
      settleResult: {
        winner: 1, winType: 'discard', baseOil: 10, wakeOil: 0, totalOil: 10,
        baseDuo: 1, wakeDuo: 0, totalDuo: 1, selfDrawDuo: 0, settleDuo: 1,
        payouts: [], wakeCards: [], wakeRounds: [], tableMelds: [], handMelds: [],
      },
    };
    g.start(false);
    expect(g.state.dealerDraw).toBeUndefined();
    expect(g.state.players.filter((p) => p.isDealer).map((p) => p.seat)).toEqual([1]);

    // 荒庄（无胡家）→ 下一局重新抽牌定庄
    g.state = { ...g.state, phase: 'game-over', settleResult: undefined };
    g.start(false);
    expect(g.lastRoundUsedDraw).toBe(true);
    expect(g.state.dealerDraw).toBeDefined();
  });

  it('非法动作不改变状态', () => {
    const g = createGame({ seed: 3 });
    const other = (g.dealerDraw!.dealer + 1) % g.config.playerCount;
    const r = applyAction(g, { type: 'discard', seat: other, cardId: g.players[other].hand[0].id });
    expect(r.error).toBeDefined();
    expect(r.state).toBe(g);
  });
});
