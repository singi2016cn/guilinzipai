// 桂林字牌限制性规则（issue #12 / D-076）
// 1. 臭牌：本来可以吃或碰却放弃，此后这张牌面不能再吃或碰，只能胡
// 2. 不吃自己打过的牌：自己主动打出的牌面，之后不能再用来吃（碰不受限）
// 3. 忍碰 → 臭偎 / 过扫：可碰未碰后自己摸到第三张，盖两张翻一张（见 forcedMeldAction）

import type { Card, GameState } from './types';

// 牌面键：同大小写同点数（与牌张 id 无关）
export function faceKey(card: Pick<Card, 'case' | 'rank'>): string {
  return `${card.case}-${card.rank}`;
}

function withFace(map: Record<number, string[]> | undefined, seat: number, card: Card): Record<number, string[]> {
  const next: Record<number, string[]> = {};
  for (const [k, arr] of Object.entries(map ?? {})) next[Number(k)] = arr.slice();
  const key = faceKey(card);
  const list = next[seat] ?? [];
  if (!list.includes(key)) list.push(key);
  next[seat] = list;
  return next;
}

function withoutFace(map: Record<number, string[]> | undefined, seat: number, card: Card): Record<number, string[]> | undefined {
  if (!map?.[seat]) return map;
  const key = faceKey(card);
  const list = map[seat].filter((k) => k !== key);
  if (list.length === map[seat].length) return map;
  const next: Record<number, string[]> = {};
  for (const [k, arr] of Object.entries(map)) next[Number(k)] = k === String(seat) ? list : arr.slice();
  return next;
}

// 记一张「臭牌」：本来可吃或可碰却放弃
export function addStaleFace(state: GameState, seat: number, card: Card): Record<number, string[]> {
  return withFace(state.staleClaimFaces, seat, card);
}

// 记一次「忍碰」：可以碰却放弃（日后自己摸到第三张触发过扫 / 臭偎）
export function addPassedPengFace(state: GameState, seat: number, card: Card): Record<number, string[]> {
  return withFace(state.passedPengFaces, seat, card);
}

// 过扫 / 臭偎已成比后清除该面的忍碰记录，避免重复触发
export function clearPassedPengFace(state: GameState, seat: number, card: Card): Record<number, string[]> | undefined {
  return withoutFace(state.passedPengFaces, seat, card);
}

export function isStaleFace(state: GameState, seat: number, card: Card): boolean {
  return (state.staleClaimFaces?.[seat] ?? []).includes(faceKey(card));
}

export function isPassedPengFace(state: GameState, seat: number, card: Card): boolean {
  return (state.passedPengFaces?.[seat] ?? []).includes(faceKey(card));
}

// 自己主动打出过的所有牌面（出牌区保留每次弃牌的座位与牌）
export function ownDiscardedFaces(state: GameState, seat: number): Set<string> {
  const out = new Set<string>();
  for (const d of state.discards) {
    if (d.seat === seat) out.add(faceKey(d.card));
  }
  return out;
}

export function isOwnDiscardedFace(state: GameState, seat: number, card: Card): boolean {
  return ownDiscardedFaces(state, seat).has(faceKey(card));
}

// 臭牌不能吃 / 碰；自己打过的牌不能再吃（碰仍允许）
export function canChiFace(state: GameState, seat: number, card: Card): boolean {
  return !isStaleFace(state, seat, card) && !isOwnDiscardedFace(state, seat, card);
}

export function canPengFace(state: GameState, seat: number, card: Card): boolean {
  return !isStaleFace(state, seat, card);
}

// 凑成过扫 / 臭偎的条件：此前忍碰过这个牌面，或桂林部分打法中自己摸到「二」补足三张
export function isGuosaoDraw(state: GameState, seat: number, card: Card): boolean {
  return card.rank === 2 || isPassedPengFace(state, seat, card);
}

// 供界面提示「臭牌 / 自己打过的牌」用
export function restrictionNote(state: GameState, seat: number, card: Card | undefined): string {
  if (!card) return '';
  if (isStaleFace(state, seat, card)) return '（臭牌：此前可吃/碰却放弃，不能再吃或碰，只能胡）';
  if (isOwnDiscardedFace(state, seat, card)) return '（自己打过的牌：不能再吃，只能胡或碰）';
  return '';
}
