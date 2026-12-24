import type { Action, ActionType, GameState, GameConfig, ApplyResult } from '../core/types';
import { applyAction, createGame, setConfig, legalActions } from '../core/game';
import { chooseAction, type Difficulty } from '../ai/ai';

export type SeatController = 'human' | 'ai';

// 电脑玩法（单机 vs AI）人数上限 3 人：一般 3 人局，少于 3 个真人时其余座位由 AI 托管
export const MAX_LOCAL_PLAYERS = 3;

// 响应弃牌时的优先级（从高到低）：胡 > 开舵 / 扫穿 > 碰 > 吃。
// 同一档里按出牌后的座位顺序（下家 → 对家 → 上家）依次表态；碰/胡 没表态前，下家不能先吃
// 响应优先级（D-029）：胡 > 开舵 > 碰 > 吃
// 扫 / 扫穿是摸牌后的强制动作（不能打牌，也就不能把牌打出去让别人碰），不参与弃牌响应；
// 开舵（手牌三张同牌 + 别人打出的第四张）是强制的响应动作，此时不提供碰；
// 扫穿：比区已有坎（盖）时，别人打出的第四张接上去盖成四张（D-030 同牌组不可拆开）
export const CLAIM_PRIORITY: ActionType[][] = [
  ['hu'],
  ['kaiduo', 'saochuan'],
  ['peng'],
  ['chi'],
];

// 只看某个座位对本次弃牌的「吃/碰/胡」等响应（不含过）
function claimsOf(state: GameState, seat: number): Action[] {
  return legalActions(state, seat).filter((a) => a.type !== 'pass');
}

// 这一组响应属于第几档（数字越小优先级越高）
function claimTier(claims: Action[]): number {
  for (let i = 0; i < CLAIM_PRIORITY.length; i++) {
    if (claims.some((a) => CLAIM_PRIORITY[i].includes(a.type))) return i;
  }
  return CLAIM_PRIORITY.length;
}

function clampLocalConfig(config: Partial<GameConfig>): Partial<GameConfig> {
  if (config.playerCount === undefined) return config;
  return { ...config, playerCount: Math.min(MAX_LOCAL_PLAYERS, Math.max(2, Math.floor(config.playerCount))) };
}

// 本地对局控制器：管理状态、把 AI 座位自动走完、把玩家动作交给内核
export class LocalGame {
  state: GameState;
  controllers: SeatController[];
  difficulty: Difficulty;
  roundNumber = 0;
  lastRoundUsedDraw = false; // 本局庄家是否来自抽牌定庄（false 表示上局胡家连庄）
  listeners: ((state: GameState, events: ApplyResult['events']) => void)[] = [];

  constructor(config: Partial<GameConfig> = {}, difficulty: Difficulty = 'normal') {
    // 第一阶段先建 lobby 态，允许配置；start() 时正式发牌
    this.state = createGame(clampLocalConfig(config));
    this.state = { ...this.state, phase: 'lobby' };
    this.controllers = (['human', 'ai', 'ai'] as SeatController[]).slice(0, this.state.config.playerCount);
    this.difficulty = difficulty;
  }

  setConfig(patch: Partial<GameConfig>): void {
    const next = setConfig(this.state, clampLocalConfig(patch));
    this.emit(next, []);
  }

  // 首局或上一局荒庄：重新洗牌并抽牌定庄；上一局有人胡牌：由胡家继续坐庄（不抽牌）
  // autoPlay=false 时先停在定庄结果，等 UI 揭示后再推进 AI
  start(autoPlay = true): void {
    const count = this.state.config.playerCount;
    const prev = this.state;
    const prevWinner = this.roundNumber > 0 && prev.phase === 'game-over'
      ? prev.settleResult?.winner
      : undefined;
    this.roundNumber += 1;
    const seed = (Math.random() * 0x7fffffff) >>> 0;
    const next = createGame(
      { ...this.state.config, seed },
      prevWinner === undefined ? {} : { fixedDealer: prevWinner },
    );
    this.state = { ...next, round: this.roundNumber };
    this.lastRoundUsedDraw = next.dealerDraw !== undefined;
    this.controllers = (['human', 'ai', 'ai', 'ai'] as SeatController[]).slice(0, count);
    this.emit(this.state, [{ type: 'start', text: '开局' }]);
    if (autoPlay) this.autoPlayAI();
  }

