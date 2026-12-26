import type {
  Action, ApplyResult, Card, DealerDraw, GameConfig, GameState,
  Meld, PlayerState, Rank, SettleResult, WinInfo,
} from './types';
import { buildDeck, shuffle, sortHand, sameCard, compareCardValue, colorOf } from './cards';
import {
  chiOptions, findXiaohuoMelds, identifyMelds, lockedCardIds, lockedSameGroups,
  matchingInHand, sumOil, toDuo,
} from './melds';
import { applyWake, checkWin, resolveMultiWin } from './winning';
import {
  addPassedPengFace, addStaleFace, canChiFace, canPengFace,
  clearPassedPengFace, isGuosaoDraw,
} from './restrictions';

// 起胡门槛下限：跑胡子最少 10 油起胡
export const MIN_OIL_THRESHOLD = 10;

// 动作的中文名（事件提示用）
const MELD_ACTION_LABEL: Record<string, string> = {
  chi: '吃', peng: '碰', kan: '扫', kaiduo: '开舵', saochuan: '扫穿',
};

// 开舵 vs 开招：比区已有碰再接第 4 张叫「开舵」，手牌三张 + 别人打出第 4 张叫「开招」
function meldActionLabel(action: Action): string {
  if (action.type === 'kaiduo') return action.fromPeng === false ? '开招' : '开舵';
  return MELD_ACTION_LABEL[action.type] ?? action.type;
}

export const DEFAULT_CONFIG: GameConfig = {
  playerCount: 3,
  oilThreshold: MIN_OIL_THRESHOLD,
  multiWin: false,
  wakeMode: 'up-down',
  selfDrawMode: 'plus-one',
  turnSeconds: 30,
  seed: 1,
};

// 每次出牌 / 响应倒计时：只允许 30 / 60 / 90 秒，默认 30 秒
const TURN_SECOND_OPTIONS = [30, 60, 90];
function normalizeTurnSeconds(v: number | undefined): number {
  return v !== undefined && TURN_SECOND_OPTIONS.includes(v) ? v : 30;
}

function handSize(playerCount: number): number {
  if (playerCount === 4) return 14;
  if (playerCount === 2) return 20;
  return 20; // 默认 3 人
}

export function nextSeat(seat: number, count: number): number {
  return (seat + 1) % count;
}

// 抽牌定庄：每位玩家从牌堆顶抽一张，牌面最大者坐庄；
// 若最大牌有平局，则并列者各再抽一张，直到分出唯一最大者。
// 注意：这里只是看牌比大小，抽出的牌随后归还牌堆，不占用本局 80 张牌。
function drawDealer(deck: Card[], playerCount: number): DealerDraw {
  let cursor = 0;
  let contenders = Array.from({ length: playerCount }, (_, seat) => seat);
  const rounds: DealerDraw['rounds'] = [];
  let dealer = contenders[0];
  for (let guard = 0; guard < 10; guard++) {
    if (cursor + contenders.length > deck.length) break;
    const round = contenders.map((seat) => ({ seat, card: deck[cursor++] }));
    rounds.push(round);
    const best = round.reduce((m, e) => (compareCardValue(e.card, m.card) > 0 ? e : m));
    const tied = round.filter((e) => compareCardValue(e.card, best.card) === 0);
    if (tied.length === 1) {
      dealer = tied[0].seat;
      break;
    }
    // 平局：只让并列者重抽
    contenders = tied.map((e) => e.seat);
    dealer = contenders[0];
  }
  return { dealer, rounds };
}

// 起手同牌不可拆（D-030）：
//   - 三张同牌：发牌后自动成坎（盖）放进比区，这三张不在手牌里，不会被拆开打出去；
//   - 四张同牌：直接留在手上（不自动扫穿、不进比区），整组锁住：
//     不能拆开打、不能拆成将、不能拿去吃 / 下火；胡牌拆解时整组算一个扫穿。
function autoFormInitialMelds(cards: Card[]): { hand: Card[]; melds: Meld[] } {
  const melds: Meld[] = [];
  const used = new Set<string>();
  for (const arr of lockedSameGroups(cards).values()) {
    if (arr.length === 3) {
      melds.push({ type: 'kan', cards: sortHand(arr), concealed: true });
      for (const c of arr) used.add(c.id);
    }
    // 四张同牌：留在手上（玩家自己决定什么时候亮 / 扫穿），不进比区
  }
  return { hand: sortHand(cards.filter((c) => !used.has(c.id))), melds };
}

// opts.fixedDealer：指定庄家（开局/荒庄时由抽牌定庄；连庄时直接沿用上局胡家）
export function createGame(
  config: Partial<GameConfig> = {},
  opts: { fixedDealer?: number } = {},
): GameState {
  const raw: GameConfig = { ...DEFAULT_CONFIG, ...config };
  const cfg: GameConfig = {
    ...raw,
    // 起胡油数最少 10 油，低于下限一律按 10 处理
    oilThreshold: Math.max(MIN_OIL_THRESHOLD, Math.floor(raw.oilThreshold)),
    turnSeconds: normalizeTurnSeconds(raw.turnSeconds),
  };
  // 整副 80 张先洗一次：定庄时从这 80 张里抽牌比大小
  const drawDeck = shuffle(buildDeck(), cfg.seed >>> 0);
  const dealerDraw = opts.fixedDealer === undefined
    ? drawDealer(drawDeck.deck, cfg.playerCount)
    : undefined;
  const dealer = dealerDraw ? dealerDraw.dealer : opts.fixedDealer!;

  // 抽完定庄后，80 张牌全部放回、重新洗牌，再开始发牌
  const { deck: shuffled, state: rngState } = shuffle(buildDeck(), drawDeck.state);

  const players: PlayerState[] = [];
  const chongduoFromStart: number[] = [];
  let cursor = 0;
  const dealCount = handSize(cfg.playerCount);
  for (let seat = 0; seat < cfg.playerCount; seat++) {
    const count = dealCount + (seat === dealer ? 1 : 0); // 庄家多一张（挡底）
    const dealt = shuffled.slice(cursor, cursor + count);
    cursor += count;
    const { hand, melds } = autoFormInitialMelds(dealt);
    // 起手自带重舵：起手就有 ≥2 组四张同牌（四张同牌按 D-031 留在手上）——
    // 这类玩家照常打牌，只有听牌时才免弃牌（D-037）
    const fourKindGroups = [...lockedSameGroups(dealt).values()].filter((g) => g.length === 4);
    if (fourKindGroups.length >= 2) chongduoFromStart.push(seat);
    players.push({
      seat,
      hand,
      melds,
      online: true,
      isHost: seat === 0,
      isDealer: seat === dealer,
    });
  }

  return {
    version: 0,
    phase: 'discard',
    config: cfg,
    rngState,
    players,
    dealerDraw,
    wall: shuffled.slice(cursor),
    discards: [],
    lastDraw: undefined,
    currentSeat: dealer,
    pendingResponses: [],
    passedSeats: [],
    log: [],
    round: 1,
    chongduoFromStart,
  };
}

