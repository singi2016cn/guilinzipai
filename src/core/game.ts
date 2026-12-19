import type {
  Action, ApplyResult, Card, DealerDraw, GameConfig, GameState,
  Meld, PlayerState, SettleResult, WinInfo,
} from './types';
import { buildDeck, shuffle, sortHand, sameCard, compareCardValue } from './cards';
import {
  chiOptions, findXiaohuoMelds, identifyMelds, lockedCardIds, lockedSameGroups,
  matchingInHand, sumOil, toDuo,
} from './melds';
import { applyWake, checkWin, resolveMultiWin } from './winning';

// 起胡门槛下限：跑胡子最少 10 油起胡
export const MIN_OIL_THRESHOLD = 10;

// 动作的中文名（事件提示用）
const MELD_ACTION_LABEL: Record<string, string> = {
  chi: '吃', peng: '碰', kan: '扫', kaiduo: '开舵', saochuan: '扫穿',
};

export const DEFAULT_CONFIG: GameConfig = {
  playerCount: 3,
  oilThreshold: MIN_OIL_THRESHOLD,
  multiWin: false,
  wakeMode: 'up-down',
  selfDrawMode: 'plus-one',
  seed: 1,
};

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
//   - 三张同牌：发牌后自动成坎（盖）放进门子区，这三张不在手牌里，不会被拆开打出去；
//   - 四张同牌：直接留在手上（不自动扫穿、不进门子区），整组锁住：
//     不能拆开打、不能拆成将、不能拿去吃 / 下火；胡牌拆解时整组算一个扫穿。
function autoFormInitialMelds(cards: Card[]): { hand: Card[]; melds: Meld[] } {
  const melds: Meld[] = [];
  const used = new Set<string>();
  for (const arr of lockedSameGroups(cards).values()) {
    if (arr.length === 3) {
      melds.push({ type: 'kan', cards: sortHand(arr), concealed: true });
      for (const c of arr) used.add(c.id);
    }
    // 四张同牌：留在手上（玩家自己决定什么时候亮 / 扫穿），不进门子区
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
    // 起胡数最少 10 油，低于下限一律按 10 处理
    oilThreshold: Math.max(MIN_OIL_THRESHOLD, Math.floor(raw.oilThreshold)),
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
  let cursor = 0;
  const dealCount = handSize(cfg.playerCount);
  for (let seat = 0; seat < cfg.playerCount; seat++) {
    const count = dealCount + (seat === dealer ? 1 : 0); // 庄家多一张（挡底）
    const dealt = shuffled.slice(cursor, cursor + count);
    cursor += count;
    const { hand, melds } = autoFormInitialMelds(dealt);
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
  };
}

// 仅 lobby 阶段可改配置（D-006）
export function setConfig(state: GameState, patch: Partial<GameConfig>): GameState {
  if (state.phase !== 'lobby') return state;
  const next = { ...state.config, ...patch };
  // 起胡数最少 10 油
  next.oilThreshold = Math.max(MIN_OIL_THRESHOLD, Math.floor(next.oilThreshold));
  return { ...state, config: next };
}

function drawOne(state: GameState): ApplyResult {
  if (state.wall.length === 0) {
    return { state: { ...state, phase: 'game-over' }, events: [{ type: 'draw-game', text: '荒牌' }] };
  }
  const wall = state.wall.slice();
  const card = wall.shift()!;
  const players = state.players.map((p) =>
    p.seat === state.currentSeat ? { ...p, hand: sortHand([...p.hand, card]) } : p,
  );
  return {
    state: { ...state, players, wall, phase: 'discard', lastDraw: { seat: state.currentSeat, card }, rngState: state.rngState },
    events: [{ type: 'draw', seat: state.currentSeat, text: '摸牌' }],
  };
}

// 手牌里除摸到的牌外，与目标同牌面的张数
function matchesExcluding(hand: Card[], target: Card, excludeId?: string): Card[] {
  return hand.filter((c) => sameCard(c, target) && c.id !== excludeId);
}

// 门子区里「整组同牌面」的门子（碰 / 坎 / 开舵 / 扫穿）：
// 组内至少 3 张与 target 同牌面、且整组都是这个牌面，才能接上第四张
// （盖的接盖成扫穿、亮的接亮成开舵）；像「一二三」这种混合门子不能接。
function sameFaceMeld(melds: Meld[], target: Card): Meld | undefined {
  return melds.find((m) => {
    const sameFace = m.cards.filter((c) => sameCard(c, target));
    return sameFace.length >= 3 && sameFace.length === m.cards.length;
  });
}

// 摸牌后的强制门子（扫 / 扫穿 / 开舵）：
// - 门子区已有同牌面的门子（碰=亮 / 扫=盖）又摸到第四张 → 盖着接成扫穿、亮着接成开舵
// - 手牌（含刚摸的）凑够三张同牌 → 扫（盖）；凑够四张 → 扫穿（盖）
// 强制动作一旦成立就只剩这一个选项：不能打牌（也就不能把这张牌打出去让别人碰），
// 优先级高于碰 —— 见 D-029；同牌组不可拆开（手上有三张以上同牌就必须整组成门子）—— 见 D-030
function forcedMeldAction(state: GameState, seat: number): Action | null {
  const player = state.players[seat];
  if (!player) return null;
  const drawn = state.lastDraw?.seat === seat ? state.lastDraw.card : undefined;
  if (drawn) {
    const sameMeld = sameFaceMeld(player.melds, drawn);
    if (sameMeld) {
      // 门子区已有同牌面的门子：盖的（扫）接成扫穿，亮的（碰）接成开舵
      return sameMeld.concealed
        ? { type: 'saochuan', seat, cardId: drawn.id }
        : { type: 'kaiduo', seat, cardId: drawn.id };
    }
  }
  // 手里已有三张以上同牌：这一组不能拆开，只能整组成门子（D-030）
  const groups = [...lockedSameGroups(player.hand).values()];
  if (drawn) {
    // 本次摸到的牌补足了这一组：立刻成门子（摸到第四张 → 扫穿，摸到第三张 → 坎）
    for (const arr of groups) {
      if (!arr.some((c) => c.id === drawn.id)) continue;
      if (arr.length >= 4) return { type: 'saochuan', seat, cardId: drawn.id };
      if (arr.length === 3) return { type: 'kan', seat, cardId: drawn.id };
    }
  }
  // 手上已经有三张同牌：整组成坎（不能拆开）
  for (const arr of groups) {
    if (arr.length === 3) return { type: 'kan', seat, cardId: arr[0].id };
  }
  // 起手带来的四张同牌留在手上（不自动扫穿），可以一直拿着；
  // 但手上只剩锁住的同牌组（一张都打不出去）时必须整组成门子，否则这一手无法继续
  const locked = lockedCardIds(player.hand);
  if (player.hand.length > 0 && player.hand.every((c) => locked.has(c.id))) {
    for (const arr of groups) {
      if (arr.length >= 4) return { type: 'saochuan', seat, cardId: arr[0].id };
    }
  }
  return null;
}

export function legalActions(state: GameState, seat: number): Action[] {
  const player = state.players[seat];
  if (!player) return [];

  if (state.phase === 'discard') {
    if (state.currentSeat !== seat) return [];
    // 手牌全部成门子（手里一张牌都没有了）：油数够就直接胡；不够则重新摸一张，避免无牌可打
    if (player.hand.length === 0) {
      if (checkWin(player, state.config).canWin) return [{ type: 'hu', seat, cardId: '' }];
      return [{ type: 'draw', seat }];
    }
    const actions: Action[] = [];
    const drawn = state.lastDraw?.seat === seat ? state.lastDraw.card : undefined;
    if (drawn && checkWin(player, state.config).canWin) {
      // 自摸胡（含摸牌后）：有胡必胡
      actions.push({ type: 'hu', seat, cardId: drawn.id });
    }
    // 强制动作：扫 / 扫穿 / 开舵 —— 能做就必须做，不能打牌
    const forced = forcedMeldAction(state, seat);
    if (forced) actions.push(forced);
    // 有胡或有强制门子时都不给打牌选项（强制门子成立就不能把这张牌打出去让别人碰）
    if (actions.length) return actions;
    // 打牌：同牌 ≥3 张的组不可拆开（D-030），这一组不能单独打出去
    const locked = lockedCardIds(player.hand);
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
    const actions: Action[] = [];
    const sameAll = matchingInHand(player.hand, target); // 手牌中同牌面张数
    // 有胡必胡
    if (checkWin({ ...player, hand: [...player.hand, target] }, state.config).canWin) {
      actions.push({ type: 'hu', seat, cardId: target.id });
    }
    // 门子区已有同牌面门子时，这张弃牌接上去：盖的（坎 / 扫穿）接盖成扫穿、亮的（碰 / 开舵）接亮成开舵
    const sameMeld = sameFaceMeld(player.melds, target);
    if (sameMeld) {
      actions.push({
        type: sameMeld.concealed ? 'saochuan' : 'kaiduo',
        seat,
        cardId: target.id,
      });
    } else if (sameAll.length >= 3) {
      // 开舵优先于碰：手牌有三张同牌 → 强制开舵（四张同牌亮出），此时不提供碰
      actions.push({ type: 'kaiduo', seat, cardId: target.id });
    } else if (sameAll.length >= 2) {
      actions.push({ type: 'peng', seat, cardId: target.id });
    }
    if (nextSeat(state.lastDiscard.seat, state.config.playerCount) === seat) {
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
        // consumed：门子区原有的同牌面门子被新门子接替（如坎接第四张成扫穿）
        melds: consumed
          ? [...p.melds.filter((m) => m !== consumed), ...allMelds]
          : [...p.melds, ...allMelds],
      }
      : p,
  );
  void target;
  const xiahuoText = extraMelds.length ? ` · 下火 ${extraMelds.length} 组` : '';
  return {
    state: {
      ...state,
      players,
      discards: state.discards.filter((d) => d.card.id !== action.cardId),
      lastDiscard: undefined,
      phase: 'discard',
      currentSeat: action.seat,
      pendingResponses: [],
      passedSeats: [],
    },
    events: [{
      type: action.type, seat: action.seat,
      text: `座位 ${action.seat} ${MELD_ACTION_LABEL[action.type] ?? action.type}${xiahuoText}`,
    }],
  };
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

function settleWin(state: GameState, winner: number, winType: 'self-draw' | 'discard'): ApplyResult {
  const player = state.players[winner];
  // 点炮胡：把点炮牌并入胡家手牌后再判定与计分；自摸时手牌已含摸到的牌
  const discardCard = state.lastDiscard?.card;
  const checkPlayer = winType === 'discard' && discardCard
    ? { ...player, hand: [...player.hand, discardCard] }
    : player;
  const check = checkWin(checkPlayer, state.config);
  // 翻醒：从牌墙剩余牌中翻一张（不改变手牌）；
  // 若牌墙已空（最后一张牌被摸走即自摸胡，无牌可翻），醒牌就是最后一张摸出来的牌
  const wall = state.wall.slice();
  const lastDrawn = winType === 'self-draw' ? state.lastDraw?.card : undefined;
  const wakeCard = wall.shift() ?? lastDrawn;
  const wake = wakeCard
    ? applyWake(checkPlayer, wakeCard, wall, state.config)
    : { wakeCards: [], wakeOil: 0, wall, wakeRounds: [] };
  const totalOil = check.oil + wake.wakeOil;
  // 结算按「子」（桂林口径，即官方所称的舵）：胡数先折子（每 5 胡 = 1 子，逢 5 进 1，10 胡起胡对应 1 子）；
  // 翻醒每张 +1 子（+5 胡）；自摸默认 +1 子、可开局配置为自摸翻倍（每家按总子数 ×2 付）；点炮由放铳者按双倍赔付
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

  // 胡牌展示：桌上已有门子原样保留，手牌拆解出的门子（含一对将）逐组列出
  const tableMelds = player.melds.map((m) => ({ ...m, cards: m.cards.slice() }));
  const winningCard = winType === 'discard' ? discardCard : state.lastDraw?.card;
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
      text: `座位 ${winner} 胡牌：${totalOil} 胡 = ${totalDuo} 子`
        + (isSelfDraw
          ? (selfDrawMode === 'double'
            ? `，自摸翻倍 ×2，每家付 ${settleDuo} 子`
            : `，自摸 +1 子，每家付 ${settleDuo} 子`)
          : `，点炮 ×2 = ${settleDuo * 2} 子`),
    }],
  };
}

