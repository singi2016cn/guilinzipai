import type { Action, GameState, GameConfig, ApplyResult } from '../core/types';
import { applyAction, createGame, setConfig, legalActions } from '../core/game';
import { chooseAction, type Difficulty } from '../ai/ai';

export type SeatController = 'human' | 'ai';

// 电脑玩法（单机 vs AI）人数上限 3 人：一般 3 人局，少于 3 个真人时其余座位由 AI 托管
export const MAX_LOCAL_PLAYERS = 3;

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

      // 响应阶段：所有可响应的 AI 座位做决定；玩家座位等待
      if (s.phase === 'response') {
        const pending = s.players.filter(
          (p) => p.seat !== s.lastDiscard?.seat
            && this.controllers[p.seat] === 'ai',
        );
        if (pending.length === 0) break;
        const seat = pending[0].seat;
        const action = chooseAction(s, seat, this.difficulty);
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