// 仅 lobby 阶段可改配置（D-006）
export function setConfig(state: GameState, patch: Partial<GameConfig>): GameState {
  if (state.phase !== 'lobby') return state;
  const next = { ...state.config, ...patch };
  // 起胡油数最少 10 油
  next.oilThreshold = Math.max(MIN_OIL_THRESHOLD, Math.floor(next.oilThreshold));
  next.turnSeconds = normalizeTurnSeconds(next.turnSeconds);
  return { ...state, config: next };
}

function drawOne(state: GameState): ApplyResult {
  if (state.wall.length === 0) {
    return { state: { ...state, phase: 'game-over' }, events: [{ type: 'draw-game', text: '荒牌' }] };
  }
  const wall = state.wall.slice();
  const card = wall.shift()!;
  // 桂林规则（D-074）：除起手发牌外，摸到的牌绝不入手牌，单独放在摸牌区等待后续处理
  return {
    state: { ...state, wall, phase: 'discard', lastDraw: { seat: state.currentSeat, card }, rngState: state.rngState },
    events: [{ type: 'draw', seat: state.currentSeat, text: '摸牌' }],
  };
}

// 四张同牌组数：比区里已亮 / 已盖的四张比（开舵 / 扫穿）+ 手上锁住的四张同牌组
// （D-031：起手四张同牌留在手上整组锁定，胡牌时整组算一个扫穿，所以同样是一组四张）
function fourKindGroupCount(player: PlayerState): number {
  const onTable = player.melds.filter((m) => m.cards.length === 4
    && m.cards.every((c) => sameCard(c, m.cards[0]))).length;
  const inHand = [...lockedSameGroups(player.hand).values()].filter((g) => g.length === 4).length;
  return onTable + inHand;
}

// 重舵（D-037）：四张同牌组 ≥2 组（比区的开舵 / 扫穿，加手上锁住的四张同牌组）。
// 桂林规则「任何吃碰等动作后都要打牌，重舵情况除外（即开舵、扫穿两次及以上）」。
function isChongduo(player: PlayerState): boolean {
  return fourKindGroupCount(player) >= 2;
}

// 听牌：手牌（含比区油数）再加某一张牌即可胡。用于起手自带重舵者的免弃牌判定。
function isTenpai(state: GameState, seat: number): boolean {
  const player = state.players[seat];
  // 对齐 4 张同牌锁组：逐一试探 20 种牌面各一张，加进手牌能否成胡
  for (const cs of ['lower', 'upper'] as const) {
    for (let r = 1; r <= 10; r++) {
      const probe: Card = {
        id: `__tenpai_${cs}_${r}`, case: cs, rank: r as Rank, color: colorOf(r as Rank),
      };
      if (checkWin({ ...player, hand: [...player.hand, probe] }, state.config).canWin) return true;
    }
  }
  return false;
}

// 做完比动作后是否免弃牌（重舵免打，D-037 / D-077，issue #13）：
//  - 起手自带重舵（chongduoFromStart）：照常打牌，仅当听牌时才免打；
//  - 其余情况，仅当**本次动作新增了一组四张同牌**（开舵 / 开招 / 扫穿）且完成后达成重舵时免打；
//    重舵已经形成之后，再做碰 / 吃 / 扫 / 坎这些三张比仍须照常打牌。
function shouldSkipDiscardAfterMeld(before: GameState, after: GameState, seat: number): boolean {
  const player = after.players[seat];
  if (!isChongduo(player)) return false;
  if (before.chongduoFromStart?.includes(seat) || after.chongduoFromStart?.includes(seat)) {
    return isTenpai(after, seat);
  }
  return fourKindGroupCount(player) > fourKindGroupCount(before.players[seat]);
}

// 手牌里除摸到的牌外，与目标同牌面的张数
function matchesExcluding(hand: Card[], target: Card, excludeId?: string): Card[] {
  return hand.filter((c) => sameCard(c, target) && c.id !== excludeId);
}

// 比区里「整组同牌面」的比（碰 / 坎 / 开舵 / 扫穿）：
// 组内至少 3 张与 target 同牌面、且整组都是这个牌面，才能接上第四张
// （盖的接盖成扫穿、亮的接亮成开舵）；像「一二三」这种混合比不能接。
function sameFaceMeld(melds: Meld[], target: Card): Meld | undefined {
  return melds.find((m) => {
    const sameFace = m.cards.filter((c) => sameCard(c, target));
    return sameFace.length >= 3 && sameFace.length === m.cards.length;
  });
}

