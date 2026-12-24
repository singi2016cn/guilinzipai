import { describe, it, expect } from 'vitest';
import { applyAction, legalActions } from '../src/core/game';
import { TUTORIAL_LESSONS } from '../src/tutorial/lessons';
import { createTutorialScenario, TUTORIAL_SCENARIO_IDS } from '../src/tutorial/scenarios';

describe('新手教学：预设局面与任务', () => {
  const boardSteps = TUTORIAL_LESSONS.flatMap((lesson, li) =>
    lesson.steps.flatMap((step, si) => (step.kind === 'board' ? [{ lesson, li, step, si }] : [])),
  );

  it('8 课循序渐进，最后一课是出师考试', () => {
    expect(TUTORIAL_LESSONS).toHaveLength(8);
    expect(TUTORIAL_LESSONS[TUTORIAL_LESSONS.length - 1].exam).toBe(true);
    expect(TUTORIAL_LESSONS.filter((l) => l.exam)).toHaveLength(1);
    for (const lesson of TUTORIAL_LESSONS) {
      expect(lesson.steps.length).toBeGreaterThan(0);
    }
  });

  it('所有测验题只有一个正确选项', () => {
    const quizzes = TUTORIAL_LESSONS.flatMap((l) =>
      l.steps.flatMap((s) => (s.kind === 'slide' && s.quiz ? [s.quiz] : [])),
    );
    expect(quizzes.length).toBeGreaterThanOrEqual(7);
    for (const quiz of quizzes) {
      expect(quiz.options.length).toBeGreaterThanOrEqual(2);
      expect(quiz.options.filter((o) => o.correct)).toHaveLength(1);
      expect(quiz.explain.length).toBeGreaterThan(0);
    }
  });

  it('每个预设局面都能生成，且包含玩家座位', () => {
    for (const id of TUTORIAL_SCENARIO_IDS) {
      const state = createTutorialScenario(id);
      expect(state.players).toHaveLength(3);
      expect(state.players[0].hand.length).toBeGreaterThan(0);
      // 所有牌 id 唯一
      const ids = [
        ...state.players.flatMap((p) => [...p.hand, ...p.melds.flatMap((m) => m.cards)]),
        ...state.wall,
        ...state.discards.map((d) => d.card),
      ].map((c) => c.id);
      expect(new Set(ids).size).toBe(ids.length);
      if (state.lastDiscard) {
        expect(state.discards.some((d) => d.card.id === state.lastDiscard!.card.id)).toBe(true);
      }
    }
  });

  it('每个牌桌任务的目标操作都在当前合法动作里，且提交成功', () => {
    for (const { lesson, step } of boardSteps) {
      const state = createTutorialScenario(step.scenario);
      const acts = legalActions(state, 0);
      const target = acts.find((a) =>
        a.type === step.expect.type && (!step.expect.cardId || a.cardId === step.expect.cardId));
      expect(target, `${lesson.title} · ${step.scenario} 应包含 ${step.expect.type}`).toBeTruthy();
      const res = applyAction(state, target!);
      expect(res.error, `${lesson.title} · ${step.scenario} 提交应成功`).toBeUndefined();
      if (step.expect.type === 'hu') {
        expect(res.state.phase).toBe('game-over');
        expect(res.state.settleResult?.winner).toBe(0);
      }
    }
  });

  it('点炮教学局面：放炮者按总子数 ×2 赔付', () => {
    const state = createTutorialScenario('hu-discard');
    const hu = legalActions(state, 0).find((a) => a.type === 'hu')!;
    const res = applyAction(state, hu);
    const r = res.state.settleResult!;
    expect(r.winType).toBe('discard');
    expect(r.fromSeat).toBe(2);
    expect(r.baseOil).toBe(12);
    const pay = r.payouts.find((p) => p.from === 2 && p.to === 0)!;
    expect(pay.amount).toBe(r.settleDuo * 2);
  });

  it('出牌教学局面：落单的小九是唯一正确出牌', () => {
    const state = createTutorialScenario('discard-basics');
    const discards = legalActions(state, 0).filter((a) => a.type === 'discard');
    expect(discards.some((a) => a.cardId === 'L9-1')).toBe(true);
    // D-074：摸到的小九不入手牌，单独放在摸牌区等待弃掉
    const hand = state.players[0].hand;
    expect(hand.some((c) => c.id === 'L9-1')).toBe(false);
    expect(state.lastDraw?.card.id).toBe('L9-1');
    expect(state.phase).toBe('draw-claim');
  });
});
