import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { GameState, SettleResult } from '../src/core/types';
import { createGame } from '../src/core/game';
import { buildDeck } from '../src/core/cards';
import {
  buildRecord, stateKey, appendRecord, saveHistory, loadHistory, clearHistory,
  relSeatName, actionLine, actionLines, winningCardOf, formatLog, formatMarkdown,
  MAX_HISTORY, HISTORY_KEY, type RoundRecord,
} from '../src/game/history';

// 极简内存 localStorage，供持久化测试使用
class MemStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string): void { this.map.set(k, v); }
  removeItem(k: string): void { this.map.delete(k); }
  clear(): void { this.map.clear(); }
}

const realLocalStorage = globalThis.localStorage;
const mem = new MemStorage();

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { value: mem, configurable: true });
  mem.clear();
});
afterEach(() => {
  Object.defineProperty(globalThis, 'localStorage', { value: realLocalStorage, configurable: true });
  clearHistory();
});

function baseState(over: Partial<GameState> = {}): GameState {
  const s = createGame({ seed: 12345, playerCount: 3, oilThreshold: 10, wakeMode: 'none', selfDrawMode: 'plus-one' });
  return { ...s, ...over };
}

function winResult(over: Partial<SettleResult> = {}): SettleResult {
  return {
    winner: 0, winType: 'self-draw', baseOil: 20, wakeOil: 0, totalOil: 20,
    totalDuo: 3, baseDuo: 3, wakeDuo: 0, selfDrawDuo: 1, settleDuo: 4,
    payouts: [{ from: 1, to: 0, amount: 4 }, { from: 2, to: 0, amount: 4 }],
    wakeCards: [], wakeRounds: [], tableMelds: [], handMelds: [],
    ...over,
  };
}

describe('相对称呼', () => {
  it('三人局：我 / 下家 / 上家', () => {
    expect(relSeatName(0, 0, 3)).toBe('我');
    expect(relSeatName(1, 0, 3)).toBe('下家');
    expect(relSeatName(2, 0, 3)).toBe('上家');
    expect(relSeatName(0, 2, 3)).toBe('下家'); // 2 的下家是 0
  });
  it('四人局含对家', () => {
    expect(relSeatName(2, 0, 4)).toBe('对家');
    expect(relSeatName(3, 0, 4)).toBe('上家');
  });
});

describe('动作可读性', () => {
  it('吃 / 碰 / 出牌用真实牌面与比类型', () => {
    expect(actionLine({ type: 'discard', seat: 0, cardId: 'L9-1' })).toBe('打出 九');
    expect(actionLine({ type: 'peng', seat: 1, cardId: 'L5-1' })).toBe('碰 五');
    expect(actionLine({
      type: 'chi', seat: 0, cardId: 'L8-1', cardIds: ['L7-1', 'L9-1'], meldType: 'sequence',
    })).toBe('吃 七八九（顺子）');
    expect(actionLine({ type: 'hu', seat: 0 })).toBe('胡牌');
    expect(actionLine({ type: 'hu', seat: 0, cardId: 'L8-1' })).toBe('胡牌 八');
    expect(actionLine({ type: 'pass', seat: 2 })).toBe('过');
  });
});

