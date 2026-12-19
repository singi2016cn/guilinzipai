import type { Card, Meld, MeldType } from './types';
import { sameCard } from './cards';

// 油数表（官方桂林打法全量，D-009）：[大字, 小字]，单位胡
export const OIL_TABLE: Record<MeldType, [number, number]> = {
  peng: [3, 1],
  kan: [6, 3],
  kaiduo: [9, 6],
  saochuan: [12, 9],
  'one-two-three': [6, 3],
  'two-seven-ten': [6, 3],
  sequence: [0, 0],
  'big-small-pair': [0, 0],
  pair: [0, 0],
};

export function meldOil(meld: Meld): number {
  const big = meld.cards.every((c) => c.case === 'upper');
  const [bigOil, smallOil] = OIL_TABLE[meld.type];
  return big ? bigOil : smallOil;
}

export function sumOil(melds: Meld[]): number {
  return melds.reduce((sum, m) => sum + meldOil(m), 0);
}

// 胡数 → 子（桂林口径，官方称"舵"）换算：计分基本单位为胡，每 5 胡 = 1 子，逢 5 进 1；
// 10 胡起胡对应 1 子：10–14 胡 → 1 子、15–19 胡 → 2 子、20–24 胡 → 3 子…
// 即 子 = (胡 - 5) ÷ 5 取整（不足 1 子按 0 子，起胡门槛 10 胡以下不会结算）
export function toDuo(oil: number): number {
  return Math.max(0, Math.floor((oil - 5) / 5));
}

function countByKey(cards: Card[]): Map<string, Card[]> {
  const map = new Map<string, Card[]>();
  for (const c of cards) {
    const key = `${c.case}-${c.rank}`;
    const arr = map.get(key) ?? [];
    arr.push(c);
    map.set(key, arr);
  }
  return map;
}

export interface MeldOption {
  type: MeldType;
  cards: Card[];
  concealed: boolean;
}

// 枚举一组牌（通常 3-4 张）能组成的所有"比"形态，用于吃牌与响应判定
export function identifyMelds(cards: Card[]): MeldOption[] {
  const out: MeldOption[] = [];
  if (cards.length < 2) return out;

  const byKey = countByKey(cards);

  // 4 张同牌：开舵（亮）/ 扫穿（盖）
  for (const group of byKey.values()) {
    if (group.length === 4) {
      out.push({ type: 'kaiduo', cards: group.slice(), concealed: false });
      out.push({ type: 'saochuan', cards: group.slice(), concealed: true });
    }
  }

  // 3 张同牌：碰（亮）/ 坎（盖）
  for (const group of byKey.values()) {
    if (group.length === 3) {
      out.push({ type: 'peng', cards: group.slice(), concealed: false });
      out.push({ type: 'kan', cards: group.slice(), concealed: true });
    }
  }

  // 2 张同牌：一对（将）
  for (const group of byKey.values()) {
    if (group.length === 2) {
      out.push({ type: 'pair', cards: group.slice(), concealed: true });
    }
  }

  // 三张连续：一二三 / 二七十 / 普通顺子；必须同大小写
  for (const cs of ['lower', 'upper'] as const) {
    const ranks = new Map<number, Card[]>();
    for (const c of cards) {
      if (c.case !== cs) continue;
      const arr = ranks.get(c.rank) ?? [];
      arr.push(c);
      ranks.set(c.rank, arr);
    }
    for (let r = 1; r <= 8; r++) {
      const a = ranks.get(r)?.[0];
      const b = ranks.get(r + 1)?.[0];
      const c = ranks.get(r + 2)?.[0];
      if (!a || !b || !c) continue;
      const trio = [a, b, c];
      if (r === 1) {
        out.push({ type: 'one-two-three', cards: trio, concealed: false });
      } else {
        out.push({ type: 'sequence', cards: trio, concealed: false });
      }
    }
    // 二七十：2 / 7 / 10
    const two = ranks.get(2)?.[0];
    const seven = ranks.get(7)?.[0];
    const ten = ranks.get(10)?.[0];
    if (two && seven && ten) {
      out.push({ type: 'two-seven-ten', cards: [two, seven, ten], concealed: false });
    }
  }

  // 大小搭：2 大 1 小 或 2 小 1 大，同数字
  for (let r = 1; r <= 10; r++) {
    const lower = cards.filter((c) => c.case === 'lower' && c.rank === r);
    const upper = cards.filter((c) => c.case === 'upper' && c.rank === r);
    if (lower.length === 2 && upper.length >= 1) {
      out.push({ type: 'big-small-pair', cards: [lower[0], lower[1], upper[0]], concealed: false });
    }
    if (upper.length === 2 && lower.length >= 1) {
      out.push({ type: 'big-small-pair', cards: [upper[0], upper[1], lower[0]], concealed: false });
    }
  }

  return out;
}

// 给定手牌，找出能加入指定牌形成的所有吃法（3 张门子）
export function chiOptions(hand: Card[], target: Card): MeldOption[] {
  const options: MeldOption[] = [];
  const pool = hand.slice();
  const combos: Card[][] = [];
  // 两张手牌 + 目标牌的所有组合
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      combos.push([pool[i], pool[j], target]);
    }
  }
  const seen = new Set<string>();
  for (const combo of combos) {
    for (const m of identifyMelds(combo)) {
      if (m.type === 'pair') continue; // 吃必须成 3 张门子
      if (m.type === 'peng' || m.type === 'kan') continue; // 同牌是碰不是吃
      const key = `${m.type}:${m.cards.map((c) => c.id).sort().join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // 确认目标牌确实参与了门子
      if (m.cards.some((c) => c.id === target.id)) options.push(m);
    }
  }
  return options;
}

// 手牌中与目标牌同牌面的张数（碰/扫/舵判定用）
export function matchingInHand(hand: Card[], target: Card): Card[] {
  return hand.filter((c) => sameCard(c, target));
}