// 摸牌后的强制比（扫 / 扫穿 / 开舵）：
// - 比区已有同牌面的比（碰=亮 / 扫=盖）又摸到第四张 → 盖着接成扫穿、亮着接成开舵
// - 手牌（含刚摸的）凑够三张同牌 → 扫（盖）；凑够四张 → 扫穿（盖）
// 强制动作一旦成立就只剩这一个选项：不能打牌（也就不能把这张牌打出去让别人碰），
// 优先级高于碰 —— 见 D-029；同牌组不可拆开（手上有三张以上同牌就必须整组成比）—— 见 D-030
function forcedMeldAction(state: GameState, seat: number): Action | null {
  const player = state.players[seat];
  if (!player) return null;
  const drawn = state.lastDraw?.seat === seat ? state.lastDraw.card : undefined;
  if (drawn) {
    const sameMeld = sameFaceMeld(player.melds, drawn);
    if (sameMeld) {
      // 比区已有同牌面的比：盖的（扫）接成扫穿，亮的（碰）接成开舵
      return sameMeld.concealed
        ? { type: 'saochuan', seat, cardId: drawn.id }
        : { type: 'kaiduo', seat, cardId: drawn.id, fromPeng: true };
    }
  }
  // 摸到的牌不入手牌（D-074）：与手牌合算同牌组，判断本次摸牌是否补足扫 / 扫穿
  const groups = [...lockedSameGroups(drawn ? sortHand([...player.hand, drawn]) : player.hand).values()];
  if (drawn) {
    // 本次摸到的牌补足了这一组：立刻成比（摸到第四张 → 扫穿，摸到第三张 → 坎）
    for (const arr of groups) {
      if (!arr.some((c) => c.id === drawn.id)) continue;
      if (arr.length >= 4) return { type: 'saochuan', seat, cardId: drawn.id };
      // 忍碰（或摸到「二」补足三张）→ 过扫 / 臭偎：盖两张、翻一张（D-076）
      if (arr.length === 3) {
        return {
          type: 'kan', seat, cardId: drawn.id,
          ...(isGuosaoDraw(state, seat, drawn) ? { guosao: true } : {}),
        };
      }
    }
  }
  // 手上已经有三张同牌：整组成坎（不能拆开）
  for (const arr of lockedSameGroups(player.hand).values()) {
    if (arr.length === 3) return { type: 'kan', seat, cardId: arr[0].id };
  }
  // 起手带来的四张同牌留在手上（不自动扫穿），可以一直拿着；
  // 但手上只剩锁住的同牌组（一张都打不出去）时必须整组成比，否则这一手无法继续
  const locked = lockedCardIds(player.hand);
  if (player.hand.length > 0 && player.hand.every((c) => locked.has(c.id))) {
    for (const arr of groups) {
      if (arr.length >= 4) return { type: 'saochuan', seat, cardId: arr[0].id };
    }
  }
  return null;
}

// 自摸比（扫 / 扫穿 / 开舵）落到玩家身上：把手上这几张整组取出；比区已有同牌面比时，
// 摸到的第四张接成四张并接替原比。applyAction 执行比与 legalActions 试算「不开舵也能胡」共用（D-047）。
function applySelfMeld(
  player: PlayerState,
  action: Action,
  target: Card,
): { hand: Card[]; melds: Meld[]; meld: Meld; consumed?: Meld } {
  // D-074：摸到的牌不入手牌，成比时临时并入计算，再从手牌中扣除用到的张
  const pool = player.hand.some((c) => c.id === target.id)
    ? player.hand
    : sortHand([...player.hand, target]);
  const type = (action.type === 'saochuan' || action.type === 'kaiduo' ? action.type : 'kan') as Meld['type'];
  const count = type === 'saochuan' || type === 'kaiduo' ? 4 : 3;
  const consumed = sameFaceMeld(player.melds, target);
  const guosaoMeta = action.guosao ? { guosao: true, revealedCardId: target.id } : {};
  const meld: Meld = consumed
    ? {
      type,
      cards: sortHand([...consumed.cards, target]),
      concealed: consumed.concealed,
      claimedId: target.id,
      ...(consumed.type === 'peng' ? { fromPeng: true } : {}),
      ...guosaoMeta,
    }
    : {
      type,
      cards: pool.filter((c) => sameCard(c, target)).slice(0, count),
      concealed: type !== 'kaiduo',
      claimedId: target.id,
      ...guosaoMeta,
    };
  const used = new Set(meld.cards.map((c) => c.id));
  return {
    hand: sortHand(player.hand.filter((c) => !used.has(c.id))),
    melds: [...player.melds.filter((m) => m !== consumed), meld],
    meld,
    consumed,
  };
}

// 试算强制比并入后的玩家手牌，用于判断能否「不开舵直接胡」（D-047）
function previewSelfMeld(player: PlayerState, forced: Action, drawn?: Card): PlayerState | null {
  const target = player.hand.find((c) => c.id === forced.cardId) ?? drawn;
  if (!target) return null;
  const next = applySelfMeld(player, forced, target);
  return { ...player, hand: next.hand, melds: next.melds };
}

