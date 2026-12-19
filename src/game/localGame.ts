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
// 扫穿：门子区已有坎（盖）时，别人打出的第四张接上去盖成四张（D-030 同牌组不可拆开）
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

  // 提交玩家动作；自动推进 AI 直到轮到玩家或结束
  submit(action: Action): void {
    const result = applyAction(this.state, action);
    if (result.error) return;
    this.emit(result.state, result.events);
    this.autoPlayAI();
  }

  // AI 连续行动，直到轮到玩家或牌局结束
  autoPlayAI(): void {
    let guard = 0;
    while (guard++ < 500) {
      const s = this.state;
      if (s.phase === 'game-over' || s.phase === 'lobby') break;

      // 响应阶段：按「优先级 → 出牌后的座位顺序」找下一个该表态的座位。
      // 排在前面的是玩家 → 停下来等玩家点（玩家此时看到的按钮就是最高优先级的合法响应）；
      // 排在前面的是 AI → 由 AI 决定（碰/吃/胡 或过）；AI 过只代表它自己放弃，响应继续等后面的人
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
        if (targetSeat === null) break;
        if (this.controllers[targetSeat] !== 'ai') break; // 等玩家表态
        const action = chooseAction(s, targetSeat, this.difficulty);
        if (!action) break;
        const result = applyAction(s, action);
        if (result.error) break;
        this.emit(result.state, result.events);
        continue;
      }

      // 摸牌/出牌阶段
      const seat = s.currentSeat;
      if (this.controllers[seat] !== 'ai') break;
      const action = chooseAction(s, seat, this.difficulty);
      if (!action) break;
      const result = applyAction(s, action);
      if (result.error) break;
      this.emit(result.state, result.events);
    }
  }

  // 人类座位编号
  humanSeat(): number {
    return this.controllers.findIndex((c) => c === 'human');
  }

  // 玩家在当前局面下可执行的动作（仅在轮到玩家时非空）
  humanActions(): Action[] {
    const s = this.state;
    if (s.phase === 'game-over' || s.phase === 'lobby') return [];
    if (s.phase === 'response') {
      const seat = this.humanSeat();
      if (s.lastDiscard?.seat === seat) return [];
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
