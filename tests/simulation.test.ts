import { describe, it, expect } from 'vitest';
import type { GameState, Action, Card } from '../src/core/types';
import { createGame, applyAction, legalActions } from '../src/core/game';
import { chooseAction } from '../src/ai/ai';

// 用 AI 驱动所有座位，验证一局能从头打到尾、牌数守恒、不会死循环
function playOne(seed: number): { rounds: number; steps: number; result: GameState; conserved: boolean } {
  let state = createGame({ seed });
  const allCards = (s: GameState) => {
    const cards = [
      ...s.players.flatMap((p) => [...p.hand, ...p.melds.flatMap((m) => m.cards)]),
      ...s.wall,
      ...s.discards.map((d) => d.card),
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

    if (state.phase === 'response') {
      // 让每个非弃牌座位依次响应
      const responders = state.players.filter(
        (p) => p.seat !== state.lastDiscard?.seat && legalActions(state, p.seat).length > 0,
      );
      if (responders.length === 0) {
        // 无人可响应：手动推进到下一家摸牌
        action = { type: 'pass', seat: state.lastDiscard!.seat === 0 ? 1 : 0 };
        const r = applyAction(state, action);
        if (r.error) {
          // pass 用弃牌者座位不合法，改用能 pass 的座位
          const anySeat = state.players.find((p) => p.seat !== state.lastDiscard?.seat)?.seat ?? 0;
          const passAction = legalActions(state, anySeat).find((a) => a.type === 'pass');
          if (passAction) action = passAction;
        }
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
});

describe('AI 出牌决策', () => {
  it('出牌排除自身重复计数：孤张比能成搭的牌更该打，且不会把「一对小写+一张大写」误算成大小搭', () => {
    const mk = (c: 'lower' | 'upper', r: number, i: number): Card => ({
      id: `${c}${r}-${i}`, case: c, rank: r as Card['rank'],
      color: [2, 7, 10].includes(r) ? 'red' : 'black',
    } as Card);
    // 手牌：小写三×2 + 大写三×1（合法大小搭）+ 两张孤张（小写八、大写九）
    // 无三张同牌、无强制门子、无胡，进入纯出牌决策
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