export function legalActions(state: GameState, seat: number): Action[] {
  const player = state.players[seat];
  if (!player) return [];

  // 摸牌决策（D-074）：摸到的牌单独放在 lastDraw，绝不入手牌。
  // 第一看自己能不能胡 / 扫（坎 / 扫穿 / 开舵）；不扫则亮牌给其他玩家碰 / 开招 / 胡。
  if (state.phase === 'discard' && state.lastDraw?.seat === seat) {
    const drawn = state.lastDraw.card;
    const withDrawn = sortHand([...player.hand, drawn]);
    // 有胡必胡，胡优先于强制扫（D-047）：不入手牌 ≠ 不能胡牌
    if (checkWin({ ...player, hand: withDrawn }, state.config).canWin) {
      return [{ type: 'hu', seat, cardId: drawn.id }];
    }
    const forced = forcedMeldAction(state, seat);
    if (forced) {
      const preview = previewSelfMeld(player, forced, drawn);
      if (preview && checkWin(preview, state.config).canWin) {
        return [{ type: 'hu', seat, cardId: drawn.id }];
      }
      return [forced];
    }
    return [{ type: 'reveal', seat, cardId: drawn.id }];
  }

  // 摸牌亮出后，其他玩家可胡（按自摸结算）/ 开招 / 碰 / 过（D-074）
  if (state.phase === 'draw-response' && state.lastDraw) {
    const target = state.lastDraw.card;
    if (seat === state.lastDraw.seat || (state.passedSeats ?? []).includes(seat)) return [];
    const withTarget = sortHand([...player.hand, target]);
    if (checkWin({ ...player, hand: withTarget }, state.config).canWin) {
      return [{ type: 'hu', seat, cardId: target.id }];
    }
    const sameAll = matchingInHand(player.hand, target);
    // 手里已有三张同牌 + 别人摸出第四张 → 必须开招
    if (sameAll.length >= 3) {
      return [{ type: 'kaiduo', seat, cardId: target.id, fromPeng: false }];
    }
    const actions: Action[] = [];
    // 臭牌不能再碰（D-076）
    if (sameAll.length >= 2 && canPengFace(state, seat, target)) {
      actions.push({ type: 'peng', seat, cardId: target.id });
    }
    actions.push({ type: 'pass', seat });
    return actions;
  }

  // 其他家都不要，最后轮到摸牌者自己：可吃，不吃则直接弃掉摸到的牌（D-074）
  if (state.phase === 'draw-claim' && state.lastDraw?.seat === seat) {
    const drawn = state.lastDraw.card;
    const actions: Action[] = [];
    // 臭牌 / 自己打过的牌不能再吃（D-076）
    for (const m of canChiFace(state, seat, drawn) ? chiOptions(player.hand, drawn) : []) {
      actions.push({
        type: 'chi', seat, cardId: drawn.id,
        cardIds: m.cards.filter((c) => c.id !== drawn.id).map((c) => c.id),
        meldType: m.type,
      });
    }
    actions.push({ type: 'discard', seat, cardId: drawn.id });
    return actions;
  }

  // 吃 / 碰 / 扫 / 开招之后，由做动作的人从手牌打出一张
  if (state.phase === 'discard') {
    if (state.currentSeat !== seat) return [];
    // 手牌全部成比（手里一张牌都没有了）：无 4 张比时 7 组三张比全成比即可胡（D-066）；
    // 若仍有 4 张比缺将则不构成胡牌，改为摸一张继续（避免无牌可打）。
    if (player.hand.length === 0) {
      if (checkWin(player, state.config).canWin) return [{ type: 'hu', seat, cardId: '' }];
      return [{ type: 'draw', seat }];
    }
    if (checkWin(player, state.config).canWin) {
      return [{ type: 'hu', seat, cardId: '' }];
    }
    // 手上已有三张同牌：整组成坎（不能拆开，D-030）；只剩锁住的同牌组时整组成扫穿
    for (const arr of lockedSameGroups(player.hand).values()) {
      if (arr.length === 3) return [{ type: 'kan', seat, cardId: arr[0].id }];
    }
    const handLocked = lockedCardIds(player.hand);
    if (player.hand.length > 0 && player.hand.every((c) => handLocked.has(c.id))) {
      for (const arr of lockedSameGroups(player.hand).values()) {
        if (arr.length >= 4) return [{ type: 'saochuan', seat, cardId: arr[0].id }];
      }
    }
    // 打牌：同牌 ≥3 张的组不可拆开（D-030），这一组不能单独打出去
    const locked = lockedCardIds(player.hand);
    const actions: Action[] = [];
    for (const card of player.hand) {
      if (locked.has(card.id)) continue;
      actions.push({ type: 'discard', seat, cardId: card.id });
    }
    return actions;
  }

  if (state.phase === 'response' && state.lastDiscard) {
    const target = state.lastDiscard.card;
    if (state.lastDiscard.seat === seat) return [];
    // 本次弃牌已经过牌的座位不能再响应（也不能重复过牌）
    if (state.passedSeats?.includes(seat)) return [];
    const sameAll = matchingInHand(player.hand, target); // 手牌中同牌面张数
    // 有胡必胡，且胡优先于强制比（D-047）：能胡时只给「胡」，不给过 / 吃 / 强制比
    if (checkWin({ ...player, hand: [...player.hand, target] }, state.config).canWin) {
      return [{ type: 'hu', seat, cardId: target.id }];
    }
    // 扫穿 / 开舵 / 开招是强制动作：能做就必须做，不能过、不能吃、不能碰，内核只给这一个选项。
    // 比区已有同牌面比时，这张弃牌接上去：盖的（坎 / 扫穿）接盖成扫穿、亮的（碰）接亮成开舵
    const sameMeld = sameFaceMeld(player.melds, target);
    if (sameMeld) {
      return [{
        type: sameMeld.concealed ? 'saochuan' : 'kaiduo',
        seat,
        cardId: target.id,
        ...(sameMeld.concealed ? {} : { fromPeng: true }),
      }];
    }
    if (sameAll.length >= 3) {
      // 手牌有三张同牌 + 别人打出第 4 张 → 开招（四张同牌亮出，不是开舵），此时不提供碰
      return [{ type: 'kaiduo', seat, cardId: target.id, fromPeng: false }];
    }
    const actions: Action[] = [];
    if (sameAll.length >= 2 && canPengFace(state, seat, target)) {
      actions.push({ type: 'peng', seat, cardId: target.id });
    }
    if (nextSeat(state.lastDiscard.seat, state.config.playerCount) === seat
      && canChiFace(state, seat, target)) {
      for (const m of chiOptions(player.hand, target)) {
        actions.push({
          type: 'chi', seat, cardId: target.id,
          cardIds: m.cards.filter((c) => c.id !== target.id).map((c) => c.id),
          meldType: m.type,
        });
      }
    }
    actions.push({ type: 'pass', seat });
    return actions;
  }

  return [];
}

