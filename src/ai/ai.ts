import type { Action, Card, GameConfig, GameState, Meld } from '../core/types';
import { applyAction, legalActions } from '../core/game';
import { identifyMelds, sumOil } from '../core/melds';

export type Difficulty = 'easy' | 'normal' | 'hard';

// 评估一张手牌的"有用度"：能与多少其他牌组成比（easy 难度与同分兜底用）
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

// 确定性伪随机（0..1）：由局面的 RNG 状态派生，取代 Math.random，
// 保证同一 seed + 同一局面下 AI 决策一致，bug 报告才能严格回放
function stateRandom(state: GameState): number {
  let t = (state.rngState >>> 0) + 0x6d2b79f5;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ===== 最短胡牌评估（D-061）=====
// 默认策略：在保证成胡时油数达到起胡线的前提下，走最少换牌（最少摸牌次数）的胡牌路径。
//
// 牌面编号：小写 1~10 → 0~9，大写 1~10 → 10~19（每种牌最多 4 张）
const UPPER_OFFSET = 10;

function faceOf(card: Card): number {
  return (card.case === 'upper' ? UPPER_OFFSET : 0) + (card.rank - 1);
}
function faceIsUpper(face: number): boolean {
  return face >= UPPER_OFFSET;
}
function oil3(face: number): number {
  return faceIsUpper(face) ? 6 : 3;
}
function oil4(face: number): number {
  return faceIsUpper(face) ? 12 : 9;
}

// 一个「比」的牌面需求向量（长度为 20）与油数：
// 三张比：顺子 / 一二三 / 二七十 / 大小搭 / 坎（三张同牌）；四张比：扫穿 / 开舵（四张同牌）
interface MeldPattern {
  counts: number[];
  oil: number;
}
const PATTERNS3: MeldPattern[] = [];
(function buildPatterns() {
  const add3 = (entries: [number, number][], oil: number) => {
    const counts = new Array(20).fill(0);
    for (const [f, n] of entries) counts[f] += n;
    PATTERNS3.push({ counts, oil });
  };
  for (let cs = 0; cs < 2; cs++) {
    const base = cs * UPPER_OFFSET;
    for (let r = 1; r <= 8; r++) {
      // 一二三为大字 6 油 / 小字 3 油；其余普通顺子不计油
      add3(
        [[base + r - 1, 1], [base + r, 1], [base + r + 1, 1]],
        r === 1 ? (cs === 1 ? 6 : 3) : 0,
      );
    }
    // 二七十：2 / 7 / 10 同大小写
    add3([[base + 1, 1], [base + 6, 1], [base + 9, 1]], cs === 1 ? 6 : 3);
  }
  // 大小搭：两大一小 / 两小一大，同数字
  for (let r = 0; r < 10; r++) {
    add3([[r, 2], [UPPER_OFFSET + r, 1]], 0);
    add3([[UPPER_OFFSET + r, 2], [r, 1]], 0);
  }
  // 坎（三张同牌，盖）
  for (let f = 0; f < 20; f++) add3([[f, 3]], oil3(f));
})();

// 每个牌面参与的（可补全的）三张比
const PAT3_BY_FACE: number[][] = Array.from({ length: 20 }, () => []);
PATTERNS3.forEach((p, idx) => {
  for (let f = 0; f < 20; f++) if (p.counts[f] > 0) PAT3_BY_FACE[f].push(idx);
});

// 已见牌（只统计公开信息 + 自己手牌/比区，不偷看别家手牌与盖牌比）：
// 用于判断还缺的牌是否还有剩余张数（别家盖着的比看不到牌面，不计入已见）
function visibleCounts(state: GameState, seat: number): number[] {
  const seen = new Set<string>();
  const counts = new Array(20).fill(0);
  const add = (c: Card) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    counts[faceOf(c)]++;
  };
  const me = state.players[seat];
  me.hand.forEach(add);
  me.melds.forEach((m) => m.cards.forEach(add));
  for (const d of state.discards) add(d.card);
  if (state.lastDiscard) add(state.lastDiscard.card);
  if (state.lastDraw) add(state.lastDraw.card); // 摸到的牌亮在摸牌区，公开可见（D-074）
  for (const p of state.players) {
    if (p.seat === seat) continue;
    for (const m of p.melds) if (!m.concealed) m.cards.forEach(add);
  }
  return counts;
}

