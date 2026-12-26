import './ui/style.css';
import type { Action, GameConfig, GameState, GameEvent, Card, Meld, WakeRound } from './core/types';
import { cardLabel, sortHand } from './core/cards';
import { sumOil, meldOil, lockedSameGroups } from './core/melds';
import { groupHand, meldStackCards, meldLabel } from './core/grouping';
import { chooseAction, qingZhangActionSet } from './ai/ai';
import { LocalGame } from './game/localGame';
import { applyAction, createGame } from './core/game';
import { checkWin } from './core/winning';
import { restrictionNote } from './core/restrictions';
import {
  TUTORIAL_LESSONS,
  type BoardStep,
  type SlideStep,
  type TutorialStep,
} from './tutorial/lessons';
import { createTutorialScenario } from './tutorial/scenarios';
import {
  buildRecord, stateKey, appendRecord, loadHistory, saveHistory, clearHistory,
  relSeatName, actionLine, cardLabelOf, winningCardOf,
  formatLog, formatMarkdown, type RoundRecord,
} from './game/history';
import {
  collectBugReport, buildIssueUrlResult, formatBugReportMarkdown, bugIssueTitle,
  type BugEnv, type BugReport,
} from './game/bugReport';
import { audio, type SfxName } from './ui/audio';

const app = document.getElementById('app')!;

// 右下角版本标记（构建时注入：v<major>.<minor>.<提交数> · git 短哈希，悬停显示构建日期；
// 每完成一个功能提交一次，补丁版本自动 +1）
const versionBadge = document.createElement('div');
versionBadge.className = 'app-version';
versionBadge.id = 'app-version';
versionBadge.textContent = `v${__APP_VERSION__}`;
versionBadge.title = `构建于 ${__APP_BUILD_DATE__}`;
document.body.appendChild(versionBadge);

// 开源反馈入口：直接跳到 GitHub 新建 issue（预选模板），游戏内各页面共用
const REPO_URL = 'https://github.com/singi2016cn/guilinzipai';
const ISSUE_CHOOSE_URL = `${REPO_URL}/issues/new/choose`;
const ISSUE_BUG_URL = `${REPO_URL}/issues/new?template=bug_report.md`;
const ISSUE_IDEA_URL = `${REPO_URL}/issues/new?template=feature_request.md`;

// ===== 音效与背景音乐（D-068）=====
// 首次用户手势解锁 AudioContext 并开始播放背景音乐（浏览器自动播放策略要求）；
// 音乐 / 音效可分别开关，按钮带 data-audio 属性，由全局点击委托统一切换并刷新界面。
function refreshAudioControls(): void {
  const mOn = audio.musicEnabled;
  const sOn = audio.sfxEnabled;
  document.querySelectorAll<HTMLButtonElement>('[data-audio="music"]').forEach((btn) => {
    btn.classList.toggle('on', mOn);
    btn.classList.toggle('off', !mOn);
    btn.title = `背景音乐：${mOn ? '开' : '关'}（点击切换）`;
    btn.textContent = btn.dataset.full === '1' ? `背景音乐：${mOn ? '开' : '关'}` : '音乐';
  });
  document.querySelectorAll<HTMLButtonElement>('[data-audio="sfx"]').forEach((btn) => {
    btn.classList.toggle('on', sOn);
    btn.classList.toggle('off', !sOn);
    btn.title = `打牌音效：${sOn ? '开' : '关'}（点击切换）`;
    btn.textContent = btn.dataset.full === '1' ? `打牌音效：${sOn ? '开' : '关'}` : '音效';
  });
}

function playEventSounds(events: GameEvent[]): void {
  for (const ev of events) {
    switch (ev.type) {
      case 'start': audio.playSfx('start'); break;
      case 'draw': audio.playSfx('draw'); break;
      case 'discard': audio.playSfx('discard'); break;
      case 'pass': audio.playSfx('pass'); break;
      case 'peng': audio.playSfx('peng'); break;
      case 'chi': audio.playSfx('chi'); break;
      case 'kan':
      case 'kaiduo':
      case 'saochuan': audio.playSfx('meld'); break;
      case 'chongduo': audio.playSfx('chongduo'); break;
      case 'hu': audio.playSfx('hu'); break;
      case 'draw-game': audio.playSfx('lose'); break;
      default: break;
    }
  }
}

function playActionSfx(type: Action['type']): void {
  const map: Partial<Record<Action['type'], SfxName>> = {
    discard: 'discard', pass: 'pass', peng: 'peng', chi: 'chi',
    kan: 'meld', kaiduo: 'meld', saochuan: 'meld', hu: 'hu',
  };
  const name = map[type];
  if (name) audio.playSfx(name);
}

window.addEventListener('pointerdown', (e) => {
  audio.unlock();
  const target = e.target as HTMLElement | null;
  if (target?.closest('.my-hand .card')) audio.playSfx('select');
  else if (target?.closest('button')) audio.playSfx('click');
}, { passive: true });
window.addEventListener('keydown', () => audio.unlock());
// 兜底：键盘激活 / 程序化点击等没有 pointerdown 的交互也能解锁音频
window.addEventListener('click', () => audio.unlock(), { capture: true });
document.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-audio]');
  if (!btn) return;
  if (btn.dataset.audio === 'music') audio.toggleMusic();
  else audio.toggleSfx();
  refreshAudioControls();
});

// 一键报 Bug 自动建单：用构建时注入的 token 直接调 GitHub API 创建 Issue。
// token 来自 .env.local（本地）或仓库 Secret（CI），源码里不含明文；
// 未注入时退回「预填 GitHub 发布页」的纯前端流程。
const GITHUB_BUG_TOKEN = import.meta.env.VITE_GITHUB_BUG_TOKEN ?? '';
const GITHUB_BUG_API = 'https://api.github.com/repos/singi2016cn/guilinzipai/issues';

const cfg: GameConfig = {
  playerCount: 3,
  oilThreshold: 10,
  multiWin: false,
  wakeMode: 'up-down',
  selfDrawMode: 'plus-one',
  turnSeconds: 30,
  seed: 1,
};

let game: LocalGame | null = null;
let selectedCardId: string | null = null;
let pendingReveal = false;   // 开局定庄结果尚未确认（暂停推进 AI，等待玩家点"开始出牌"）
// 自摸吃是可选的（issue #10）：玩家点「过」不吃时记下当前局面标识，同一局面内不再显示吃按钮
let declinedSelfChiFor: string | null = null;

// 辅助开关（D-036 / D-056 / D-067）：默认开启，显示 AI 推荐（荐标）并按「比」自动整理手牌；
// 玩家可在牌桌 HUD 一键关闭，设置持久化到 localStorage（显式关闭后记住 off）
const AI_HINT_KEY = 'guilin-ai-hint';
let aiHintOn: boolean = (() => {
  try { return localStorage.getItem(AI_HINT_KEY) !== 'off'; } catch { return true; }
})();

// 新手教学运行时：非空时处于教学流程（讲解卡片 / 牌桌实操）
interface TutorialRuntime {
  lessonIndex: number;
  stepIndex: number;
  quizPicked: number | null;
  quizSolved: boolean;
  wrongChoices: number[];
  boardDone: boolean;
  hint: string;
  mistakes: number;
}
let tutorial: TutorialRuntime | null = null;
const TUT_KEY = 'paohuzi_tutorial_progress_v1';

// 出牌 / 响应倒计时：秒数取本局配置 state.config.turnSeconds（开局可选 30 / 60 / 90，默认 30）
let timerInterval: number | undefined;
let timerDeadline = 0;
let timerTotal = 0;

function clearTurnTimer(): void {
  if (timerInterval !== undefined) {
    window.clearInterval(timerInterval);
    timerInterval = undefined;
  }
}

// 强制动作（扫 / 扫穿 / 开舵 / 开招）自动执行定时器（D-060）：强制动作不用玩家手动点
let forcedMeldTimer: number | undefined;
function clearForcedMeldTimer(): void {
  if (forcedMeldTimer !== undefined) {
    window.clearTimeout(forcedMeldTimer);
    forcedMeldTimer = undefined;
  }
}

// AI 出手节奏（D-050）：开局 / 我自己打完一手后，不再一口气把电脑全部走完再停到我出牌，
// 而是逐手推进、每步留一点间隔，让玩家看清庄家和别家摸牌、出牌、响应。
const AI_STEP_MS = 620;
// 新开局的第一手（庄家 / 别家先动）留更长的间隔，别点完「开始出牌」就瞬间跳到自己
const AI_FIRST_MS = 900;
let aiStepTimer: number | undefined;

function clearAISteps(): void {
  if (aiStepTimer !== undefined) {
    window.clearTimeout(aiStepTimer);
    aiStepTimer = undefined;
  }
}

function playAISteps(delay = AI_STEP_MS): void {
  clearAISteps();
  aiStepTimer = window.setTimeout(stepAIOnce, delay);
}

function stepAIOnce(): void {
  aiStepTimer = undefined;
  if (!game || tutorial || pendingReveal) return;
  if (!game.stepAI()) return; // 轮到玩家 / 结算 / 没有可走的 AI 动作
  playAISteps();
}

// 倒计时结束：自动帮你行动（出牌按 AI 策略选一张；响应能胡则胡，否则过）
function autoActOnTimeout(isResponse: boolean): void {
  if (!game) return;
  const acts = game.humanActions();
  if (acts.length === 0) return;
  const seat = game.humanSeat();
  let act: Action | undefined;
  if (isResponse) {
    act = acts.find((a) => a.type === 'hu')
      ?? acts.find((a) => a.type === 'saochuan' || a.type === 'kaiduo')
      ?? acts.find((a) => a.type === 'pass');
  } else {
    const pick = chooseAction(game.state, seat, 'normal');
    act = (pick && acts.find(
      (a) => a.type === pick.type && (a.cardId ?? '') === (pick.cardId ?? ''),
    )) ?? acts.find((a) => a.type === 'discard') ?? acts[0];
  }
  if (act) submit(act);
}

function startTurnTimer(totalSeconds: number): void {
  clearTurnTimer();
  const isResponse = game?.state.phase === 'response' || game?.state.phase === 'draw-response';
  timerTotal = totalSeconds * 1000;
  timerDeadline = Date.now() + timerTotal;
  const tick = () => {
    const left = Math.max(0, timerDeadline - Date.now());
    const secs = Math.ceil(left / 1000);
    const timeEl = document.getElementById('turn-time');
    if (timeEl) timeEl.textContent = `${secs}s`;
    const bar = document.getElementById('turn-bar') as HTMLElement | null;
    if (bar) {
      bar.style.width = `${(left / timerTotal) * 100}%`;
      bar.classList.toggle('low', secs <= 5);
    }
    if (left <= 0) {
      clearTurnTimer();
      autoActOnTimeout(isResponse);
    }
  };
  tick();
  timerInterval = window.setInterval(tick, 100);
}

const WINDS = ['东', '南', '西', '北'];

// 视角固定以我为准：我永远在下方；我右手边=下家（me+1）、正上方=对家（me+2）、左手边=上家（me-1，4 人局）
function viewLayout(state: GameState, me: number) {
  const count = state.players.length || state.config.playerCount || 3;
  const norm = (n: number) => ((n % count) + count) % count;
  return {
    count,
    rel: (seat: number) => norm(seat - me),          // 0=我 1=下家 2=对家 3=上家
    right: norm(me + 1),
    top: count >= 3 ? norm(me + 2) : -1,
    left: count >= 4 ? norm(me - 1) : -1,
  };
}

// 风位按庄家排：庄家=东，其余按出牌顺序依次南/西/北（4 人局），保证"庄家必是东家"，不再出现错位
function windOf(state: GameState, seat: number): string {
  const count = state.players.length;
  if (!count) return WINDS[seat] ?? `座位${seat}`;
  const dealer = state.players.find((p) => p.isDealer)?.seat ?? 0;
  const idx = (((seat - dealer) % count) + count) % count;
  return WINDS[idx] ?? `座位${seat}`;
}

// 相对我的方位称呼，方便一眼看清谁是谁（你 / 下家 / 对家 / 上家）
function relLabel(state: GameState, seat: number, me: number): string {
  const count = state.players.length || state.config.playerCount || 3;
  const off = (((seat - me) % count) + count) % count;
  if (off === 0) return '你';
  if (off === 1) return '下家';
  if (off === 2) return '对家';
  return '上家';
}

function cardHTML(card: Card, cls = '', owner = '', extra = '', inner = ''): string {
  const ownerHTML = owner ? `<span class="owner">${owner}</span>` : '';
  // 真实字牌：上下两端各印一个字，下端字旋转 180°，方便对面玩家认牌
  const label = cardLabel(card);
  return `<div class="card ${card.color === 'red' ? 'red' : ''} ${cls}" data-card="${card.id}"${extra}>${ownerHTML}<span class="glyph">${label}</span><span class="glyph glyph-flip">${label}</span>${inner}</div>`;
}

// 比竖向堆叠顺序见 core/grouping.ts 的 meldStackCards：
// 凑成这组比的那张牌放在【第一张】——视觉上从上往下数的第一张就是"压在最下面"那张
// （被后面的牌盖住、只露上端字），所以吃进来的那张（以及下火比里同牌面的那张）看上去是被压在最下面的。
// 其余牌按牌面从小到大排在其后，最后一张完整可见。

// 桌心牌墙（摸牌堆）：不堆叠，只展示一张牌背，下面标剩余张数
function wallHTML(count: number): string {
  return `<div class="wall-count" title="牌墙剩余 ${count} 张">
    <div class="wall-pile${count === 0 ? ' empty' : ''}"><div class="wall-card"><div class="card back"></div></div></div>
    <span class="wall-label"><span class="wl-cap">牌墙</span><span class="wl-num"><b>${count}</b> 张</span></span>
  </div>`;
}

function showSetup(): void {
  clearTurnTimer();
  tutorial = null;
  game = null;
  pendingReveal = false;
  app.innerHTML = `
    <div class="screen setup">
      <button class="help-btn" id="rules-btn" type="button" aria-label="查看规则介绍" title="规则介绍">?</button>
      <div class="setup-card">
        <h1>跑胡子</h1>
        <div class="sub">单机版 · 你 vs 电脑 · 3 人局 · 10 油起胡</div>
        <div class="field">
          <label>起胡油数 <span class="hint">（最少 10 油，默认 10 油）</span></label>
          <div class="seg" id="seg-oil">
            <button data-v="10" class="on">10</button>
            <button data-v="15">15</button>
            <button data-v="20">20</button>
          </div>
        </div>
        <div class="field">
          <label>翻醒 <span class="hint">（大1上醒 小1下醒）</span></label>
          <div class="seg" id="seg-wake">
            <button data-v="up-down" class="on">上下翻醒</button>
            <button data-v="none">不翻醒</button>
          </div>
        </div>
        <div class="field">
          <label>自摸 <span class="hint">（默认 +1 子，可选翻倍）</span></label>
          <div class="seg" id="seg-selfdraw">
            <button data-v="plus-one" class="on">自摸 +1 子</button>
            <button data-v="double">自摸翻倍</button>
          </div>
        </div>
        <div class="field">
          <label>每次出牌时间 <span class="hint">（默认 30 秒）</span></label>
          <div class="seg" id="seg-turn">
            <button data-v="30" class="on">30 秒</button>
            <button data-v="60">60 秒</button>
            <button data-v="90">90 秒</button>
          </div>
        </div>
        <button class="btn-primary" id="start-btn">开 局</button>
        <div class="setup-secondary">
          <button class="tutorial-entry" id="tutorial-btn" type="button"><span>新手教学</span><small>8 课 · 从认牌到出师</small></button>
          <button class="tutorial-entry" id="history-btn" type="button"><span>历史记录</span><small id="history-count">复盘 · 导出 log/md</small></button>
        </div>
        <div class="setup-audio">
          <button class="setup-audio-btn${audio.musicEnabled ? ' on' : ' off'}" data-audio="music" data-full="1" type="button">背景音乐：${audio.musicEnabled ? '开' : '关'}</button>
          <button class="setup-audio-btn${audio.sfxEnabled ? ' on' : ' off'}" data-audio="sfx" data-full="1" type="button">打牌音效：${audio.sfxEnabled ? '开' : '关'}</button>
        </div>
        <div class="feedback-links">
          <span>测试阶段 · 欢迎一起完善</span>
          <a href="${ISSUE_IDEA_URL}" target="_blank" rel="noopener noreferrer" title="到 GitHub 提建议">💡 提个建议</a>
          <a href="${ISSUE_BUG_URL}" target="_blank" rel="noopener noreferrer" title="到 GitHub 记录遇到的 Bug">🐛 报个 Bug</a>
          <a href="${REPO_URL}" target="_blank" rel="noopener noreferrer" title="查看项目源码">项目主页</a>
        </div>
      </div>
    </div>`;

  const localCfg = { ...cfg, seed: Math.floor(Math.random() * 1e9) };
  const bindSeg = (id: string, key: keyof GameConfig, cast: (v: string) => string | number | boolean) => {
    const el = document.getElementById(id)!;
    el.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('button') as HTMLButtonElement;
      if (!btn) return;
      el.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
      btn.classList.add('on');
      (localCfg as Record<string, unknown>)[key] = cast(btn.dataset.v!);
    });
  };
  // 电脑玩法固定 3 人局（不足 3 人由 AI 托管）；起胡油数最少 10 油
  localCfg.playerCount = 3;
  bindSeg('seg-oil', 'oilThreshold', (v) => Math.max(10, Number(v)));
  bindSeg('seg-wake', 'wakeMode', (v) => v);
  bindSeg('seg-selfdraw', 'selfDrawMode', (v) => v);
  bindSeg('seg-turn', 'turnSeconds', (v) => Number(v));

  document.getElementById('start-btn')!.addEventListener('click', () => {
    game = new LocalGame(localCfg, 'normal');
    game.onChange(render);
    startRound();
  });
  document.getElementById('rules-btn')!.addEventListener('click', showRules);
  document.getElementById('tutorial-btn')!.addEventListener('click', () => showTutorialHome());
  const saved = loadHistory();
  document.getElementById('history-count')!.textContent = saved.length
    ? `共 ${saved.length} 局 · 复盘 / 导出`
    : '暂无记录 · 打完一局可复盘';
  document.getElementById('history-btn')!.addEventListener('click', showHistory);
}

