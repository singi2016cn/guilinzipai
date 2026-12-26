// 桂林字牌 — 核心类型定义
// 规则口径见 docs/DETAILED-DESIGN.md v0.3

export type Case = 'lower' | 'upper'; // 小写 / 大写
export type Color = 'red' | 'black';
export type Rank = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

export interface Card {
  id: string;       // 全局唯一，如 'L3-1'
  case: Case;
  rank: Rank;
  color: Color;
}

export type MeldType =
  | 'sequence'        // 普通顺子（不计油）
  | 'one-two-three'   // 一二三 / 壹贰叁
  | 'two-seven-ten'   // 二七十 / 贰柒拾
  | 'big-small-pair'  // 大小搭（不计油）
  | 'peng'            // 碰（3 张同，亮）
  | 'kan'             // 坎/扫（3 张同，盖）
  | 'kaiduo'          // 四张同牌亮出：比区已有碰 + 第 4 张叫「开舵」（牌型名「舵」），手牌三张 + 别人打出第 4 张叫「开招」
  | 'saochuan'        // 扫穿/龙（4 张同，盖）
  | 'pair';           // 一对（将，不计油；有 4 张牌型时可作比）

export interface Meld {
  type: MeldType;
  cards: Card[];
  concealed: boolean;   // 扫/坎/扫穿为 true
  fromSeat?: number;    // 吃/碰来源
  claimedId?: string;   // 凑成这组比的那张牌（吃/碰的弃牌或摸到的牌），界面把它放在比堆叠的第一张（视觉上压在最下面）
  xiahuo?: boolean;     // 下火：吃牌后手中同牌面的牌还能成顺子/大小搭，被迫一并亮出的比
  fromPeng?: boolean;   // kaiduo 专用：true = 比区已有碰再接第 4 张（开舵 / 牌型名「舵」）；否则 = 手牌三张 + 别人打出第 4 张（开招）
  guosao?: boolean;     // 过扫 / 臭偎：忍碰后自己摸到第三张，盖两张翻一张（D-076）
  revealedCardId?: string; // 过扫 / 臭偎中向对手明示的那一张（其余两张盖着）
}

export interface PlayerState {
  seat: number;
  hand: Card[];         // 暗牌
  melds: Meld[];        // 已亮/已盖的比
  online: boolean;
  isHost: boolean;
  isDealer: boolean;
}

export type WakeMode = 'up-down' | 'none' | 'middle';
// 自摸结算方式：plus-one = 自摸 +1 子（默认）；double = 自摸翻倍（每家按总子数 ×2 付）
export type SelfDrawMode = 'plus-one' | 'double';

export interface GameConfig {
  playerCount: number;   // 默认 3
  oilThreshold: number;  // 默认 10
  multiWin: boolean;     // 默认 false
  wakeMode: WakeMode;    // 默认 'up-down'
  selfDrawMode: SelfDrawMode; // 默认 'plus-one'（自摸 +1 子），可开局配置为 'double'（自摸翻倍）
  turnSeconds: number;   // 每次出牌 / 响应的倒计时秒数，默认 30，可选 30 / 60 / 90
  seed: number;          // 起始随机种子
}

export type Phase =
  | 'lobby'
  | 'dealing'
  | 'draw'        // 轮到某玩家摸牌
  | 'discard'     // 摸牌决策（lastDraw 属于当前座位：胡/扫/亮牌），或吃碰后从手牌打出一张（无 lastDraw）
  | 'draw-response' // 摸到的牌亮出给其他玩家：可碰 / 开招 / 胡 / 过（D-074）
  | 'draw-claim'  // 其他家都不要，轮到摸牌者自己吃或弃掉摸到的牌（D-074）
  | 'response'    // 有玩家打出牌，等待响应
  | 'settle'      // 有人胡牌，结算中
  | 'game-over';

export type ActionType =
  | 'draw'
  | 'reveal'      // 亮出刚摸到的牌给其他玩家看（不扫时）
  | 'discard'
  | 'chi'
  | 'peng'
  | 'kan'
  | 'kaiduo'
  | 'saochuan'
  | 'hu'
  | 'pass';

export interface Action {
  type: ActionType;
  seat: number;
  cardId?: string;          // 针对的牌（弃牌/摸牌）
  cardIds?: string[];       // 吃/碰等用到的手牌
  meldType?: MeldType;      // 吃成哪种比
  fromPeng?: boolean;       // kaiduo 专用：true = 开舵（碰 + 第 4 张），false = 开招（手牌三张 + 别人打出第 4 张）
  guosao?: boolean;         // kan 专用：过扫 / 臭偎（忍碰后自摸第三张，盖二翻一）
}

// 翻醒命中：胡家手牌/比中与上醒或下醒同点数、且与醒牌同大小写的牌（每张 +1 子）
export interface WakeHit {
  cardId: string;
  rank: number;
  side: 'up' | 'down';     // up = 上醒（醒牌 +1），down = 下醒（醒牌 -1）
}