// 臭张（熟张）：牌河（弃牌区）已经出现过的牌面（大小写 + 点数）。
// 别人已打过这张牌，说明多半不需要或已经成比，打出去点炮概率明显更低；
// 默认 AI 与玩家辅助推荐出牌时优先搜索臭张（D-071）。
export function staleFaces(state: GameState): Set<number> {
  const faces = new Set<number>();
  for (const d of state.discards) faces.add(faceOf(d.card));
  if (state.lastDiscard) faces.add(faceOf(state.lastDiscard.card));
  return faces;
}

export interface HandEval {
  missing: number;         // 还需要的摸牌次数（越少越快胡）
  oil: number;             // 按最优结构预计可达的总油数（含比区已有油）
  outs: number;            // 可补张数（还缺的牌还能摸到多少张，同距离同油数时作「别的好处」比较）
  feasible: boolean;       // 是否满足起胡油数
  discardFaces: number[];  // 当前应弃掉的牌面（按张数重复；出牌阶段用来选打哪张）
}

// 评估一手牌离「油数达标的胡牌」还差多少次摸牌：
// - offset = 1：回合间手牌（还要再摸一张才能胡），目标手牌张数 = 当前 + 1
// - offset = 0：出牌阶段手牌（本手还要打一张），目标手牌张数 = 当前
// 胡牌结构（D-066）：有 4 张同牌（扫穿 / 开舵）时拆成「若干比 + 恰好一对将」；
// 没有 4 张同牌时可以是「若干三张比 + 一对将」，也可以是「全是三张比、无将（7 组比）」。
// 同牌 ≥3 张整组锁定，只能成坎 / 扫穿。
// 搜索把每张牌分配为：完整比 / 缺 1 张的搭子 / 缺 2 张的单张 / 将 / 弃牌，
// 在满足张数结构与油数门槛的所有方案里取「保留牌最多」（= 换牌最少）的方案。
export function analyzeHand(
  hand: Card[],
  melds: Meld[],
  config: GameConfig,
  visible: number[],
  offset: 0 | 1,
): HandEval {
  const tableOil = sumOil(melds);
  const tableHasFour = melds.some((m) => m.cards.length >= 4);
  const counts = new Array(20).fill(0);
  for (const c of hand) counts[faceOf(c)]++;

  // 同牌 ≥3 张锁定成完整比（三张→坎，四张→扫穿），不参与拆分
  let lockedOil = 0;
  let lockedHasFour = false;
  for (let f = 0; f < 20; f++) {
    if (counts[f] >= 4) {
      lockedOil += oil4(f);
      lockedHasFour = true;
      counts[f] -= 4;
    } else if (counts[f] === 3) {
      lockedOil += oil3(f);
      counts[f] -= 3;
    }
  }

  const P = counts.reduce((a, b) => a + b, 0);
  const T = P + offset;
  const neededOil = Math.max(0, config.oilThreshold - tableOil - lockedOil);
  // 还缺的牌：4 张减去已见张数（已见含自己手牌，所以这里就是还能摸到的张数）
  const unseen = visible.map((v) => Math.max(0, 4 - v));

  // 张数结构约束：
  // - 带将：3*m3 + 4*m4 + 2 = T；
  // - 无将：3*m3 = T（仅当整手没有 4 张比时允许，对应 7 组三张比全成比胡牌）。
  const combos: { m3: number; m4: number; pair: boolean }[] = [];
  for (let m4 = 0; 4 * m4 + 2 <= T; m4++) {
    const rem = T - 2 - 4 * m4;
    if (rem % 3 === 0) combos.push({ m3: rem / 3, m4, pair: true });
  }
  if (!tableHasFour && !lockedHasFour && T % 3 === 0) {
    combos.push({ m3: T / 3, m4: 0, pair: false });
  }
  if (combos.length === 0) {
    return { missing: 99, oil: tableOil + lockedOil, outs: 0, feasible: false, discardFaces: [] };
  }

  // 组合数：用来估算「还缺的牌有多少张能摸到」（outs），只作为同油数同距离时的优先级
  const comb2 = (n: number): number => (n >= 2 ? (n * (n - 1)) / 2 : 0);
  const comb3 = (n: number): number => (n >= 3 ? (n * (n - 1) * (n - 2)) / 6 : 0);

  // 给定已保留的牌（1 张或 2 张），能补成的三张比的最高油数与可补张数（outs）；补不成返回 null
  interface CompletionInfo { oil: number; outs: number; }
  const completionCache = new Map<string, CompletionInfo | null>();
  const completionInfo = (kept: [number, number][]): CompletionInfo | null => {
    const kc = new Array(20).fill(0);
    for (const [f, n] of kept) kc[f] += n;
    const key = kc.join(',');
    if (completionCache.has(key)) return completionCache.get(key)!;
    const keptTotal = kc.reduce((a, b) => a + b, 0);
    const needTotal = 3 - keptTotal;
    let oil = -1;
    let outs = 0;
    for (const p of PATTERNS3) {
      let ok = true;
      const needFaces: number[] = [];
      for (let f = 0; f < 20; f++) {
        if (kc[f] > p.counts[f]) { ok = false; break; }
        const need = p.counts[f] - kc[f];
        if (need > unseen[f]) { ok = false; break; }
        for (let k = 0; k < need; k++) needFaces.push(f);
      }
      if (!ok || needFaces.length !== needTotal) continue;
      if (p.oil > oil) oil = p.oil;
      if (needTotal === 1) outs += unseen[needFaces[0]];
      else if (needTotal === 2) {
        outs += needFaces[0] === needFaces[1]
          ? comb2(unseen[needFaces[0]])
          : unseen[needFaces[0]] * unseen[needFaces[1]];
      }
    }
    const info = oil < 0 ? null : { oil, outs: Math.min(999, outs) };
    completionCache.set(key, info);
    return info;
  };
  const singleCache = new Array<CompletionInfo | null | undefined>(20).fill(undefined);
  const getSingleInfo = (f: number): CompletionInfo | null => {
    if (singleCache[f] === undefined) singleCache[f] = completionInfo([[f, 1]]);
    return singleCache[f]!;
  };
  const pairCache = new Map<string, CompletionInfo | null>();
  const getPairInfo = (f: number, g: number): CompletionInfo | null => {
    const key = f <= g ? `${f},${g}` : `${g},${f}`;
    if (!pairCache.has(key)) {
      pairCache.set(key, completionInfo(f === g ? [[f, 2]] : [[f, 1], [g, 1]]));
    }
    return pairCache.get(key)!;
  };

  // 方案评分 = 油数 × 1000 + 可补张数（outs，封顶 999）：先比油数、再比能摸到的张数
  const OUT_BASE = 1000;
  const scoreOf = (oil: number, outs: number): number => oil * OUT_BASE + Math.min(999, outs);

  const completeOptions = (cur: number[], f: number): { use: [number, number][]; oil: number }[] => {
    const out: { use: [number, number][]; oil: number }[] = [];
    for (const pi of PAT3_BY_FACE[f]) {
      const p = PATTERNS3[pi];
      let ok = true;
      const use: [number, number][] = [];
      for (let x = 0; x < 20; x++) {
        if (p.counts[x] === 0) continue;
        if (cur[x] < p.counts[x]) { ok = false; break; }
        use.push([x, p.counts[x]]);
      }
      if (ok) out.push({ use, oil: p.oil });
    }
    return out;
  };

  const withoutCards = (base: number[], use: [number, number][]): number[] => {
    const nc = base.slice();
    for (const [x, n] of use) nc[x] -= n;
    return nc;
  };

  // memo: (剩余牌面计数, 剩余三张比数, 剩余四张比数, 将是否可用) → 数组 [保留 k 张牌时可达最高油]
  const memo = new Map<number, number[]>();
  const pow3 = new Array(20).fill(0).map((_, i) => 3 ** i);
  const encode = (c: number[]): number => {
    let n = 0;
    for (let i = 0; i < 20; i++) n += c[i] * pow3[i];
    return n;
  };

  const solve = (cur: number[], r3: number, r4: number, pairAvail: number): number[] => {
    let f = -1;
    for (let i = 0; i < 20; i++) {
      if (cur[i] > 0) { f = i; break; }
    }
    if (f === -1) {
      const arr = new Array(P + 1).fill(-1);
      arr[0] = 0;
      return arr;
    }
    const key = encode(cur) * 1000 + r3 * 100 + r4 * 10 + pairAvail;
    const cached = memo.get(key);
    if (cached) return cached;

    const res = new Array(P + 1).fill(-1);
    const merge = (sub: number[], addKept: number, addOil: number, addOuts: number) => {
      for (let k = 0; k <= P - addKept; k++) {
        if (sub[k] < 0) continue;
        const nk = k + addKept;
        const subOil = Math.floor(sub[k] / OUT_BASE);
        const subOuts = sub[k] % OUT_BASE;
        const v = scoreOf(subOil + addOil, subOuts + addOuts);
        if (v > res[nk]) res[nk] = v;
      }
    };
    // 弃掉一张 f
    {
      const nc = cur.slice();
      nc[f]--;
      merge(solve(nc, r3, r4, pairAvail), 0, 0, 0);
    }
    if (r3 > 0) {
      // 三张比：保留 1 张（还缺 2 张）
      const si = getSingleInfo(f);
      if (si) {
        const nc = cur.slice();
        nc[f]--;
        merge(solve(nc, r3 - 1, r4, pairAvail), 1, si.oil, si.outs);
      }
      // 三张比：保留 2 张（还缺 1 张）
      for (let g = f; g < 20; g++) {
        if (g === f) {
          if (cur[f] < 2) continue;
        } else if (cur[g] === 0) continue;
        const pi = getPairInfo(f, g);
        if (!pi) continue;
        const nc = cur.slice();
        nc[f]--;
        nc[g]--;
        merge(solve(nc, r3 - 1, r4, pairAvail), 2, pi.oil, pi.outs);
      }
      // 三张比：完整 3 张
      for (const opt of completeOptions(cur, f)) {
        merge(solve(withoutCards(cur, opt.use), r3 - 1, r4, pairAvail), 3, opt.oil, 0);
      }
    }
    if (r4 > 0) {
      // 四张比（同牌四张，扫穿 / 开舵）：保留 1 张（缺 3 张）或 2 张（缺 2 张）
      if (unseen[f] >= 3) {
        const nc = cur.slice();
        nc[f]--;
        merge(solve(nc, r3, r4 - 1, pairAvail), 1, oil4(f), comb3(unseen[f]));
      }
      if (cur[f] >= 2 && unseen[f] >= 2) {
        const nc = cur.slice();
        nc[f] -= 2;
        merge(solve(nc, r3, r4 - 1, pairAvail), 2, oil4(f), comb2(unseen[f]));
      }
    }
    if (pairAvail) {
      // 将：完整一对（2 张）或单张作将胚（缺 1 张）
      if (unseen[f] >= 1) {
        const nc = cur.slice();
        nc[f]--;
        merge(solve(nc, r3, r4, 0), 1, 0, unseen[f]);
      }
      if (cur[f] >= 2) {
        const nc = cur.slice();
        nc[f] -= 2;
        merge(solve(nc, r3, r4, 0), 2, 0, 0);
      }
    }

    memo.set(key, res);
    return res;
  };

  const init = counts.slice();
  const bestByKept = new Array(P + 1).fill(-1);
  for (const { m3, m4, pair } of combos) {
    const sub = solve(init, m3, m4, pair ? 1 : 0);
    for (let k = 0; k <= P; k++) {
      if (sub[k] > bestByKept[k]) bestByKept[k] = sub[k];
    }
  }

  // 在油数达标的方案里取保留牌最多的（= 换牌最少的，最快胡）；
  // 同距离先比可达油数、再比可补张数（outs）；没有达标方案时退回保牌最多
  let bestKept = -1;
  let bestScore = -1;
  for (let k = P; k >= 0; k--) {
    if (bestByKept[k] >= 0 && Math.floor(bestByKept[k] / OUT_BASE) >= neededOil) {
      bestKept = k;
      bestScore = bestByKept[k];
      break;
    }
  }
  const feasible = bestKept >= 0;
  if (!feasible) {
    for (let k = P; k >= 0; k--) {
      if (bestByKept[k] >= 0) {
        bestKept = k;
        bestScore = bestByKept[k];
        break;
      }
    }
  }
  if (bestKept < 0) {
    return { missing: 99, oil: tableOil + lockedOil, outs: 0, feasible: false, discardFaces: [] };
  }

  // 回溯出具体弃牌牌面：找一条达到 bestKept / bestScore 的分配路径
  let chosen = combos[0];
  for (const c of combos) {
    const sub = solve(init, c.m3, c.m4, c.pair ? 1 : 0);
    if (sub[bestKept] === bestScore) { chosen = c; break; }
  }
  const cur = counts.slice();
  let r3 = chosen.m3;
  let r4 = chosen.m4;
  let pairAvail = chosen.pair ? 1 : 0;
  let keptLeft = bestKept;
  let oilLeft = Math.floor(bestScore / OUT_BASE);
  let outsLeft = bestScore % OUT_BASE;
  const discardFaces: number[] = [];

  type Option = {
    use: [number, number][];
    addKept: number;
    addOil: number;
    addOuts: number;
    nr3: number;
    nr4: number;
    npair: number;
    discardFace?: number;
  };

  while (true) {
    let f = -1;
    for (let i = 0; i < 20; i++) {
      if (cur[i] > 0) { f = i; break; }
    }
    if (f === -1) break;

    const options: Option[] = [];
    if (r3 > 0) {
      for (const opt of completeOptions(cur, f)) {
        options.push({
          use: opt.use, addKept: 3, addOil: opt.oil, addOuts: 0,
          nr3: r3 - 1, nr4: r4, npair: pairAvail,
        });
      }
      for (let g = f; g < 20; g++) {
        if (g === f) {
          if (cur[f] < 2) continue;
        } else if (cur[g] === 0) continue;
        const pi = getPairInfo(f, g);
        if (!pi) continue;
        options.push({
          use: g === f ? [[f, 2]] : [[f, 1], [g, 1]],
          addKept: 2, addOil: pi.oil, addOuts: pi.outs,
          nr3: r3 - 1, nr4: r4, npair: pairAvail,
        });
      }
      const si = getSingleInfo(f);
      if (si) {
        options.push({
          use: [[f, 1]], addKept: 1, addOil: si.oil, addOuts: si.outs,
          nr3: r3 - 1, nr4: r4, npair: pairAvail,
        });
      }
    }
    if (r4 > 0) {
      if (cur[f] >= 2 && unseen[f] >= 2) {
        options.push({
          use: [[f, 2]], addKept: 2, addOil: oil4(f), addOuts: Math.min(999, comb2(unseen[f])),
          nr3: r3, nr4: r4 - 1, npair: pairAvail,
        });
      }
      if (unseen[f] >= 3) {
        options.push({
          use: [[f, 1]], addKept: 1, addOil: oil4(f), addOuts: Math.min(999, comb3(unseen[f])),
          nr3: r3, nr4: r4 - 1, npair: pairAvail,
        });
      }
    }
    if (pairAvail) {
      if (cur[f] >= 2) {
        options.push({ use: [[f, 2]], addKept: 2, addOil: 0, addOuts: 0, nr3: r3, nr4: r4, npair: 0 });
      }
      if (unseen[f] >= 1) {
        options.push({ use: [[f, 1]], addKept: 1, addOil: 0, addOuts: unseen[f], nr3: r3, nr4: r4, npair: 0 });
      }
    }
    options.push({
      use: [], addKept: 0, addOil: 0, addOuts: 0,
      nr3: r3, nr4: r4, npair: pairAvail, discardFace: f,
    });

    let picked: Option | null = null;
    for (const opt of options) {
      if (opt.addKept > keptLeft) continue;
      const nc = withoutCards(cur, opt.use);
      const sub = solve(nc, opt.nr3, opt.nr4, opt.npair);
      const remK = keptLeft - opt.addKept;
      const subVal = sub[remK];
      if (subVal < 0) continue;
      const subOil = Math.floor(subVal / OUT_BASE);
      const subOuts = subVal % OUT_BASE;
      const totOil = opt.addOil + subOil;
      const totOuts = opt.addOuts + subOuts;
      if (totOil < oilLeft) continue;
      if (totOil === oilLeft && totOuts < outsLeft) continue;
      picked = opt;
      break;
    }
    if (!picked) break; // 理论上不会发生
    for (const [x, n] of picked.use) cur[x] -= n;
    if (picked.discardFace !== undefined) {
      cur[picked.discardFace]--;
      discardFaces.push(picked.discardFace);
    }
    keptLeft -= picked.addKept;
    oilLeft -= picked.addOil;
    outsLeft = Math.max(0, outsLeft - picked.addOuts);
    if (oilLeft < 0) { oilLeft = 0; outsLeft = 0; }
    r3 = picked.nr3;
    r4 = picked.nr4;
    pairAvail = picked.npair;
  }

  return {
    missing: T - bestKept,
    oil: tableOil + lockedOil + Math.floor(bestScore / OUT_BASE),
    outs: bestScore % OUT_BASE,
    feasible,
    discardFaces,
  };
}

