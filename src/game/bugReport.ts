// 一键报 Bug（issue #3）纯逻辑：收集当前对局上下文，格式化为可预填到 GitHub Issue 的报告。
// 不依赖 DOM / 网络；本模块只负责把局面整理成可读文本与预填 URL。
import type { GameState } from '../core/types';
import { sumOil } from '../core/melds';
import { cardLabel, sortHand } from '../core/cards';
import { MELD_LABELS } from '../core/grouping';
import { createGame } from '../core/game';
import { actionLine, relSeatName } from './history';

export interface BugEnv {
  userAgent: string;
  viewport: string;   // 如 "390x844"
  dpr: number;
  now: number;        // epoch ms
}

export interface SeatSnapshot {
  seat: number;
  name: string;
  oil: number;
  handCount: number;
  meldCount: number;
  hand: string[];   // 当前手牌牌面（排序后）
  melds: string[];  // 当前门子（类型 + 牌面）
}

// 起手手牌：按本局种子重建发牌得到，避免只记张数导致发牌类问题无从复现
export interface OpeningSeat {
  seat: number;
  name: string;
  cards: string[];
}

export interface BugReport {
  description: string;
  env: BugEnv;
  seed: number;
  round: number;
  phase: string;
  config: {
    playerCount: number;
    oilThreshold: number;
    wakeMode: string;
    selfDrawMode: string;
  };
  humanSeat: number;
  steps: string[];
  seats: SeatSnapshot[];
  opening: OpeningSeat[];
  // 牌桌状态：用于还原当时的桌面
  currentSeatName: string;
  wallCount: number;
  discards: string[];
  lastDraw?: string;
  lastDiscard?: string;
}

