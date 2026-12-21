import type { Action, Card, GameState } from '../core/types';
import { legalActions } from '../core/game';
import { identifyMelds } from '../core/melds';

export type Difficulty = 'easy' | 'normal' | 'hard';

// 评估一张手牌的"有用度"：能与多少其他牌组成门子
function cardUsefulness(hand: Card[], card: Card): number {
  let score = 0;
  // 同牌面张数（含自己：单张给基础分 2，一对给 5，三张给 8）
  const same = hand.filter((c) => c.case === card.case && c.rank === card.rank);
  if (same.length >= 3) score += 8;
  else if (same.length === 2) score += 5;
  else if (same.length === 1) score += 2;
  // 参与顺子/搭子的潜力：必须与「其他」牌组合，排除 card 自身，
  // 否则 [小三, 小三(自己), 大三] 会被误识别成大小搭而虚增评分。
  const others = hand.filter((c) => c.id !== card.id);
  for (let i = 0; i < others.length; i++) {
    for (let j = i + 1; j < others.length; j++) {
      const melds = identifyMelds([card, others[i], others[j]]);
      for (const m of melds) {
        if (m.type === 'one-two-three' || m.type === 'two-seven-ten') score += 4;
        else if (m.type === 'sequence' || m.type === 'big-small-pair') score += 2;
      }
    }
  }
  return score;
}

// 简单 AI：胡牌优先 > 强制动作 > 吃碰（普通）> 打最没用的牌
// 确定性伪随机（0..1）：由局面的 RNG 状态派生，取代 Math.random，
// 保证同一 seed + 同一局面下 AI 决策一致，bug 报告才能严格回放
function stateRandom(state: GameState): number {
  let t = (state.rngState >>> 0) + 0x6d2b79f5;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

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
      // 简单 AI 偶尔吃碰（走确定性随机，便于同 seed 回放）
      if (forced.length && stateRandom(state) < 0.5) return forced[0];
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