// 规则介绍页：开局页右上角「?」进入，详细说明跑胡子的牌组、牌型油数、动作、翻醒与结算
function showRules(): void {
  clearTurnTimer();
  tutorial = null;
  game = null;
  pendingReveal = false;
  const lower = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  const upper = ['壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖', '拾'];
  const redLower = new Set(['二', '七', '十']);
  const redUpper = new Set(['贰', '柒', '拾']);
  const chipRow = (label: string, chars: string[], reds: Set<string>) =>
    `<div class="r-chip-row"><span class="r-lab">${label}</span>${chars.map((c) =>
      `<span class="r-chip ${reds.has(c) ? 'red' : ''}">${c}</span>`).join('')}</div>`;
  const exampleChips = (chars: string[]) =>
    `<span class="r-inline-cards">${chars.map((c) =>
      `<span class="r-chip ${'二七十贰柒拾'.includes(c) ? 'red' : ''}">${c}</span>`).join('')}</span>`;

  app.innerHTML = `
    <div class="screen rules-screen">
      <div class="rules-card">
        <div class="rules-top">
          <button class="rules-back" id="rules-back" type="button">← 返回开局</button>
          <span class="rules-badge">规则介绍</span>
        </div>
        <h1>跑胡子规则</h1>
        <div class="rules-sub">跑胡子（桂林字牌，又叫扯大二、吃大二）<br>3 人牌局 · 80 张牌 · 10 油起胡 · 按「子」结算（官方叫法称「舵」）</div>

        <section class="rule-sec">
          <h2><i>1</i>玩法目标</h2>
          <p>三人围坐，用摸牌、吃、碰、扫把手中的 80 张字牌组成「比」。谁先让整手牌全部成比、且油数达到起胡线，谁就胡牌，按「子」向其他家收取赔付。一局从发牌到结算通常只要几分钟。</p>
        </section>

        <section class="rule-sec">
          <h2><i>2</i>牌面与牌组</h2>
          <p>全副牌共 <b>80 张</b>，分小写、大写两套，每张牌面各 4 张：</p>
          ${chipRow('小写', lower, redLower)}
          ${chipRow('大写', upper, redUpper)}
          <ul>
            <li><b>红色牌</b>：小写 二、七、十 与 大写 贰、柒、拾；其余为黑字。红黑只方便辨认，不额外加分，油数只看大小写与牌型。</li>
            <li><b>大小写分开算</b>：小写与大写是两套不同的牌，顺子、翻醒都必须同大小写；只有「大小搭」例外（同数字的大写与小写混搭）。</li>
          </ul>
        </section>

        <section class="rule-sec">
          <h2><i>3</i>定庄、发牌与座次</h2>
          <ul>
            <li><b>定庄</b>：首局与荒庄后，从 80 张牌里每人抽一张比大小，最大者坐庄（平局由并列者加抽一轮）；抽完把牌全部放回、重新洗牌再发牌。<b>胡牌者连庄</b>。</li>
            <li><b>发牌</b>：庄家 21 张，闲家各 20 张。庄家先出牌，之后逆时针轮转；每人摸一张、打一张。</li>
            <li><b>风位</b>：庄家为<b>东家</b>，按出牌顺序依次是南家、西家（3 人局没有北家）。</li>
            <li><b>视角以你为准</b>：你永远坐在下方，你的右边是下家、正上方是对家、左边是上家（4 人局）；座位、出牌区与风位都按这个相对关系标注。</li>
          </ul>
        </section>

        <section class="rule-sec">
          <h2><i>4</i>牌型（比）与油数</h2>
          <p>「比」是组成胡牌的基本单位。油是统一的计分单位（其他地区也叫「胡」，1 油 = 1 胡），按牌型与大小写查表：</p>
          <div class="rule-table-wrap"><table class="rule-table">
            <thead><tr><th>牌型</th><th>说明</th><th class="num">大字油数</th><th class="num">小字油数</th></tr></thead>
            <tbody>
              <tr><td><b>碰</b></td><td>三张同牌，亮出</td><td class="num">3</td><td class="num">1</td></tr>
              <tr><td><b>扫 / 坎 / 过扫</b></td><td>三张同牌，盖牌；起手就有的三张称「坎」，忍碰后自摸第三张称「过扫 / 臭偎」（盖二翻一）</td><td class="num">6</td><td class="num">3</td></tr>
              <tr><td><b>开舵</b>（舵）</td><td>比区已有碰（亮三张），又出现第 4 张同牌（四张亮出）</td><td class="num">9</td><td class="num">6</td></tr>
              <tr><td><b>开招</b></td><td>手上有三张同牌，别人打出第 4 张（四张亮出）</td><td class="num">9</td><td class="num">6</td></tr>
              <tr><td><b>扫穿</b></td><td>四张同牌，盖牌（扫 / 坎接第 4 张，或手牌三张 + 自己摸到第 4 张）</td><td class="num">12</td><td class="num">9</td></tr>
              <tr><td><b>一二三</b></td><td>同大小写的一、二、三（壹贰叁）</td><td class="num">6</td><td class="num">3</td></tr>
              <tr><td><b>二七十</b></td><td>同大小写的二、七、十（贰柒拾）</td><td class="num">6</td><td class="num">3</td></tr>
              <tr><td>普通顺子</td><td>同大小写三张连续，如 二三四、陆柒捌</td><td class="num">0</td><td class="num">0</td></tr>
              <tr><td>大小搭</td><td>同数字两张同大小写 + 一张另一大小写（两大一小 / 两小一大）</td><td class="num">0</td><td class="num">0</td></tr>
              <tr><td>将（一对）</td><td>两张同牌；有 4 张同牌（扫穿 / 开舵）时胡牌必须恰好留一对</td><td class="num">0</td><td class="num">0</td></tr>
            </tbody>
          </table></div>
          <div class="rule-note">所有「比」的油数相加就是这手牌的<b>底牌油数</b>；大字牌油数高于小字牌，所以做大字牌更容易达到起胡线。普通顺子、大小搭本身不计油，但可以用来凑齐牌型、把手牌全部成比。</div>
        </section>

        <section class="rule-sec">
          <h2><i>5</i>可以做的动作</h2>
          <div class="rule-table-wrap"><table class="rule-table">
            <thead><tr><th>动作</th><th>触发条件</th><th>明 / 盖</th></tr></thead>
            <tbody>
              <tr><td><b>吃</b></td><td>上家打出弃牌，下家用手里两张牌接成顺子、一二三、二七十或大小搭（同牌不算吃，碰才算）</td><td>全亮</td></tr>
              <tr><td><b>碰</b></td><td>别人打出弃牌，自己手里正好有两张同牌</td><td>全亮</td></tr>
              <tr><td><b>扫 / 坎</b></td><td>自己摸到第三张同牌，三张盖起来作扫；<b>起手自带的三张同牌自动成坎</b>（盖在比区）；<b>强制</b>——能扫一定扫</td><td>盖牌</td></tr>
              <tr><td><b>开舵</b></td><td>比区已有碰（亮三张），又出现第四张同牌（自己摸到，或别人打出第四张接上去）——形成的四张亮牌叫「舵」；<b>强制</b>，此时不能碰</td><td>全亮</td></tr>
              <tr><td><b>开招</b></td><td>手上有三张同牌，别人打出第四张（手牌三张 + 弃牌，四张亮出）；<b>强制</b>——能开招一定开招，此时不能碰、不能吃</td><td>全亮</td></tr>
              <tr><td><b>扫穿</b></td><td>比区已有扫 / 坎（盖）后出现第四张同牌（自己摸到，或别人打出接上去），或手上有三张同牌自己摸到第四张（四张全盖）；<b>强制</b>；除扫穿本身成胡外不得另胡</td><td>全盖</td></tr>
              <tr><td><b>胡</b></td><td>手牌全部成比（有 4 张比时含恰好一对将；没有 4 张比时 7 组三张比即可），且总油数达到起胡线</td><td>—</td></tr>
            </tbody>
          </table></div>
          <ul>
            <li><b>下火</b>：吃牌时，如果手里还有与吃进那张牌同牌面的牌，而且还能组成顺子 / 一二三 / 二七十 / 大小搭（如吃小四后手里还有「小四小五小六」或「小四 大四 大四」），必须把这些组合一并亮到比区，称为下火；下火的比紧跟在主比后面排开。反过来，吃进来后手里同牌面的牌若下火不出去（只能留着再打掉），这个吃法就不给——不能「吃一张大一、又打一张大一」。</li>
            <li><b>臭牌与不吃自打牌</b>：本来可以吃或碰却点了「过」（含亮牌响应忍碰、自摸吃放弃），这个牌面就成了你的<b>臭牌</b>——此后无论谁再打出或自己摸到，都不能再吃或碰，只能用来胡牌。自己主动打出的牌面也一样，之后别人再打出或自己又摸到都<b>不能再吃</b>（碰仍允许）。能胡时胡始终优先。</li>
            <li><b>过扫 / 臭偎（忍碰的后果）</b>：手里有一对、本可以碰别家打出的第三张却没碰，之后自己又摸到这第三张时形成<b>过扫 / 臭偎</b>：把其中一张明示、另外两张暗置（盖二翻一，强制）；本局摸到「二」补成三张也按臭偎处理。</li>
            <li><b>优先级</b>：扫穿 / 扫 &gt; 胡 &gt; 开舵 / 开招 &gt; 碰 &gt; 吃。扫、扫穿、开舵、开招都是<b>强制动作</b>——能扫一定扫、能开舵 / 开招一定开：自己摸牌后不能打牌（也就不能把牌打出去让别人碰）、不能碰；响应别人弃牌时能扫穿 / 开舵 / 开招，就<b>不能过、不能吃、不能碰</b>，只能做这个比。</li>
            <li><b>开舵 / 开招优先于碰</b>：同一张弃牌，能开舵（比区已有碰，再接第 4 张）或开招（手里已有三张同牌，接别人打出的第 4 张）就一定开，不能碰；能胡先胡；然后才是碰；没人碰、没人胡时，只有<b>下家</b>可以吃；大家都不响应，这张牌就留在出牌区作弃牌，由出牌者的下家摸牌。</li>
            <li><b>同牌不可拆开</b>：手里（起手）有三张一样的牌，这一组就是<b>坎</b>，自动盖着放进比区，不能拆开打、不能拆成对、也不能拿去吃或下火；<b>四张一样的更不能拆</b>——起手就直接留在手上（不自动扫穿），整组锁住：不能打出去、不能拆成对、不能拿去吃或下火，胡牌时整组算一个扫穿。</li>
            <li><b>过牌只代表自己不要</b>：你点了「过」，其他家仍然可以继续碰 / 吃 / 胡，等所有能响应的家都表过态才结束。</li>
            <li><b>盖牌与明牌</b>：扫 / 扫穿是盖牌——放到比区时<b>牌面不展示给其他玩家</b>（别人的扫你只看到盖着的牌背；你自己的能看到牌面，并标「盖」）；吃、碰、开舵、开招、下火都直接亮出牌面，自己摸到能扫的牌时那张牌也会标「盖」。</li>
            <li><b>一炮只响一家</b>：同一张弃牌只判一家胡；能胡时按出牌顺序由最近的可胡者先胡，其余家不能再胡。</li>
            <li>轮到你可以吃、碰、胡时会弹操作按钮，不想响应点「过」即可（能扫穿 / 开舵 / 开招时没有「过」，只能做强制比）；自己摸牌后也可以选择直接出牌——但摸到的牌<b>能扫 / 扫穿 / 开舵 / 开招时就必须成那个比</b>，不能打牌；<b>能胡时先胡</b>（手牌已成胡，或者摸到的第四张并进原来的比后正好成胡，都可以不开舵直接胡，油数照算）。<b>吃是可选的</b>：自己摸到牌时能自摸吃（如摸到小八、手里有小七小九）也可以点「过」不吃、直接出牌，只有扫 / 扫穿 / 开舵 / 开招才是强制动作。</li>
          </ul>
        </section>

        <section class="rule-sec">
          <h2><i>6</i>怎么算胡</h2>
          <ul>
            <li><b>全部成比</b>：手牌必须全部拆成「比」（三张或四张一组），手里不能剩散牌。有 4 张同牌（扫穿 / 开舵）时，还必须<b>恰好留一对同牌作将</b>；没有 4 张同牌时，21 张牌组成 <b>7 组三张比</b>即可，可以没有将（例如 5 组比 + 二七十 + 顺子）。</li>
            <li><b>起胡线</b>：底牌油数（桌上的比 + 手牌成比的油数）必须 ≥ 起胡油数，最低 <b>10 油</b>，开局可选 10 / 15 / 20。</li>
            <li><b>有胡必胡</b>：能胡就胡；自摸包括自己摸牌后成胡，以及胡别人刚从牌墙摸出并打出的牌（不算放炮）；点炮是别人从手牌打出你需要的牌时成胡。</li>
            <li><b>当前油</b>：对局中显示的油数 = 已亮 / 已盖的比的油 + 手牌当前能组成的「比」的油，帮你随时判断离起胡还差多少。</li>
          </ul>
          <div class="rule-example">例：${exampleChips(['叁', '叁', '叁'])}（大字坎 6 油）+ ${exampleChips(['四', '五', '六'])}（普通顺子 0 油）+ ${exampleChips(['八', '八'])}（将 0 油）→ 底牌 6 油，还没到 10 油起胡线，不能胡。</div>
        </section>

        <section class="rule-sec">
          <h2><i>7</i>翻醒（胡牌后加子）</h2>
          <p>默认开启「上下翻醒」，也可以开局选择「不翻醒」。胡牌后从牌墙翻开一张<b>醒牌</b>（醒牌不进手牌），按醒牌给胡家追加油数和子数：</p>
          <ul>
            <li><b>分大小写</b>：醒牌是小写就只算小写牌，是大写就只算大写牌；另一套大小写的同数字牌<b>不算</b>。</li>
            <li><b>上醒 / 下醒</b>：同大小写比醒牌点数大 1 的是<b>上醒</b>，小 1 的是<b>下醒</b>。例：醒牌小写三 → 上醒小四、下醒小二（${exampleChips(['三'])} → ${exampleChips(['四'])} / ${exampleChips(['二'])}，大写四、二不算）；醒牌大写三 → 上醒大写四、下醒大写二。</li>
            <li><b>越界</b>：醒牌是一时没有下醒，是十时没有上醒。</li>
            <li><b>命中加子</b>：胡家整套牌（桌上的比 + 手牌）里，每有一张与上醒或下醒同牌面的牌，就 <b>+1 子</b>（等于 +5 油）。</li>
            <li><b>凑四续翻</b>：如果上醒或下醒的四张牌全在胡家，就再翻一张醒牌继续算，命中子数累加。</li>
            <li><b>海底醒牌</b>：牌墙只剩最后一张、被摸走并自摸胡时已无牌可翻，这张<b>最后摸出的胡牌张本身</b>就作为醒牌。</li>
          </ul>
        </section>

        <section class="rule-sec">
          <h2><i>8</i>换算成「子」与结算</h2>
          <ul>
            <li><b>油数折子</b>：每 5 油折 1 子，逢 5 进 1，10 油起胡对应 1 子，即 <b>子 = ⌊(油 − 5) ÷ 5⌋</b>：10–14 油 = 1 子、15–19 油 = 2 子、20–24 油 = 3 子……</li>
            <li><b>翻醒加子</b>：翻醒每命中一张 +1 子，直接加到总子数上；<b>总子数 = 底牌折子 + 翻醒子数</b>。</li>
            <li><b>自摸（默认「+1 子」）</b>：其余每家各付 <b>总子数 + 1</b> 子。</li>
            <li><b>自摸翻倍（开局可选）</b>：其余每家各付 <b>总子数 × 2</b> 子。</li>
            <li><b>点炮</b>：放炮者一人付 <b>总子数 × 2</b> 子，其他家不付；胡别人刚摸出并打出的牌算自摸，不算放炮（按自摸各家赔付）。</li>
            <li><b>荒庄</b>：牌墙摸尽仍无人胡则流局、不结算，下一局重新抽牌定庄。</li>
          </ul>
          <div class="rule-example">例：底牌 15 油 → 折 2 子；翻醒命中 3 张 → +3 子，共 5 子。自摸默认再 +1 子，每家付 <b>6 子</b>；若开局选了自摸翻倍，每家付 <b>10 子</b>；若为点炮，放炮者付 <b>10 子</b>。</div>
        </section>

        <section class="rule-sec">
          <h2><i>9</i>界面与操作提示</h2>
          <ul>
            <li>辅助默认开启：手牌按「比」自动分组整理并标出油数，并显示 AI 推荐；关闭辅助后手牌按牌面排序平铺。轮到你摸牌后，<b>直接点击想打出的那张手牌即可打出</b>（不用再点「出牌」）。胡、吃、碰、过按钮会出现在手牌上方，不想响应点「过」。</li>
            <li><b>角标与强制动作</b>：可碰 / 吃 / 扫 / 扫穿 / 开舵 / 开招时，手牌里会用到的那几张会带彩色角标（碰金、吃青、扫紫、扫穿橙、开舵 / 开招粉）；<b>扫 / 扫穿 / 开舵 / 开招是强制动作，会自动执行</b>，不用手动点；吃是可选的（点「吃·xxx」按钮，或点「过」不吃直接出牌）；响应别人弃牌时点带角标的手牌会高亮对应按钮。</li>
            <li><b>操作提示与辅助（默认开启）</b>：轮到你时，手牌上方会提示当前该做什么（如「点击一张手牌直接打出」「可以碰：点击对应按钮，或点「过」」「必须扫（自动执行）…」）。点右上角「辅助 开 / 关」可关闭辅助：关闭后不显示 AI 推荐、手牌按牌面平铺；开启时显示 AI 推荐（「荐」标，策略与电脑相同）并按「比」自动整理手牌；做完即听牌的操作标「清张」（优先于吃 / 碰 / 扫 / 开招 / 开舵与「荐」标），推荐出牌优先打「臭张」（牌河已出现过的牌，降低点炮风险），且不拉长胡牌路径。设置会记住。</li>
            <li><b>重舵免打</b>：桂林规则「任何吃碰等动作后都要打牌，重舵情况除外（开舵、扫穿两次及以上）」——<b>四张同牌合计有 2 组及以上</b>就是重舵（比区已亮 / 已盖的开舵、开招、扫穿，加上手上锁着的四张同牌都算，如比区一个扫穿 + 手上四张同牌）。<b>新增一组四张比并形成重舵</b>的那一次（开舵 / 开招 / 扫穿）<b>不用再打牌</b>，直接由下家摸牌；重舵之后再做<b>碰 / 吃 / 扫 / 坎仍要照常打牌</b>。起手就带重舵的照常打牌，只在听牌时免打。</li>
            <li>比区在牌桌上、每位玩家自己的<b>正前方</b>（你的在你手牌上方、对家的在头像下方、下家的在头像左侧），出牌区在各自右手边角落。一组比竖着堆成一摞——<b>从上往下数的第一张就是压在最下面那张</b>（被上面的牌盖住、只露上端字），所以吃进来的那张（以及下火比里同牌面的那张）就放在第一张；其余牌依次叠上来，最后一张完整可见。多组比从左到右排开；出牌区每 3 张堆成一摞，第 4 张起横向另起一摞。桌心的牌墙用一张牌背表示，另标「牌墙 N 张」。</li>
            <li>轮到你出牌有 <b>20 秒</b>倒计时，需要响应吃 / 碰 / 胡有 <b>15 秒</b>；超时会自动帮你出牌或过（能胡则自动胡）。</li>
            <li>结算页会摊开胡家整套牌：金框「胡」是胡牌张，青蓝框「醒」是翻醒命中的牌，并列出折算与每家赔付明细。</li>
          </ul>
        </section>

        <button class="btn-primary" id="rules-done" type="button">知道了，去开局</button>
      </div>
    </div>`;
  document.getElementById('rules-back')!.addEventListener('click', showSetup);
  document.getElementById('rules-done')!.addEventListener('click', showSetup);
}