function removeCards(hand: Card[], ids: string[]): Card[] {
  const set = new Set(ids);
  return hand.filter((c) => !set.has(c.id));
}

function commitClaim(
  state: GameState,
  action: Action,
  meld: Meld,
  target: Card,
  extraMelds: Meld[] = [],
  consumed?: Meld,
): ApplyResult {
  const allMelds = [meld, ...extraMelds];
  const usedIds = allMelds.flatMap((m) => m.cards.map((c) => c.id));
  const players = state.players.map((p) =>
    p.seat === action.seat
      ? {
        ...p,
        hand: sortHand(removeCards(p.hand, usedIds)),
        // consumed：比区原有的同牌面比被新比接替（如坎接第四张成扫穿）
        melds: consumed
          ? [...p.melds.filter((m) => m !== consumed), ...allMelds]
          : [...p.melds, ...allMelds],
      }
      : p,
  );
  void target;
  const xiahuoText = extraMelds.length ? ` · 下火 ${extraMelds.length} 组` : '';
  const nextState: GameState = {
    ...state,
    players,
    discards: state.discards.filter((d) => d.card.id !== action.cardId),
    lastDiscard: undefined,
    lastDraw: undefined,
    phase: 'discard',
    currentSeat: action.seat,
    pendingResponses: [],
    passedSeats: [],
  };
  const meldEvent = {
    type: action.type, seat: action.seat,
    text: `座位 ${action.seat} ${meldActionLabel(action)}${xiahuoText}`,
  };
  // 重舵免弃牌：响应比动作新增四张比并形成重舵时，跳过打牌，下家直接摸牌（D-037 / D-077）
  if (shouldSkipDiscardAfterMeld(state, nextState, action.seat)) {
    const advanced = skipToNextDraw(nextState, action.seat);
    return {
      state: advanced.state,
      events: [meldEvent, { type: 'chongduo', seat: action.seat, text: '重舵免打 · 下家直接摸牌' }, ...advanced.events],
    };
  }
  return { state: nextState, events: [meldEvent] };
}

// 响应阶段是否已经没有「还能响应（碰/吃/胡 等，不含过）且尚未表态」的座位：
// 若没有，本轮响应结束 —— 弃牌留在出牌区（弃牌），由出牌者的下家摸牌；返回推进后的结果，否则返回 null
function advanceIfResponseOver(state: GameState): ApplyResult | null {
  if (state.phase !== 'response' || !state.lastDiscard) return null;
  const passed = state.passedSeats ?? [];
  const stillCanClaim = state.players.some(
    (p) => p.seat !== state.lastDiscard!.seat
      && !passed.includes(p.seat)
      && legalActions(state, p.seat).some((a) => a.type !== 'pass'),
  );
  if (stillCanClaim) return null;
  const drawer = nextSeat(state.lastDiscard.seat, state.config.playerCount);
  return drawOne({
    ...state,
    currentSeat: drawer,
    phase: 'draw',
    lastDiscard: undefined,
    passedSeats: [],
  });
}

// 摸牌亮出后的响应是否已经结束：所有其他家都无胡 / 开招 / 碰（或已表态过）→
// 回到摸牌者自己的「吃 / 直接弃掉摸到的牌」阶段（D-074）
function advanceIfDrawResponseOver(state: GameState): ApplyResult | null {
  if (state.phase !== 'draw-response' || !state.lastDraw) return null;
  const passed = state.passedSeats ?? [];
  const stillCanClaim = state.players.some(
    (p) => p.seat !== state.lastDraw!.seat
      && !passed.includes(p.seat)
      && legalActions(state, p.seat).some((a) => a.type !== 'pass'),
  );
  if (stillCanClaim) return null;
  return { state: { ...state, phase: 'draw-claim', passedSeats: [] }, events: [] };
}

// 重舵免弃牌（D-037）：比动作后若形成重舵，跳过打牌，直接由该玩家的下家摸牌。
// 在「比动作已完成、本应进入 discard」的状态上调用；返回推进后的结果。
function skipToNextDraw(state: GameState, seat: number): ApplyResult {
  const drawer = nextSeat(seat, state.config.playerCount);
  return drawOne({
    ...state,
    currentSeat: drawer,
    phase: 'draw',
    lastDraw: undefined,
    passedSeats: [],
  });
}