describe('归档记录', () => {
  it('胡牌局：摘要、动作、结算都进入记录', () => {
    const s = baseState({
      phase: 'game-over',
      settleResult: winResult(),
      log: [
        { type: 'draw', seat: 0 },
        { type: 'discard', seat: 0, cardId: 'L1-1' },
        { type: 'peng', seat: 1, cardId: 'L5-1' },
        { type: 'hu', seat: 0, cardId: 'L8-1' },
      ],
    });
    const rec = buildRecord(s, 0, 1);
    expect(rec.seq).toBe(1);
    expect(rec.humanSeat).toBe(0);
    expect(rec.result.kind).toBe('win');
    expect(rec.result.winner).toBe(0);
    expect(rec.actions).toHaveLength(4);
    const lines = actionLines(rec);
    expect(lines[0]).toContain('我 摸牌');
    expect(lines[2]).toContain('下家 碰 五');
    expect(lines[3]).toContain('我 胡牌');
  });

  it('记录最后胡的牌（自摸与点炮都从 settleResult 落盘）', () => {
    const winCard = buildDeck().find((c) => c.id === 'L8-1')!;
    const s = baseState({
      phase: 'game-over',
      settleResult: winResult({ winType: 'discard', fromSeat: 2, winningCard: winCard }),
      log: [
        { type: 'discard', seat: 2, cardId: 'L8-1' },
        { type: 'hu', seat: 0, cardId: 'L8-1' },
      ],
    });
    const rec = buildRecord(s, 0, 3);
    expect(rec.result.winningCard).toBe('八');
    expect(winningCardOf(rec)).toBe('八');
    expect(actionLines(rec)[1]).toBe('002. 我 胡牌 八');
  });

  it('旧记录无 winningCard 字段时从 hu 动作回退推导', () => {
    const rec = buildRecord(baseState({
      phase: 'game-over', settleResult: winResult(),
      log: [{ type: 'hu', seat: 1, cardId: 'U10-1' }],
    }), 0, 4);
    expect(rec.result.winningCard).toBeUndefined();
    expect(winningCardOf(rec)).toBe('拾');
  });

  it('荒牌局：结果标记为 draw', () => {
    const s = baseState({ phase: 'game-over', settleResult: undefined });
    const rec = buildRecord(s, 0, 2);
    expect(rec.result.kind).toBe('draw');
  });

  it('同一局面签名稳定（避免重复归档）', () => {
    const s = baseState({ phase: 'game-over', settleResult: winResult() });
    expect(stateKey(s)).toBe(stateKey({ ...s }));
  });
});

describe('导出格式', () => {
  function rec(): RoundRecord {
    return buildRecord(baseState({
      phase: 'game-over', settleResult: winResult(),
      log: [{ type: 'discard', seat: 0, cardId: 'L9-1' }, { type: 'hu', seat: 0, cardId: 'L8-1' }],
    }), 0, 1);
  }

  it('.log 含标题、操作与结算', () => {
    const text = formatLog([rec()]);
    expect(text).toContain('跑胡子对局历史');
    expect(text).toContain('第 1 局');
    expect(text).toContain('001. 我 打出 九');
    expect(text).toContain('--- 操作记录 ---');
    expect(text).toContain('--- 结算 ---');
  });

  it('.md 含结构化标题与原始 JSON', () => {
    const text = formatMarkdown([rec()]);
    expect(text).toContain('# 跑胡子对局历史');
    expect(text).toContain('## 第 1 局');
    expect(text).toContain('### 操作记录');
    expect(text).toContain('```json');
    expect(text).toContain('"cardId": "L9-1"');
  });

  it('导出内容包含最后胡的牌（复盘与 AI 分析可直接看到）', () => {
    const text = formatLog([rec()]);
    const md = formatMarkdown([rec()]);
    expect(text).toContain('我 胡牌 八');
    expect(text).toContain('自摸胡牌 八');
    expect(text).toContain('胡牌张：八');
    expect(md).toContain('我 胡牌 八');
    expect(md).toContain('胡牌张：八');
  });
});

describe('持久化', () => {
  const makeRec = (id: string): RoundRecord => ({ ...buildRecord(baseState({ phase: 'game-over' }), 0, 1), id });

  it('保存后可读回；clearHistory 清空', () => {
    saveHistory([makeRec('a'), makeRec('b')]);
    expect(loadHistory().map((r) => r.id)).toEqual(['a', 'b']);
    clearHistory();
    expect(loadHistory()).toHaveLength(0);
  });

  it('超过上限只保留最近 MAX_HISTORY 局', () => {
    const many = Array.from({ length: MAX_HISTORY + 10 }, (_, i) => makeRec(`r${i}`));
    saveHistory(many);
    const loaded = loadHistory();
    expect(loaded).toHaveLength(MAX_HISTORY);
    expect(loaded[0].id).toBe('r10');
    expect(loaded[loaded.length - 1].id).toBe(`r${MAX_HISTORY + 9}`);
  });

  it('appendRecord 按 id 去重', () => {
    const a = makeRec('same');
    const b = makeRec('same');
    expect(appendRecord([a], b)).toHaveLength(1);
    expect(appendRecord([a], makeRec('other'))).toHaveLength(2);
  });

  it('存储抛异常时降级为内存副本（隐私模式）', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } },
    });
    saveHistory([makeRec('mem')]);
    expect(loadHistory().map((r) => r.id)).toEqual(['mem']);
  });

  it('损坏的数据安全降级为空', () => {
    mem.setItem(HISTORY_KEY, '{not json');
    expect(loadHistory()).toEqual([]);
  });
});