// 比较两个局面的最短胡牌评估：油数达标优先，其次换牌越少越快胡，
// 同距离再比油数（得油）、再比可补张数（别的好处）；完全相同返回 false（调用方保持原动作，如过牌）
function betterEval(a: HandEval, b: HandEval): boolean {
  if (a.feasible !== b.feasible) return a.feasible;
  if (a.missing !== b.missing) return a.missing < b.missing;
  if (a.oil !== b.oil) return a.oil > b.oil;
  if (a.outs !== b.outs) return a.outs > b.outs;
  return false;
}

// ===== 清张（D-072）=====
// 「清张」：做完这次操作后手牌进入听牌状态——再补一张即可成胡且油数达到起胡线。
// （对应 analyzeHand：feasible && missing === 1。）
// 清张标记优先于吃 / 碰 / 扫 / 扫穿 / 开招 / 开舵等其他操作标记；
// 胡牌仍永远最高优先（能胡直接胡，不必先标清张）。
export function isQingZhangEval(ev: HandEval): boolean {
  return ev.feasible && ev.missing === 1;
}

const QINGZHANG_TYPES = new Set<Action['type']>([
  'chi', 'peng', 'kan', 'saochuan', 'kaiduo', 'discard',
]);

export function isQingZhangAction(state: GameState, seat: number, action: Action): boolean {
  if (!QINGZHANG_TYPES.has(action.type)) return false;
  return isQingZhangEval(evaluateAction(state, seat, action));
}