export function applyAction(state: GameState, action: Action): ApplyResult {
  const legal = legalActions(state, action.seat);
  const isLegal = legal.some((a) =>
    a.type === action.type
    && a.cardId === action.cardId
    && (a.cardIds ?? []).slice().sort().join(',') === (action.cardIds ?? []).slice().sort().join(','),
  );
  if (!isLegal) return { state, events: [], error: `非法动作: ${action.type}` };

  const next: GameState = { ...state, version: state.version + 1, log: [...state.log, action] };

  switch (action.type) {
    case 'discard': {
      const card = state.players[action.seat].hand.find((c) => c.id === action.cardId)!;
      const discardEvent = { type: 'discard', seat: action.seat, text: '出牌' };
      const afterDiscard: GameState = {
        ...next,
        players: next.players.map((p) =>
          p.seat === action.seat ? { ...p, hand: removeCards(p.hand, [card.id]) } : p,
        ),
        discards: [...next.discards, { seat: action.seat, card }],
        lastDiscard: { seat: action.seat, card },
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
      return settleWin(next, action.seat, state.phase === 'discard' ? 'self-draw' : 'discard');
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
          // 必须把这些组合一并亮到门子区（不能再留在手里）；与吃进牌同牌面的那张记为该门子的 claimedId，
          // 界面堆叠时把它放在第一张（视觉上压在最下面：如吃小四后，主门子与下火门子里的小四都压在最下面）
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
          // 门子区已有同牌面门子（坎 / 扫穿 / 碰 / 开舵）：这张弃牌接上去，原门子被新门子接替
          // （盖的接盖成扫穿、亮的接亮成开舵）
          const sameMeld = sameFaceMeld(state.players[action.seat].melds, target);
          if (sameMeld) {
            meld = {
              type: typeMap[action.type],
              cards: sortHand([...sameMeld.cards, target]),
              concealed: sameMeld.concealed,
              fromSeat,
              claimedId: target.id,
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

      // 自摸阶段：扫/坎/扫穿/开舵，牌来自手牌（含刚摸的牌）；
      // 门子区已有同牌面的门子时，把摸到的这张接上去：盖的（扫）接盖成扫穿，亮的（碰）接亮成开舵
      const target = hand.find((c) => c.id === action.cardId)
        ?? state.lastDraw?.card
        ?? hand[hand.length - 1];
      const count = action.type === 'saochuan' || action.type === 'kaiduo' ? 4 : 3;
      const same = hand.filter((c) => sameCard(c, target));
      const sameMeld = sameFaceMeld(state.players[action.seat].melds, target);
      if (sameMeld) {
        meld = {
          type: typeMap[action.type],
          cards: sortHand([...sameMeld.cards, target]),
          concealed: sameMeld.concealed,
          claimedId: target.id,
        };
        consumed = sameMeld;
      } else {
        meld = {
          type: typeMap[action.type],
          cards: same.slice(0, count),
          concealed: action.type === 'kan' || action.type === 'saochuan',
          claimedId: target.id,
        };
      }
      // 自摸成门子后仍需打一张牌，回到 discard 阶段（不换人）
      const usedIds = new Set(meld.cards.map((c) => c.id));
      const players = next.players.map((p) =>
        p.seat === action.seat
          ? {
              ...p,
              hand: sortHand(hand.filter((c) => !usedIds.has(c.id))),
              melds: [...p.melds.filter((m) => m !== consumed), meld],
            }
          : p,
      );
      return {
        state: {
          ...next,
          players,
          phase: 'discard',
          lastDraw: undefined,
          currentSeat: action.seat,
          passedSeats: [],
        },
        events: [{ type: action.type, seat: action.seat, text: `座位 ${action.seat} ${MELD_ACTION_LABEL[action.type] ?? action.type}` }],
      };
    }
    case 'pass': {
      // 某一家「过」只表示这一家放弃本次弃牌，不等于整轮响应结束：
      // 若还有别的家能响应（如别人要碰、下家要吃），响应阶段继续等他们表态；
      // 所有能响应的座位都过了（或已碰/吃/胡）才由出牌者的下家摸牌，弃牌留在出牌区
      const passedSeats = [...new Set([...(state.passedSeats ?? []), action.seat])];
      const waiting: GameState = { ...next, passedSeats };
      const passEvent = { type: 'pass', seat: action.seat, text: '过' };
      const closed = advanceIfResponseOver(waiting);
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

export function stateHash(state: GameState): string {
  const parts = [
    state.version, state.phase, state.currentSeat, state.rngState,
    state.wall.map((c) => c.id).join('|'),
    state.players.map((p) =>
      `${p.seat}:${p.hand.map((c) => c.id).join(',')}:${p.melds.map((m) => m.type + m.cards.map((c) => c.id).join('')).join(';')}`,
    ).join('|'),
    state.discards.map((d) => d.card.id).join('|'),
    (state.passedSeats ?? []).join(','),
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
