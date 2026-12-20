import type { Card, GameConfig, Meld, PlayerState, Card as CardT, WakeHit, WakeRound } from './types';
import { identifyMelds, lockedSameGroups, sumOil, type MeldOption } from './melds';
import { sameCard } from './cards';

// 将一个门子规范化为 Meld
function toMeld(opt: MeldOption): Meld {
  return { type: opt.type, cards: opt.cards, concealed: opt.concealed };
}

// 深度优先：把牌全部拆成"比"（3 张门子或 4 张的舵），外加恰好一对同牌作将（将可在任意位置）。
// 返回油数最高的拆法（供胡牌判定与结算展示共用）；拆不出来返回 null。
// 同牌 ≥3 张的一组不可拆开（D-030）：只能整组成门子（三张→坎，四张→扫穿），
// 不能拆成「一对 + 一张散牌」，也不能拆出其中一张去凑别的门子。
function decompose(cards: Card[]): Meld[] | null {
  const memo = new Map<string, Meld[] | null>();

  // 不可拆的同牌组（按牌面分组）
  const lockedGroups = [...lockedSameGroups(cards).values()];
  const lockedIds = new Set<string>();
  for (const group of lockedGroups) {
    for (const c of group) lockedIds.add(c.id);
  }
  // 候选门子是否把某个同牌组拆开了（用掉其中一部分，但组里还剩牌）
  const splitsLockedGroup = (opt: MeldOption, pool: Card[]): boolean => {
    const used = new Set(opt.cards.map((c) => c.id));
    for (const group of lockedGroups) {
      const inPool = group.filter((g) => pool.some((p) => p.id === g.id));
      if (inPool.length === 0) continue;
      const usedCount = inPool.filter((g) => used.has(g.id)).length;
      if (usedCount > 0 && usedCount !== inPool.length) return true;
    }
    return false;
  };

  const solve = (pool: Card[], pairAllowed: boolean): Meld[] | null => {
    // 胡牌必须恰好一对将（D-034）：牌池清空时，只有已经用过将（pairAllowed 已置 false）
    // 才算合法拆法；若全程没用将（全是门子）则返回 null —— 否则「6 张牌两组坎」也会被误判成胡。
    if (pool.length === 0) return pairAllowed ? null : [];
    // pool 始终保持按 id 升序（过滤时不变），key 无需再排序，降低每次递归的开销
    const key = `${pairAllowed ? 1 : 0}|${pool.map((c) => c.id).join(',')}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    let best: Meld[] | null = null;
    let bestOil = -1;
    const consider = (meld: Meld, rest: Card[], nextPairAllowed: boolean) => {
      const sub = solve(rest, nextPairAllowed);
      if (!sub) return;
      const combo = [meld, ...sub];
      const oil = sumOil(combo);
      if (oil > bestOil) {
        bestOil = oil;
        best = combo;
      }
    };

    // 将：任意两张同牌（不要求排在末尾），每手牌只允许一对
    if (pairAllowed) {
      const seenPair = new Set<string>();
      for (let i = 0; i < pool.length; i++) {
        for (let j = i + 1; j < pool.length; j++) {
          if (!sameCard(pool[i], pool[j])) continue;
          // 同牌 ≥3 张的组不能拆开，这一组不做将（D-030）
          if (lockedIds.has(pool[i].id) || lockedIds.has(pool[j].id)) continue;
          const pairKey = `${pool[i].case}-${pool[i].rank}`;
          if (seenPair.has(pairKey)) continue;
          seenPair.add(pairKey);
          const rest = pool.filter((_, k) => k !== i && k !== j);
          consider({ type: 'pair', cards: [pool[i], pool[j]], concealed: false }, rest, false);
          break; // 同牌面的两张等价，只需取第一对
        }
      }
    }

    if (pool.length >= 3) {
      const first = pool[0];
      // 只枚举包含第一张牌的门子，避免重复搜索
      const candidates: MeldOption[] = [];
      // 同牌组合（4 张 / 3 张）
      const same = pool.filter((c) => sameCard(c, first));
      if (same.length >= 4) {
        candidates.push({ type: 'saochuan', cards: same.slice(0, 4), concealed: true });
        candidates.push({ type: 'kaiduo', cards: same.slice(0, 4), concealed: false });
      }
      if (same.length >= 3) {
        candidates.push({ type: 'kan', cards: same.slice(0, 3), concealed: true });
        candidates.push({ type: 'peng', cards: same.slice(0, 3), concealed: false });
      }
      // 三张门子（顺子/一二三/二七十/大小搭）：第一张 + 其余任意两张
      for (let i = 1; i < pool.length; i++) {
        for (let j = i + 1; j < pool.length; j++) {
          for (const m of identifyMelds([first, pool[i], pool[j]])) {
            if (m.type === 'pair') continue;
            candidates.push(m);
          }
        }
      }

      const seen = new Set<string>();
      for (const opt of candidates) {
        // 同牌组不可拆开：只允许整组成门子（三张→坎/碰，四张→扫穿/开舵）
        if (splitsLockedGroup(opt, pool)) continue;
        const ckey = `${opt.type}:${opt.cards.map((c) => c.id).sort().join(',')}`;
        if (seen.has(ckey)) continue;
        seen.add(ckey);
        const usedIds = new Set(opt.cards.map((c) => c.id));
        const rest = pool.filter((c) => !usedIds.has(c.id));
        consider(toMeld(opt), rest, pairAllowed);
      }
    }

    memo.set(key, best);
    return best;
  };

  const ordered = cards.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return solve(ordered, true);
}

export interface WinCheckResult {
  canWin: boolean;
  melds: Meld[];
  oil: number;
}

// 胡牌判定：手牌必须全部成"比"，加上副露油数达到门槛
export function checkWin(player: PlayerState, config: GameConfig): WinCheckResult {
  const melds = decompose(player.hand);
  const meldOil = sumOil(player.melds); // 已亮/已盖门子的油数始终计入
  if (!melds) return { canWin: false, melds: [], oil: meldOil };
  const all = [...player.melds, ...melds];
  const oil = sumOil(all);
  return { canWin: oil >= config.oilThreshold, melds, oil };
}

// 摸一张牌后能否自摸胡（把摸到的牌并入手牌试算）
export function checkSelfDraw(player: PlayerState, drawn: Card, config: GameConfig): WinCheckResult {
  return checkWin({ ...player, hand: [...player.hand, drawn] }, config);
}

// 吃/碰一张牌后形成的门子 + 剩余手牌能否成胡
export function checkClaimWin(player: PlayerState, claimMeld: Meld, config: GameConfig): WinCheckResult {
  const result = checkWin(player, config);
  if (!result.canWin) return result;
  // 吃碰后门子固定，需重新校验剩余手牌能全部分解
  const used = new Set(claimMeld.cards.map((c) => c.id));
  const rest = player.hand.filter((c) => !used.has(c.id));
  const restMelds = decompose(rest);
  if (!restMelds) return { canWin: false, melds: [], oil: 0 };
  const all = [...player.melds, claimMeld, ...restMelds];
  const oil = sumOil(all);
  return { canWin: oil >= config.oilThreshold, melds: restMelds, oil };
}

// 上下翻醒：醒牌点数 +1 为上醒、-1 为下醒，分大小写套系（小写只命中同大小写，D-015），
// 每张同牌 +1 舵(5 胡)，凑 4 同大小写续翻
export function applyWake(
  winner: PlayerState,
  wakeCard: CardT,
  wall: CardT[],
  config: GameConfig,
): { wakeCards: CardT[]; wakeOil: number; wall: CardT[]; wakeRounds: WakeRound[] } {
  if (config.wakeMode === 'none') {
    return { wakeCards: [], wakeOil: 0, wall, wakeRounds: [] };
  }
  const allCards = [...winner.hand, ...winner.melds.flatMap((m) => m.cards)];
  const remain = wall.slice();
  const wakeCards: CardT[] = [wakeCard];
  const wakeRounds: WakeRound[] = [];
  let wakeOil = 0;
  let current = wakeCard;

  while (true) {
    const upRank = current.rank < 10 ? current.rank + 1 : null;   // 上醒 = 同大小写大 1
    const downRank = current.rank > 1 ? current.rank - 1 : null;  // 下醒 = 同大小写小 1
    // 分大小写：小写醒牌只算同数字的小写牌，大写醒牌只算同数字的大写牌（如小写三：上醒小四、下醒小二，大写不计）
    const sides: { rank: number; side: 'up' | 'down' }[] = [];
    if (upRank !== null) sides.push({ rank: upRank, side: 'up' });
    if (downRank !== null) sides.push({ rank: downRank, side: 'down' });

    const hits: WakeHit[] = [];
    let fullSet = false;
    for (const { rank, side } of sides) {
      const matches = allCards.filter((c) => c.case === current.case && c.rank === rank);
      wakeOil += matches.length * 5; // 每张 +1 子 = 5 胡
      for (const c of matches) {
        hits.push({ cardId: c.id, rank, side });
      }
      if (matches.length === 4) fullSet = true;
    }
    wakeRounds.push({ wakeCard: current, upRank, downRank, hits });

    if (!fullSet || remain.length === 0) break;
    const next = remain.shift()!;
    wakeCards.push(next);
    current = next;
  }

  return { wakeCards, wakeOil, wall: remain, wakeRounds };
}

// 多家可胡裁决（D-011）：自摸优先，否则按出牌/座位顺序最近者
export function resolveMultiWin(
  candidates: { seat: number; selfDraw: boolean }[],
  dealerSeat: number,
  playerCount: number,
): number {
  const selfDraw = candidates.filter((c) => c.selfDraw);
  if (selfDraw.length > 0) return selfDraw[0].seat;
  // 按从庄家开始的座位顺序（顺时针）取最近一个
  const order = (seat: number) => (seat - dealerSeat + playerCount) % playerCount;
  return candidates.slice().sort((a, b) => order(a.seat) - order(b.seat))[0].seat;
}
