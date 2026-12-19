import type { Action, Card, GameState } from '../core/types';
import { legalActions } from '../core/game';
import { identifyMelds } from '../core/melds';

export type Difficulty = 'easy' | 'normal' | 'hard';

// 评估一张手牌的"有用度"：能与多少其他牌组成门子
function cardUsefulness(hand: Card[], card: Card): number {
  let score = 0;
  // 同牌面张数
  const same = hand.filter((c) => c.case === card.case && c.rank === card.rank);
  if (same.length >= 3) score += 8;
  else if (same.length === 2) score += 5;
  else if (same.length === 1) score += 2;
  // 参与顺子/搭子的潜力
  for (let i = 0; i < hand.length; i++) {
    for (let j = i + 1; j < hand.length; j++) {
      const melds = identifyMelds([card, hand[i], hand[j]]);
      for (const m of melds) {
        if (m.type === 'one-two-three' || m.type === 'two-seven-ten') score += 4;
        else if (m.type === 'sequence' || m.type === 'big-small-pair') score += 2;
      }
    }
  }
  return score;
}

// 简单 AI：胡牌优先 > 强制动作 > 吃碰（普通）> 打最没用的牌
export function chooseAction(state: GameState, seat: number, difficulty: Difficulty = 'normal'): Action | null {
  const legal = legalActions(state, seat);
  if (legal.length === 0) return null;

  // 胡牌永远优先
  const hu = legal.find((a) => a.type === 'hu');
  if (hu) return hu;

  // 响应阶段
  if (state.phase === 'response') {
    // 开舵 / 扫穿（强制）优先于碰
    const kai = legal.find((a) => a.type === 'kaiduo' || a.type === 'saochuan');
    if (kai) return kai;
    const forced = legal.filter((a) => a.type === 'peng');
    if (difficulty === 'easy') {
      // 简单 AI 偶尔吃碰
      if (forced.length && Math.random() < 0.5) return forced[0];
      return legal.find((a) => a.type === 'pass')!;
    }
    if (forced.length) return forced[0];
    // 普通/困难：下家吃牌成特殊门子才吃
    const chi = legal.filter((a) => a.type === 'chi' && (a.meldType === 'one-two-three' || a.meldType === 'two-seven-ten'));
    if (chi.length) return chi[0];
    return legal.find((a) => a.type === 'pass')!;
  }

  // 出牌阶段：强制扫穿 / 开舵 / 坎
  if (state.phase === 'discard') {
    const forced = legal.find((a) => a.type === 'saochuan' || a.type === 'kaiduo' || a.type === 'kan');
    if (forced) return forced;
    const discards = legal.filter((a) => a.type === 'discard');
    if (!discards.length) return legal[0];
    const hand = state.players[seat].hand;
    // 打出有用度最低的牌
    let best = discards[0];
    let bestScore = Infinity;
    for (const action of discards) {
      const card = hand.find((c) => c.id === action.cardId)!;
      let score = cardUsefulness(hand, card);
      if (difficulty === 'hard') {
        // 困难：红牌/大字通常更有价值，避免打出
        if (card.color === 'red') score += 3;
        if (card.case === 'upper') score += 1;
      }
      if (score < bestScore) {
        bestScore = score;
        best = action;
      }
    }
    return best;
  }

  return legal[0];
}