function settleWin(state: GameState, winner: number, winType: 'self-draw' | 'discard'): ApplyResult {
  const player = state.players[winner];
  // 胡牌张不在胡家手里时（响应别人弃牌 / 胡摸到的亮牌），临时并入手牌做胡型与油数判定；
  // D-074：摸到的牌本身不进 hand，但在胡牌判定里作为第 21 张牌参与
  const discardCard = state.lastDiscard?.card;
  const drawCard = state.lastDraw?.card;
  const responseWin = state.phase === 'response' && !!discardCard;
  const drawWin = !!drawCard && (state.phase === 'draw-response'
    || (state.phase === 'discard' && state.lastDraw?.seat === winner));
  let checkPlayer = responseWin && discardCard
    ? { ...player, hand: [...player.hand, discardCard] }
    : drawWin && drawCard
      ? { ...player, hand: [...player.hand, drawCard] }
      : player;
  // D-047 / D-074：摸到的牌本该成强制扫 / 扫穿 / 开舵，但胡优先，可不开舵直接胡；
  // 结算时把它并入临时比区照算油数，不改动 state（摸牌仍只在 lastDraw，避免重复计数）
  if (drawWin && drawCard && state.lastDraw?.seat === winner) {
    const forced = forcedMeldAction(state, winner);
    // 仅当强制比的目标正是摸到的这张牌（摸牌补足了扫 / 扫穿 / 开舵）才并入；
    // 手上原有的三张同牌坎与摸牌无关，不能在这里误并入（会把摸牌错误地塞进比区）
    if (forced && forced.cardId === drawCard.id) {
      const merged = applySelfMeld(checkPlayer, forced, drawCard);
      checkPlayer = { ...checkPlayer, hand: merged.hand, melds: merged.melds };
    }
  }
  const check = checkWin(checkPlayer, state.config);
  // 翻醒：从牌墙剩余牌中翻一张（不改变手牌）；
  // 若牌墙已空（最后一张牌被摸走即自摸胡，无牌可翻），醒牌就是最后一张摸出来的牌
  const wall = state.wall.slice();
  const drawnCard = drawCard
    ?? (state.lastDiscard?.fromDraw ? discardCard : undefined);
  const lastDrawn = winType === 'self-draw' ? drawnCard : undefined;
  const wakeCard = wall.shift() ?? lastDrawn;
  const wake = wakeCard
    ? applyWake(checkPlayer, wakeCard, wall, state.config)
    : { wakeCards: [], wakeOil: 0, wall, wakeRounds: [] };
  const totalOil = check.oil + wake.wakeOil;
  // 结算按「子」：油数先折子（每 5 油 = 1 子，逢 5 进 1，10 油起胡对应 1 子）；
  // 翻醒每张 +1 子（+5 胡）；自摸默认 +1 子、可开局配置为自摸翻倍（每家按总子数 ×2 付）；点炮由放炮者按双倍赔付
  const baseDuo = toDuo(check.oil);
  const wakeDuo = wake.wakeOil / 5;
  const totalDuo = toDuo(totalOil);
  const selfDrawMode = state.config.selfDrawMode === 'double' ? 'double' : 'plus-one';
  const isSelfDraw = winType === 'self-draw';
  const selfDrawDuo = isSelfDraw ? (selfDrawMode === 'double' ? totalDuo : 1) : 0;
  const settleDuo = isSelfDraw && selfDrawMode === 'double'
    ? totalDuo * 2
    : totalDuo + selfDrawDuo;
  const multiplier = winType === 'discard' ? 2 : 1;
  const fromSeat = winType === 'discard' ? state.lastDiscard?.seat : undefined;

  const payouts: SettleResult['payouts'] = [];
  for (const p of state.players) {
    if (p.seat === winner) continue;
    if (winType === 'discard' && fromSeat !== undefined && p.seat !== fromSeat) continue;
    payouts.push({ from: p.seat, to: winner, amount: settleDuo * multiplier });
  }

  // 胡牌展示：桌上已有比原样保留，手牌拆解出的比（含一对将）逐组列出
  const tableMelds = checkPlayer.melds.map((m) => ({ ...m, cards: m.cards.slice() }));
  const winningCard = winType === 'discard' ? discardCard : drawnCard;
  const winInfo: WinInfo = {
    winner, winType, fromSeat, baseOil: check.oil,
    wakeOil: wake.wakeOil, totalOil, totalDuo,
  };
  const result: SettleResult = {
    winner, winType, fromSeat, baseOil: check.oil, wakeOil: wake.wakeOil,
    totalOil, baseDuo, wakeDuo, totalDuo, selfDrawDuo, settleDuo,
    selfDrawMode,
    payouts, wakeCards: wake.wakeCards, wakeRounds: wake.wakeRounds,
    winningCard, tableMelds, handMelds: check.melds,
  };
  return {
    state: {
      ...state,
      phase: 'game-over',
      winInfo,
      settleResult: result,
      wall: wake.wall,
    },
    events: [{
      type: 'hu', seat: winner,
      text: `座位 ${winner} 胡牌：${totalOil} 油 = ${totalDuo} 子`
        + (isSelfDraw
          ? (selfDrawMode === 'double'
            ? `，自摸翻倍 ×2，每家付 ${settleDuo} 子`
            : `，自摸 +1 子，每家付 ${settleDuo} 子`)
          : `，点炮 ×2 = ${settleDuo * 2} 子`),
    }],
  };
}

