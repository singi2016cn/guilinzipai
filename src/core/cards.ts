import type { Card, Case, Color, Rank } from './types';

export const RED_RANKS: Rank[] = [2, 7, 10];
const LOWER_CHARS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const UPPER_CHARS = ['壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖', '拾'];

export function colorOf(rank: Rank): Color {
  return RED_RANKS.includes(rank) ? 'red' : 'black';
}

export function cardLabel(card: Card): string {
  const chars = card.case === 'lower' ? LOWER_CHARS : UPPER_CHARS;
  return chars[card.rank - 1];
}

export function sameCard(a: Card, b: Card): boolean {
  return a.case === b.case && a.rank === b.rank;
}

// 构造完整 80 张牌组
export function buildDeck(): Card[] {
  const deck: Card[] = [];
  const cases: Case[] = ['lower', 'upper'];
  for (const c of cases) {
    for (let r = 1; r <= 10; r++) {
      const rank = r as Rank;
      const color = colorOf(rank);
      for (let copy = 1; copy <= 4; copy++) {
        deck.push({
          id: `${c === 'lower' ? 'L' : 'U'}${r}-${copy}`,
          case: c,
          rank,
          color,
        });
      }
    }
  }
  return deck;
}

// mulberry32：确定性种子 RNG，状态可序列化
export function nextRandom(state: number): { value: number; state: number } {
  let t = (state + 0x6d2b79f5) >>> 0;
  let x = t;
  x = Math.imul(x ^ (x >>> 15), x | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  const value = ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  return { value, state: t };
}

// Fisher-Yates，用注入的 RNG，返回新数组与新状态
export function shuffle(deck: Card[], seed: number): { deck: Card[]; state: number } {
  const out = deck.slice();
  let state = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    const r = nextRandom(state);
    state = r.state;
    const j = Math.floor(r.value * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return { deck: out, state };
}

export function sortHand(hand: Card[]): Card[] {
  const caseOrder = (c: Case) => (c === 'lower' ? 0 : 1);
  return hand.slice().sort((a, b) => {
    if (caseOrder(a.case) !== caseOrder(b.case)) return caseOrder(a.case) - caseOrder(b.case);
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.id.localeCompare(b.id);
  });
}

// 定庄比大小：先比数字，数字相同大写（壹~拾）大于小写（一~十）；同牌面相等（需重抽）
export function compareCardValue(a: Card, b: Card): number {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.case !== b.case) return a.case === 'upper' ? 1 : -1;
  return 0;
}
