import { describe, it, expect } from 'vitest';
import type { Card, Case, Rank } from '../src/core/types';
import { groupHand } from '../src/core/grouping';

function mk(c: Case, r: number, i: number): Card {
  return {
    id: `${c}${r}-${i}`, case: c, rank: r as Rank,
    color: [2, 7, 10].includes(r) ? 'red' : 'black',
  };
}

describe('手牌自动分组', () => {
  it('三张同牌码成一组（坎）', () => {
    const hand = [mk('lower', 5, 1), mk('lower', 5, 2), mk('lower', 5, 3)];
    const groups = groupHand(hand);
    expect(groups.length).toBe(1);
    expect(groups[0].cards.length).toBe(3);
    expect(groups[0].oil).toBe(3); // 小字坎 3 油
    expect(groups[0].label).toBe('坎');
  });

  it('顺子三张码成一组', () => {
    const hand = [mk('lower', 3, 1), mk('lower', 4, 1), mk('lower', 5, 1)];
    const groups = groupHand(hand);
    expect(groups[0].type).toBe('sequence');
    expect(groups[0].label).toBe('顺子');
  });

  it('一二三识别为特殊顺子组', () => {
    const hand = [mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1)];
    const groups = groupHand(hand);
    expect(groups[0].type).toBe('one-two-three');
  });

  it('四张同牌码成一组（扫穿）', () => {
    const hand = [mk('upper', 8, 1), mk('upper', 8, 2), mk('upper', 8, 3), mk('upper', 8, 4)];
    const groups = groupHand(hand);
    expect(groups.length).toBe(1);
    expect(groups[0].cards.length).toBe(4);
    expect(groups[0].type).toBe('saochuan');
  });

  it('散牌单列，且所有牌都被分组（不丢牌）', () => {
    const hand = [
      mk('lower', 1, 1), mk('lower', 5, 1), mk('upper', 9, 1),
      mk('lower', 3, 1), mk('lower', 4, 1), mk('lower', 5, 2),
    ];
    const groups = groupHand(hand);
    const allIds = groups.flatMap((g) => g.cards.map((c) => c.id));
    expect(allIds.length).toBe(hand.length);
    expect(new Set(allIds).size).toBe(hand.length);
    expect(groups.some((g) => g.type === 'loose')).toBe(true);
  });

  it('手牌分组的油数合计 = 当前手牌油（含成比牌组，散牌不计）', () => {
    const hand = [
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3), // 大字坎 6 油
      mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1), // 小字一二三 3 油
      mk('lower', 9, 1), mk('upper', 9, 1),                     // 散牌 0 油
    ];
    const groups = groupHand(hand);
    const total = groups.reduce((sum, g) => sum + g.oil, 0);
    expect(total).toBe(9);
    expect(groups.find((g) => g.type === 'loose')!.oil).toBe(0);
  });

  it('手牌未成胡形时也按手上已有的比计油（如 4 张同牌扫穿 + 散牌）', () => {
    const hand = [
      mk('lower', 8, 1), mk('lower', 8, 2), mk('lower', 8, 3), mk('lower', 8, 4), // 小字扫穿 9 油
      mk('upper', 2, 1), mk('upper', 7, 1),                                        // 散牌
    ];
    const total = groupHand(hand).reduce((sum, g) => sum + g.oil, 0);
    expect(total).toBe(9);
  });

  it('分组确定：同手牌每次结果一致', () => {
    const hand = [
      mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3),
      mk('lower', 9, 1), mk('upper', 2, 1),
    ];
    const a = groupHand(hand).map((g) => g.cards.map((c) => c.id).join(','));
    const b = groupHand(hand).map((g) => g.cards.map((c) => c.id).join(','));
    expect(a).toEqual(b);
  });
});