function applyActionInner(state: GameState, action: Action): ApplyResult {
  const legal = legalActions(state, action.seat);
  const isLegal = legal.some((a) =>
    a.type === action.type
    && a.cardId === action.cardId
    && (a.cardIds ?? []).slice().sort().join(',') === (action.cardIds ?? []).slice().sort().join(','),
  );
  if (!isLegal) return { state, events: [], error: `非法动作: ${action.type}` };

  const next: GameState = { ...state, version: state.version + 1, log: [...state.log, action] };

  switch (action.type) {
    case 'reveal': {
      // 不胡不扫：把摸到的牌亮给其他玩家（碰 / 开招 / 胡 / 过），牌始终不入手牌（D-074）
      const waiting: GameState = { ...next, phase: 'draw-response', passedSeats: [] };
      const revealEvent = { type: 'reveal', seat: action.seat, text: '亮出摸牌' };
      const closed = advanceIfDrawResponseOver(waiting);
      if (closed) return { state: closed.state, events: [revealEvent, ...closed.events] };
      return { state: waiting, events: [revealEvent] };
    }
    case 'discard': {
      const isDrawClaim = state.phase === 'draw-claim' && state.lastDraw?.seat === action.seat;
      // D-074：不吃则直接弃掉刚摸到的那张牌，绝不从手牌改打别的；
      // 其余情形（吃/碰/扫/开招之后）才从手牌打出指定牌
      const card = isDrawClaim
        ? state.lastDraw!.card
        : state.players[action.seat].hand.find((c) => c.id === action.cardId)!;
      // 这张弃牌是否就是出牌者刚从牌墙摸到的牌：是则别人胡它不算放炮，按自摸结算（D-069）
      const fromDraw = isDrawClaim
        || (state.lastDraw?.seat === action.seat && state.lastDraw.card.id === card.id);
      const discardEvent = { type: 'discard', seat: action.seat, text: '出牌' };
      // D-076：摸牌亮出后本可自摸吃却直接弃牌 → 该牌面成为自己的臭牌
      const claimedStale = isDrawClaim && legal.some((a) => a.type === 'chi')
        ? { staleClaimFaces: addStaleFace(next, action.seat, card) }
        : {};
      const afterDiscard: GameState = {
        ...next,
        ...claimedStale,
        players: isDrawClaim
          ? next.players
          : next.players.map((p) =>
              p.seat === action.seat ? { ...p, hand: removeCards(p.hand, [card.id]) } : p,
            ),
        discards: [...next.discards, { seat: action.seat, card }],
        lastDiscard: { seat: action.seat, card, fromDraw },
        lastDraw: undefined,
        phase: 'response',
        passedSeats: [],
      };
      // 没有任何其他家能响应（碰/吃/胡等）时，不必停在响应阶段：直接由下家摸牌，这张牌留在出牌区
      const closed = advanceIfResponseOver(afterDiscard);
      if (closed) return { state: closed.state, events: [discardEvent, ...closed.events] };
      return { state: afterDiscard, events: [discardEvent] };
    }
    case 'hu': {
      if (state.phase === 'discard' || state.phase === 'draw-response') {
        // 摸牌成胡 / 胡别人摸到并亮出的牌（自摸）：摸到的牌仍留在 lastDraw 供结算展示与计分，
        // 绝不复制进手牌或比区（D-074），避免同一张牌重复出现
        return settleWin(next, action.seat, 'self-draw');
      }
      // 胡别人刚摸出并直接打出的牌（明示摸牌）：不算放炮，按自摸结算；胡手牌弃牌才算点炮
      const fromDraw = state.lastDiscard?.fromDraw === true;
      return settleWin(next, action.seat, fromDraw ? 'self-draw' : 'discard');
    }
    case 'peng':
    case 'kan':
    case 'kaiduo':
    case 'saochuan':
    case 'chi': {
      const typeMap: Record<string, Meld['type']> = {
        peng: 'peng', kan: 'kan', kaiduo: 'kaiduo', saochuan: 'saochuan',
      };
      const hand = state.players[action.seat].hand;
      let meld: Meld;
      let fromSeat: number | undefined;
      let xiahuoMelds: Meld[] = [];
      let consumed: Meld | undefined;

      if (state.phase === 'draw-response' && state.lastDraw) {
        // 碰 / 开招别人摸到并亮出的牌（D-074）：牌来自 lastDraw + 自己手牌
        const target = state.lastDraw.card;
        fromSeat = state.lastDraw.seat;
        const count = action.type === 'kaiduo' ? 4 : 3;
        const same = [target, ...matchesExcluding(hand, target).slice(0, count - 1)];
        meld = {
          type: action.type === 'kaiduo' ? 'kaiduo' : 'peng',
          cards: sortHand(same),
          concealed: false,
          fromSeat,
          claimedId: target.id,
          ...(action.type === 'kaiduo' ? { fromPeng: false } : {}),
        };
        return commitClaim(next, action, meld, target);
      }

      if (state.phase === 'response') {
        // 响应弃牌：碰/吃，牌来自弃牌堆 + 手牌
        const target = state.lastDiscard!.card;
        fromSeat = state.lastDiscard!.seat;
        if (action.type === 'chi') {
          const cards = [
            target,
            ...(action.cardIds ?? []).map((id) => hand.find((c) => c.id === id)!),
          ];
          const opt = identifyMelds(cards).find((m) => m.type === action.meldType)!;
          meld = { type: opt.type, cards: opt.cards, concealed: false, fromSeat, claimedId: target.id };
          // 下火（下比）：吃进 target 后，手里其余同牌面的牌若还能组成顺子 / 一二三 / 二七十 / 大小搭，
          // 必须把这些组合一并亮到比区（不能再留在手里）；与吃进牌同牌面的那张记为该比的 claimedId，
          // 界面堆叠时把它放在第一张（视觉上压在最下面：如吃小四后，主比与下火比里的小四都压在最下面）
          const rest = removeCards(hand, opt.cards.map((c) => c.id));
          xiahuoMelds = findXiaohuoMelds(rest, target).map((m) => {
            const claimed = m.cards.find((c) => sameCard(c, target));
            return {
              type: m.type,
              cards: sortHand(m.cards),
              concealed: false,
              xiahuo: true,
              ...(claimed ? { claimedId: claimed.id } : {}),
            };
          });
        } else {
          const count = action.type === 'kaiduo' || action.type === 'saochuan' ? 4 : 3;
          // 比区已有同牌面比（坎 / 扫穿 / 碰 / 开舵）：这张弃牌接上去，原比被新比接替
          // （盖的接盖成扫穿、亮的接亮成开舵）
          const sameMeld = sameFaceMeld(state.players[action.seat].melds, target);
          if (sameMeld) {
            meld = {
              type: typeMap[action.type],
              cards: sortHand([...sameMeld.cards, target]),
              concealed: sameMeld.concealed,
              fromSeat,
              claimedId: target.id,
              ...(sameMeld.type === 'peng' ? { fromPeng: true } : {}),
            };
            consumed = sameMeld;
          } else {
            const same = [target, ...matchesExcluding(hand, target)];
            meld = {
              type: typeMap[action.type],
              cards: same.slice(0, count),
              concealed: action.type === 'kan' || action.type === 'saochuan',
              fromSeat,
              claimedId: target.id,
            };
          }
        }
        return commitClaim(next, action, meld, target, xiahuoMelds, consumed);
      }

      // 摸牌成比（D-074）：牌来自 lastDraw（绝不入手牌）+ 自己手牌。
      // - draw-claim：其他家都不要后，自己决定吃不吃（摸到的牌 + 手里两张成顺子等）
      // - discard（lastDraw 属于自己）：强制扫 / 坎 / 扫穿 / 开舵
      // - discard（无摸牌）：手上三张同牌整组成坎 / 只剩锁组时成扫穿（D-030），牌全部来自手牌
      const target = state.lastDraw?.card
        ?? hand.find((c) => c.id === action.cardId)!;
      const drawnSeat = state.lastDraw?.seat ?? action.seat;
      if (action.type === 'chi') {
        // 自摸吃（问题 #2 / D-074）：刚摸到的牌 + 手里两张牌成顺子 / 一二三 / 二七十 / 大小搭
        const cards = [target, ...(action.cardIds ?? []).map((id) => hand.find((c) => c.id === id)!)];
        const opt = identifyMelds(cards).find((m) => m.type === action.meldType)!;
        meld = {
          type: opt.type, cards: sortHand(opt.cards), concealed: false,
          fromSeat: drawnSeat, claimedId: target.id,
        };
        // 下火：与响应吃一致，手里其余同牌面的牌若还能组成吃的牌型，一并亮到比区
        const rest = removeCards(hand, opt.cards.map((c) => c.id));
        xiahuoMelds = findXiaohuoMelds(rest, target).map((m) => {
          const claimed = m.cards.find((c) => sameCard(c, target));
          return {
            type: m.type,
            cards: sortHand(m.cards),
            concealed: false,
            xiahuo: true,
            ...(claimed ? { claimedId: claimed.id } : {}),
          };
        });
      } else {
        const res = applySelfMeld(state.players[action.seat], action, target);
        meld = res.meld;
        consumed = res.consumed;
      }
      // 自摸成比后仍需打一张牌，回到 discard 阶段（不换人）；下火比一并从手牌移除并亮出
      const usedIds = new Set([meld, ...xiahuoMelds].flatMap((m) => m.cards.map((c) => c.id)));
      const players = next.players.map((p) =>
        p.seat === action.seat
          ? {
              ...p,
              hand: sortHand(hand.filter((c) => !usedIds.has(c.id))),
              melds: [...p.melds.filter((m) => m !== consumed), meld, ...xiahuoMelds],
            }
          : p,
      );
      const nextState: GameState = {
        ...next,
        players,
        phase: 'discard',
        lastDraw: undefined,
        currentSeat: action.seat,
        passedSeats: [],
      };
      const xiahuoText = xiahuoMelds.length ? ` · 下火 ${xiahuoMelds.length} 组` : '';
      const meldEvent = { type: action.type, seat: action.seat, text: `座位 ${action.seat} ${meldActionLabel(action)}${xiahuoText}` };
      // 重舵免弃牌：自摸比动作新增四张比并形成重舵时，跳过打牌，下家直接摸牌（D-037 / D-077）
      if (shouldSkipDiscardAfterMeld(state, nextState, action.seat)) {
        const advanced = skipToNextDraw(nextState, action.seat);
        return {
          state: advanced.state,
          events: [meldEvent, { type: 'chongduo', seat: action.seat, text: '重舵免打 · 下家直接摸牌' }, ...advanced.events],
        };
      }
      return { state: nextState, events: [meldEvent] };
    }
    case 'pass': {
      // 某一家「过」只表示这一家放弃本次弃牌，不等于整轮响应结束：
      // 若还有别的家能响应（如别人要碰、下家要吃），响应阶段继续等他们表态；
      // 所有能响应的座位都过了（或已碰/吃/胡）才由出牌者的下家摸牌，弃牌留在出牌区
      const passedSeats = [...new Set([...(state.passedSeats ?? []), action.seat])];
      // D-076：本来可以吃或碰却「过」→ 臭牌；本来可以碰却「过」→ 忍碰（日后自摸第三张成过扫/臭偎）
      const target = state.phase === 'draw-response' ? state.lastDraw?.card : state.lastDiscard?.card;
      const hadChi = legal.some((a) => a.type === 'chi');
      const hadPeng = legal.some((a) => a.type === 'peng');
      const restrictionState = target
        ? {
          ...(hadChi || hadPeng ? { staleClaimFaces: addStaleFace(next, action.seat, target) } : {}),
          ...(hadPeng ? { passedPengFaces: addPassedPengFace(next, action.seat, target) } : {}),
        }
        : {};
      const waiting: GameState = { ...next, ...restrictionState, passedSeats };
      const passEvent = { type: 'pass', seat: action.seat, text: '过' };
      const closed = state.phase === 'draw-response'
        ? advanceIfDrawResponseOver(waiting)
        : advanceIfResponseOver(waiting);
      if (closed) return { state: closed.state, events: [passEvent, ...closed.events] };
      return { state: waiting, events: [passEvent] };
    }
    case 'draw': {
      return drawOne(next);
    }
    default:
      return { state, events: [], error: `未知动作: ${action.type}` };
  }
}

