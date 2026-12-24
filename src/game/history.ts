// 对局历史（issue #1）：归档每局的操作记录与结果，供复盘 / 总结 / AI 分析。
// 纯数据模块：只依赖 core 的纯函数；localStorage 访问全部做隐私模式降级。
import type { Action, Card, GameConfig, GameState, SettleResult, WakeRound } from '../core/types';
import { buildDeck, cardLabel, sortHand } from '../core/cards';
import { MELD_LABELS } from '../core/grouping';

export const HISTORY_KEY = 'guilin-history-v1';
export const MAX_HISTORY = 50; // 最多保留最近 50 局，防止 localStorage 溢出

export interface HistoryResult {
  kind: 'win' | 'draw';              // 有人胡牌 / 荒牌流局
  winner?: number;
  winType?: 'self-draw' | 'discard';
  winningCard?: string;              // 最后胡的牌（牌面，如「小八」），供复盘高亮
  fromSeat?: number;                 // 点炮者
  baseOil?: number;
  wakeOil?: number;
  totalOil?: number;
  totalDuo?: number;
  settleDuo?: number;
  payouts?: { from: number; to: number; amount: number }[];
  wake?: { card: string; up: number | null; down: number | null; hits: string[] }[];
}

export interface RoundRecord {
  id: string;                        // 唯一 id（时间戳 + 随机）
  at: number;                        // 归档时间（epoch ms）
  seq: number;                       // 历史序号（第几局）
  seed: number;
  round: number;                     // 会话内局号
  playerCount: number;
  config: {
    oilThreshold: number;
    wakeMode: WakeModeName;
    selfDrawMode: SelfDrawName;
    multiWin: boolean;
  };
  humanSeat: number;
  result: HistoryResult;
  actions: Action[];                 // 原始动作序列（便于 AI 结构化分析）
}

type WakeModeName = GameConfig['wakeMode'];
type SelfDrawName = GameConfig['selfDrawMode'];

// 从整副牌构造 id → 牌 的查找表；动作的 cardId 都来自这副牌
const FULL_DECK = buildDeck();
const CARD_BY_ID: Map<string, Card> = new Map(FULL_DECK.map((c) => [c.id, c]));

export function cardLabelOf(id: string | undefined): string {
  if (!id) return '?';
  const c = CARD_BY_ID.get(id);
  return c ? cardLabel(c) : id;
}

// 相对称呼：我 / 下家 / 对家 / 上家（以人类座位为基准）
export function relSeatName(seat: number, humanSeat: number, playerCount: number): string {
  const d = (seat - humanSeat + playerCount) % playerCount;
  if (d === 0) return '我';
  if (d === 1) return '下家';
  if (playerCount >= 4 && d === 2) return '对家';
  return '上家';
}

interface WakeSummary {
  card: string;
  up: number | null;
  down: number | null;
  hits: string[];
}

function wakeText(w: WakeRound): WakeSummary {
  return {
    card: cardLabelOf(w.wakeCard.id),
    up: w.upRank,
    down: w.downRank,
    hits: w.hits.map((h) => cardLabelOf(h.cardId)),
  };
}

function resultOf(state: GameState): HistoryResult {
  const r: SettleResult | undefined = state.settleResult;
  if (!r) {
    return { kind: 'draw' };
  }
  return {
    kind: 'win',
    winner: r.winner,
    winType: r.winType,
    winningCard: r.winningCard ? cardLabelOf(r.winningCard.id) : undefined,
    fromSeat: r.fromSeat,
    baseOil: r.baseOil,
    wakeOil: r.wakeOil,
    totalOil: r.totalOil,
    totalDuo: r.totalDuo,
    settleDuo: r.settleDuo,
    payouts: r.payouts.map((p) => ({ ...p })),
    wake: (r.wakeRounds ?? []).map(wakeText),
  };
}

export function buildRecord(state: GameState, humanSeat: number, seq: number): RoundRecord {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    at: Date.now(),
    seq,
    seed: state.config.seed,
    round: state.round,
    playerCount: state.config.playerCount,
    config: {
      oilThreshold: state.config.oilThreshold,
      wakeMode: state.config.wakeMode,
      selfDrawMode: state.config.selfDrawMode,
      multiWin: state.config.multiWin,
    },
    humanSeat,
    result: resultOf(state),
    actions: state.log.map((a) => ({ ...a, ...(a.cardIds ? { cardIds: a.cardIds.slice() } : {}) })),
  };
}