// ================= 新手教学 =================

function loadTutProgress(): number {
  try {
    const v = Number(localStorage.getItem(TUT_KEY) ?? '0');
    if (!Number.isFinite(v)) return 0;
    return Math.min(TUTORIAL_LESSONS.length, Math.max(0, Math.floor(v)));
  } catch {
    return 0;
  }
}

function saveTutProgress(n: number): void {
  try {
    localStorage.setItem(TUT_KEY, String(n));
  } catch {
    /* 隐私模式下 localStorage 不可用，忽略即可 */
  }
}

function currentTutStep(): TutorialStep | null {
  if (!tutorial) return null;
  const lesson = TUTORIAL_LESSONS[tutorial.lessonIndex];
  return lesson?.steps[tutorial.stepIndex] ?? null;
}

// ===== 一键报 Bug（issue #3）：收集报告 + 自动建单 =====

// 局面快照：用 Canvas 把牌桌关键状态画成 PNG，放进剪贴板由用户自己决定是否贴到 Issue
async function captureScreenshot(): Promise<Blob | null> {
  if (!game) return null;
  try {
    const state = game.state;
    const me = game.humanSeat();
    const W = 900, pad = 20, rowH = 96, headerH = 92;
    const myHand = sortHand(state.players[me].hand);
    const handRows = Math.max(1, Math.ceil(myHand.length / 20));
    const H = headerH + state.players.length * (rowH + 10) + handRows * 30 + 96;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#0d5c44';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('跑胡子 · Bug 局面快照', pad, 38);
    ctx.font = '15px sans-serif';
    ctx.fillStyle = '#cfe9dd';
    ctx.fillText(`第 ${state.round} 局 · 阶段 ${state.phase} · 种子 ${state.config.seed} · ${new Date().toLocaleString()}`, pad, 66);
    let y = headerH;
    for (const p of state.players) {
      const rel = relSeatName(p.seat, me, state.config.playerCount);
      ctx.fillStyle = 'rgba(255,255,255,.12)';
      ctx.fillRect(pad, y, W - pad * 2, rowH);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 16px sans-serif';
      ctx.fillText(`${rel} · 座位${p.seat}${p.isDealer ? ' · 庄' : ''} · 桌上油 ${sumOil(p.melds)}`, pad + 12, y + 24);
      ctx.font = '13px sans-serif';
      ctx.fillStyle = '#f6efd9';
      ctx.fillText(`手牌：${sortHand(p.hand).map(cardLabel).join(' ') || '（空）'}`, pad + 12, y + 50);
      ctx.fillStyle = '#bfe3d2';
      ctx.font = '12px sans-serif';
      const melds = p.melds.map((m) => `${meldLabel(m)}(${m.cards.map(cardLabel).join('')})`).join('  ');
      ctx.fillText(`比：${melds || '无'}`, pad + 12, y + 74);
      y += rowH + 10;
    }
    ctx.fillStyle = '#cfe9dd';
    ctx.font = '14px sans-serif';
    ctx.fillText(`牌墙剩余 ${state.wall.length} 张 · 出牌区 ${state.discards.length} 张 · 刚摸 ${state.lastDraw ? cardLabel(state.lastDraw.card) : '无'} · 末弃 ${state.lastDiscard ? cardLabel(state.lastDiscard.card) : '无'}`, pad, y + 20);
    return await new Promise<Blob | null>((resolve) => {
      try { canvas.toBlob((b) => resolve(b), 'image/png'); } catch { resolve(null); }
    });
  } catch {
    return null;
  }
}

// 把快照写进系统剪贴板；不支持或未授权时返回 false（不下载、不阻断提交）
async function copyShotToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}

function currentBugEnv(): BugEnv {
  return {
    userAgent: navigator.userAgent,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    dpr: window.devicePixelRatio || 1,
    now: Date.now(),
  };
}

function openBugModal(): void {
  if (!game) return;
  clearTurnTimer();
  const modal = document.createElement('div');
  modal.className = 'bug-modal-mask';
  modal.id = 'bug-modal';
  modal.innerHTML = `
    <div class="bug-modal" role="dialog" aria-modal="true" aria-label="一键报 Bug">
      <div class="bug-modal-head">
        <h2>一键报 Bug</h2>
        <button class="bug-modal-close" id="bug-close" type="button" aria-label="关闭">×</button>
      </div>
      <p class="bug-modal-tip">系统会自动收集：本局全部操作记录、三家当前手牌与已成的比、按种子复原的开局手牌、牌桌状态与设备环境；局面截图会复制到剪贴板，是否贴到 Issue 由你决定。描述可留空，直接提交。</p>
      <textarea id="bug-desc" class="bug-desc" rows="4" placeholder="简单描述你遇到的问题（可留空）…"></textarea>
      <div class="bug-modal-actions">
        <button class="btn-primary" id="bug-submit" type="button">${GITHUB_BUG_TOKEN ? '提交 Bug' : '提交并打开发布页'}</button>
        <button class="btn-primary btn-ghost" id="bug-cancel" type="button">取消</button>
      </div>
      <p class="bug-modal-note">${GITHUB_BUG_TOKEN
        ? '提交后会自动在项目仓库创建 Issue 并打开该页面，可直接补充描述。'
        : '提交会打开 GitHub 发布页并预填内容。'}</p>
    </div>`;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  document.getElementById('bug-close')!.onclick = close;
  document.getElementById('bug-cancel')!.onclick = close;
  modal.onclick = (e) => { if (e.target === modal) close(); };
  document.getElementById('bug-submit')!.onclick = async () => {
    const btn = document.getElementById('bug-submit') as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = '正在收集…';
    // 在用户点击的同步上下文里先开窗口，避免异步后被浏览器拦截弹窗（仅预填流程需要）
    const prefillWindow = window.open('about:blank', '_blank');
    const desc = (document.getElementById('bug-desc') as HTMLTextAreaElement).value;
    const shot = await captureScreenshot();
    // 截图只放剪贴板：贴不贴到 Issue 由用户自己决定（不下载文件）
    const shotCopied = shot ? await copyShotToClipboard(shot) : false;
    const report = collectBugReport(game!.state, game!.humanSeat(), currentBugEnv(), desc);

    // 优先用内置 token 直接创建 Issue（正文走 POST，不受 URL 长度限制）；失败时退回预填发布页
    if (GITHUB_BUG_TOKEN) {
      btn.textContent = '正在提交…';
      const created = await postBugReport(report);
      if (created) {
        // 直接把预开的窗口导航到 Issue 页面，用户可立即查看、补充描述
        openIssueWindow(prefillWindow, created.url);
        showBugDone({
          mode: 'created', issueUrl: created.url, issueNumber: created.number,
          omittedSteps: 0, totalSteps: report.steps.length, shotCopied,
        });
        return;
      }
    }

    // 长对局的操作记录会把 URL 撑到 8KB 以上（GitHub 直接 414）：自动省略较早记录并告知
    const { url: issueUrl, omittedSteps } = buildIssueUrlResult(report);
    let opened = false;
    if (prefillWindow) {
      try { prefillWindow.location.href = issueUrl; opened = true; } catch { /* 交给下方降级 */ }
    }
    if (!opened) {
      // 弹窗被拦截时降级：复制 URL 到剪贴板并提示
      try { void navigator.clipboard?.writeText(issueUrl); } catch { /* 忽略 */ }
      window.location.href = issueUrl;
      return;
    }
    showBugDone({
      mode: 'prefill', issueUrl, omittedSteps, totalSteps: report.steps.length,
      apiFailed: Boolean(GITHUB_BUG_TOKEN), shotCopied,
    });
  };
}