// 过扫 / 臭偎（盖二翻一）成比后，清掉该座位这个牌面的忍碰记录
export function applyAction(state: GameState, action: Action): ApplyResult {
  const result = applyActionInner(state, action);
  if (result.error || !action.guosao) return result;
  const drawn = state.lastDraw?.card;
  return drawn
    ? { ...result, state: { ...result.state, passedPengFaces: clearPassedPengFace(result.state, action.seat, drawn) } }
    : result;
}

export function stateHash(state: GameState): string {
  const parts = [
    state.version, state.phase, state.currentSeat, state.rngState,
    state.wall.map((c) => c.id).join('|'),
    state.players.map((p) =>
      `${p.seat}:${p.hand.map((c) => c.id).join(',')}:${p.melds.map((m) => m.type + m.cards.map((c) => c.id).join('')).join(';')}`,
    ).join('|'),
    state.discards.map((d) => d.card.id).join('|'),
    state.lastDraw ? `${state.lastDraw.seat}:${state.lastDraw.card.id}` : '',
    state.lastDiscard ? `${state.lastDiscard.seat}:${state.lastDiscard.card.id}` : '',
    (state.passedSeats ?? []).join(','),
    JSON.stringify(state.staleClaimFaces ?? {}),
    JSON.stringify(state.passedPengFaces ?? {}),
  ];
  let h = 2166136261;
  const s = parts.join('#');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export { sumOil, resolveMultiWin };