// 同一局面重复渲染（如切换 AI 提示）不应重复归档；用「种子 + 局号 + 版本」做签名
export function stateKey(state: GameState): string {
  return `${state.config.seed}:${state.round}:${state.version}`;
}

// 把一条动作渲染成可读中文行（便于人工复盘）
export function actionLine(action: Action): string {
  let body: string;
  switch (action.type) {
    case 'discard':
      body = `打出 ${cardLabelOf(action.cardId)}`;
      break;
    case 'chi': {
      // 按牌面顺序展示（吃进的那张未必排在末尾，如七九吃八 → 七八九）
      const ids = [...(action.cardIds ?? []), action.cardId].filter((x): x is string => !!x);
      const cards = sortHand(ids.map((id) => CARD_BY_ID.get(id)).filter((c): c is Card => !!c))
        .map(cardLabel).join('');
      const kind = action.meldType ? MELD_LABELS[action.meldType] : undefined;
      body = `吃 ${cards}${kind ? `（${kind}）` : ''}`;
      break;
    }
    case 'peng':
      body = `碰 ${cardLabelOf(action.cardId)}`;
      break;
    case 'kan':
      body = `坎/扫 ${cardLabelOf(action.cardId)}`;
      break;
    case 'saochuan':
      body = `扫穿 ${cardLabelOf(action.cardId)}`;
      break;
    case 'kaiduo':
      // 比区已有碰再接第 4 张叫「开舵」，手牌三张 + 别人打出第 4 张叫「开招」
      body = `${action.fromPeng === false ? '开招' : '开舵'} ${cardLabelOf(action.cardId)}`;
      break;
    case 'hu':
      // 记录最后胡的牌（自摸为摸到的那张，点炮为对方打出的那张）
      body = action.cardId ? `胡牌 ${cardLabelOf(action.cardId)}` : '胡牌';
      break;
    case 'pass':
      body = '过';
      break;
    case 'draw':
      body = '摸牌';
      break;
    default:
      body = action.type;
  }
  return body;
}

export function actionLines(rec: RoundRecord): string[] {
  return rec.actions.map((a, i) => {
    const who = relSeatName(a.seat, rec.humanSeat, rec.playerCount);
    return `${String(i + 1).padStart(3, '0')}. ${who} ${actionLine(a)}`;
  });
}

function configText(rec: RoundRecord): string {
  const wake = rec.config.wakeMode === 'none' ? '不翻醒'
    : rec.config.wakeMode === 'up-down' ? '上下翻醒' : '中醒';
  const self = rec.config.selfDrawMode === 'double' ? '自摸翻倍' : '自摸 +1 子';
  return `${rec.playerCount} 人局 / 起胡 ${rec.config.oilThreshold} 油 / ${wake} / ${self}`;
}

// 最后胡的牌：优先取归档字段，旧记录从 hu 动作回退推导（hu.cardId 一直有记录）
export function winningCardOf(rec: RoundRecord): string | undefined {
  if (rec.result.winningCard) return rec.result.winningCard;
  const hu = [...rec.actions].reverse().find((a) => a.type === 'hu' && a.cardId);
  return hu?.cardId ? cardLabelOf(hu.cardId) : undefined;
}

function resultTitle(rec: RoundRecord): string {
  const r = rec.result;
  if (r.kind === 'draw') return '荒牌流局';
  const who = relSeatName(r.winner!, rec.humanSeat, rec.playerCount);
  const type = r.winType === 'self-draw' ? '自摸' : '点炮';
  const tile = winningCardOf(rec);
  return `${who} ${type}胡牌${tile ? ` ${tile}` : ''} · ${r.totalOil} 油 = ${r.totalDuo} 子`;
}

