import type { Card, Meld, MeldType } from './types';
import { sortHand } from './cards';
import { identifyMelds, meldOil, type MeldOption } from './melds';

// 手牌自动分组：把能组成"比"的牌码成一组（3-4 张一堆），剩余散牌单列
export interface HandGroup {
  cards: Card[];
  type: MeldType | 'loose';
  oil: number;
  label: string;   // 组名，如 "二三顺"、"坎五"、"散"
}

export const MELD_LABELS: Partial<Record<MeldType, string>> = {
  'one-two-three': '一二三',
  'two-seven-ten': '二七十',
  sequence: '顺子',
  'big-small-pair': '大小搭',
  peng: '碰',
  kan: '坎',
  kaiduo: '开舵',
  saochuan: '扫穿',
  pair: '一对',
};

// 比区 / 结算里展示一组比的名字：
// 四张亮牌分两种来源——比区已有碰再接第 4 张叫「开舵」（牌型名「舵」），
// 手牌三张 + 别人打出第 4 张叫「开招」；两者都记为 kaiduo，用 fromPeng 区分。
export function meldLabel(m: Pick<Meld, 'type' | 'fromPeng' | 'guosao'>): string {
  if (m.guosao) return '过扫';
  if (m.type === 'kaiduo') return m.fromPeng ? '舵' : '开招';
  return MELD_LABELS[m.type] ?? '比';
}

// 从牌池里找出油数最高的一个"比"（3 或 4 张），返回用到的牌
function bestMeld(pool: Card[]): MeldOption | null {
  let best: MeldOption | null = null;
  let bestOil = -1;

  const consider = (m: MeldOption) => {
    if (m.type === 'pair') return; // 一对不算"比"
    const oil = meldOil({ ...m, cards: m.cards });
    // 优先油数高的；同油数时按首张牌 id 稳定排序
    if (oil > bestOil || (oil === bestOil && best && m.cards[0].id < best.cards[0].id)) {
      bestOil = oil;
      best = m;
    }
  };

  // 三张组合
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      for (let k = j + 1; k < pool.length; k++) {
        const trio = [pool[i], pool[j], pool[k]];
        for (const m of identifyMelds(trio)) consider(m);
      }
    }
  }
  // 四张同牌（开舵/扫穿）优先单独成组，油数更高
  const byKey = new Map<string, Card[]>();
  for (const c of pool) {
    const key = `${c.case}-${c.rank}`;
    const arr = byKey.get(key) ?? [];
    arr.push(c);
    byKey.set(key, arr);
  }
  for (const arr of byKey.values()) {
    if (arr.length === 4) {
      consider({ type: 'saochuan', cards: arr, concealed: true });
    }
  }
  return best;
}

export function groupHand(hand: Card[]): HandGroup[] {
  const pool = sortHand(hand);
  const groups: HandGroup[] = [];
  let guard = 0;

  while (pool.length >= 3 && guard++ < 30) {
    const meld = bestMeld(pool);
    if (!meld) break;
    const used = new Set(meld.cards.map((c) => c.id));
    for (let i = pool.length - 1; i >= 0; i--) {
      if (used.has(pool[i].id)) pool.splice(i, 1);
    }
    const oil = meldOil({ ...meld, cards: meld.cards });
    groups.push({
      cards: sortHand(meld.cards),
      type: meld.type,
      oil,
      label: MELD_LABELS[meld.type] ?? '比',
    });
  }

  // 剩余不足三张的散牌，按牌面码在一起
  if (pool.length > 0) {
    groups.push({ cards: sortHand(pool), type: 'loose', oil: 0, label: '散牌' });
  }
  return groups;
}

// 比竖向堆叠顺序（D-033）：一组比竖着叠时，**从上往下数的第一张就是"压在最下面"那张**
// （被后面的牌盖住、只露上端字），所以凑成这组比的那张牌（吃/碰的弃牌或摸到的牌；
// 下火比记与吃进牌同牌面的那张）排在第一张，看上去就是被压在最下面。
// 其余牌按牌面从小到大排在其后，最后一张完整可见。
export function meldStackCards(m: Meld): Card[] {
  const sorted = sortHand(m.cards);
  if (!m.claimedId) return sorted;
  const claimed = sorted.find((c) => c.id === m.claimedId);
  if (!claimed) return sorted;
  return [claimed, ...sorted.filter((c) => c.id !== m.claimedId)];
}
