import type { Card, Case, GameState, Meld, PlayerState, Rank } from '../core/types';
import { buildDeck, colorOf, sortHand } from '../core/cards';
import { createGame } from '../core/game';

// 新手教学用的预设局面：每位玩家手牌都手工构造，保证教学任务有唯一、明确的正确操作
export type TutorialScenarioId =
  | 'discard-basics'
  | 'peng-case'
  | 'chi-case'
  | 'kan-case'
  | 'saochuan-case'
  | 'kaiduo-case'
  | 'hu-selfdraw'
  | 'hu-discard';

export const TUTORIAL_SCENARIO_IDS: TutorialScenarioId[] = [
  'discard-basics',
  'peng-case',
  'chi-case',
  'kan-case',
  'saochuan-case',
  'kaiduo-case',
  'hu-selfdraw',
  'hu-discard',
];

interface CardFactory {
  used: Set<string>;
  make(c: Case, r: Rank): Card;
}

// 按「同牌面 4 张」依次编号生成唯一牌（与真实牌组 id 一致：L3-1 / U7-2），超出 4 张直接报错
function factory(): CardFactory {
  const used = new Set<string>();
  const counts = new Map<string, number>();
  return {
    used,
    make(c, r) {
      const key = `${c}-${r}`;
      const n = (counts.get(key) ?? 0) + 1;
      if (n > 4) throw new Error(`教学局面造牌超过 4 张: ${key}`);
      counts.set(key, n);
      const id = `${c === 'lower' ? 'L' : 'U'}${r}-${n}`;
      used.add(id);
      return { id, case: c, rank: r, color: colorOf(r) };
    },
  };
}

interface ScenarioSpec {
  phase: 'discard' | 'response' | 'draw-claim';
  currentSeat: number;
  hands: Card[][];
  melds?: Meld[][];
  dealer?: number;
  lastDraw?: { seat: number; card: Card };
  lastDiscard?: { seat: number; card: Card };
  discards?: { seat: number; card: Card }[];
}

function assemble(spec: ScenarioSpec): GameState {
  const dealer = spec.dealer ?? 0;
  const base = createGame(
    { seed: 20261219, playerCount: 3, oilThreshold: 10, wakeMode: 'up-down', selfDrawMode: 'plus-one' },
    { fixedDealer: dealer },
  );
  const used = new Set<string>();
  spec.hands.forEach((h) => h.forEach((c) => used.add(c.id)));
  (spec.melds ?? []).forEach((ms) => ms.forEach((m) => m.cards.forEach((c) => used.add(c.id))));
  (spec.discards ?? []).forEach((d) => used.add(d.card.id));
  if (spec.lastDraw) used.add(spec.lastDraw.card.id);
  if (spec.lastDiscard) used.add(spec.lastDiscard.card.id);

  const players: PlayerState[] = [0, 1, 2].map((seat) => ({
    seat,
    // D-074：摸到的牌绝不入手牌 —— 从摸牌者的手牌里剔除 lastDraw 的那张
    hand: sortHand(spec.lastDraw && seat === spec.lastDraw.seat
      ? (spec.hands[seat] ?? []).filter((c) => c.id !== spec.lastDraw!.card.id)
      : (spec.hands[seat] ?? [])),
    melds: spec.melds?.[seat] ?? [],
    online: true,
    isHost: seat === 0,
    isDealer: seat === dealer,
  }));

  // 牌墙用剩余的真牌补齐，牌墙张数、牌面都与真实牌组一致
  const wall = buildDeck().filter((c) => !used.has(c.id));

  return {
    ...base,
    phase: spec.phase,
    currentSeat: spec.currentSeat,
    players,
    wall,
    discards: spec.discards ?? [],
    lastDraw: spec.lastDraw,
    lastDiscard: spec.lastDiscard,
    dealerDraw: undefined,
    log: [],
  };
}