function dateText(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const PHASE_LABEL: Record<string, string> = {
  lobby: '大厅', dealing: '发牌', draw: '摸牌', discard: '出牌',
  response: '响应', settle: '结算', 'game-over': '对局结束',
};

// 从当前局面收集报告上下文（失败不影响对局）
export function collectBugReport(
  state: GameState,
  humanSeat: number,
  env: BugEnv,
  description: string,
): BugReport {
  const rel = (seat: number) => relSeatName(seat, humanSeat, state.config.playerCount);
  // 连庄局（无 dealerDraw）重建时必须固定庄家，否则起手张数会与当时不一致
  const dealer = state.players.find((p) => p.isDealer)?.seat;
  const opening = createGame(
    state.config,
    state.dealerDraw === undefined && dealer !== undefined ? { fixedDealer: dealer } : {},
  ).players.map((p) => ({
    seat: p.seat,
    name: rel(p.seat),
    cards: sortHand(p.hand).map((c) => cardLabel(c)),
  }));
  return {
    description: description.trim(),
    env,
    seed: state.config.seed,
    round: state.round,
    phase: PHASE_LABEL[state.phase] ?? state.phase,
    config: {
      playerCount: state.config.playerCount,
      oilThreshold: state.config.oilThreshold,
      wakeMode: state.config.wakeMode,
      selfDrawMode: state.config.selfDrawMode,
    },
    humanSeat,
    steps: state.log.map((a, i) => {
      const who = rel(a.seat);
      return `${String(i + 1).padStart(3, '0')}. ${who} ${actionLine(a)}`;
    }),
    seats: state.players.map((p) => ({
      seat: p.seat,
      name: rel(p.seat),
      oil: sumOil(p.melds),
      handCount: p.hand.length,
      meldCount: p.melds.length,
      hand: sortHand(p.hand).map((c) => cardLabel(c)),
      melds: p.melds.map((m) => `${MELD_LABELS[m.type] ?? m.type}（${m.cards.map((c) => cardLabel(c)).join('')}）`),
    })),
    opening,
    currentSeatName: rel(state.currentSeat),
    wallCount: state.wall.length,
    discards: state.discards.map((d) => `${rel(d.seat)}:${cardLabel(d.card)}`),
    lastDraw: state.lastDraw ? `${rel(state.lastDraw.seat)} 摸 ${cardLabel(state.lastDraw.card)}` : undefined,
    lastDiscard: state.lastDiscard ? `${rel(state.lastDiscard.seat)} 打出 ${cardLabel(state.lastDiscard.card)}` : undefined,
  };
}

function configLine(r: BugReport): string {
  const wake = r.config.wakeMode === 'none' ? '不翻醒' : r.config.wakeMode === 'up-down' ? '上下翻醒' : '中醒';
  const self = r.config.selfDrawMode === 'double' ? '自摸翻倍' : '自摸 +1 子';
  return `${r.config.playerCount} 人局 / 起胡 ${r.config.oilThreshold} 油 / ${wake} / ${self}`;
}

// 报告正文（Markdown）：既便于人读，也便于 AI 分析。
// maxSteps 用于控制预填 URL 长度：只保留最近若干步，并标注被省略的步数。
export function formatBugReportMarkdown(r: BugReport, maxSteps?: number): string {
  const keep = maxSteps === undefined ? r.steps.length : Math.min(maxSteps, r.steps.length);
  const shown = keep > 0 ? r.steps.slice(r.steps.length - keep) : [];
  const omitted = r.steps.length - shown.length;
  const out: string[] = [
    '## 问题描述',
    '',
    r.description || '（未填写，以下为系统自动收集的信息）',
    '',
    '## 环境',
    '',
    `- 时间：${dateText(r.env.now)}`,
    `- 浏览器：${r.env.userAgent || '未知'}`,
    `- 视口：${r.env.viewport}（DPR ${r.env.dpr}）`,
    '',
    '## 对局状态',
    '',
    `- 会话局号：${r.round} · 种子：\`${r.seed}\``,
    `- 阶段：${r.phase} · ${configLine(r)}`,
    `- 人类座位：${r.humanSeat}`,
    '',
    '### 各家概况',
    '',
    '| 座位 | 称呼 | 桌上油 | 手牌数 | 门子组数 |',
    '|---|---|---:|---:|---:|',
    ...r.seats.map((s) => `| ${s.seat} | ${s.name} | ${s.oil} | ${s.handCount} | ${s.meldCount} |`),
    '',
    '### 开局手牌（按种子复原）',
    '',
    ...(r.opening.length
      ? [
        '| 座位 | 称呼 | 起手手牌 |',
        '|---|---|---|',
        ...r.opening.map((o) => `| ${o.seat} | ${o.name} | ${o.cards.join(' ') || '（空）'} |`),
      ]
      : ['（无法复原：缺少种子或本局为教学预设局面）']),
    '',
    '### 当前手牌与门子',
    '',
    '| 座位 | 称呼 | 手牌 | 门子 |',
    '|---|---|---|---|',
    ...r.seats.map((s) => `| ${s.seat} | ${s.name} | ${s.hand.join(' ') || '（空）'} | ${s.melds.join('；') || '无'} |`),
    '',
    '### 牌桌快照',
    '',
    `- 牌墙剩余：${r.wallCount} 张`,
    `- 当前行动：${r.currentSeatName}`,
    `- 刚摸到：${r.lastDraw ?? '无'}`,
    `- 末张弃牌：${r.lastDiscard ?? '无'}`,
    `- 出牌区（${r.discards.length} 张）：${r.discards.join('、') || '无'}`,
    '',
    '### 本局操作记录',
    '',
    ...(omitted > 0
      ? [`> 操作记录共 ${r.steps.length} 步，此处只列出最近 ${shown.length} 步（预填模式受 URL 长度限制；自动建单不受此限）。`, '']
      : []),
    '```text',
    ...(shown.length ? shown : [r.steps.length ? '（操作记录较长，此处已省略；自动建单模式下会完整提交）' : '（暂无操作）']),
    '```',
    '',
  ];
  out.push('<!-- 以下内容由游戏自动生成，可直接删除 -->');
  return out.join('\n');
}

// 纯文本版（便于贴到日志系统）
export function formatBugReportText(r: BugReport): string {
  return [
    `跑胡子 Bug 报告 · ${dateText(r.env.now)}`,
    `描述：${r.description || '（未填写）'}`,
    `环境：${r.env.viewport} DPR ${r.env.dpr} | ${r.env.userAgent}`,
    `对局：第 ${r.round} 局 / 种子 ${r.seed} / ${r.phase} / ${configLine(r)}`,
    '--- 操作记录 ---',
    ...(r.steps.length ? r.steps : ['（暂无操作）']),
  ].join('\n');
}

const REPO_ISSUE_NEW = 'https://github.com/singi2016cn/guilinzipai/issues/new';

// GitHub 预填 URL 的长度上限：浏览器与 GitHub 侧约 8KB 就会截断甚至直接 414，这里留出余量
export const MAX_ISSUE_URL_LENGTH = 7000;

export interface IssueUrlResult {
  url: string;
  truncated: boolean;   // 是否因超长省略了较早的操作记录
  omittedSteps: number; // 被省略的步数
}

// 生成 GitHub 新建 Issue 的预填 URL（lib 由 GitHub 侧解析，本模块只做编码）
export function buildIssueUrl(r: BugReport): string {
  return buildIssueUrlResult(r).url;
}

// 超长时逐级省略较早的操作记录，保证发布页能正常打开（完整日志由 UI 侧下载备份）
export function buildIssueUrlResult(r: BugReport, maxUrlLength = MAX_ISSUE_URL_LENGTH): IssueUrlResult {
  const plans: (number | undefined)[] = [undefined, 60, 30, 15, 0];
  let fallback: IssueUrlResult | null = null;
  for (const maxSteps of plans) {
    const url = issueUrl(r, formatBugReportMarkdown(r, maxSteps));
    const omittedSteps = maxSteps === undefined ? 0 : Math.max(0, r.steps.length - maxSteps);
    const result: IssueUrlResult = { url, truncated: omittedSteps > 0, omittedSteps };
    fallback = result;
    if (url.length <= maxUrlLength) return result;
  }
  return fallback!;
}

// Issue 标题：描述留空时用默认文案，保持前端预填与服务端代理生成的一致
export function bugIssueTitle(r: BugReport): string {
  const snippet = r.description ? r.description.replace(/\s+/g, ' ').slice(0, 24) : '对局中发现问题';
  return `[Bug] ${snippet}（第 ${r.round} 局）`;
}

function issueUrl(r: BugReport, body: string): string {
  return `${REPO_ISSUE_NEW}?title=${encodeURIComponent(bugIssueTitle(r))}&body=${encodeURIComponent(body)}&labels=bug`;
}