function dateText(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function resultDetailLines(rec: RoundRecord): string[] {
  const r = rec.result;
  if (r.kind === 'draw') return ['牌墙摸尽，无人胡牌，本局流局。'];
  const out: string[] = [];
  const tile = winningCardOf(rec);
  if (tile) out.push(`胡牌张：${tile}`);
  out.push(`底牌 ${r.baseOil} 油${r.wakeOil ? ` + 翻醒 ${r.wakeOil} 油` : ''} = ${r.totalOil} 油 → 折算 ${r.totalDuo} 子`);
  if (r.winType === 'discard' && r.fromSeat !== undefined) {
    out.push(`放炮者：${relSeatName(r.fromSeat, rec.humanSeat, rec.playerCount)}（付 ${r.settleDuo} 子 ×2 = ${(r.settleDuo ?? 0) * 2} 子）`);
  } else {
    out.push(`自摸：每家付 ${r.settleDuo} 子`);
  }
  for (const w of r.wake ?? []) {
    out.push(`醒牌 ${w.card}：上醒 ${w.up ?? '-'} / 下醒 ${w.down ?? '-'}，命中 ${w.hits.length ? w.hits.join('、') : '无'}`);
  }
  for (const p of r.payouts ?? []) {
    out.push(`${relSeatName(p.from, rec.humanSeat, rec.playerCount)} → ${relSeatName(p.to, rec.humanSeat, rec.playerCount)}：${p.amount} 子`);
  }
  return out;
}

// 纯文本 .log：适合逐行阅读与脚本处理
export function formatLog(records: RoundRecord[]): string {
  const head = `跑胡子对局历史（共 ${records.length} 局）\n导出时间：${dateText(Date.now())}\n`;
  const blocks = records.map((rec) => {
    const lines = [
      `===== 第 ${rec.seq} 局 | ${dateText(rec.at)} | ${resultTitle(rec)} =====`,
      `配置：${configText(rec)}`,
      `种子：${rec.seed} · 会话局号：${rec.round}`,
      '--- 操作记录 ---',
      ...actionLines(rec),
      '--- 结算 ---',
      ...resultDetailLines(rec),
    ];
    return lines.join('\n');
  });
  return `${head}\n${blocks.join('\n\n')}\n`;
}

// Markdown .md：结构化，便于 AI 阅读分析
export function formatMarkdown(records: RoundRecord[]): string {
  const out: string[] = [
    '# 跑胡子对局历史',
    '',
    `- 共 ${records.length} 局`,
    `- 导出时间：${dateText(Date.now())}`,
    '',
  ];
  for (const rec of records) {
    out.push(`## 第 ${rec.seq} 局 · ${dateText(rec.at)}`, '');
    out.push(`- 结果：**${resultTitle(rec)}**`);
    out.push(`- 配置：${configText(rec)}`);
    out.push(`- 种子：\`${rec.seed}\` · 会话局号：${rec.round} · 人类座位：${rec.humanSeat}`);
    out.push('');
    out.push('### 操作记录', '', '```text', ...actionLines(rec), '```', '');
    out.push('### 结算', '');
    for (const line of resultDetailLines(rec)) out.push(`- ${line}`);
    out.push('');
    // 原始动作 JSON（便于 AI 结构化分析）
    out.push('<details><summary>原始动作 JSON</summary>', '', '```json', JSON.stringify(rec.actions, null, 2), '```', '', '</details>', '');
  }
  return out.join('\n');
}

// ---- localStorage 持久化（隐私模式下降级为内存数组）----
let memoryFallback: RoundRecord[] = [];

function isRecord(v: unknown): v is RoundRecord {
  return !!v && typeof v === 'object'
    && typeof (v as RoundRecord).id === 'string'
    && Array.isArray((v as RoundRecord).actions)
    && !!(v as RoundRecord).result;
}

export function loadHistory(): RoundRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return memoryFallback.slice();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(isRecord);
    memoryFallback = valid;
    return valid.slice();
  } catch {
    return memoryFallback.slice();
  }
}

export function saveHistory(records: RoundRecord[]): void {
  const capped = records.slice(-MAX_HISTORY);
  memoryFallback = capped;
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(capped));
  } catch {
    /* 隐私模式 / 存储不可用：已保留在内存副本中 */
  }
}

export function appendRecord(records: RoundRecord[], rec: RoundRecord): RoundRecord[] {
  if (records.some((r) => r.id === rec.id)) return records;
  return [...records, rec];
}

export function clearHistory(): void {
  memoryFallback = [];
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {
    /* 忽略 */
  }
}