export function createTutorialScenario(id: TutorialScenarioId): GameState {
  const f = factory();

  switch (id) {
    // 第 3 课：轮到我出牌，打掉落单的小九
    case 'discard-basics': {
      // 大字三张 = 起手的坎：三张同牌不可拆开，自动盖成比（不是手里的散牌）
      const kan = [f.make('upper', 3), f.make('upper', 3), f.make('upper', 3)];
      const hand0: Card[] = [
        f.make('lower', 1), f.make('lower', 2), f.make('lower', 3),       // 小一二三
        f.make('lower', 8), f.make('lower', 8),                           // 一对将
        f.make('lower', 4), f.make('lower', 5), f.make('lower', 6),       // 小顺子
      ];
      const loose = f.make('lower', 9);                                   // 落单的小九（刚摸到的）
      hand0.push(loose);
      const hand1 = [f.make('lower', 10), f.make('lower', 10), f.make('upper', 10), f.make('upper', 10)];
      const hand2 = [f.make('upper', 1), f.make('upper', 1), f.make('lower', 7), f.make('lower', 7)];
      // D-074：摸到的小九不入手牌，其他家都不要后由自己直接弃掉（draw-claim）
      return assemble({
        phase: 'draw-claim', currentSeat: 0, hands: [hand0, hand1, hand2],
        melds: [[{ type: 'kan', cards: kan, concealed: true }], [], []],
        lastDraw: { seat: 0, card: loose }, dealer: 0,
      });
    }

    // 第 4 课 A：下家打出小五，我手里有两张 → 碰
    case 'peng-case': {
      const target = f.make('lower', 5);                                  // 下家打出的那张
      const hand0: Card[] = [
        f.make('lower', 5), f.make('lower', 5),
        f.make('upper', 7), f.make('upper', 7),
        f.make('lower', 1), f.make('lower', 2), f.make('lower', 3),
        f.make('lower', 9),
      ];
      const hand1 = [f.make('upper', 1), f.make('upper', 1), f.make('lower', 10), f.make('lower', 10)];
      const hand2 = [f.make('upper', 9), f.make('upper', 9), f.make('lower', 7), f.make('lower', 7)];
      return assemble({
        phase: 'response', currentSeat: 1, hands: [hand0, hand1, hand2],
        lastDiscard: { seat: 1, card: target },
        discards: [{ seat: 1, card: target }],
      });
    }

    // 第 4 课 B：上家打出小四，我手里有小五、小六 → 吃·顺子
    case 'chi-case': {
      const target = f.make('lower', 4);
      const hand0: Card[] = [
        f.make('lower', 5), f.make('lower', 6),
        f.make('upper', 8), f.make('upper', 8),
        f.make('lower', 9), f.make('upper', 1),
      ];
      const hand1 = [f.make('upper', 3), f.make('upper', 3), f.make('lower', 10), f.make('lower', 10)];
      const hand2 = [f.make('upper', 6), f.make('upper', 6), f.make('lower', 7), f.make('lower', 7)];
      return assemble({
        phase: 'response', currentSeat: 2, hands: [hand0, hand1, hand2],
        lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }],
      });
    }

    // 第 5 课 A：摸到第三张小五 → 扫
    case 'kan-case': {
      const a = f.make('lower', 5);
      const b = f.make('lower', 5);
      const drawn = f.make('lower', 5);
      const hand0: Card[] = [a, b, drawn, f.make('lower', 8), f.make('lower', 8)];
      const hand1 = [f.make('upper', 2), f.make('upper', 2), f.make('lower', 9), f.make('lower', 9)];
      const hand2 = [f.make('upper', 4), f.make('upper', 4), f.make('lower', 10), f.make('lower', 10)];
      return assemble({
        phase: 'discard', currentSeat: 0, hands: [hand0, hand1, hand2],
        lastDraw: { seat: 0, card: drawn },
      });
    }

    // 第 5 课 B：手里已有三张小五，又摸到第四张 → 扫穿
    case 'saochuan-case': {
      const hand0: Card[] = [
        f.make('lower', 5), f.make('lower', 5), f.make('lower', 5), f.make('lower', 5),
        f.make('lower', 8), f.make('lower', 8),
      ];
      const drawn = hand0[3];
      const hand1 = [f.make('upper', 2), f.make('upper', 2), f.make('lower', 9), f.make('lower', 9)];
      const hand2 = [f.make('upper', 4), f.make('upper', 4), f.make('lower', 10), f.make('lower', 10)];
      return assemble({
        phase: 'discard', currentSeat: 0, hands: [hand0, hand1, hand2],
        lastDraw: { seat: 0, card: drawn },
      });
    }

    // 第 5 课 C：比区已有碰（亮）的小五，又摸到第四张 → 开舵（四张全亮）
    case 'kaiduo-case': {
      const a = f.make('lower', 5);
      const b = f.make('lower', 5);
      const c = f.make('lower', 5);
      const drawn = f.make('lower', 5);                                  // 第四张小五
      const hand0: Card[] = [drawn, f.make('lower', 8), f.make('lower', 8), f.make('lower', 9)];
      const hand1 = [f.make('upper', 2), f.make('upper', 2), f.make('lower', 9), f.make('lower', 9)];
      const hand2 = [f.make('upper', 4), f.make('upper', 4), f.make('lower', 10), f.make('lower', 10)];
      return assemble({
        phase: 'discard', currentSeat: 0, hands: [hand0, hand1, hand2],
        melds: [[{ type: 'peng', cards: [a, b, c], concealed: false, claimedId: c.id }], [], []],
        lastDraw: { seat: 0, card: drawn },
      });
    }

    // 第 6 课 A：摸到成胡的那张 → 胡（自摸）
    case 'hu-selfdraw': {
      const a = f.make('lower', 5);
      const b = f.make('lower', 5);
      const drawn = f.make('lower', 5);
      const kan = [f.make('upper', 3), f.make('upper', 3), f.make('upper', 3)];
      const hand0: Card[] = [
        f.make('lower', 1), f.make('lower', 2), f.make('lower', 3),
        a, b, drawn,
        f.make('lower', 8), f.make('lower', 8),
      ];
      const hand1 = [f.make('upper', 9), f.make('upper', 9), f.make('lower', 7), f.make('lower', 7)];
      const hand2 = [f.make('upper', 6), f.make('upper', 6), f.make('lower', 10), f.make('lower', 10)];
      return assemble({
        phase: 'discard', currentSeat: 0, hands: [hand0, hand1, hand2],
        melds: [[{ type: 'kan', cards: kan, concealed: true }], [], []],
        lastDraw: { seat: 0, card: drawn },
      });
    }

    // 第 6 课 B：上家打出小五，正好补成胡牌 → 胡（点炮）
    case 'hu-discard': {
      const target = f.make('lower', 5);
      const kan = [f.make('upper', 3), f.make('upper', 3), f.make('upper', 3)];
      const hand0: Card[] = [
        f.make('lower', 1), f.make('lower', 2), f.make('lower', 3),
        f.make('lower', 5), f.make('lower', 5),
        f.make('lower', 8), f.make('lower', 8),
      ];
      const hand1 = [f.make('upper', 2), f.make('upper', 2), f.make('lower', 9), f.make('lower', 9)];
      const hand2 = [f.make('upper', 4), f.make('upper', 4), f.make('lower', 7), f.make('lower', 7)];
      return assemble({
        phase: 'response', currentSeat: 2, hands: [hand0, hand1, hand2],
        melds: [[{ type: 'kan', cards: kan, concealed: true }], [], []],
        lastDiscard: { seat: 2, card: target },
        discards: [{ seat: 2, card: target }],
      });
    }
  }
}
