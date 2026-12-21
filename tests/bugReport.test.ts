import { describe, it, expect } from 'vitest';
import type { GameState } from '../src/core/types';
import { createGame } from '../src/core/game';
import {
  collectBugReport, formatBugReportMarkdown, formatBugReportText,
  buildIssueUrl, buildIssueUrlResult, MAX_ISSUE_URL_LENGTH, type BugEnv,
} from '../src/game/bugReport';

const env: BugEnv = {
  userAgent: 'Mozilla/5.0 (Test)',
  viewport: '390x844',
  dpr: 2,
  now: new Date('2026-12-21T12:00:00Z').getTime(),
};

function stateWith(over: Partial<GameState> = {}): GameState {
  const s = createGame({ seed: 999, playerCount: 3, oilThreshold: 10, wakeMode: 'up-down', selfDrawMode: 'double' });
  return { ...s, round: 3, phase: 'discard', ...over };
}

describe('Bug 报告：上下文收集', () => {
  it('收集配置、阶段、操作记录、各家概况', () => {
    const s = stateWith({
      log: [
        { type: 'draw', seat: 0 },
        { type: 'discard', seat: 0, cardId: 'L1-1' },
        { type: 'chi', seat: 1, cardId: 'L8-1', cardIds: ['L7-1', 'L9-1'], meldType: 'sequence' },
      ],
    });
    const r = collectBugReport(s, 0, env, '  出牌后卡住了  ');
    expect(r.description).toBe('出牌后卡住了');
    expect(r.seed).toBe(999);
    expect(r.round).toBe(3);
    expect(r.phase).toBe('出牌');
    expect(r.config.playerCount).toBe(3);
    expect(r.config.selfDrawMode).toBe('double');
    expect(r.steps).toHaveLength(3);
    expect(r.steps[2]).toContain('吃 七八九（顺子）');
    expect(r.steps[2]).toContain('下家');
    expect(r.seats).toHaveLength(3);
    expect(r.seats[0].name).toBe('我');
  });

  it('描述可留空', () => {
    const r = collectBugReport(stateWith(), 0, env, '   ');
    expect(r.description).toBe('');
  });

  it('记录牌桌状态：牌墙、出牌区、刚摸与末张弃牌', () => {
    const s = stateWith();
    const r = collectBugReport(s, 0, env, '');
    expect(r.wallCount).toBe(s.wall.length);
    expect(r.wallCount).toBeGreaterThan(0);
    expect(r.currentSeatName).toBeTruthy();
    expect(r.discards).toEqual([]);
    expect(r.lastDraw).toBeUndefined();
    expect(r.lastDiscard).toBeUndefined();
  });
});

describe('Bug 报告：格式化', () => {
  it('Markdown 含问题描述、环境、对局状态、牌桌快照与操作记录', () => {
    const r = collectBugReport(stateWith({ log: [{ type: 'discard', seat: 0, cardId: 'L1-1' }] }), 0, env, '测试bug');
    const md = formatBugReportMarkdown(r);
    expect(md).toContain('## 问题描述');
    expect(md).toContain('测试bug');
    expect(md).toContain('390x844');
    expect(md).toContain('会话局号：3');
    expect(md).toContain('出牌');
    expect(md).toContain('| 0 | 我 |');
    expect(md).toContain('001. 我 打出 一');
    expect(md).toContain('### 牌桌快照');
    expect(md).toContain('牌墙剩余：');
    expect(md).toContain('出牌区（0 张）：无');
  });

  it('包含开局手牌与当前手牌牌面', () => {
    const s = stateWith();
    const r = collectBugReport(s, 0, env, '');
    expect(r.opening).toHaveLength(3);
    const mine = r.opening.find((o) => o.seat === 0)!;
    // 还没有任何动作，起手手牌应与当前手牌一致
    expect(mine.cards).toEqual(r.seats[0].hand);
    expect(r.seats[0].hand).toHaveLength(r.seats[0].handCount);
    const md = formatBugReportMarkdown(r);
    expect(md).toContain('### 开局手牌（按种子复原）');
    expect(md).toContain('### 当前手牌与门子');
    expect(md).toContain(mine.cards[0]);
  });

  it('纯文本版含关键字段', () => {
    const r = collectBugReport(stateWith(), 0, env, 'x');
    const t = formatBugReportText(r);
    expect(t).toContain('跑胡子 Bug 报告');
    expect(t).toContain('种子 999');
    expect(t).toContain('--- 操作记录 ---');
  });
});

describe('Bug 报告：预填 URL', () => {
  it('生成 GitHub issues/new 链接，含编码后的标题、正文与 bug 标签', () => {
    const r = collectBugReport(stateWith({ log: [{ type: 'discard', seat: 0, cardId: 'L1-1' }] }), 0, env, '牌面显示错乱');
    const url = buildIssueUrl(r);
    expect(url).toContain('https://github.com/singi2016cn/guilinzipai/issues/new?');
    expect(url).toContain('title=');
    expect(url).toContain('body=');
    expect(url).toContain('labels=bug');
    const decoded = decodeURIComponent(url);
    expect(decoded).toContain('[Bug] 牌面显示错乱（第 3 局）');
    expect(decoded).toContain('001. 我 打出 一');
  });

  it('描述为空时标题使用默认文案', () => {
    const r = collectBugReport(stateWith(), 0, env, '');
    expect(decodeURIComponent(buildIssueUrl(r))).toContain('[Bug] 对局中发现问题（第 3 局）');
  });
});

describe('Bug 报告：长日志降级', () => {
  // 一整局可能上百步，编码后会把 URL 撑到 GitHub 拒绝的长度
  const longLog = Array.from({ length: 300 }, (_, i) => ({ type: 'discard' as const, seat: i % 3, cardId: 'L1-1' }));

  it('短日志不截断，与 buildIssueUrl 一致', () => {
    const r = collectBugReport(stateWith({ log: [{ type: 'discard', seat: 0, cardId: 'L1-1' }] }), 0, env, '');
    const res = buildIssueUrlResult(r);
    expect(res.truncated).toBe(false);
    expect(res.omittedSteps).toBe(0);
    expect(res.url).toBe(buildIssueUrl(r));
  });

  it('超长日志自动省略较早记录，URL 不超过上限', () => {
    const r = collectBugReport(stateWith({ log: longLog }), 0, env, '');
    const res = buildIssueUrlResult(r);
    expect(res.truncated).toBe(true);
    expect(res.omittedSteps).toBeGreaterThan(0);
    expect(res.omittedSteps).toBeLessThan(300);
    expect(res.url.length).toBeLessThanOrEqual(MAX_ISSUE_URL_LENGTH);
    const decoded = decodeURIComponent(res.url);
    expect(decoded).toContain('预填模式受 URL 长度限制');
    // 保留的是最近的操作：只要还留着步骤，末步就必须在
    if (res.omittedSteps < 300) {
      expect(decoded).toContain('只列出最近');
      expect(decoded).toContain('300.');
    }
  });

  it('formatBugReportMarkdown 可按步数截断并标注省略', () => {
    const r = collectBugReport(stateWith({ log: longLog }), 0, env, '');
    const md = formatBugReportMarkdown(r, 2);
    expect(md).toContain('操作记录共 300 步，此处只列出最近 2 步');
    expect(md).toContain('299.');
    expect(md).toContain('300.');
    expect(md).not.toContain('001.');
  });
});