import './ui/style.css';
import type { Action, GameConfig, GameState, Card, Meld, WakeRound } from './core/types';
import { cardLabel, sortHand } from './core/cards';
import { sumOil, meldOil } from './core/melds';
import { groupHand, MELD_LABELS } from './core/grouping';
import { chooseAction } from './ai/ai';
import { LocalGame } from './game/localGame';

const app = document.getElementById('app')!;

const cfg: GameConfig = {
  playerCount: 3,
  oilThreshold: 10,
  multiWin: false,
  wakeMode: 'up-down',
  selfDrawMode: 'plus-one',
  seed: 1,
};

let game: LocalGame | null = null;
let selectedCardId: string | null = null;
let pendingReveal = false;   // 开局定庄结果尚未确认（暂停推进 AI，等待玩家点"开始出牌"）

// 出牌倒计时
const TURN_SECONDS = 20;      // 轮到你出牌：20 秒
const RESPONSE_SECONDS = 15;  // 轮到你响应（碰/吃/胡）：15 秒
let timerInterval: number | undefined;
let timerDeadline = 0;
let timerTotal = 0;

function clearTurnTimer(): void {
  if (timerInterval !== undefined) {
    window.clearInterval(timerInterval);
    timerInterval = undefined;
  }
}

// 倒计时结束：自动帮你行动（出牌按 AI 策略选一张；响应能胡则胡，否则过）
function autoActOnTimeout(isResponse: boolean): void {
  if (!game) return;
  const acts = game.humanActions();
  if (acts.length === 0) return;
  const seat = game.humanSeat();
  let act: Action | undefined;
  if (isResponse) {
    act = acts.find((a) => a.type === 'hu') ?? acts.find((a) => a.type === 'pass');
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
  const isResponse = game?.state.phase === 'response';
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

function cardHTML(card: Card, cls = '', owner = ''): string {
  const ownerHTML = owner ? `<span class="owner">${owner}</span>` : '';
  // 真实字牌：上下两端各印一个字，下端字旋转 180°，方便对面玩家认牌
  const label = cardLabel(card);
  return `<div class="card ${card.color === 'red' ? 'red' : ''} ${cls}" data-card="${card.id}">${ownerHTML}<span class="glyph">${label}</span><span class="glyph glyph-flip">${label}</span></div>`;
}

function showSetup(): void {
  clearTurnTimer();
  game = null;
  pendingReveal = false;
  app.innerHTML = `
    <div class="screen setup">
      <div class="setup-card">
        <h1>跑胡子</h1>
        <div class="sub">又叫扯大二、吃大二 · 单机版 你 vs 电脑<br>3 人局（不足 3 人时由电脑 AI 托管）· 10 油起胡 · 首局/荒庄抽牌定庄，胡牌者连庄</div>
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
        <button class="btn-primary" id="start-btn">开 局</button>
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
  // 电脑玩法固定 3 人局（不足 3 人由 AI 托管）；起胡数最少 10 油
  localCfg.playerCount = 3;
  bindSeg('seg-oil', 'oilThreshold', (v) => Math.max(10, Number(v)));
  bindSeg('seg-wake', 'wakeMode', (v) => v);
  bindSeg('seg-selfdraw', 'selfDrawMode', (v) => v);

  document.getElementById('start-btn')!.addEventListener('click', () => {
    game = new LocalGame(localCfg, 'normal');
    game.onChange(render);
    startRound();
  });
}

// 开始一局：抽牌定庄时先展示结果，确认后再让 AI 行动；胡家连庄则直接开打
function startRound(): void {
  if (!game) return;
  selectedCardId = null;
  pendingReveal = false;
  game.start(false);
  if (game.lastRoundUsedDraw) {
    pendingReveal = true;
    render(game.state, []);
  } else {
    game.autoPlayAI();
  }
}

function dismissReveal(): void {
  if (!game || !pendingReveal) return;
  pendingReveal = false;
  render(game.state, []);
  game.autoPlayAI();
}

function render(state: GameState, events: { text: string }[]): void {
  if (!game) return;
  clearTurnTimer();
  const last = events[events.length - 1];
  const me = game.humanSeat();
  const myPlayer = state.players[me];
  // 视角以我为准：我在下方，右侧下家、上方对家、左侧上家（4 人局）
  const view = viewLayout(state, me);

  // 结算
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
  const canKan = humanActions.some((a) => a.type === 'kan' || a.type === 'saochuan');
  const mustRespond = state.phase === 'response' && (canHu || canPeng || canChi);
  // 当前是否真正轮到玩家做决策（响应阶段仅剩"过"时不算，自动过牌）
  const myTurn = !pendingReveal && (state.phase === 'response'
    ? mustRespond
    : state.phase === 'discard' && state.currentSeat === me && humanActions.length > 0);
  const isResponseTurn = state.phase === 'response';
  // 当前行动/出牌的人：轮到我 → 我；否则响应阶段看谁打出牌，出牌阶段看 currentSeat
  const activeSeat = myTurn
    ? me
    : isResponseTurn
      ? (state.lastDiscard?.seat ?? state.currentSeat)
      : state.currentSeat;
  // 当前油数 = 桌上门子油 + 手牌已成型牌组（坎/碰/顺子等）的油，跟着手牌分组的实际形态计算
  const myTableOil = sumOil(myPlayer.melds);

  // 对手块：只显示头像、家名与暗牌背（门子和出牌各自放到该玩家自己的区域）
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

  // 某家的门子区：每家一个，固定放在该玩家正上方（手牌正上方 / 其他家头像正上方），带风位徽标
  const meldZoneHTML = (seat: number): string => {
    const p = state.players[seat];
    if (!p) return '';
    // 门子堆叠成一摞：最新形成的门子组放在最上面（完整可见、层级最高），旧门子依次向下压叠
    const melds = p.melds;
    const chips = melds.map((_, i) => {
      const m = melds[melds.length - 1 - i]; // i=0 为最新一组
      const label = MELD_LABELS[m.type] ?? '比';
      // 与手牌同一套标准字牌（同尺寸、同样式），PC 大屏不简化
      const cards = sortHand(m.cards).map((c) => cardHTML(c)).join('');
      return `<div class="meld" style="z-index:${100 - i}" title="${windOf(state, p.seat)}家 · ${label}">${cards}</div>`;
    }).join('');
    return `<div class="meld-zone seat-${view.rel(p.seat)} ${p.melds.length ? '' : 'empty'}" title="${windOf(state, p.seat)}家门子区">
      <span class="wind-tag">${windOf(state, p.seat)}</span>
      <div class="meld-chips">${chips || '<span class="zone-empty">门子</span>'}</div>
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

  // 自动按"比"分组：每 3-4 张码成一小堆，散牌单列
  const groups = groupHand(myPlayer.hand);
  const myHandOil = groups.reduce((sum, g) => sum + g.oil, 0);
  const myOil = myTableOil + myHandOil;
  const handHTML = groups.map((g) => {
    const cards = g.cards.map((c) => {
      const selectable = canDiscard;
      const selected = selectedCardId === c.id;
      return cardHTML(c, `${selectable ? 'selectable' : ''} ${selected ? 'selected' : ''}`);
    }).join('');
    return `<div class="hand-group ${g.type === 'loose' ? 'loose' : 'formed'}">
      <span class="group-label">${g.label}</span>${cards}</div>`;
  }).join('');

  let actionHTML = '';
  if (!pendingReveal && (mustRespond || (isMyTurn && (canHu || canKan)))) {
    actionHTML = '<div class="actions">';
    if (canHu) actionHTML += `<button class="hu" data-act="hu">胡</button>`;
    if (canKan) {
      const t = humanActions.find((a) => a.type === 'saochuan')?.type ?? 'kan';
      actionHTML += `<button data-act="${t}">${t === 'saochuan' ? '扫穿' : '扫'}</button>`;
    }
    if (canPeng) actionHTML += `<button data-act="peng">碰</button>`;
    if (canChi) {
      const chiActions = humanActions.filter((a) => a.type === 'chi');
      chiActions.forEach((a, i) => {
        actionHTML += `<button class="secondary" data-chi="${i}">吃·${a.meldType === 'one-two-three' ? '一二三' : a.meldType === 'two-seven-ten' ? '二七十' : '顺子'}</button>`;
      });
    }
    if (mustRespond) actionHTML += `<button class="secondary" data-act="pass">过</button>`;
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

  app.innerHTML = `
    <div class="screen">
      <div class="hud">
        <span class="pill">第 ${state.round} 局</span>
        <span class="turn-pill ${myTurn ? 'mine' : ''}">
          <i class="turn-dot"></i>
          <span>${pendingReveal ? '抽牌定庄' : turnText}</span>
          ${myTurn && !pendingReveal ? `<b id="turn-time">${isResponseTurn ? RESPONSE_SECONDS : TURN_SECONDS}s</b>` : ''}
        </span>
        <span class="pill">牌墙 ${state.wall.length}</span>
        ${myTurn && !pendingReveal ? '<div class="turn-progress"><i id="turn-bar"></i></div>' : ''}
      </div>
      <div class="table">
        <div class="table-mid">
          ${view.top >= 0 ? discardSlotHTML(view.top) : ''}
          ${view.top >= 0 && hasSeat(view.top) ? `<div class="seat seat-top">${meldZoneHTML(view.top)}${opponentHTML(view.top)}</div>` : ''}
          ${discardSlotHTML(view.right)}
          ${view.left >= 0 ? `<div class="seat seat-left">${meldZoneHTML(view.left)}${opponentHTML(view.left)}</div>` : ''}
          <div class="center-area">
            <div class="wall-count"><div class="wall-stack">牌</div><span>牌墙 ${state.wall.length} 张</span></div>
          </div>
          ${hasSeat(view.right) ? `<div class="seat seat-right">${meldZoneHTML(view.right)}${opponentHTML(view.right)}</div>` : ''}
          ${view.left >= 0 ? discardSlotHTML(view.left) : ''}
          <div class="my-area ${myTurn ? 'active' : ''}">
            ${meldZoneHTML(me)}
            <div class="my-info"><span>我（${windOf(state, me)}家）${myPlayer.isDealer ? '· 庄家' : ''}${myTurn ? `<b class="my-turn">▶ ${isResponseTurn ? '轮到你响应' : '轮到你出牌'}</b>` : ''}</span><span class="oil" title="门子 ${myTableOil} 油 + 手牌 ${myHandOil} 油">油数 ${myOil} / ${state.config.oilThreshold}<span class="rule-tail"> · ${state.config.wakeMode === 'none' ? '不翻醒' : '上下翻醒'}</span></span></div>
            <div class="my-hand">${handHTML}</div>
          </div>
          ${discardSlotHTML(me)}
        </div>
        ${!pendingReveal && last && isMyTurn ? `<div class="toast">${last.text}</div>` : ''}
      </div>
      ${actionHTML}
    </div>
    ${revealHTML}`;

  bindUI(humanActions);
  if (myTurn) {
    startTurnTimer(isResponseTurn ? RESPONSE_SECONDS : TURN_SECONDS);
  }
  // 响应阶段玩家只有"过"可选时自动过牌，避免卡住
  if (!pendingReveal && isResponseTurn && humanActions.length > 0
    && humanActions.every((a) => a.type === 'pass')) {
    window.setTimeout(() => {
      if (!game || game.state.phase !== 'response') return;
      const acts = game.humanActions();
      if (acts.length > 0 && acts.every((a) => a.type === 'pass')) submit(acts[0]);
    }, 300);
  }
}

function bindUI(humanActions: Action[]): void {
  // 选牌出牌
  document.querySelectorAll('[data-card]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = (el as HTMLElement).dataset.card!;
      selectedCardId = id;
      const act = humanActions.find((a) => a.type === 'discard' && a.cardId === id);
      if (act) {
        submit(act);
      }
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

  document.querySelectorAll('[data-chi]').forEach((el) => {
    el.addEventListener('click', () => {
      const idx = Number((el as HTMLElement).dataset.chi);
      const act = humanActions.filter((a) => a.type === 'chi')[idx];
      if (act) submit(act);
    });
  });

  document.getElementById('reveal-btn')?.addEventListener('click', dismissReveal);
}

function submit(action: Action): void {
  if (!game) return;
  selectedCardId = null;
  game.submit(action);
}

// 胡牌展示：把胡家的整套牌一小组一小组摊出来（桌上已亮门子 + 手牌拆出的门子），
// 每组标出名称和胡数、胡牌张金框高亮、醒牌命中张青蓝框高亮（与胡牌张区分），方便各家核对
function winPileHTML(m: Meld, winCard: Card | undefined, wakeHits: Map<string, { up: number; down: number }>): string {
  const name = MELD_LABELS[m.type] ?? '比';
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

// 醒牌命中索引：按牌 id 汇总各轮翻醒命中次数（续翻可能同一张多次计舵）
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
    ? `<div class="win-row-label">桌上已亮 / 已盖门子 · ${tableCount} 张</div>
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
    : `点炮${r.fromSeat !== undefined ? `（${r.fromSeat === me ? '你' : `${windOf(state, r.fromSeat)}家`}放铳）` : ''} · 放铳者双倍赔付`;
  // 结算按「子」（桂林口径，即官方称的舵）：胡数先换算成子（10–14 胡 = 1 子、15–19 胡 = 2 子…）；
  // 自摸默认 +1 子，或开局选择自摸翻倍（每家按总子数 ×2 付）；点炮 ×2
  const selfDrawMode = r.selfDrawMode ?? state.config.selfDrawMode ?? 'plus-one';
  const payUnit = r.settleDuo * (r.winType === 'discard' ? 2 : 1);
  const duoHead = r.winType === 'self-draw'
    ? (selfDrawMode === 'double'
      ? '胡数折算 · 自摸翻倍 ×2 → 每家付'
      : `胡数折算${r.selfDrawDuo ? ` · 自摸 +${r.selfDrawDuo} 子` : ''} → 每家付`)
    : '胡数折算 · 点炮 ×2 → 放铳者付';
  const duoLine = r.winType === 'self-draw'
    ? (selfDrawMode === 'double'
      ? `自摸翻倍 ×2 → <b>${r.totalDuo} 子 × 2 = ${r.settleDuo} 子</b>，每家付 ${r.settleDuo} 子`
      : `自摸 +${r.selfDrawDuo} 子 → 合计 <b>${r.settleDuo} 子</b>，每家付 ${r.settleDuo} 子`)
    : `点炮 ×2 → 放铳者付 <b>${r.settleDuo * 2} 子</b>`;
  const convertLine = `底牌 ${r.baseOil} 胡${r.wakeOil ? ` + 翻醒 ${r.wakeOil} 胡` : ''} = ${r.totalOil} 胡 → 折算 <b>${r.totalDuo} 子</b>`;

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
    </div></div>`;
  document.getElementById('again-btn')!.onclick = () => {
    startRound();
  };
  document.getElementById('menu-btn')!.onclick = showSetup;
}

showSetup();