// 单轮翻醒：翻出的醒牌、对应的上/下醒点数（无则 null）及实际计子的命中牌；大小写以 wakeCard.case 为准
export interface WakeRound {
  wakeCard: Card;
  upRank: number | null;    // 上醒点数（同大小写 +1）；醒牌为十时无上醒
  downRank: number | null;  // 下醒点数（同大小写 -1）；醒牌为一时无下醒
  hits: WakeHit[];
}

export interface WinInfo {
  winner: number;
  winType: 'self-draw' | 'discard';
  fromSeat?: number;        // 点炮者
  baseOil: number;          // 手牌（含桌面比）油数
  wakeOil: number;          // 翻醒追加油数
  totalOil: number;         // 油数合计（底牌 + 翻醒）
  totalDuo: number;         // 油数合计折算子数
}

export interface SettleResult {
  winner: number;
  winType: 'self-draw' | 'discard';
  fromSeat?: number;        // 点炮者（自摸时为空）
  baseOil: number;          // 底牌油数
  wakeOil: number;          // 翻醒追加油数
  totalOil: number;         // 油数合计（核对用；结算按子）
  baseDuo: number;          // 底牌油数折算子数
  wakeDuo: number;          // 翻醒折算子数（每张醒 +1 子）
  totalDuo: number;         // 油数合计折算子数 = baseDuo + wakeDuo
  selfDrawDuo: number;      // 自摸加分：自摸 +1 子模式为 1；自摸翻倍模式为 totalDuo（即翻倍多出的部分）；点炮 0
  settleDuo: number;        // 自摸结算子数 = totalDuo + selfDrawDuo（默认 +1 子）；点炮 = totalDuo（放炮者另 ×2）
  selfDrawMode?: SelfDrawMode; // 本局自摸结算方式（结算页展示用）
  payouts: { from: number; to: number; amount: number }[]; // amount 单位：子
  wakeCards: Card[];
  wakeRounds: WakeRound[];  // 每轮翻醒的醒牌 + 上下醒 + 命中牌（结算页标记用）
  // 胡牌展示（供各家检查）：胡家整套牌 = 桌上已有比 + 手牌拆出的比
  winningCard?: Card;       // 胡牌张：自摸为摸到的那张，点炮为对方打出的那张
  tableMelds: Meld[];       // 胡家桌上已亮/已盖的比
  handMelds: Meld[];        // 胡家手牌（点炮时含胡牌张）拆解出的比，含一对将
}

export interface ApplyResult {
  state: GameState;
  events: GameEvent[];
  error?: string;
}

export interface GameEvent {
  type: string;
  seat?: number;
  text: string;
}

export interface DealerDrawEntry {
  seat: number;
  card: Card;
}

// 定庄：每位玩家抽一张牌比大小，牌面最大者坐庄；平局时并列者加抽一轮
export interface DealerDraw {
  dealer: number;
  rounds: DealerDrawEntry[][];
}

export interface GameState {
  version: number;
  phase: Phase;
  config: GameConfig;
  rngState: number;         // 当前 RNG 状态，可序列化重放
  players: PlayerState[];
  dealerDraw?: DealerDraw;  // 本局定庄抽牌结果
  wall: Card[];             // 牌墙（未摸的牌）
  discards: { seat: number; card: Card }[];
  // fromDraw=true 表示这张牌是出牌者刚从牌墙摸到并直接打出的（明示摸牌）：
  // 别人胡这张牌按自摸结算，不算放炮（D-069）
  lastDiscard?: { seat: number; card: Card; fromDraw?: boolean };
  // 刚从牌墙摸到的牌：按桂林规则绝不入手牌（D-074），单独亮在摸牌区，
  // 依次经自己扫 / 他家碰·开招·胡 / 自己吃·弃牌后离场
  lastDraw?: { seat: number; card: Card };
  currentSeat: number;      // 当前行动座位
  pendingResponses: Action[];
  passedSeats?: number[];   // 响应阶段已经表态「过」的座位：本次弃牌不能再响应；全部可响应者都过了才由下家摸牌
  winInfo?: WinInfo;
  settleResult?: SettleResult;
  log: Action[];            // 已接受动作，用于重连/回放
  round: number;
  chongduoFromStart?: number[]; // 起手就带重舵（≥2 组四张同牌）的座位：这类玩家照常打牌，仅听牌时免弃牌（D-037）
  // 限制性规则（D-076）：每座位「臭牌」牌面（可吃/碰却放弃，此后不得再吃或碰）、
  // 「忍碰」牌面（可碰却放弃，之后自摸第三张形成过扫/臭偎，盖二翻一）
  staleClaimFaces?: Record<number, string[]>;
  passedPengFaces?: Record<number, string[]>;
}