  onChange(listener: (state: GameState, events: ApplyResult['events']) => void): void {
    this.listeners.push(listener);
  }

  private emit(state: GameState, events: ApplyResult['events']): void {
    this.state = state;
    for (const l of this.listeners) l(state, events);
  }

  // 提交玩家动作；autoPlay=false 时只走这一步，AI 由界面逐手推进（D-050）
  submit(action: Action, autoPlay = true): void {
    const result = applyAction(this.state, action);
    if (result.error) return;
    this.emit(result.state, result.events);
    if (autoPlay) this.autoPlayAI();
  }

  // 选出当前该由 AI 执行的下一步动作（没有则返回 null）：
  // 响应阶段按「优先级 → 出牌后的座位顺序」找座位，出牌阶段看 currentSeat
  nextAIAction(): Action | null {
    const s = this.state;
    if (s.phase === 'game-over' || s.phase === 'lobby') return null;

    // 摸牌亮出后的响应窗口（D-074）：其他家可胡 / 开招 / 碰 / 过
    if (s.phase === 'draw-response' && s.lastDraw) {
      const drawer = s.lastDraw.seat;
      const passed = s.passedSeats ?? [];
      const count = s.config.playerCount;
      for (let i = 1; i < count; i++) {
        const seat = (drawer + i) % count;
        if (passed.includes(seat)) continue;
        const claims = claimsOf(s, seat);
        if (claims.length) {
          if (this.controllers[seat] !== 'ai') return null; // 等玩家表态
          return chooseAction(s, seat, this.difficulty);
        }
      }
      return null; // 无人能响应：内核已自动推进到 draw-claim
    }

    if (s.phase === 'response' && s.lastDiscard) {
      const discarder = s.lastDiscard.seat;
      const passed = s.passedSeats ?? [];
      const count = s.config.playerCount;
      let targetSeat: number | null = null;
      for (let tier = 0; tier < CLAIM_PRIORITY.length && targetSeat === null; tier++) {
        for (let i = 1; i < count; i++) {
          const seat = (discarder + i) % count;
          if (passed.includes(seat)) continue;
          const claims = claimsOf(s, seat);
          if (claims.length && claimTier(claims) === tier) {
            targetSeat = seat;
            break;
          }
        }
      }
      // 没有可响应的座位了（正常情况下内核已把响应结束并让下家摸牌，这里只作兜底）
      if (targetSeat === null) return null;
      if (this.controllers[targetSeat] !== 'ai') return null; // 等玩家表态
      return chooseAction(s, targetSeat, this.difficulty);
    }

    const seat = s.currentSeat;
    if (this.controllers[seat] !== 'ai') return null;
    return chooseAction(s, seat, this.difficulty);
  }

  // 只推进一步 AI，返回是否真的走了一步；供界面按节奏逐手播放，避免一口气跳到自己出牌
  stepAI(): boolean {
    const action = this.nextAIAction();
    if (!action) return false;
    const result = applyAction(this.state, action);
    if (result.error) return false;
    this.emit(result.state, result.events);
    return true;
  }

  // AI 连续行动，直到轮到玩家或牌局结束
  autoPlayAI(): void {
    let guard = 0;
    while (guard++ < 500 && this.stepAI()) { /* 逐步推进，最多 500 步防死循环 */ }
  }

  // 人类座位编号
  humanSeat(): number {
    return this.controllers.findIndex((c) => c === 'human');
  }

  // 玩家在当前局面下可执行的动作（仅在轮到玩家时非空）
  humanActions(): Action[] {
    const s = this.state;
    if (s.phase === 'game-over' || s.phase === 'lobby') return [];
    if (s.phase === 'response' || s.phase === 'draw-response') {
      const seat = this.humanSeat();
      // 自己打出 / 亮出的牌自己不响应
      const actor = s.phase === 'response' ? s.lastDiscard?.seat : s.lastDraw?.seat;
      if (actor === seat) return [];
      return legalActions(s, seat);
    }
    if (this.controllers[s.currentSeat] !== 'human') return [];
    return legalActions(s, s.currentSeat);
  }

  // 玩家点"过"响应后，若还有其他 AI 未响应则继续推进
  submitHumanResponse(action: Action): void {
    this.submit(action);
  }
}