// 批量识别一组动作里的清张动作（同一对象身份返回 Set，便于界面按动作查表）
export function qingZhangActionSet(state: GameState, seat: number, actions: Action[]): Set<Action> {
  const set = new Set<Action>();
  for (const a of actions) if (isQingZhangAction(state, seat, a)) set.add(a);
  return set;
}

// 清张优先于其他动作：先比是否清张，再按最短胡牌 / 油数 / 可补张数比较
function betterActionEval(a: HandEval, b: HandEval): boolean {
  const qa = isQingZhangEval(a);
  const qb = isQingZhangEval(b);
  if (qa !== qb) return qa;
  return betterEval(a, b);
}

// 执行一个动作后，按我方手牌的最短胡牌距离评估
function evaluateAction(state: GameState, seat: number, action: Action): HandEval {
  // 过牌：手牌不变，直接按回合间手牌评估（不应用 applyAction，避免提前摸到下一张牌偷看牌墙）
  if (action.type === 'pass') {
    const me = state.players[seat];
    return analyzeHand(me.hand, me.melds, state.config, visibleCounts(state, seat), 1);
  }
  const res = applyAction(state, action);
  if (res.error) return { missing: 99, oil: 0, outs: 0, feasible: false, discardFaces: [] };
  const st = res.state;
  const player = st.players[seat];
  // 行动后若立刻轮到自己出牌（还没弃牌，例如吃 / 碰 / 自摸吃）按出牌阶段评估；
  // 否则（重舵免打跳到下家）按回合间评估
  const offset: 0 | 1 = st.phase === 'discard' && st.currentSeat === seat && !st.lastDraw ? 0 : 1;
  return analyzeHand(player.hand, player.melds, st.config, visibleCounts(st, seat), offset);
}