// 复用提交前预打开的窗口（不会被拦截）；窗口已被关闭时再开一个
function openIssueWindow(win: Window | null, url: string): void {
  if (win && !win.closed) {
    try {
      win.location.href = url;
      return;
    } catch { /* 走下方兜底 */ }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

// 用内置 token 直接调 GitHub API 创建 Issue（正文走 POST，不受 URL 长度限制）
async function postBugReport(report: BugReport): Promise<{ url: string; number?: number } | null> {
  try {
    const res = await fetch(GITHUB_BUG_API, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${GITHUB_BUG_TOKEN}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        title: bugIssueTitle(report),
        body: formatBugReportMarkdown(report),
        labels: ['bug'],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { html_url?: unknown; number?: unknown };
    if (typeof data.html_url !== 'string') return null;
    return { url: data.html_url, number: typeof data.number === 'number' ? data.number : undefined };
  } catch {
    return null;
  }
}

// 提交后的回执：说明 Issue 状态、截图是否在剪贴板与被省略的操作记录（若有）
function showBugDone(p: {
  mode: 'created' | 'prefill';
  issueUrl: string;
  issueNumber?: number;
  omittedSteps: number;
  totalSteps: number;
  shotCopied?: boolean;
  apiFailed?: boolean;
}): void {
  const box = document.querySelector<HTMLElement>('#bug-modal .bug-modal');
  if (!box) return;
  const kept = p.totalSteps - p.omittedSteps;
  const created = p.mode === 'created';
  box.innerHTML = `
    <div class="bug-modal-head">
      <h2>${created ? (p.issueNumber ? `已提交 Issue #${p.issueNumber}` : '已提交 Issue') : '报告已生成'}</h2>
      <button class="bug-modal-close" id="bug-close" type="button" aria-label="关闭">×</button>
    </div>
    <ul class="bug-done-list">
      <li>本局操作记录、三家手牌与已成的比、开局手牌、牌桌状态已写入 Issue 正文</li>
      <li>${p.shotCopied
        ? '局面截图已复制到剪贴板，需要的话在 Issue 编辑框按 ⌘V / Ctrl+V 粘贴，不贴也可以'
        : '局面截图未能复制到剪贴板，如需附上请手动截图'}</li>
      <li>${created ? '已打开 Issue 页面，可直接编辑描述后保存' : '已打开 GitHub 发布页并预填标题与正文，点「Submit new issue」完成提交'}</li>
    </ul>
    ${p.apiFailed ? '<p class="bug-modal-note bug-warn">自动提交未成功（网络异常、token 失效或权限不足），已改为预填发布页。</p>' : ''}
    ${p.omittedSteps > 0
      ? `<p class="bug-modal-note bug-warn">本局共 ${p.totalSteps} 步操作，发布页只预填最近 ${kept} 步（预填模式受 URL 长度限制）。</p>`
      : ''}
    <p class="bug-modal-note">描述不填也能直接提交。</p>
    <div class="bug-modal-actions">
      <a class="bug-done-link" href="${p.issueUrl}" target="_blank" rel="noopener noreferrer">${created ? '查看 Issue' : '再次打开发布页'}</a>
      <button class="btn-primary btn-ghost" id="bug-done-close" type="button">完成</button>
    </div>`;
  const close = () => document.getElementById('bug-modal')?.remove();
  document.getElementById('bug-close')!.onclick = close;
  document.getElementById('bug-done-close')!.onclick = close;
}

// ===== 历史记录（issue #1）：列表 / 单局详情 / 导出 =====
function historyDateText(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function resultBadge(rec: RoundRecord): string {
  const r = rec.result;
  if (r.kind === 'draw') return '<span class="hist-badge draw">荒牌流局</span>';
  const who = relSeatName(r.winner!, rec.humanSeat, rec.playerCount);
  const won = r.winner === rec.humanSeat;
  const type = r.winType === 'self-draw' ? '自摸' : '点炮';
  const tile = winningCardOf(rec);
  return `<span class="hist-badge ${won ? 'win' : 'lose'}">${who} ${type}${tile ? ` <b class="hist-win-tile">${tile}</b>` : ''} · ${r.totalOil} 胡 / ${r.totalDuo} 子</span>`;
}

function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadText(name: string, text: string, mime: string): void {
  downloadBlob(name, new Blob([text], { type: mime }));
}

function showHistory(): void {
  clearTurnTimer();
  game = null;
  tutorial = null;
  const records = loadHistory();
  const head = `<div class="screen history-screen"><div class="history-wrap">
    <div class="hist-head">
      <button class="hist-back" id="hist-back" type="button">← 返回</button>
      <h1>历史记录</h1>
      <span class="hist-total">共 ${records.length} 局</span>
    </div>`;
  if (!records.length) {
    app.innerHTML = `${head}
      <div class="hist-empty">还没有对局记录。打完一局后，这里会保存每局的操作与结果，可复盘或导出给 AI 分析。</div>
      <button class="btn-primary hist-back-home" id="hist-home" type="button">返回菜单</button>
    </div></div>`;
    document.getElementById('hist-back')!.onclick = showSetup;
    document.getElementById('hist-home')!.onclick = showSetup;
    return;
  }

  const rows = records.slice().reverse().map((rec) => `
    <button class="hist-row" data-hist="${rec.id}" type="button">
      <span class="hist-row-main">
        <span class="hist-row-title">第 ${rec.seq} 局 · ${historyDateText(rec.at)}</span>
        ${resultBadge(rec)}
      </span>
      <span class="hist-row-sub">${rec.actions.length} 步操作 · 种子 ${rec.seed} · ${rec.config.oilThreshold} 油起胡</span>
      <span class="hist-row-arrow">›</span>
    </button>`).join('');

  app.innerHTML = `${head}
    <div class="hist-toolbar">
      <button class="hist-tool" id="hist-exp-log" type="button">导出全部 .log</button>
      <button class="hist-tool" id="hist-exp-md" type="button">导出全部 .md</button>
      <button class="hist-tool danger" id="hist-clear" type="button">清空记录</button>
    </div>
    <div class="hist-list">${rows}</div>
    <p class="hist-tip">点某一局查看完整操作记录 · 导出文件可直接交给 AI 复盘分析</p>
  </div></div>`;

  document.getElementById('hist-back')!.onclick = showSetup;
  document.getElementById('hist-exp-log')!.onclick = () =>
    downloadText(`跑胡子历史-${records.length}局.log`, formatLog(records), 'text/plain;charset=utf-8');
  document.getElementById('hist-exp-md')!.onclick = () =>
    downloadText(`跑胡子历史-${records.length}局.md`, formatMarkdown(records), 'text/markdown;charset=utf-8');
  document.getElementById('hist-clear')!.onclick = () => {
    if (window.confirm(`确定清空全部 ${records.length} 局历史记录？此操作不可撤销。`)) {
      clearHistory();
      showHistory();
    }
  };
  document.querySelectorAll<HTMLElement>('[data-hist]').forEach((el) => {
    el.onclick = () => showHistoryDetail(el.dataset.hist!);
  });
}

function showHistoryDetail(id: string): void {
  const rec = loadHistory().find((r) => r.id === id);
  if (!rec) { showHistory(); return; }
  const winTile = winningCardOf(rec);
  // 操作记录：胡牌那一步把最后胡的牌高亮标出（与结算页金框「胡」呼应）
  const actionRows = rec.actions.map((a, i) => {
    const who = relSeatName(a.seat, rec.humanSeat, rec.playerCount);
    const text = actionLine(a);
    const tile = a.type === 'hu' && a.cardId ? cardLabelOf(a.cardId) : '';
    const body = tile ? text.replace(tile, `<b class="hist-win-tile">${tile}</b>`) : text;
    return `<div class="hist-action-line${tile ? ' hu-line' : ''}">${String(i + 1).padStart(3, '0')}. ${who} ${body}</div>`;
  }).join('') || '<div class="hist-empty-inline">无操作记录</div>';
  const r = rec.result;
  const resultLines: string[] = [];
  if (r.kind === 'draw') {
    resultLines.push('牌墙摸尽，无人胡牌，本局流局。');
  } else {
    resultLines.push(`底牌 ${r.baseOil} 胡${r.wakeOil ? ` + 翻醒 ${r.wakeOil} 胡` : ''} = ${r.totalOil} 胡 → 折算 ${r.totalDuo} 子`);
    if (r.winType === 'discard' && r.fromSeat !== undefined) {
      resultLines.push(`放炮者：${relSeatName(r.fromSeat, rec.humanSeat, rec.playerCount)}（付 ${r.settleDuo} 子 ×2）`);
    } else {
      resultLines.push(`自摸：每家付 ${r.settleDuo} 子`);
    }
    for (const p of r.payouts ?? []) {
      resultLines.push(`${relSeatName(p.from, rec.humanSeat, rec.playerCount)} → ${relSeatName(p.to, rec.humanSeat, rec.playerCount)}：${p.amount} 子`);
    }
  }

  app.innerHTML = `<div class="screen history-screen"><div class="history-wrap">
    <div class="hist-head">
      <button class="hist-back" id="hist-detail-back" type="button">← 全部记录</button>
      <h1>第 ${rec.seq} 局详情</h1>
      <span class="hist-total">${historyDateText(rec.at)}</span>
    </div>
    <div class="hist-detail-summary">${resultBadge(rec)}</div>
    <div class="hist-detail-block">
      <div class="hist-block-title">操作记录 <small>${rec.actions.length} 步</small></div>
      <div class="hist-actions-list">${actionRows}</div>
    </div>
    <div class="hist-detail-block">
      <div class="hist-block-title">结算</div>
      <div class="hist-result-lines">
        ${winTile ? `<div class="hist-win-tile-line">最后胡的牌：<b class="hist-win-tile">${winTile}</b></div>` : ''}
        ${resultLines.map((l) => `<div>${l}</div>`).join('')}
      </div>
    </div>
    <div class="hist-toolbar">
      <button class="hist-tool" id="hist-one-log" type="button">导出本局 .log</button>
      <button class="hist-tool" id="hist-one-md" type="button">导出本局 .md</button>
    </div>
    <p class="hist-tip">种子 ${rec.seed} · ${rec.playerCount} 人局 · ${rec.config.oilThreshold} 油起胡</p>
  </div></div>`;

  document.getElementById('hist-detail-back')!.onclick = showHistory;
  document.getElementById('hist-one-log')!.onclick = () =>
    downloadText(`跑胡子-第${rec.seq}局.log`, formatLog([rec]), 'text/plain;charset=utf-8');
  document.getElementById('hist-one-md')!.onclick = () =>
    downloadText(`跑胡子-第${rec.seq}局.md`, formatMarkdown([rec]), 'text/markdown;charset=utf-8');
}

// 教学首页：8 课列表 + 进度，按顺序解锁，已学完的课可以重学
function showTutorialHome(notice = ''): void {
  clearTurnTimer();
  tutorial = null;
  game = null;
  pendingReveal = false;
  selectedCardId = null;
  const done = loadTutProgress();
  const total = TUTORIAL_LESSONS.length;
  const cur = done >= total ? total - 1 : done;

  const cards = TUTORIAL_LESSONS.map((l, i) => {
    const completed = i < done;
    const unlocked = i <= done || completed;
    const status = completed ? 'done' : i === cur ? 'current' : unlocked ? 'open' : 'locked';
    const badge = completed
      ? (i === total - 1 ? '已出师 🎓' : '已学完 ✓')
      : status === 'current' ? '下一课'
        : unlocked ? '重学' : '🔒 未解锁';
    return `<button class="lesson-card ${status}" data-lesson="${i}" type="button" ${unlocked ? '' : 'disabled'}>
      <span class="li-no">${l.exam ? '🎓' : i + 1}</span>
      <span class="li-main">
        <span class="li-title">${l.title}</span>
        <span class="li-desc">${l.subtitle}</span>
      </span>
      <span class="li-state">${badge}</span>
    </button>`;
  }).join('');

  const primary = done >= total
    ? '<button class="btn-primary" id="tut-primary" type="button">复习出师考试</button>'
    : `<button class="btn-primary" id="tut-primary" type="button">${done === 0 ? '开始第 1 课' : `继续学习 · 第 ${done + 1} 课`}</button>`;

  app.innerHTML = `
    <div class="screen tut-screen tut-home-screen">
      <div class="tut-home-card">
        <div class="tut-topbar">
          <button class="tut-back" id="tut-home-back" type="button">← 返回开局</button>
          <span class="tut-pill">新手教学</span>
        </div>
        <h1>从认牌到出师</h1>
        <div class="tut-home-sub">8 课循序渐进，把跑胡子的规则一课一课教会 · ${done >= total ? '已出师 🎓' : `已学完 ${done} / ${total} 课`}</div>
        ${notice ? `<div class="tut-notice">${notice}</div>` : ''}
        <div class="tut-progress-track"><i style="width:${Math.round((done / total) * 100)}%"></i></div>
        <div class="lesson-grid">${cards}</div>
        ${primary}
        ${done > 0 ? '<button class="tut-reset" id="tut-reset" type="button">重置学习进度</button>' : ''}
      </div>
    </div>`;

  document.getElementById('tut-home-back')!.addEventListener('click', showSetup);
  document.getElementById('tut-primary')!.addEventListener('click', () => {
    if (done >= total) startTutorialLesson(total - 1);
    else startTutorialLesson(Math.min(done, total - 1));
  });
  document.querySelectorAll<HTMLButtonElement>('.lesson-card').forEach((btn) => {
    btn.addEventListener('click', () => startTutorialLesson(Number(btn.dataset.lesson)));
  });
  document.getElementById('tut-reset')?.addEventListener('click', () => {
    saveTutProgress(0);
    showTutorialHome();
  });
}

function startTutorialLesson(index: number, stepIndex = 0): void {
  if (index < 0 || index >= TUTORIAL_LESSONS.length) return;
  clearTurnTimer();
  game = null;
  pendingReveal = false;
  selectedCardId = null;
  tutorial = {
    lessonIndex: index,
    stepIndex,
    quizPicked: null,
    quizSolved: false,
    wrongChoices: [],
    boardDone: false,
    hint: '',
    mistakes: 0,
  };
  renderTutorialStep();
}

// 按当前步骤渲染：讲解 / 测验走卡片页，牌桌实操走真实牌桌 + 教练条
function renderTutorialStep(): void {
  if (!tutorial) return;
  clearTurnTimer();
  selectedCardId = null;
  tutorial.quizPicked = null;
  tutorial.quizSolved = false;
  tutorial.wrongChoices = [];
  tutorial.boardDone = false;
  tutorial.hint = '';
  const step = currentTutStep();
  if (!step) return;
  if (step.kind === 'board') {
    const state = createTutorialScenario(step.scenario);
    const g = new LocalGame({ ...state.config }, 'normal');
    g.state = state;
    g.controllers = ['human', 'ai', 'ai'];
    g.roundNumber = 1;
    game = g;
    render(state, []);
  } else {
    game = null;
    renderTutorialSlide(step);
  }
}

function renderTutorialSlide(step: SlideStep): void {
  if (!tutorial) return;
  const lesson = TUTORIAL_LESSONS[tutorial.lessonIndex];
  const total = lesson.steps.length;
  const idx = tutorial.stepIndex;
  const dots = lesson.steps.map((_, i) =>
    `<i class="${i < idx ? 'done' : i === idx ? 'cur' : ''}"></i>`).join('');

  let quizHTML = '';
  if (step.quiz) {
    const q = step.quiz;
    const solved = tutorial.quizSolved;
    const wrong = tutorial.wrongChoices;
    const opts = q.options.map((o, i) => {
      const cls = solved && o.correct ? 'correct' : wrong.includes(i) ? 'wrong' : '';
      const disabled = solved || wrong.includes(i);
      return `<button class="tut-opt ${cls}" data-opt="${i}" type="button" ${disabled ? 'disabled' : ''}>
        <b>${String.fromCharCode(65 + i)}.</b> ${o.label}</button>`;
    }).join('');
    let feedback = '';
    if (solved) feedback = `<div class="tut-feedback ok">✓ ${q.explain}</div>`;
    else if (wrong.length > 0) feedback = `<div class="tut-feedback bad">${q.wrongHint ?? '不对哦，再想想，可以再选一次。'}</div>`;
    quizHTML = `<div class="tut-quiz">
      <div class="tut-question">${q.question}</div>
      <div class="tut-options">${opts}</div>
      ${feedback}
    </div>`;
  }

  const canNext = !step.quiz || tutorial.quizSolved;
  const isLast = idx === total - 1;
  const nextLabel = isLast ? (lesson.exam ? '完成考试' : '完成本课') : '下一步';
  app.innerHTML = `
    <div class="screen tut-screen">
      <div class="tut-wrap">
        <div class="tut-topbar on-felt">
          <button class="tut-back" id="tut-exit" type="button">← 退出教学</button>
          <div class="tut-crumb">${lesson.exam ? '出师考试' : `第 ${tutorial.lessonIndex + 1} 课 · ${lesson.title}`}</div>
          <div class="tut-stepinfo"><span>${idx + 1} / ${total}</span><div class="tut-dots">${dots}</div></div>
        </div>
        <div class="tut-card">
          <div class="tut-kicker">${lesson.exam ? `出师考试 · 第 ${idx + 1} 题 / 共 ${total} 题` : `第 ${tutorial.lessonIndex + 1} 课 · ${lesson.title}`}</div>
          <h1>${step.title}</h1>
          <div class="tut-body">${step.body}</div>
          ${quizHTML}
          <div class="tut-actions">
            ${canNext
              ? `<button class="btn-primary" id="tut-next" type="button">${nextLabel}</button>`
              : '<span class="tut-wait">选出正确答案后继续</span>'}
          </div>
        </div>
      </div>
    </div>`;

  document.getElementById('tut-exit')!.addEventListener('click', () => showTutorialHome());
  document.getElementById('tut-next')?.addEventListener('click', tutorialNext);
  if (step.quiz && !tutorial.quizSolved) {
    document.querySelectorAll<HTMLButtonElement>('[data-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!tutorial || tutorial.quizSolved) return;
        const i = Number(btn.dataset.opt);
        if (tutorial.wrongChoices.includes(i)) return;
        const opt = step.quiz!.options[i];
        tutorial.quizPicked = i;
        if (opt.correct) {
          tutorial.quizSolved = true;
        } else {
          tutorial.wrongChoices.push(i);
          tutorial.mistakes += 1;
        }
        renderTutorialSlide(step);
      });
    });
  }
}

function tutorialNext(): void {
  if (!tutorial) return;
  const lesson = TUTORIAL_LESSONS[tutorial.lessonIndex];
  if (tutorial.stepIndex < lesson.steps.length - 1) {
    tutorial.stepIndex += 1;
    renderTutorialStep();
    return;
  }
  finishTutorialLesson();
}

function finishTutorialLesson(): void {
  if (!tutorial) return;
  const idx = tutorial.lessonIndex;
  const mistakes = tutorial.mistakes;
  const prev = loadTutProgress();
  saveTutProgress(Math.max(prev, idx + 1));
  if (idx === TUTORIAL_LESSONS.length - 1) {
    showGraduation(mistakes);
    return;
  }
  const title = TUTORIAL_LESSONS[idx].title;
  showTutorialHome(idx >= prev
    ? `第 ${idx + 1} 课「${title}」完成！下一课已解锁。`
    : `第 ${idx + 1} 课「${title}」复习完成！`);
}

function showGraduation(mistakes: number): void {
  clearTurnTimer();
  tutorial = null;
  game = null;
  pendingReveal = false;
  selectedCardId = null;
  const skills = ['认牌与红牌', '比与油数', '摸打与视角', '碰 · 吃', '扫 · 开舵/开招 · 扫穿', '自摸 · 点炮', '翻醒 · 分大小写', '按子结算'];
  app.innerHTML = `
    <div class="screen tut-screen">
      <div class="tut-home-card tut-graduate">
        <div class="grad-cap">🎓</div>
        <h1>恭喜出师！</h1>
        <div class="grad-sub">${mistakes === 0 ? '出师考试全部一次答对，太厉害了！' : `出师考试已完成（答错 ${mistakes} 次，都弄懂啦）。`}</div>
        <div class="grad-skills">${skills.map((s) => `<span>${s}</span>`).join('')}</div>
        <div class="rule-note" style="text-align:left">现在你已经学会跑胡子的全部基础规则。去实战里试一局吧——记住：<b>全部成比（有 4 张比时带一对将，没有 4 张比时 7 组比即可）+ 够 10 油</b>就能胡，<b>有胡必胡</b>！</div>
        <button class="btn-primary" id="grad-play" type="button">去实战开局</button>
        <button class="btn-primary btn-ghost" id="grad-home" type="button">返回教学首页</button>
      </div>
    </div>`;
  document.getElementById('grad-play')!.addEventListener('click', showSetup);
  document.getElementById('grad-home')!.addEventListener('click', () => showTutorialHome());
}

// 教学牌桌实操：只接受当前任务要求的操作，做错给提示不扣分，做对结算出成功卡片
function tutorialSubmit(action: Action): void {
  if (!game || !tutorial || tutorial.boardDone) return;
  const step = currentTutStep();
  if (!step || step.kind !== 'board') return;
  const exp = step.expect;
  const ok = action.type === exp.type && (!exp.cardId || action.cardId === exp.cardId);
  selectedCardId = null;
  if (!ok) {
    tutorial.hint = step.hint;
    render(game.state, []);
    return;
  }
  tutorial.hint = '';
  if (action.type === 'hu') {
    // 胡牌任务保留当前牌面 + 成功卡片讲解，不直接跳到结算页
    tutorial.boardDone = true;
    playActionSfx('hu');
    render(game.state, []);
    return;
  }
  const res = applyAction(game.state, action);
  if (res.error) {
    tutorial.hint = '这一步现在还不能这样走，再试试。';
    render(game.state, []);
    return;
  }
  playActionSfx(action.type);
  game.state = res.state;
  tutorial.boardDone = true;
  render(game.state, []);
}

function tutorialSuccessHTML(step: BoardStep): string {
  return `<div class="tut-modal-mask">
    <div class="tut-modal">
      <div class="tut-check">✓</div>
      <h2>${step.successTitle}</h2>
      <div class="tut-modal-body">${step.successBody}</div>
      <button class="btn-primary" id="tut-next" type="button">下一步</button>
    </div>
  </div>`;
}

// 开始一局：抽牌定庄时先展示结果，确认后再让 AI 行动；胡家连庄则直接开打
// 历史归档（issue #1）：同一局面多次渲染只归档一次
let lastArchivedKey = '';

function archiveRoundIfNeeded(state: GameState): void {
  if (state.phase !== 'game-over' || lastArchivedKey === stateKey(state)) return;
  lastArchivedKey = stateKey(state);
  const history = loadHistory();
  const seq = history.length ? Math.max(...history.map((r) => r.seq)) + 1 : 1;
  const next = appendRecord(history, buildRecord(state, game!.humanSeat(), seq));
  saveHistory(next);
}

function startRound(): void {
  if (!game) return;
  clearAISteps();
  selectedCardId = null;
  pendingReveal = false;
  lastArchivedKey = '';
  game.start(false);
  if (game.lastRoundUsedDraw) {
    pendingReveal = true;
    render(game.state, []);
  } else {
    playAISteps(AI_FIRST_MS);
  }
}

function dismissReveal(): void {
  if (!game || !pendingReveal) return;
  pendingReveal = false;
  render(game.state, []);
  playAISteps(AI_FIRST_MS);
}

function render(state: GameState, events: GameEvent[]): void {
  if (!game) return;
  clearTurnTimer();
  clearForcedMeldTimer();
  if (events.length) playEventSounds(events);
  selectedCardId = null; // 每次重渲染清空选中的手牌（点牌选中由 bindUI 维护，D-056）
  const last = events[events.length - 1];
  // 重舵免打：即便立即轮到下家，也把「重舵免打」提示显示出来（D-037）
  const chongduoEvent = events.find((e) => e.text.includes('重舵免打'));
  const me = game.humanSeat();
  const myPlayer = state.players[me];
  // 视角以我为准：我在下方，右侧下家、上方对家、左侧上家（4 人局）
  const view = viewLayout(state, me);
  // 新手教学牌桌步骤：用教学 HUD（退出 / 重来）替换普通 HUD，并加教练任务条
  const tutRaw = tutorial ? currentTutStep() : null;
  const tutStep = tutRaw && tutRaw.kind === 'board' ? tutRaw : null;
  const tutBoard = Boolean(tutorial && tutStep);

  // 结算：先归档本局历史（胡牌与荒牌都记录），再渲染结算页
  if (state.phase === 'game-over') {
    archiveRoundIfNeeded(state);
  }
  if (state.phase === 'game-over' && state.settleResult) {
    renderResult(state);
    return;
  }
  if (state.phase === 'game-over') {
    // 荒牌：下局重新抽牌定庄
    app.innerHTML = `<div class="screen setup"><div class="setup-card"><h1>荒牌</h1>
      <div class="sub" style="margin:16px 0">牌墙摸尽，本局流局 · 下局重新抽牌定庄</div>
      <button class="btn-primary" id="again-btn">再来一局</button>
      <button class="btn-primary btn-ghost" id="menu-btn" style="margin-top:8px">返回菜单</button></div></div>`;
    document.getElementById('again-btn')!.onclick = () => startRound();
    document.getElementById('menu-btn')!.onclick = showSetup;
    return;
  }

  const humanActions = game.humanActions();
  const isMyTurn = humanActions.length > 0;
  const canDiscard = isMyTurn && humanActions.some((a) => a.type === 'discard');
  const canHu = humanActions.some((a) => a.type === 'hu');
  const canPeng = humanActions.some((a) => a.type === 'peng');
  const canChi = humanActions.some((a) => a.type === 'chi');
  // 强制比（摸牌后的扫 / 扫穿 / 开舵，或响应别人弃牌的开舵 / 扫穿）：内核只给这一个选项
  const meldAction = humanActions.find((a) => a.type === 'kan' || a.type === 'saochuan' || a.type === 'kaiduo');
  // 响应阶段轮到我：响应别人弃牌（response）或别人摸到并亮出的牌（draw-response），
  // 有可响应的动作，或只能「过」也由玩家自己点（不再自动过牌，D-056）
  const isResponseTurn = state.phase === 'response' || state.phase === 'draw-response';
  const mustRespond = isResponseTurn && humanActions.length > 0;
  // 摸牌决策（不胡不扫 → 亮牌）与摸牌亮出后自己决定吃 / 直接弃牌
  const isDrawDecision = state.phase === 'discard' && state.lastDraw?.seat === me;
  const isDrawClaim = state.phase === 'draw-claim' && state.lastDraw?.seat === me;
  // 当前是否真正轮到玩家做决策：humanActions 已按座位给出合法动作
  const myTurn = !pendingReveal && humanActions.length > 0;
  // 清张（D-072）：做完这次操作即进入听牌（再补一张就能胡且油数达标）。
  // 清张标记优先于吃 / 碰 / 扫 / 扫穿 / 开招 / 开舵，胡仍最高优先。
  const qingZhangSet = myTurn && !tutBoard
    ? qingZhangActionSet(state, me, humanActions)
    : new Set<Action>();
  // 当前行动/出牌的人：轮到我 → 我；否则响应阶段看谁打出/摸出牌，其余看 currentSeat
  const activeSeat = myTurn
    ? me
    : isResponseTurn
      ? (state.lastDiscard?.seat ?? state.lastDraw?.seat ?? state.currentSeat)
      : state.currentSeat;
  // 当前油数 = 桌上比油 + 手牌已成型牌组（坎/碰/顺子等）的油，跟着手牌分组的实际形态计算
  const myTableOil = sumOil(myPlayer.melds);

  // D-074：摸到的牌绝不入手牌，内核单独放在 lastDraw；界面直接取它显示在摸牌区
  const myDrawn = state.lastDraw?.seat === me ? state.lastDraw.card : undefined;
  // 摸牌后能直接做的操作（自摸胡 / 扫 / 扫穿 / 开舵 / 自摸吃），用于比区与提示
  const drawOps = myDrawn
    ? humanActions.filter((a) =>
        (a.type === 'hu' || a.type === 'kan' || a.type === 'saochuan'
          || a.type === 'kaiduo' || a.type === 'chi')
        && a.cardId === myDrawn.id)
    : [];
  const DRAW_OP_LABEL: Record<string, string> = { hu: '可胡', kan: '可扫', saochuan: '可扫穿', kaiduo: '可开舵', chi: '可吃' };
  // 清张标记优先于其他操作提示（D-072）
  const drawOpLabel = (o: Action): string => qingZhangSet.has(o) ? '清张' : (DRAW_OP_LABEL[o.type] ?? '可操作');
  // 强制比（扫 / 扫穿 / 开舵 / 开招）：能做就必须做，不能打牌、不能碰；
  // 响应别人弃牌时的扫穿 / 开舵 / 开招同样强制，不能过、不能吃
  const MELD_BTN: Record<string, string> = { kan: '扫', saochuan: '扫穿', kaiduo: '开舵' };
  // 四张亮牌的两种来源：比区已有碰再接第 4 张叫「开舵」，手牌三张 + 别人打出第 4 张叫「开招」
  const meldBtnLabel = (a: Action): string =>
    a.type === 'kaiduo' ? (a.fromPeng === false ? '开招' : '开舵') : (MELD_BTN[a.type] ?? '比');
  const forcedMeld = meldAction && !canHu ? meldAction : null;
  // 当前应该做什么操作的提示（hintText）在建立手牌标记后统一计算，见下方 computeHint

  // 对手块：只显示头像、家名与暗牌背（比和出牌各自放到该玩家自己的区域）
  const opponentHTML = (seat: number): string => {
    const p = state.players[seat];
    if (!p || p.seat === me) return '';
    const active = !myTurn && p.seat === activeSeat;
    const backCards = Array.from({ length: Math.min(p.hand.length, 8) }, () => '<div class="card back"></div>').join('');
    return `<div class="opponent ${active ? 'active' : ''}">
      <div class="avatar">👤</div>
      <div class="name">${windOf(state, p.seat)}家${p.isDealer ? ' 庄' : ''}<small class="rel-tag">（${relLabel(state, p.seat, me)}）</small>${p.online ? '' : ' 离线'}${active ? `<span class="turn-tag">${isResponseTurn ? '响应中' : '出牌中'}</span>` : ''}</div>
      <div class="backs">${backCards}</div>
    </div>`;
  };

  const hasSeat = (seat: number): boolean => Boolean(state.players[seat]);

  // 某家的比区：比区在牌桌上、各家自己的正前方（我的在手牌上方、对家的在头像下方、下家的在头像左侧）。
  // 一组比竖向堆叠成一摞（与手牌成比组一致）：从上往下数的第一张是"压在最下面"那张（只露上端字），
  // 凑成这组的那张牌（吃进来的牌）就放在第一张；其余牌依次叠上来，最后一张完整可见；
  // 多组比从左到右排开（先形成的在左，下火组紧随主比并带「下火」角标）。
  // 我的比区里额外放「刚摸到的牌」：标「摸」，放在比右侧；可胡/可扫/可扫穿时亮起对应操作提示
  const meldZoneHTML = (seat: number): string => {
    const p = state.players[seat];
    if (!p) return '';
    // D-074：摸到的牌不入手牌，单独放在摸牌区；自己扫过之前不向别家亮牌面，
    // 不扫而亮出（draw-response / draw-claim）后所有玩家都能看到这张牌
    const seatDrawn = state.lastDraw?.seat === seat ? state.lastDraw.card : undefined;
    const isMine = seat === me;
    const revealedToOthers = state.phase !== 'discard';
    const showDrawn = !!seatDrawn && (isMine || revealedToOthers);
    let drawnHTML = '';
    if (seatDrawn && (isMine || revealedToOthers)) {
      const myOps = isMine ? drawOps : [];
      const drawHasQZ = myOps.some((o) => qingZhangSet.has(o));
      const opCls = myOps.length ? `act-mark act-${drawHasQZ ? 'qingzhang' : myOps[0].type}` : '';
      // 摸到的这张牌能扫 / 扫穿时，扫是盖牌：对其他人不展示牌面（这里仍让本人看清牌面，并标「盖」）
      const willCover = myOps.some((o) => o.type === 'kan' || o.type === 'saochuan');
      const opsHTML = myOps.length
        ? `<span class="drawn-ops">${myOps.map((o) => `<span class="drawn-op${qingZhangSet.has(o) ? ' act-qingzhang' : ` act-${o.type}`}">${drawOpLabel(o)}</span>`).join('')}</span>`
        : (!isMine && revealedToOthers ? '<span class="drawn-ops"><span class="drawn-op">亮牌</span></span>' : '');
      // 摸到的牌可点：draw-claim 阶段点它即直接弃掉（D-074），或选中后点对应动作按钮（D-056）
      const chiList = humanActions.filter((a) => a.type === 'chi');
      const drawnMeldKeys = myOps.map((o) => (o.type === 'chi' ? `chi:${chiList.indexOf(o)}` : o.type));
      const drawnMeldAttr = drawnMeldKeys.length ? ` data-meld-act="${drawnMeldKeys.join(' ')}"` : '';
      const visibleCard = isMine || revealedToOthers
        ? cardHTML(seatDrawn, `drawn-card ${isMine && canDiscard ? 'selectable' : ''} ${opCls}`, '', drawnMeldAttr)
        : '<div class="card back"></div>';
      drawnHTML = `<div class="drawn-slot${myOps.length ? ' has-op' : ''}${willCover ? ' will-cover' : ''}">
        <div class="drawn-card-box">
          <span class="drawn-flag">摸</span>
          ${willCover ? '<span class="cover-tag drawn-cover" title="可扫：扫是盖牌，这张牌盖着放，不向其他玩家展示牌面；只有你自己能看到">盖</span>' : ''}
          ${visibleCard}
        </div>
        ${opsHTML}
      </div>`;
    }
    const chips = p.melds.map((m) => {
      const label = meldLabel(m);
      const mine = p.seat === me;
      // 盖牌比（扫 / 坎 / 扫穿）：不向其他玩家展示牌面 —— 对手的只显示盖着的牌背；
      // 自己的本人能看牌面，但标「盖」提醒这是盖牌。其余比（吃 / 碰 / 开舵 / 下火）直接亮出牌面
      const hideFaces = !!m.concealed && !mine;
      // 过扫 / 臭偎（D-076）：盖两张、翻一张；对手只看到明示的那一张，其余为牌背
      const cards = hideFaces
        ? meldStackCards(m).map((c) =>
            m.revealedCardId && c.id === m.revealedCardId ? cardHTML(c) : '<div class="card back"></div>').join('')
        : meldStackCards(m).map((c) => cardHTML(c)).join('');
      const tag = `${m.guosao ? '过扫 · ' : ''}${m.xiahuo ? '下火 · ' : ''}`;
      const coverTag = m.concealed
        ? `<span class="cover-tag" title="${m.guosao ? '过扫 / 臭偎：盖两张、翻一张' : (mine ? '盖牌：牌面只有你自己能看到，不向其他玩家展示' : '盖牌：牌面不向其他人展示')}">盖</span>`
        : '';
      const coverNote = m.concealed
        ? (m.guosao ? '（过扫 · 盖二翻一）' : (hideFaces ? '（盖牌 · 不展示牌面）' : '（盖牌）'))
        : '';
      const cls = ['meld', m.xiahuo ? 'xiahuo' : '', m.concealed ? 'concealed' : '', hideFaces ? 'covered' : '']
        .filter(Boolean).join(' ');
      return `<div class="${cls}" title="${windOf(state, p.seat)}家 · ${tag}${label}${coverNote}">${cards}${coverTag}${m.xiahuo ? '<span class="xiahuo-tag">下火</span>' : ''}</div>`;
    }).join('');
    const isEmpty = !p.melds.length && !showDrawn;
    return `<div class="meld-zone seat-${view.rel(p.seat)} ${isEmpty ? 'empty' : ''} ${showDrawn ? 'has-drawn' : ''}" title="${windOf(state, p.seat)}家比区">
      <span class="wind-tag">${windOf(state, p.seat)}</span>
      <div class="meld-chips">${chips || (showDrawn ? '' : '<span class="zone-empty">比</span>')}</div>
      ${drawnHTML}
    </div>`;
  };

  // 某家的出牌区（棋牌区）：放在该玩家自己的右手边（东=右下 / 南=右上 / 西=左上 / 北=左下）。
  // 不再逐张标注归属风位；每 3 张竖叠成一摞，第 4 张起横向另起一摞（从左到右按出牌先后），
  // 摞内最新打出的牌在最上面（完整可见、层级最高），最新打出的一张金框闪烁并标注「刚出」
  const discardSlotHTML = (seat: number): string => {
    const p = state.players[seat];
    if (!p) return '';
    // 出牌区角落按"相对我的方位"摆：0=我(右下) 1=下家(右上) 2=对家(左上) 3=上家(左下)
    const CORNERS: Record<number, string> = { 0: 'my-d', 1: 'south-d', 2: 'west-d', 3: 'north-d' };
    const seatPos = view.rel(seat);
    const latestIdx = state.discards.length - 1;
    const mine = state.discards
      .map((d, i) => ({ ...d, i }))
      .filter((d) => d.seat === seat);
    const hasFresh = mine.some((d) => d.i === latestIdx);
    const cols = [];
    for (let start = 0; start < mine.length; start += 3) {
      const chunk = mine.slice(start, start + 3);
      const tiles = chunk.slice().reverse().map((d) => {
        const isLatest = d.i === latestIdx;
        const z = 100 - (latestIdx - d.i); // 越新层级越高
        return `<div class="discard-tile ${isLatest ? 'latest' : ''}" style="z-index:${z}">
          ${cardHTML(d.card, isLatest ? 'latest-discard' : '')}
        </div>`;
      }).join('');
      cols.push(`<div class="discard-col">${tiles}</div>`);
    }
    return `<div class="slot slot-${CORNERS[seatPos]}">
      <div class="discard-zone seat-${seatPos}">
        <div class="zone-title ${hasFresh ? 'fresh' : ''}"><span class="wind-tag">${windOf(state, seat)}</span><span>${hasFresh ? '刚出' : '出牌'}</span><small>${mine.length}</small></div>
        <div class="discard-river">${cols.join('') || '<span class="zone-empty">暂无</span>'}</div>
      </div>
    </div>`;
  };

  // 动作条显示条件（D-056）：响应阶段轮到我（含只能过）就显示；
  // 出牌阶段有牌可出 / 可胡 / 可吃 / 强制比时显示（「出牌」按钮 + 可选的胡 / 比 / 吃按钮）；
  // 教学只在可胡 / 可吃 / 强制比时显示
  const showActionBar = !pendingReveal && (mustRespond
    || (isMyTurn && (canHu || canChi || !!meldAction || (!tutBoard && !isResponseTurn && canDiscard))));
  const chiActions = humanActions.filter((a) => a.type === 'chi');
  // 自摸吃是可选的（issue #10 / D-074）：他家都不要后轮到自己，吃可以「过」，过即直接弃掉摸到的牌
  const selfChiKey = isDrawClaim && canChi
    ? `${state.round}:${me}:${state.lastDraw?.card.id ?? ''}:${myPlayer.hand.length}`
    : '';
  const declinedSelfChi = !!selfChiKey && declinedSelfChiFor === selfChiKey;
  // 吃按钮按牌面组合去重：手里有多张同牌时同一吃法会重复生成（如吃·伍陆柒 ×4），界面只显示一种
  const chiFaceKey = (a: Action): string => {
    const handCards = (a.cardIds ?? [])
      .map((id) => myPlayer.hand.find((c) => c.id === id))
      .filter((c): c is Card => !!c);
    const trigger = state.phase === 'response' ? state.lastDiscard?.card : state.lastDraw?.card;
    const cards = trigger ? sortHand([trigger, ...handCards]) : handCards;
    return `${a.meldType ?? ''}:${cards.map((c) => cardLabel(c)).join('')}`;
  };
  const chiEntries: { action: Action; index: number; face: string }[] = [];
  // 每个吃动作 → 它所属去重按钮的索引（同一牌面的重复组合映射到同一个按钮）
  const chiEntryByAction = new Map<Action, number>();
  {
    const seen = new Set<string>();
    const keyToIndex = new Map<string, number>();
    chiActions.forEach((a, i) => {
      const key = chiFaceKey(a);
      const existing = keyToIndex.get(key);
      if (seen.has(key) && existing !== undefined) {
        chiEntryByAction.set(a, existing);
        return;
      }
      seen.add(key);
      keyToIndex.set(key, i);
      chiEntryByAction.set(a, i);
      chiEntries.push({ action: a, index: i, face: key.slice(key.indexOf(':') + 1) });
    });
  }

  // 可碰/吃/扫/扫穿时，把手牌里会用到的那几张标出来：
  // 同一张牌可能同时参与多种动作（如可吃顺子又可吃一二三），用不同颜色的小标签区分；
  // 悬停动作按钮时再聚焦高亮该按钮对应的那几张牌。
  // 同时建立「手牌 → 比动作键」映射，支持直接点带角标的手牌执行对应比（D-036）。
  const marksByCard = new Map<string, { cls: string; label: string; hi: string[] }[]>();
  const meldActsByCard = new Map<string, string[]>();
  const addMark = (ids: string[], cls: string, label: string, hi: string, actKey?: string): void => {
    for (const id of ids) {
      const list = marksByCard.get(id) ?? [];
      const found = list.find((m) => m.cls === cls && m.label === label);
      if (found) {
        if (!found.hi.includes(hi)) found.hi.push(hi);
      } else {
        list.push({ cls, label, hi: [hi] });
      }
      marksByCard.set(id, list);
      if (actKey) {
        const acts = meldActsByCard.get(id) ?? [];
        if (!acts.includes(actKey)) acts.push(actKey);
        meldActsByCard.set(id, acts);
      }
    }
  };
  if (showActionBar) {
    const sameFace = (a: Card, b: Card): boolean => a.case === b.case && a.rank === b.rank;
    const discardCard = state.lastDiscard?.card;
    const drawnCard = state.lastDraw?.card;
    // 碰 / 开招 / 扫的触发牌：响应弃牌阶段看 lastDiscard，摸牌及亮牌阶段看 lastDraw（D-074）
    const triggerCard = state.phase === 'response' ? discardCard : drawnCard;
    for (const a of humanActions) {
      if (a.type === 'peng' && triggerCard) {
        const ids = myPlayer.hand.filter((c) => sameFace(c, triggerCard)).map((c) => c.id);
        addMark(ids, 'peng', '碰', 'peng', 'peng');
      } else if (a.type === 'chi' && a.cardIds) {
        if (declinedSelfChi) continue; // 已点「过」不吃：不再标吃角标
        const idx = chiEntryByAction.get(a) ?? chiActions.indexOf(a);
        addMark(a.cardIds, 'chi', '吃', `chi${idx}`, `chi:${idx}`);
      } else if (a.type === 'kan' || a.type === 'saochuan' || a.type === 'kaiduo') {
        // 触发牌：响应阶段是别人打出的弃牌，摸牌阶段是刚摸到的牌；
        // 标记手牌里与它同牌面的那几张（不含触发牌本身）。
        if (triggerCard) {
          const ids = myPlayer.hand
            .filter((c) => c.id !== triggerCard.id && sameFace(c, triggerCard))
            .map((c) => c.id);
          const label = a.type === 'saochuan' ? '扫穿' : a.type === 'kaiduo' ? (a.fromPeng === false ? '开招' : '开舵') : '扫';
          addMark(ids, a.type, label, a.type, a.type);
        }
      }
    }
    // 清张（D-072）：做完即听牌的操作位于最高优先级——把用到的手牌角标统一换成「清张」，
    // 取代吃 / 碰 / 扫 / 扫穿 / 开招 / 开舵；悬停高亮 token 与点牌动作映射保持不变。
    const qzHiByCard = new Map<string, string[]>();
    for (const a of humanActions) {
      if (!qingZhangSet.has(a)) continue;
      let ids: string[] = [];
      let hi = '';
      if (a.type === 'peng' && triggerCard) {
        ids = myPlayer.hand.filter((c) => sameFace(c, triggerCard)).map((c) => c.id);
        hi = 'peng';
      } else if (a.type === 'chi' && a.cardIds && !declinedSelfChi) {
        ids = a.cardIds.slice();
        hi = `chi${chiEntryByAction.get(a) ?? chiActions.indexOf(a)}`;
      } else if (a.type === 'kan' || a.type === 'saochuan' || a.type === 'kaiduo') {
        if (triggerCard) {
          ids = myPlayer.hand
            .filter((c) => c.id !== triggerCard.id && sameFace(c, triggerCard))
            .map((c) => c.id);
          hi = a.type;
        }
      } else if (a.type === 'discard' && a.cardId && a.cardId !== drawnCard?.id) {
        ids = [a.cardId]; // 从手牌打出这张即清张（听牌）；弃摸牌不在手牌里，由摸牌区标示
      }
      for (const id of ids) {
        const list = qzHiByCard.get(id) ?? [];
        if (hi && !list.includes(hi)) list.push(hi);
        qzHiByCard.set(id, list);
      }
    }
    for (const [id, qzHi] of qzHiByCard) {
      const old = marksByCard.get(id) ?? [];
      const allHi = [...new Set([...old.flatMap((m) => m.hi), ...qzHi])];
      marksByCard.set(id, [{ cls: 'qingzhang', label: '清张', hi: allHi }]);
    }
  }

  // AI 推荐（D-036 / D-056 / D-067）：辅助开启时（默认开启），轮到玩家决策用 AI 策略算一个推荐动作，高亮其按钮与用到的手牌；
  // 可在 HUD 一键关闭（aiHintOn 持久化到 localStorage）。教学与揭示层不显示。
  let recAction: Action | undefined;
  let recCardIds: string[] = [];
  let recChiEntryIndex: number | undefined;
  if (aiHintOn && myTurn && !tutBoard && !pendingReveal) {
    const pick = chooseAction(state, me, 'normal');
    if (pick) {
      recAction = humanActions.find(
        (a) => a.type === pick.type && (a.cardId ?? '') === (pick.cardId ?? '')
          && (a.cardIds ?? []).slice().sort().join(',') === (pick.cardIds ?? []).slice().sort().join(','),
      ) ?? humanActions.find((a) => a.type === pick.type);
      if (recAction) {
        const sameFace = (a: Card, b: Card): boolean => a.case === b.case && a.rank === b.rank;
        const recCardId = recAction?.cardId;
        if (recAction.type === 'discard' && recCardId
          && myPlayer.hand.some((c) => c.id === recCardId)) {
          recCardIds = [recCardId];
        } else if (recAction.type === 'chi' && recAction.cardIds) {
          recCardIds = recAction.cardIds.slice();
        } else if (recAction.type === 'peng' || recAction.type === 'kan'
          || recAction.type === 'saochuan' || recAction.type === 'kaiduo') {
          const trigger = state.phase === 'response' ? state.lastDiscard?.card : state.lastDraw?.card;
          if (trigger) recCardIds = myPlayer.hand.filter((c) => c.id !== trigger.id && sameFace(c, trigger)).map((c) => c.id);
        }
      }
      if (recAction?.type === 'chi') {
        const k = chiFaceKey(recAction);
        recChiEntryIndex = chiEntries.find((e) => chiFaceKey(e.action) === k)?.index;
      }
    }
  }

  // 手牌整理（D-056）：辅助开启（或教学）时按"比"自动分组整理（每 3-4 张码成一摞 + 组名，散牌单列）；
  // 辅助关闭时按牌面排序平铺，不自动分组，由玩家自己看牌；刚摸到的牌已单独显示在比区，不再并入这里
  const displayHand = myDrawn ? myPlayer.hand.filter((c) => c.id !== myDrawn.id) : myPlayer.hand;
  const handOrganized = aiHintOn || tutBoard;
  const groups = handOrganized
    ? groupHand(displayHand)
    : [{ cards: sortHand(displayHand), type: 'loose' as const, oil: 0, label: '' }];
  // 能胡时把手牌排成胡牌形态（D-075）：整手按胡型拆解分组展示，胡牌张金框高亮，
  // 否则玩家看不出来已经能胡。胡牌张不在手牌里时（自摸 / 点炮 / 胡亮牌）临时并入手牌试算
  const huAction = canHu ? humanActions.find((a) => a.type === 'hu') : undefined;
  let winShape: Meld[] | null = null;
  let winTileId = '';
  if (huAction && myTurn && !tutBoard && !pendingReveal) {
    winTileId = huAction.cardId ?? '';
    const winExtra = winTileId && !myPlayer.hand.some((c) => c.id === winTileId)
      ? [state.lastDraw?.card, state.lastDiscard?.card].find((c) => c?.id === winTileId)
      : undefined;
    const shapeHand = winExtra ? [...myPlayer.hand, winExtra] : myPlayer.hand;
    const res = checkWin({ ...myPlayer, hand: shapeHand }, state.config);
    if (res.canWin) winShape = res.melds;
  }
  // 同牌组不可拆（D-030）：手上 ≥3 张同牌的一整组锁住，不能单独打出去 —— 标出来让玩家看得见
  const lockGroups = [...lockedSameGroups(myPlayer.hand).values()];
  const lockSize = new Map<string, number>();
  for (const g of lockGroups) for (const c of g) lockSize.set(c.id, g.length);
  // 当前油仍按内核完整手牌（含刚摸到的牌）计算，保持与胡牌/扫的判定口径一致
  const myHandOil = groupHand(myPlayer.hand).reduce((sum, g) => sum + g.oil, 0);
  const myOil = myTableOil + myHandOil;
  const handHTML = winShape
    ? winShape.map((m) => {
      // 胡牌形态：每组比码成一摞展示，凑成的胡牌张金框高亮（与结算页「胡」一致）
      const cards = meldStackCards(m).map((c) => cardHTML(
        c,
        `win-shape-card${c.id === winTileId ? ' win-tile' : ''}`,
      )).join('');
      return `<div class="hand-group formed win-shape"><span class="group-label">${meldLabel(m)}</span>${cards}</div>`;
    }).join('')
    : groups.map((g) => {
    const cards = g.cards.map((c) => {
      const lockN = lockSize.get(c.id) ?? 0;
      const meldActs = meldActsByCard.get(c.id) ?? [];
      // 带比角标的牌可点：直接执行对应比（D-036）；锁定的牌仍不可点
      const selectable = (canDiscard && !lockN) || (meldActs.length > 0 && !lockN);
      const selected = selectedCardId === c.id;
      const marks = marksByCard.get(c.id) ?? [];
      const markCls = marks.length ? `act-mark act-${marks[0].cls}` : '';
      const markAttr = marks.length ? ` data-hi="${marks.flatMap((m) => m.hi).join(' ')}"` : '';
      // data-meld-act：点这张牌可执行的比动作键（空格分隔），见 bindUI 的点牌处理
      const meldAttr = meldActs.length ? ` data-meld-act="${meldActs.join(' ')}"` : '';
      const markBadge = marks.length
        ? `<span class="act-badges">${marks.map((m) => `<span class="act-badge act-${m.cls}">${m.label}</span>`).join('')}</span>`
        : '';
      const lockBadge = lockN
        ? `<span class="act-badges"><span class="act-badge act-lock">锁</span></span>`
        : '';
      // AI 推荐：给推荐动作用到的手牌加「荐」角标与描边；清张角标优先级更高，此时不再叠「荐」
      const isQZCard = marks.some((m) => m.cls === 'qingzhang');
      const rec = !isQZCard && recCardIds.includes(c.id);
      const recCls = rec ? ' rec-card' : '';
      const recBadge = rec ? '<span class="act-badges"><span class="act-badge act-rec">荐</span></span>' : '';
      return cardHTML(
        c,
        `${selectable ? 'selectable' : ''} ${selected ? 'selected' : ''} ${lockN ? 'locked' : ''} ${markCls}${recCls}`,
        '', markAttr + meldAttr, markBadge + lockBadge + recBadge,
      );
    }).join('');
    // 整组都是锁住的同牌时，组名不再写「扫穿 / 坎」（还没成比），直接说明是同牌不可拆
    const allLocked = g.cards.length > 0 && g.cards.every((c) => lockSize.has(c.id));
    const label = allLocked
      ? `${g.cards.length >= 4 ? '四张同牌' : '三张同牌'}`
      : g.label;
    const labelHTML = label ? `<span class="group-label">${label}</span>` : '';
    return `<div class="hand-group ${g.type === 'loose' ? 'loose' : 'formed'}">${labelHTML}${cards}</div>`;
  }).join('');

  // 当前操作提示（D-056）：提示玩家现在应该做什么；选中某张牌后改为提示这张牌能做什么
  const meldKeyLabel = (key: string): string => {
    if (key.startsWith('chi')) return '吃';
    if (key === 'kaiduo') {
      const a = humanActions.find((x) => x.type === 'kaiduo');
      return a ? meldBtnLabel(a) : '开舵';
    }
    return MELD_BTN[key] ?? key;
  };
  const computeHint = (selId: string | null): string => {
    if (!myTurn || tutBoard || pendingReveal) return '';
    const sel = selId ? myPlayer.hand.find((c) => c.id === selId) : undefined;
    const keys = sel ? (meldActsByCard.get(sel.id) ?? []) : [];
    const names = [...new Set(keys.map(meldKeyLabel))];
    // 清张提示（D-072）：有做完即听牌的操作时，提示优先看「清张」标记
    const qzNote = qingZhangSet.size ? ' · 有清张（听牌）操作，优先点带「清张」标的牌/按钮' : '';
    const targetCard = isResponseTurn
      ? state.lastDiscard?.card
      : (state.lastDraw?.seat === me ? state.lastDraw.card : undefined);
    const limitNote = restrictionNote(state, me, targetCard);
    if (isResponseTurn) {
      if (canHu) return '可以胡！点击「胡」';
      if (forcedMeld) return `必须${meldBtnLabel(forcedMeld)}（不能过、不能吃，自动执行）…`;
      if (sel && names.length) return `已选 ${cardLabel(sel)}：可${names.join(' / ')}，点击对应按钮${qzNote}`;
      const res = [canPeng ? '碰' : '', canChi ? '吃' : ''].filter(Boolean).join(' / ');
      if (res) return `可以${res}：点击对应按钮，或点「过」${qzNote}`;
      return `这张牌你完全要不起${limitNote}：点击「跳过」继续`;
    }
    // 摸牌决策 / 吃牌后出牌（D-060 / D-074）
    if (canHu) return '可以胡！点击「胡」';
    if (forcedMeld) return `必须${meldBtnLabel(forcedMeld)}（不能打牌，自动执行）…`;
    if (isDrawDecision) return '不胡不扫：自动亮牌给其他家碰 / 开招…';
    if (isDrawClaim) {
      if (declinedSelfChi) return '已过（不吃）：点摸牌区直接弃掉摸到的牌';
      if (!canChi) return `不能吃这张牌${limitNote}：点摸牌区直接弃掉摸到的牌`;
      return '可以吃（可选）：点「吃」，或点「过」直接弃掉摸到的牌' + qzNote;
    }
    return '点击一张手牌直接打出' + qzNote;
  };
  const hintText = computeHint(null);

  // AI 推荐按钮：返回是否推荐该动作，供按钮加「荐」标记（D-036）
  const recBtn = (type: Action['type'], chiIdx?: number): boolean => {
    if (!recAction) return false;
    if (chiIdx !== undefined) return recChiEntryIndex === chiIdx;
    return recAction.type === type;
  };
  // 清张标记（D-072）：做完即听牌的动作标「清张」，优先级高于「荐」与其他操作名
  const qzBtn = (type: Action['type'], chiIdx?: number): boolean => {
    if (chiIdx !== undefined) {
      const a = chiEntries.find((e) => e.index === chiIdx)?.action;
      return !!a && qingZhangSet.has(a);
    }
    return humanActions.some((a) => a.type === type && qingZhangSet.has(a));
  };
  const recTag = '<span class="rec-tag">荐</span>';
  const qzTag = '<span class="rec-tag qz-tag">清张</span>';
  const btnCls = (type: Action['type'], chiIdx?: number): string =>
    `${recBtn(type, chiIdx) ? ' rec' : ''}${qzBtn(type, chiIdx) ? ' qz' : ''}`;
  const btnTag = (type: Action['type'], chiIdx?: number): string =>
    qzBtn(type, chiIdx) ? qzTag : (recBtn(type, chiIdx) ? recTag : '');
  let actionHTML = '';
  if (showActionBar) {
    actionHTML = '<div class="actions">';
    if (canHu) actionHTML += `<button class="hu${recBtn('hu') ? ' rec' : ''}" data-act="hu">胡${recBtn('hu') ? recTag : ''}</button>`;
    // 强制比：摸牌后的扫 / 扫穿 / 开舵，或响应时强制扫穿 / 开舵 / 开招（此时不提供碰）
    if (meldAction) {
      const t = meldAction.type;
      actionHTML += `<button class="${btnCls(t).trim()}" data-act="${t}" data-hi="${t}">${meldBtnLabel(meldAction)}${btnTag(t)}</button>`;
    }
    if (canPeng) actionHTML += `<button class="${btnCls('peng').trim()}" data-act="peng" data-hi="peng">碰${btnTag('peng')}</button>`;
    if (canChi && !declinedSelfChi) {
      // 吃：按钮直接标出这组吃法用到的三张牌（如「吃·三四五」），多个吃法时由玩家点选后再确认；
      // 同一牌面组合只显示一个按钮（chiEntries 已按牌面去重）
      const multiChi = chiEntries.length > 1;
      chiEntries.forEach(({ index, face }) => {
        actionHTML += `<button class="secondary chi-opt${btnCls('chi', index)}" data-chi="${index}" data-hi="chi${index}">吃·${face}${btnTag('chi', index)}</button>`;
      });
      if (multiChi) actionHTML += `<button class="chi-confirm" id="chi-confirm" disabled>确认吃</button>`;
    }
    // 自摸吃可以「过」（issue #10 / D-073 / D-074）：点过直接弃掉摸到的牌，不必再点一次
    if (!tutBoard && isDrawClaim && selfChiKey && !declinedSelfChi) {
      const qzDiscard = humanActions.some((a) => a.type === 'discard' && qingZhangSet.has(a));
      const recDiscard = recAction?.type === 'discard';
      actionHTML += `<button class="secondary${qzDiscard ? ' qz' : recDiscard ? ' rec' : ''}" id="decline-chi-btn" type="button" title="不吃，直接弃掉刚摸到的牌">过${qzDiscard ? qzTag : recDiscard ? recTag : ''}</button>`;
    }
    if (humanActions.some((a) => a.type === 'pass')) {
      // 响应阶段完全要不起（只有「过」）时，按钮标「跳过」更直观（D-075）
      const onlyPass = isResponseTurn && !humanActions.some((a) => a.type !== 'pass');
      const skip = onlyPass ? '跳过' : '过';
      const skipTitle = onlyPass ? '这张牌要不起：没有任何可响应的操作，跳过继续' : '过';
      actionHTML += `<button class="secondary${recBtn('pass') ? ' rec' : ''}" data-act="pass" title="${skipTitle}">${skip}${recBtn('pass') ? recTag : ''}</button>`;
    }
    actionHTML += '</div>';
  }

  // 抽牌定庄揭示层
  let revealHTML = '';
  if (pendingReveal && state.dealerDraw) {
    const dd = state.dealerDraw;
    // 定庄揭示也按我的视角排：你（下方）先列，然后依次是下家、对家、上家
    const lastRound = (dd.rounds[dd.rounds.length - 1] ?? []).slice().sort((a, b) => view.rel(a.seat) - view.rel(b.seat));
    const items = lastRound.map((e) => {
      const isDealer = e.seat === dd.dealer;
      return `<div class="reveal-item ${isDealer ? 'winner' : ''}">
        <div class="reveal-wind">${windOf(state, e.seat)}家（${relLabel(state, e.seat, me)}）</div>
        <div class="reveal-card">${cardHTML(e.card)}</div>
        <div class="reveal-tag">${isDealer ? '庄' : ''}</div>
      </div>`;
    }).join('');
    const tieNote = dd.rounds.length > 1
      ? `<div class="reveal-tie">上一轮平局，并列者已加抽 ${dd.rounds.length - 1} 轮</div>`
      : '';
    const dealerName = dd.dealer === me ? '你' : `${windOf(state, dd.dealer)}家（${relLabel(state, dd.dealer, me)}）`;
    revealHTML = `<div class="reveal-overlay"><div class="reveal-panel">
      <h2>抽牌定庄</h2>
      <div class="reveal-sub">从整副 80 张里每人抽一张比大小，牌面最大者坐庄<br>抽完后 80 张全部放回、重新洗牌再发牌</div>
      ${tieNote}
      <div class="reveal-cards">${items}</div>
      <div class="reveal-result">${dealerName} 坐庄，多摸一张（挡底），先出牌</div>
      <button class="btn-primary" id="reveal-btn">开始出牌</button>
    </div></div>`;
  }

  const turnText = myTurn
    ? (isResponseTurn ? '轮到你响应' : '轮到你出牌')
    : `${windOf(state, activeSeat)}家${isResponseTurn ? ' 响应中' : ' 出牌中'}`;

  const tutLesson = tutorial ? TUTORIAL_LESSONS[tutorial.lessonIndex] : null;
  const hudHTML = tutBoard && tutorial && tutLesson
    ? `<div class="hud tut-hud">
        <button class="tut-exit" id="tut-exit" type="button">← 退出</button>
        <div class="tut-hud-title">
          <span>${tutLesson.exam ? '出师考试' : `第 ${tutorial.lessonIndex + 1} 课 · ${tutLesson.title}`}</span>
          <small>步骤 ${tutorial.stepIndex + 1} / ${tutLesson.steps.length}</small>
        </div>
        <button class="tut-redo" id="tut-redo" type="button">重来</button>
      </div>`
    : `<div class="hud">
        <span class="pill">第 ${state.round} 局</span>
        <span class="turn-pill ${myTurn ? 'mine' : ''}">
          <i class="turn-dot"></i>
          <span>${pendingReveal ? '抽牌定庄' : turnText}</span>
          ${myTurn && !pendingReveal ? `<b id="turn-time">${state.config.turnSeconds}s</b>` : ''}
        </span>
        <span class="pill">牌墙 ${state.wall.length}</span>
        <div class="hud-right">
          <button class="next-round-btn" id="next-round-btn" type="button" title="直接开始下一局：当前这局不结算，重新抽牌定庄接着打">下一局</button>
          <button class="audio-toggle${audio.musicEnabled ? ' on' : ' off'}" data-audio="music" type="button" title="背景音乐：${audio.musicEnabled ? '开' : '关'}（点击切换）">音乐</button>
          <button class="audio-toggle${audio.sfxEnabled ? ' on' : ' off'}" data-audio="sfx" type="button" title="打牌音效：${audio.sfxEnabled ? '开' : '关'}（点击切换）">音效</button>
          <button class="ai-hint-toggle${aiHintOn ? ' on' : ''}" id="ai-hint-toggle" type="button" title="辅助：默认开启，显示 AI 推荐（清张优先、出牌优先臭张以降低点炮）并按比自动整理手牌；点击可关闭（关闭后手牌按牌面平铺）">辅助 ${aiHintOn ? '开' : '关'}</button>
          <button class="bug-report-btn" id="bug-report-btn" type="button" title="一键提交 Bug：自动附上本局日志、三家手牌与牌桌状态">报Bug</button>
          <a class="feedback-btn" href="${ISSUE_CHOOSE_URL}" target="_blank" rel="noopener noreferrer" title="到 GitHub 提建议">反馈</a>
        </div>
        ${myTurn && !pendingReveal ? '<div class="turn-progress"><i id="turn-bar"></i></div>' : ''}
      </div>`;
  const coachHTML = tutBoard && tutStep
    ? `<div class="tut-coach">
        <span class="coach-tag">任务</span>
        <div>${tutStep.coach}${tutorial?.hint ? `<span class="tut-hint">${tutorial.hint}</span>` : ''}</div>
      </div>`
    : '';

  app.innerHTML = `
    <div class="screen">
      ${hudHTML}
      ${coachHTML}
      <div class="table">
        <div class="table-mid">
          ${view.top >= 0 ? discardSlotHTML(view.top) : ''}
          ${view.top >= 0 && hasSeat(view.top) ? `<div class="seat seat-top">${opponentHTML(view.top)}${meldZoneHTML(view.top)}</div>` : ''}
          ${discardSlotHTML(view.right)}
          ${view.left >= 0 ? `<div class="seat seat-left">${opponentHTML(view.left)}${meldZoneHTML(view.left)}</div>` : ''}
          <div class="center-area">
            ${wallHTML(state.wall.length)}
          </div>
          ${hasSeat(view.right) ? `<div class="seat seat-right">${meldZoneHTML(view.right)}${opponentHTML(view.right)}</div>` : ''}
          ${view.left >= 0 ? discardSlotHTML(view.left) : ''}
          <div class="my-zone">
            ${meldZoneHTML(me)}
            <div class="my-area ${myTurn ? 'active' : ''}">
              <div class="my-info"><span>我（${windOf(state, me)}家）${myPlayer.isDealer ? '· 庄家' : ''}${myTurn ? `<b class="my-turn">▶ ${isResponseTurn ? '轮到你响应' : '轮到你出牌'}</b>` : ''}${hintText ? `<b class="drawn-hint" id="action-hint">${hintText}</b>` : ''}</span><span class="oil" title="已成的比 ${myTableOil} 油 + 手牌 ${myHandOil} 油${myDrawn ? '（摸到的牌不入手牌，胡牌时计入）' : ''}">油数 ${myOil} / ${state.config.oilThreshold}<span class="rule-tail"> · ${state.config.wakeMode === 'none' ? '不翻醒' : '上下翻醒'}</span></span></div>
              <div class="my-hand${handOrganized ? '' : ' plain'}">${handHTML}</div>
            </div>
          </div>
          ${discardSlotHTML(me)}
        </div>
        ${!tutBoard && !pendingReveal && ((last && isMyTurn) || chongduoEvent) ? `<div class="toast">${chongduoEvent?.text ?? last!.text}</div>` : ''}
      </div>
      <div class="actions-slot">${actionHTML}</div>
    </div>
    ${revealHTML}
    ${tutBoard && tutorial?.boardDone && tutStep ? tutorialSuccessHTML(tutStep) : ''}`;

  if (!tutBoard || !tutorial?.boardDone) bindUI(humanActions, tutBoard, isResponseTurn, computeHint, selfChiKey);
  if (tutBoard) {
    document.getElementById('tut-exit')?.addEventListener('click', () => showTutorialHome());
    document.getElementById('tut-redo')?.addEventListener('click', () => renderTutorialStep());
    if (tutorial?.boardDone) document.getElementById('tut-next')?.addEventListener('click', tutorialNext);
  }
  if (myTurn && !tutBoard) {
    startTurnTimer(state.config.turnSeconds);
  }
  // 强制动作自动执行（D-060）：扫 / 扫穿 / 开舵 / 开招是强制的，不用玩家手动点按钮；
  // 胡优先于强制动作（D-047），能胡时 forcedMeld 为 null，只显示「胡」由玩家自己点；
  // 倒计时超时仍由 autoActOnTimeout 兜底。
  clearForcedMeldTimer();
  if (!tutBoard && !pendingReveal && myTurn && forcedMeld) {
    forcedMeldTimer = window.setTimeout(() => {
      forcedMeldTimer = undefined;
      if (!game) return;
      const st = game.state;
      if (st.phase !== 'discard' && st.phase !== 'response' && st.phase !== 'draw-response') return;
      if (st.phase === 'discard' && st.currentSeat !== me) return;
      if (st.phase === 'response' && !st.lastDiscard) return;
      if (st.phase === 'draw-response' && !st.lastDraw) return;
      const acts = game.humanActions();
      const f = acts.find((a) => a.type === forcedMeld.type);
      if (f) submit(f);
    }, 650);
  }
  // 不胡不扫：自动亮出摸到的牌给其他家看（D-074），牌始终不入手牌
  if (!tutBoard && !pendingReveal && isDrawDecision && humanActions.length === 1 && humanActions[0].type === 'reveal') {
    forcedMeldTimer = window.setTimeout(() => {
      forcedMeldTimer = undefined;
      if (!game) return;
      const st = game.state;
      if (st.phase !== 'discard' || st.currentSeat !== me || !st.lastDraw) return;
      const acts = game.humanActions();
      const r = acts.find((a) => a.type === 'reveal');
      if (r) submit(r);
    }, 350);
  }
  // 手牌全部成比但油数不够胡时，重新摸一张（避免无牌可打、牌局卡住）
  if (!tutBoard && !pendingReveal && !isResponseTurn && isMyTurn) {
    window.setTimeout(() => {
      if (!game || game.state.phase !== 'discard' || game.state.currentSeat !== me) return;
      const acts = game.humanActions();
      if (acts.length === 1 && acts[0].type === 'draw') submit(acts[0]);
    }, 200);
  }
}

function bindUI(
  humanActions: Action[],
  tutBoard: boolean,
  isResponseTurn: boolean,
  computeHint: (selId: string | null) => string,
  selfChiKey: string,
): void {
  const chiActions = humanActions.filter((a) => a.type === 'chi');
  // 比动作键 → 具体 Action：hu / peng / kan / saochuan / kaiduo / chi:<idx>
  const meldActFromKey = (key: string): Action | undefined => {
    if (key === 'hu') return humanActions.find((a) => a.type === 'hu');
    if (key === 'peng') return humanActions.find((a) => a.type === 'peng');
    if (key === 'kan' || key === 'saochuan' || key === 'kaiduo') return humanActions.find((a) => a.type === key);
    if (key.startsWith('chi:')) return chiActions[Number(key.slice(4))];
    return undefined;
  };
  // 响应优先级（高 → 低）：胡 > 开舵/扫穿 > 碰/扫/坎 > 吃。点带多个角标的牌时取最高优先级
  const MELD_PRIORITY: Record<string, number> = {
    hu: 0, kaiduo: 1, saochuan: 1, peng: 2, kan: 2, chi: 3,
  };

  // 响应阶段选中一张手牌（D-056）：点牌只选中并提示能做什么、高亮对应动作按钮；出牌阶段点牌直接打出（D-060）
  const selectCard = (id: string | null): void => {
    selectedCardId = id;
    document.querySelectorAll('.my-hand .card.selected, .drawn-card.selected')
      .forEach((c) => c.classList.remove('selected'));
    if (id) document.querySelector(`[data-card="${id}"]`)?.classList.add('selected');
    // 高亮选中牌可用的动作按钮
    document.querySelectorAll('.actions button.hint').forEach((b) => b.classList.remove('hint'));
    if (id) {
      const el = document.querySelector(`[data-card="${id}"]`) as HTMLElement | null;
      const keys = (el?.dataset.meldAct ?? '').split(' ').filter(Boolean);
      for (const k of keys) {
        const sel = k.startsWith('chi:')
          ? `.actions button[data-chi="${k.slice(4)}"]`
          : `.actions button[data-act="${k}"]`;
        document.querySelector(sel)?.classList.add('hint');
      }
    }
    const hintEl = document.getElementById('action-hint');
    if (hintEl) hintEl.textContent = computeHint(id);
  };

  // 点牌交互（D-056 / D-060）：出牌阶段点手牌直接打出；响应阶段点牌选中并高亮按钮；教学流程点牌直接执行
  document.querySelectorAll('[data-card]').forEach((el) => {
    el.addEventListener('click', () => {
      const cardEl = el as HTMLElement;
      const id = cardEl.dataset.card!;
      const meldKeys = (cardEl.dataset.meldAct ?? '').split(' ').filter(Boolean);
      if (tutBoard) {
        if (meldKeys.length) {
          // 把这张牌可用的比动作按优先级排序，取最高档
          const acts = meldKeys.map(meldActFromKey).filter((a): a is Action => !!a);
          if (acts.length) {
            const bestTier = Math.min(...acts.map((a) => MELD_PRIORITY[a.type] ?? 9));
            const best = acts.filter((a) => MELD_PRIORITY[a.type] === bestTier);
            // 同一档里有多个吃法：走现有的「点选吃法 + 确认」流程；其它直接执行
            if (bestTier === 3 && best.length > 1) {
              chooseChiAndFocus(best, cardEl);
              return;
            }
            focusCards(null);
            submit(best[0]);
            return;
          }
        }
        selectedCardId = id;
        const act = humanActions.find((a) => a.type === 'discard' && a.cardId === id);
        if (act) submit(act);
        return;
      }
      if (!cardEl.classList.contains('selectable')) return;
      // 摸牌后（出牌阶段）：点击手牌直接打出，不需要再点「出牌」（D-060）
      if (!isResponseTurn) {
        const discard = humanActions.find((a) => a.type === 'discard' && a.cardId === id);
        if (discard) submit(discard);
        return;
      }
      // 响应阶段：点带角标的牌选中并高亮对应动作按钮
      if (!meldKeys.length) return;
      if (selectedCardId === id) {
        selectCard(null);
        return;
      }
      selectCard(id);
    });
  });

  document.querySelectorAll('[data-act]').forEach((el) => {
    el.addEventListener('click', () => {
      const type = (el as HTMLElement).dataset.act as Action['type'];
      const act = humanActions.find((a) => a.type === type)
        ?? { type, seat: game!.humanSeat() } as Action;
      submit(act);
    });
  });

  // 悬停/选中动作时聚焦对应手牌：其余标记牌淡出，被聚焦的牌亮边
  const focusCards = (tokens: string[] | null): void => {
    document.querySelectorAll<HTMLElement>('.my-hand .card[data-hi]').forEach((card) => {
      const cardTokens = (card.dataset.hi ?? '').split(' ');
      const hit = !!tokens && tokens.some((t) => cardTokens.includes(t));
      card.classList.toggle('act-focus', hit);
    });
    document.querySelector('.my-hand')?.classList.toggle('act-hi-on', !!tokens);
  };

  // 吃：单选直接吃；有多个吃法时先点选一个（选中并聚焦对应手牌），再点「确认吃」执行
  const chiBtns = Array.from(document.querySelectorAll<HTMLElement>('[data-chi]'));
  const confirmChi = document.getElementById('chi-confirm') as HTMLButtonElement | null;
  // 按钮已按牌面组合去重（chiEntries），按钮数量 > 1 才需要「选一种 + 确认吃」
  const multiChi = chiBtns.length > 1;
  let chosenChi: number | null = null;
  const chosenTokens = (): string[] | null => (chosenChi === null ? null : [`chi${chosenChi}`]);
  const selectChi = (idx: number): void => {
    chosenChi = idx;
    chiBtns.forEach((b) => b.classList.toggle('chosen', Number(b.dataset.chi) === idx));
    if (confirmChi) confirmChi.disabled = false;
    focusCards([`chi${idx}`]);
  };
  // 点带「吃」角标的手牌且有多种吃法时：定位到该牌参与的吃法并选中第一个，等玩家确认
  const chooseChiAndFocus = (acts: Action[], _cardEl: HTMLElement): void => {
    const idxs = acts.map((a) => chiActions.indexOf(a)).filter((i) => i >= 0);
    if (!idxs.length) return;
    if (!multiChi) {
      submit(chiActions[idxs[0]]);
      return;
    }
    selectChi(idxs[0]);
  };
  chiBtns.forEach((el) => {
    const idx = Number(el.dataset.chi);
    el.addEventListener('click', () => {
      const act = chiActions[idx];
      if (!act) return;
      if (!multiChi) {
        focusCards(null);
        submit(act);
        return;
      }
      selectChi(idx);
    });
    if (multiChi) {
      el.addEventListener('mouseenter', () => focusCards([`chi${idx}`]));
      el.addEventListener('mouseleave', () => focusCards(chosenTokens()));
    }
  });
  if (confirmChi && multiChi) {
    confirmChi.addEventListener('click', () => {
      if (chosenChi === null) return;
      const act = chiActions[chosenChi];
      if (act) {
        focusCards(null);
        submit(act);
      }
    });
  }

  // 悬停「碰 / 扫 / 扫穿 / 单个吃」按钮时，聚焦高亮该动作会用到的手牌
  document.querySelectorAll<HTMLElement>('.actions [data-hi]').forEach((btn) => {
    if (btn.dataset.chi !== undefined) return;
    const tokens = (btn.dataset.hi ?? '').split(' ').filter(Boolean);
    btn.addEventListener('mouseenter', () => focusCards(tokens));
    btn.addEventListener('mouseleave', () => focusCards(chosenTokens()));
    btn.addEventListener('click', () => focusCards(chosenTokens()));
  });

  // 自摸吃点「过」（D-073）：不吃且直接打出刚摸到的牌，不需要再点一次手牌。
  // 兜底：若摸到的牌被锁定不可单独打出，则退化为隐藏吃按钮与吃角标、由玩家手选出牌。
  document.getElementById('decline-chi-btn')?.addEventListener('click', () => {
    const drawn = game?.state.lastDraw;
    const drawnId = drawn && drawn.seat === game!.humanSeat() ? drawn.card.id : undefined;
    const discard = drawnId
      ? humanActions.find((a) => a.type === 'discard' && a.cardId === drawnId)
      : undefined;
    declinedSelfChiFor = null;
    if (discard) {
      focusCards(null);
      submit(discard);
      return;
    }
    declinedSelfChiFor = selfChiKey;
    render(game!.state, []);
  });

  document.getElementById('reveal-btn')?.addEventListener('click', dismissReveal);
  // 打牌中直接开下一局：当前这局不结算（不归档），重新抽牌定庄后接着打
  document.getElementById('next-round-btn')?.addEventListener('click', () => startRound());
  // 一键报 Bug（issue #3）：暂停倒计时并打开提交弹框
  document.getElementById('bug-report-btn')?.addEventListener('click', openBugModal);
  // AI 推荐开关：即时切换并持久化，重渲染当前局面（D-036）
  document.getElementById('ai-hint-toggle')?.addEventListener('click', () => {
    aiHintOn = !aiHintOn;
    try { localStorage.setItem(AI_HINT_KEY, aiHintOn ? 'on' : 'off'); } catch { /* 隐私模式下忽略 */ }
    render(game!.state, []);
  });
}

function submit(action: Action): void {
  if (tutorial) {
    tutorialSubmit(action);
    return;
  }
  if (!game) return;
  selectedCardId = null;
  clearForcedMeldTimer();
  // 只走我这一步，电脑由 playAISteps 逐手推进，不要一口气跳到我下一次出牌（D-050）
  game.submit(action, false);
  playAISteps();
}

// 胡牌展示：把胡家的整套牌一小组一小组摊出来（桌上已亮比 + 手牌拆出的比），
// 每组标出名称和油数、胡牌张金框高亮、醒牌命中张青蓝框高亮（与胡牌张区分），方便各家核对
function winPileHTML(m: Meld, winCard: Card | undefined, wakeHits: Map<string, { up: number; down: number }>): string {
  const name = `${meldLabel(m)}${m.xiahuo ? ' · 下火' : ''}`;
  let wakeInPile = 0;
  const cards = sortHand(m.cards).map((c) => {
    const isWinTile = !!winCard && c.id === winCard.id;
    const hit = wakeHits.get(c.id);
    if (hit) wakeInPile += hit.up + hit.down;
    const cls = [isWinTile ? 'win-tile' : '', hit ? 'wake-tile' : ''].filter(Boolean).join(' ');
    return cardHTML(c, cls);
  }).join('');
  return `<div class="win-pile">
    <div class="pile-label"><b>${name}</b><i>${meldOil(m)}胡${wakeInPile ? ` <em>醒+${wakeInPile}子</em>` : ''}</i></div>
    <div class="win-cards">${cards}</div>
  </div>`;
}

// 醒牌命中索引：按牌 id 汇总各轮翻醒命中次数（续翻可能同一张多次计子）
function buildWakeHitMap(rounds: WakeRound[]): Map<string, { up: number; down: number }> {
  const map = new Map<string, { up: number; down: number }>();
  for (const rd of rounds) {
    for (const h of rd.hits) {
      const cur = map.get(h.cardId) ?? { up: 0, down: 0 };
      cur[h.side] += 1;
      map.set(h.cardId, cur);
    }
  }
  return map;
}

// 结算页翻醒面板：醒牌 → 对应的上醒 / 下醒牌（分大小写，只展示与醒牌同大小写的那一张；未命中置灰，命中亮起并标出 +子数）
function wakeSideHTML(side: 'up' | 'down', rank: number | null, hits: number, cs: Card['case']): string {
  const label = side === 'up' ? '上醒' : '下醒';
  if (rank === null) {
    return `<div class="wake-side null">
      <span class="wake-cap ${side}">${label}</span>
      <span class="wake-none">无${label}（醒牌为${side === 'up' ? '十' : '一'}）</span>
    </div>`;
  }
  const ref: Card = {
    id: `wake-ref-${side}-${cs}-${rank}`, case: cs, rank: rank as Card['rank'],
    color: [2, 7, 10].includes(rank) ? 'red' : 'black',
  };
  const refCls = hits > 0 ? 'wake-ref hit' : 'wake-ref';
  return `<div class="wake-side ${side}${hits > 0 ? ' on' : ''}">
    <span class="wake-cap ${side}">${label}</span>
    <div class="wake-side-tiles">${cardHTML(ref, refCls)}</div>
    <span class="wake-hit">${hits > 0 ? `中 ${hits} 张 · +${hits} 子` : '未中'}</span>
  </div>`;
}

function wakePanelHTML(rounds: WakeRound[], winningCard?: Card): string {
  if (rounds.length === 0) return '';
  // 海底：牌墙已空时，最后一张摸出即胡的牌本身作为醒牌
  const lastAsWake = !!winningCard && rounds[0].wakeCard.id === winningCard.id;
  const lastHint = lastAsWake ? ' · 最后一张摸牌即胡牌张，同时作为醒牌' : '';
  const rows = rounds.map((rd) => {
    const upHits = rd.hits.filter((h) => h.side === 'up').length;
    const downHits = rd.hits.filter((h) => h.side === 'down').length;
    return `<div class="wake-round">
      <div class="wake-slot">
        <span class="wake-cap wake-main">醒牌</span>
        ${cardHTML(rd.wakeCard, 'wake-main-card')}
      </div>
      <span class="wake-arrow">→</span>
      ${wakeSideHTML('up', rd.upRank, upHits, rd.wakeCard.case)}
      ${wakeSideHTML('down', rd.downRank, downHits, rd.wakeCard.case)}
    </div>`;
  }).join('');
  return `<div class="wake-panel">
    <div class="wake-title"><span>翻醒 · 醒牌与上下醒</span><small>分大小写（小写只算小写、大写只算大写）· 命中每张 +1 子（醒牌不计入整套牌）${lastHint}</small></div>
    <div class="wake-rounds">${rows}</div>
  </div>`;
}

function seatWindFallback(seat: number, state: GameState, me: number): string {
  return seat === me ? '你' : `${windOf(state, seat)}家`;
}

function renderResult(state: GameState): void {
  const r = state.settleResult!;
  const me = game!.humanSeat();
  const winnerText = r.winner === me ? '你胡牌了！' : `${windOf(state, r.winner)}家 胡牌`;
  const wakeRounds = r.wakeRounds ?? [];
  const wakeHits = buildWakeHitMap(wakeRounds);
  const tableMelds = r.tableMelds ?? [];
  const handMelds = r.handMelds ?? [];
  const tableCount = tableMelds.reduce((n, m) => n + m.cards.length, 0);
  const handCount = handMelds.reduce((n, m) => n + m.cards.length, 0);
  const tableHTML = tableMelds.length
    ? `<div class="win-row-label">桌上已亮 / 已盖的比 · ${tableCount} 张</div>
       <div class="win-piles">${tableMelds.map((m) => winPileHTML(m, r.winningCard, wakeHits)).join('')}</div>`
    : '';
  const handHTML = `<div class="win-row-label">手牌成比 · ${handCount} 张${r.winningCard ? '（金框为胡牌张）' : ''}</div>
       <div class="win-piles">${handMelds.map((m) => winPileHTML(m, r.winningCard, wakeHits)).join('')}</div>`;
  const legendHTML = `<div class="win-legend">
      <span><i class="lg lg-hu">胡</i>胡牌张</span>
      ${wakeRounds.length ? `<span><i class="lg lg-wake">醒</i>醒牌命中张（每张 +1 子）</span>` : ''}
    </div>`;
  const subText = r.winType === 'self-draw'
    ? '自摸 · 各家赔付'
    : `点炮${r.fromSeat !== undefined ? `（${r.fromSeat === me ? '你' : `${windOf(state, r.fromSeat)}家`}放炮）` : ''} · 放炮者双倍赔付`;
  // 结算按「子」：油数先换算成子（10–14 油 = 1 子、15–19 油 = 2 子…）；
  // 自摸默认 +1 子，或开局选择自摸翻倍（每家按总子数 ×2 付）；点炮 ×2
  const selfDrawMode = r.selfDrawMode ?? state.config.selfDrawMode ?? 'plus-one';
  const payUnit = r.settleDuo * (r.winType === 'discard' ? 2 : 1);
  const duoHead = r.winType === 'self-draw'
    ? (selfDrawMode === 'double'
      ? '油数折算 · 自摸翻倍 ×2 → 每家付'
      : `油数折算${r.selfDrawDuo ? ` · 自摸 +${r.selfDrawDuo} 子` : ''} → 每家付`)
    : '油数折算 · 点炮 ×2 → 放炮者付';
  const duoLine = r.winType === 'self-draw'
    ? (selfDrawMode === 'double'
      ? `自摸翻倍 ×2 → <b>${r.totalDuo} 子 × 2 = ${r.settleDuo} 子</b>，每家付 ${r.settleDuo} 子`
      : `自摸 +${r.selfDrawDuo} 子 → 合计 <b>${r.settleDuo} 子</b>，每家付 ${r.settleDuo} 子`)
    : `点炮 ×2 → 放炮者付 <b>${r.settleDuo * 2} 子</b>`;
  const convertLine = `底牌 ${r.baseOil} 油${r.wakeOil ? ` + 翻醒 ${r.wakeOil} 油` : ''} = ${r.totalOil} 油 → 折算 <b>${r.totalDuo} 子</b>`;

  app.innerHTML = `
    <div class="screen setup result-screen"><div class="result">
      <h2>${winnerText}</h2>
      <div class="result-sub">${subText}</div>
      <div class="win-showcase">
        <div class="win-head"><span>胡家整套牌 · 请核对</span><small>${tableCount + handCount} 张 · ${tableMelds.length + handMelds.length} 组</small></div>
        ${legendHTML}
        ${tableHTML}
        ${handHTML}
        ${wakePanelHTML(wakeRounds, r.winningCard)}
      </div>
      <div class="oil-big">${payUnit} 子<small class="duo-sub">${duoHead}</small></div>
      <div class="detail">
        ${convertLine}<br>
        ${duoLine}<br>
        ${r.payouts.map((p) => `${p.from === me ? '你' : `${windOf(state, p.from)}家`} → ${seatWindFallback(p.to, state, me)}：<b>${p.amount} 子</b>`).join('<br>')}
      </div>
      <div class="next-dealer">下一局由 ${r.winner === me ? '你' : `${windOf(state, r.winner)}家`} 继续坐庄</div>
      <button class="btn-primary" id="again-btn">再来一局</button>
      <button class="btn-primary btn-ghost" id="menu-btn" style="margin-top:8px">返回菜单</button>
      <div class="feedback-links">
        <span>这局有想法或发现问题？</span>
        <a href="${ISSUE_IDEA_URL}" target="_blank" rel="noopener noreferrer" title="到 GitHub 提建议">💡 提个建议</a>
        <button class="bug-link" id="result-bug-btn" type="button" title="一键提交 Bug：自动附上本局日志、三家手牌与牌桌状态">🐛 一键报Bug</button>
      </div>
    </div></div>`;
  document.getElementById('again-btn')!.onclick = () => {
    startRound();
  };
  document.getElementById('menu-btn')!.onclick = showSetup;
  // 结算页也能一键报 Bug：此时局面已归档，报告内容仍取自本局终局状态
  document.getElementById('result-bug-btn')?.addEventListener('click', openBugModal);
}


// 本地复现 issue #9（仅开发环境，访问 http://localhost:5173/?repro=issue9）：
// 用该局种子 168009539 + 上家（座位 2）连庄还原发牌，让庄家先打出「一」，
// 停在我可以「扫穿」的前一步，方便验证「扫穿后重舵免打、下家直接摸牌」。
function bootIssue9Repro(): boolean {
  if (!import.meta.env.DEV) return false;
  if (new URLSearchParams(location.search).get('repro') !== 'issue9') return false;
  const s0 = createGame(
    { ...cfg, seed: 168009539, playerCount: 3, oilThreshold: 10, wakeMode: 'up-down', selfDrawMode: 'plus-one' },
    { fixedDealer: 2 },
  );
  const one = s0.players[2].hand.find((c) => c.case === 'lower' && c.rank === 1);
  if (!one) return false;
  const acted = applyAction(s0, { type: 'discard', seat: 2, cardId: one.id });
  if (acted.error) return false;
  game = new LocalGame(s0.config, 'normal');
  game.onChange(render);
  game.state = { ...acted.state, round: 2 };
  tutorial = null;
  pendingReveal = false;
  render(game.state, acted.events);
  return true;
}

// 本地复现清张标记与自摸吃「过」（仅开发环境）：
// - ?repro=qingzhang：上家打出小六，吃四五六后打上八即听牌 → 吃按钮与手牌标「清张」
// - ?repro=qingzhang-discard：摸到多余的上四，打掉即听牌 → 该手牌标「清张」
// - ?repro=pass-draw：自己摸到小六，手里小四小五可自摸吃 → 点「过」直接打出小六
function bootQingZhangRepro(): boolean {
  if (!import.meta.env.DEV) return false;
  const mode = new URLSearchParams(location.search).get('repro');
  if (mode !== 'qingzhang' && mode !== 'qingzhang-discard' && mode !== 'pass-draw') return false;
  const mk = (cs: 'lower' | 'upper', rank: number, n: number): Card => ({
    id: `${cs === 'upper' ? 'U' : 'L'}${rank}-${n}`,
    case: cs, rank: rank as Card['rank'],
    color: rank === 2 || rank === 7 || rank === 10 ? 'red' : 'black',
  });
  const target = mk('lower', 6, 3);
  const junk = mk('upper', 4, 1);
  const tenpai = [
    mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3), mk('upper', 5, 4),
    mk('lower', 1, 1), mk('lower', 2, 1), mk('lower', 3, 1),
    mk('upper', 1, 1), mk('upper', 2, 1), mk('upper', 3, 1),
    mk('lower', 2, 2), mk('lower', 7, 1), mk('lower', 10, 1),
    mk('upper', 2, 2), mk('upper', 7, 1), mk('upper', 10, 1),
    mk('lower', 9, 1), mk('lower', 9, 2),
    mk('upper', 8, 1), mk('upper', 9, 2),
  ];
  const passDraw = mk('lower', 6, 1);
  const hand = mode === 'qingzhang-discard'
    ? sortHand([...tenpai, junk])
    : mode === 'pass-draw'
      ? sortHand([...tenpai.slice(0, 15), mk('lower', 4, 1), mk('lower', 5, 1), passDraw])
      : sortHand([
          ...tenpai.slice(0, 15),
          mk('lower', 4, 1), mk('lower', 5, 1),
          mk('lower', 8, 1), mk('lower', 9, 1), mk('upper', 8, 2),
        ]);
  const cfg = { seed: 31, playerCount: 3, oilThreshold: 10, wakeMode: 'none' as const, selfDrawMode: 'plus-one' as const };
  const s0 = createGame(cfg, { fixedDealer: 0 });
  const used = new Set<string>([...hand.map((c) => c.id), target.id]);
  const myTurn = mode === 'qingzhang-discard' || mode === 'pass-draw';
  game = new LocalGame(cfg, 'normal');
  game.onChange(render);
  game.state = {
    ...s0,
    phase: myTurn ? 'discard' : 'response',
    currentSeat: myTurn ? 0 : 2,
    players: s0.players.map((p) => p.seat === 0
      ? { ...p, hand }
      : { ...p, hand: [mk('upper', 9, 10 + p.seat)] }),
    wall: s0.wall.filter((c) => !used.has(c.id)),
    lastDraw: mode === 'qingzhang-discard' ? { seat: 0, card: junk }
      : mode === 'pass-draw' ? { seat: 0, card: passDraw } : undefined,
    lastDiscard: myTurn ? undefined : { seat: 2, card: target },
    discards: myTurn ? [] : [{ seat: 2, card: target }],
    round: 2,
  };
  tutorial = null;
  pendingReveal = false;
  render(game.state, []);
  return true;
}

// 本地复现界面功能（仅开发环境）：
// - ?repro=winshape：能胡时手牌排成胡牌形态，胡牌张金框高亮（D-075）
// - ?repro=skip：别人打出的牌完全要不起 → 动作条显示「跳过」（D-075）
function bootUiRepro(): boolean {
  if (!import.meta.env.DEV) return false;
  const mode = new URLSearchParams(location.search).get('repro');
  if (mode !== 'winshape' && mode !== 'skip') return false;
  const mk = (cs: 'lower' | 'upper', rank: number, n: number): Card => ({
    id: `${cs === 'upper' ? 'U' : 'L'}${rank}-${n}`,
    case: cs, rank: rank as Card['rank'],
    color: rank === 2 || rank === 7 || rank === 10 ? 'red' : 'black',
  });
  const cfg = { seed: 31, playerCount: 3, oilThreshold: 10, wakeMode: 'none' as const, selfDrawMode: 'plus-one' as const };
  const s0 = createGame(cfg, { fixedDealer: 0 });
  let hand: Card[];
  let melds: Meld[][] = [[], [], []];
  let lastDraw: { seat: number; card: Card } | undefined;
  let lastDiscard: { seat: number; card: Card; fromDraw?: boolean } | undefined;
  let discards: { seat: number; card: Card }[] = [];
  if (mode === 'winshape') {
    // 桌上碰大九（3 油）+ 手牌小一二三（3）+ 大五坎（6）+ 一对小七 = 12 油 ≥ 10 → 可胡
    hand = [
      mk('lower', 1, 1), mk('lower', 2, 1),
      mk('upper', 5, 1), mk('upper', 5, 2), mk('upper', 5, 3),
      mk('lower', 7, 1), mk('lower', 7, 2),
    ];
    melds = [[{
      type: 'peng', concealed: false, fromSeat: 1,
      cards: [mk('upper', 9, 1), mk('upper', 9, 2), mk('upper', 9, 3)],
    }], [], []];
    lastDraw = { seat: 0, card: mk('lower', 3, 3) };
  } else {
    // 座位 2 打出小九，我（座位 0）与下家都要不起 → 只有「跳过」
    hand = [mk('upper', 1, 1), mk('upper', 1, 2), mk('upper', 3, 1), mk('upper', 3, 2), mk('upper', 4, 1), mk('upper', 4, 2)];
    const disc = mk('lower', 9, 4);
    lastDiscard = { seat: 2, card: disc, fromDraw: false };
    discards = [{ seat: 2, card: disc }];
  }
  const used = new Set<string>([
    ...hand.map((c) => c.id),
    ...melds.flatMap((ms) => ms.flatMap((m) => m.cards.map((c) => c.id))),
    ...(lastDraw ? [lastDraw.card.id] : []),
    ...(lastDiscard ? [lastDiscard.card.id] : []),
  ]);
  game = new LocalGame(cfg, 'normal');
  game.onChange(render);
  game.state = {
    ...s0,
    phase: mode === 'winshape' ? 'discard' : 'response',
    currentSeat: mode === 'winshape' ? 0 : 2,
    players: s0.players.map((p) => (p.seat === 0
      ? { ...p, hand, melds: melds[0] }
      : { ...p, hand: [mk('upper', 9, 10 + p.seat)], melds: [] })),
    wall: s0.wall.filter((c) => !used.has(c.id)),
    lastDraw,
    lastDiscard,
    discards,
    round: 2,
  };
  tutorial = null;
  pendingReveal = false;
  render(game.state, []);
  return true;
}

if (!bootIssue9Repro() && !bootQingZhangRepro() && !bootUiRepro()) showSetup();