// 在一组候选弃牌中挑具体一张：摸到的牌优先直接打出，否则按有用度最低选（hard 略偏大/红牌）
function pickDiscard(pool: Action[], hand: Card[], drawn: Card | undefined, difficulty: Difficulty): Action {
  if (drawn && pool.some((a) => a.cardId === drawn.id)) {
    return pool.find((a) => a.cardId === drawn.id)!;
  }
  let best = pool[0];
  let bestScore = Infinity;
  for (const action of pool) {
    const card = hand.find((c) => c.id === action.cardId)!;
    let score = cardUsefulness(hand, card);
    if (difficulty === 'hard') {
      if (card.color === 'red') score += 3;
      if (card.case === 'upper') score += 1;
    }
    if (score < bestScore || (score === bestScore && (action.cardId ?? '') < (best.cardId ?? ''))) {
      bestScore = score;
      best = action;
    }
  }
  return best;
}

export function chooseAction(state: GameState, seat: number, difficulty: Difficulty = 'normal'): Action | null {
  const legal = legalActions(state, seat);
  if (legal.length === 0) return null;

  // 胡牌永远优先
  const hu = legal.find((a) => a.type === 'hu');
  if (hu) return hu;

  // 摸牌决策（D-074）：不胡不扫时唯一合法动作就是亮牌给其他家
  if (state.phase === 'discard' && state.lastDraw?.seat === seat) {
    return legal[0];
  }

  // 摸牌亮出后的响应：开招强制；碰与过按清张 / 最短胡牌评估取舍
  if (state.phase === 'draw-response') {
    const kai = legal.find((a) => a.type === 'kaiduo');
    if (kai) return kai;
    const passAction = legal.find((a) => a.type === 'pass')!;
    const peng = legal.find((a) => a.type === 'peng');
    if (!peng) return passAction;
    return betterActionEval(evaluateAction(state, seat, peng), evaluateAction(state, seat, passAction))
      ? peng : passAction;
  }

  // 其他家都不要，摸牌者最后决定吃不吃；不吃则直接弃掉摸到的牌（D-074）
  if (state.phase === 'draw-claim') {
    const discard = legal.find((a) => a.type === 'discard')!;
    let bestAction: Action = discard;
    let bestEval = evaluateAction(state, seat, discard);
    for (const chi of legal.filter((a) => a.type === 'chi')) {
      const ev = evaluateAction(state, seat, chi);
      if (betterActionEval(ev, bestEval)) { bestAction = chi; bestEval = ev; }
    }
    return bestAction;
  }

  // 响应阶段
  if (state.phase === 'response') {
    // 开舵 / 扫穿（强制）优先于碰
    const kai = legal.find((a) => a.type === 'kaiduo' || a.type === 'saochuan');
    if (kai) return kai;
    const forced = legal.filter((a) => a.type === 'peng');
    if (difficulty === 'easy') {
      // 能清张（做完即听牌）的操作优先于吃 / 碰 / 过（D-072），简单难度也一样抓得住
      const qzList = legal.filter((a) => a.type !== 'pass' && isQingZhangAction(state, seat, a));
      if (qzList.length) {
        let bestQz = qzList[0];
        let bestQzEval = evaluateAction(state, seat, bestQz);
        for (const a of qzList.slice(1)) {
          const ev = evaluateAction(state, seat, a);
          if (betterEval(ev, bestQzEval)) { bestQz = a; bestQzEval = ev; }
        }
        return bestQz;
      }
      // 简单 AI 偶尔吃碰（走确定性随机，便于同 seed 回放）
      if (forced.length && stateRandom(state) < 0.5) return forced[0];
      return legal.find((a) => a.type === 'pass')!;
    }
    // 普通 / 困难（默认）：在保证油数达标的前提下，选最短胡牌打法；
    // 过牌与碰 / 吃同等评估，同分时优先过牌（不拆散手牌、保持灵活）
    const passAction = legal.find((a) => a.type === 'pass');
    let best: Action | null = passAction ?? null;
    let bestEval: HandEval | null = passAction ? evaluateAction(state, seat, passAction) : null;
    for (const action of legal) {
      if (action === passAction) continue;
      const ev = evaluateAction(state, seat, action);
      if (!best || !bestEval || betterActionEval(ev, bestEval)) {
        best = action;
        bestEval = ev;
      }
    }
    return best ?? legal[0];
  }

  // 出牌阶段：强制扫穿 / 开舵 / 坎
  if (state.phase === 'discard') {
    const forced = legal.find((a) => a.type === 'saochuan' || a.type === 'kaiduo' || a.type === 'kan');
    if (forced) return forced;
    const discards = legal.filter((a) => a.type === 'discard');
    if (!discards.length) return legal[0];
    const hand = state.players[seat].hand;
    const visible = visibleCounts(state, seat);
    const baseEval = analyzeHand(hand, state.players[seat].melds, state.config, visible, 0);

    // 在评估给出的弃牌牌面里挑一张打出：首先搜索牌河出现过的「臭张」（降低点炮概率），
    // 臭张内部仍按摸到优先 / 有用度最低 / 花色兜底；不牺牲最短胡牌路径与油数达标
    const discardSet = new Set(baseEval.discardFaces);
    const candidates = discards.filter((a) => {
      const card = hand.find((c) => c.id === a.cardId);
      return !!card && discardSet.has(faceOf(card));
    });
    const pool = candidates.length ? candidates : discards;
    const drawn = state.lastDraw?.seat === seat ? state.lastDraw.card : undefined;
    const stale = staleFaces(state);
    const isStale = (a: Action) => {
      const card = hand.find((c) => c.id === a.cardId);
      return !!card && stale.has(faceOf(card));
    };
    const stalePool = pool.filter(isStale);
    let bestDiscard = pickDiscard(stalePool.length ? stalePool : pool, hand, drawn, difficulty);
    if (!isStale(bestDiscard)) {
      // 最优路径候选里没有臭张：退而在全部合法弃牌里找臭张，
      // 只在「不拉长胡牌距离、不降低油数」时才改打臭张
      const safeStale = discards.filter((a) => {
        if (!isStale(a)) return false;
        const ev = evaluateAction(state, seat, a);
        return ev.feasible === baseEval.feasible
          && ev.missing <= baseEval.missing
          && ev.oil >= baseEval.oil;
      });
      if (safeStale.length) bestDiscard = pickDiscard(safeStale, hand, drawn, difficulty);
    }

    // 自摸吃是可选的：也纳入最短胡评估（清张优先，其次严格更优才吃）
    let bestAction: Action = bestDiscard;
    let bestEval: HandEval = baseEval;
    for (const chi of legal.filter((a) => a.type === 'chi')) {
      const ev = evaluateAction(state, seat, chi);
      if (betterActionEval(ev, bestEval)) {
        bestAction = chi;
        bestEval = ev;
      }
    }
    return bestAction;
  }

  return legal[0];
}
