# 跑胡子（桂林字牌 / 扯大二 / 吃大二）— 详细技术设计

**Version:** 0.3 · **Updated:** 2026-12-19 · 对应 [GDD](GDD.md) · 决策见 [GDD §Decisions](GDD.md#decisions)

本文是实施蓝图：规则 → 数据结构 → 模块接口 → 状态机 → 联机 → AI → 教学 → 测试。凡未经用户确认、由通用资料推定的数值或口径均标 `[ASSUMPTION]`，开工前须按第 9 节逐条确认。

## 1. 范围与技术栈

| 层 | 选型 | 约束 |
|---|---|---|
| 规则内核 rules-core | 纯 TypeScript，无 DOM / 无网络依赖 | 浏览器与 Node 同构；所有随机走可注入的 seed RNG |
| 表现层 UI | PWA（响应式），触屏与鼠标 | 手机 / 平板 / PC 同一套布局 |
| 联机 transport | WebSocket，主机权威 | 仅局域网；主机可在任一玩家浏览器内，或独立 Node 进程 |
| AI | 合法动作枚举 + 启发式评估 | 不得读取他人手牌（信息隔离） |
| 教学 | 覆盖层 + 固定牌局沙盘 | 与真人局共用内核 |

主机有两种运行形态，协议一致：`browser-host`（某玩家兼主机，零部署）与 `node-host`（常驻服务，体验稳定）。首版以实现 `browser-host` 为目标，`node-host` 作为可选增强 `[ASSUMPTION]`。

## 2. 规则规格

### 2.1 牌组（80 张）

| 类别 | 牌面 | 张数 | 颜色 |
|---|---|---|---|
| 小写 | 一 二 三 四 五 六 七 八 九 十 | 各 4 张（40） | 二、七、十为红，其余黑 |
| 大写 | 壹 贰 叁 肆 伍 陆 柒 捌 玖 拾 | 各 4 张（40） | 贰、柒、拾为红，其余黑 |

每张牌由 `case`（小写/大写）与 `rank`（1–10）唯一确定，颜色可由牌面推导，不单独存储。牌实例携带唯一 `id`，便于守恒校验。

### 2.2 发牌与座次

- 视角固定以玩家自己为准（D-017）：自己永远在牌桌下方；右侧为下家、正上方为对家、左侧为上家（4 人局）；对手座位、门子区、出牌区与定庄揭示全部按相对我的方位（`viewLayout(state, me)`）计算，不依赖固定座位号。
- 风位按庄家轮转（D-017）：**庄家 = 东家**，其余按出牌顺序依次为南/西/北（3 人局无北），不再出现"东家不是庄"的固定座位错位；界面座位名同时标注相对称呼（下家/对家/上家）方便查看。
- 出牌区（棋牌区，D-019）：每位玩家的弃牌放在自己右手边角落，区块标题标明归属风位与「出牌/刚出 + 张数」；弃牌本身不再逐张标注归属；每 3 张竖向堆叠成一摞（摞内最新在上、旧牌向下露边），第 4 张起横向另起一摞（从左到右按出牌先后），最新打出的一张仍金框高亮；超出区域宽度时横向滚动。
- 默认 3 人局（电脑玩法人数上限 3 人、一般 3 人局，少于 3 人时其余座位由电脑 AI 托管；`GameConfig.playerCount` 见 2.6）；庄家 21 张，闲家各 20 张；最后一张亮出称"挡底/亮张" `[ASSUMPTION]`（亮张是否计入庄家 21 张、非 3 人时每人张数如何折算需确认）。
- 剩余牌为牌墙，庄家先出，此后逆时针轮转，每人出牌后从牌墙补一张。
- 荒牌：牌墙摸尽仍无人胡，本局流局，庄家下家接庄 `[ASSUMPTION]`。
- 手牌动作标记（D-022）：当玩家有「碰 / 吃 / 扫 / 扫穿 / 开舵」等动作可做时，手牌中会被该动作使用到的牌自动高亮标记（彩色描边 + 侧边小标签：碰金色、吃青色、扫紫色、扫穿橙色、开舵粉色；同一张牌参与多种动作时叠多个标签）；悬停动作按钮时进一步聚焦高亮该按钮对应的手牌、其余标记淡出，方便区分不同吃法与碰/扫的取牌。「吃」按钮直接写明这组吃法用到的三张牌（如「吃·三四五」）：只有一种吃法时点击直接吃；有多个吃法时先点选一个（选中态 + 聚焦对应两张手牌），再点「确认吃」执行（D-023）。
- 刚摸到的牌显示（D-024）：自己摸到的牌不并入 / 翻进手牌区，而是标「摸」单独显示在自己的门子区（`state.lastDraw` 对应本人且仍在手牌时），不改变内核手牌数据与算油口径（当前油仍按完整手牌计算）；点它可以把它打出，点其他手牌则把摸牌留入手牌。摸牌后可胡 / 可扫 / 可扫穿 / 可开舵时，门子区的摸牌亮起对应操作提示（如「可胡」「可扫」），手牌中与它同牌面的对应牌同步标记，并在我的信息栏与底部动作条提示对应操作按钮。
- 规则介绍页（D-020）：开局页右上角常驻「?」圆形按钮，点击进入可滚动的规则介绍页；内容按 9 节详细说明跑胡子规则（玩法目标、80 张牌面与红黑、定庄/发牌/座次与视角、牌型与油数表、可做动作与优先级、怎么算胡、上下翻醒与分大小写/海底醒牌、换算为子与自摸/点炮/荒庄结算、界面与操作提示），页内提供「← 返回开局」与底部「知道了，去开局」返回设置页。

### 2.3 牌型（"比"）与油数表

口径来源：桂林字牌竞赛规则（桂林打法）、多乐/边趣官方规则，用户已确认按官方全量实现（D-009）。油数为各"比"之和；最终以「子」结算（D-012/D-013，桂林称舵为子）：每 5 胡 = 1 子，逢 5 进 1（10–14 胡 1 子、15–19 胡 2 子、20–24 胡 3 子…）。

| 牌型 | 定义 | 大字油数 | 小字油数 |
|---|---|---|---|
| 碰 | 三张同牌，亮牌 | 3 | 1 |
| 扫 / 过扫 / 坎 | 三张同牌，盖牌（坎为起手三张） | 6 | 3 |
| 开舵 / 开招 | 四张同牌，亮牌 | 9 | 6 |
| 扫穿 / 龙 | 四张同牌，盖牌 | 12 | 9 |
| 一二三 / 壹贰叁 | 特殊顺子 | 6 | 3 |
| 二七十 / 贰柒拾 | 特殊牌型，同大小写 | 6 | 3 |
| 普通顺子 | 同大小写三张连续（如 二三四、陆柒捌） | 0（不计胡头）| 0 |
| 大小搭 | 两大一小或两小一大（如 捌捌八、十十拾） | 0（不计胡头）| 0 |

红黑不影响油数（红牌的价值已体现在二七十/贰柒拾的特殊计分中）。高牌型分值接近起胡门槛（大字扫穿 12 油直接超过 10 油），属官方原样，保留。

### 2.4 动作与强制优先级

| 动作 | 触发 | 明/暗 | 强制性 |
|---|---|---|---|
| 吃 | 下家用两张手牌接上家打出牌成顺/搭 | 全亮 | 可选；吃后触发下火（见下） |
| 碰 | 手有两张同牌，他人打出第三张 | 全亮 | 可选 |
| 扫 | 手有两张同牌，自己摸到第三张 | 盖牌 | 强制 |
| 过扫 | 本可碰未碰，之后自己摸到第三张 | 盖二翻一 | 强制 |
| 扫穿 | 已有扫/坎后再摸到第四张 | 全盖 | 强制；除扫穿本身即成胡外不得胡 |
| 开舵 | 桌面已有三张同牌，出现第四张 | 全亮 | 强制 |
| 胡 | 手牌全成比且油数达门槛 | — | 有胡必胡 |

响应优先级：`扫穿 / 扫 > 胡 > 开舵 / 碰 > 吃`。

下火（下比，D-025）：吃牌后，若手中还有与**吃进的那张弃牌同牌面（同大小写 + 同点数）**的牌，且能组成本方「吃的牌型」（顺子 / 一二三 / 二七十 / 大小搭，即一小两大或两小一大），必须把这些组合一并亮到门子区，称为**下火**；下火的门子带 `xiahuo` 标记，不计作吃进来的主门子。手中剩余的同牌面牌凑不成吃的牌型时，不影响吃牌、也不下火。下火的牌组固定排在门子堆叠的最下面（主门子与原有门子在上），组内按牌面排序（`findXiaohuoMelds`）。

### 2.5 胡数、子（舵）换算与结算

- 起胡门槛：默认 10 油（D-005），可由 `GameConfig.oilThreshold` 编辑。油数为各"比"胡数之和。
- **最终以「子」结算，不直接按胡赔付**（D-012/D-013，官方桂林口径；桂林称"舵"为"子"，界面与结算单位统一用「子」，1 子 = 1 舵，代码字段沿用 `*Duo`）：胡为计分基本单位，每 5 胡 = 1 子、逢 5 进 1，10 胡起胡对应 1 子，即 `子 = floor((胡 - 5) / 5)`（10–14 胡 = 1 子、15–19 胡 = 2 子、20–24 胡 = 3 子…）；`src/core/melds.ts` 的 `toDuo()` 负责换算。
- 翻醒：每张醒牌 +1 子（即 +5 胡），`wakeDuo = wakeOil / 5`，`totalDuo = baseDuo + wakeDuo`。
- 自摸（D-016，开局可配置 `GameConfig.selfDrawMode`）：默认 `plus-one`，+1 子，其余各家各付 `settleDuo = totalDuo + 1` 子；可选 `double` 自摸翻倍，其余各家各付 `settleDuo = totalDuo × 2` 子。点炮：无自摸加分，放铳者付 `totalDuo × 2` 子（仅放铳者付，其余家不付）。
- 结算字段：`baseDuo / wakeDuo / totalDuo / selfDrawDuo / settleDuo`，`payouts[].amount` 单位为子；`baseOil / wakeOil / totalOil` 保留作胡数核对展示。结算页会展示「底牌 X 胡 (+ 翻醒 Y 胡) = Z 胡 → 折算 N 子」、自摸 +1 子（或自摸翻倍 ×2）/ 点炮 ×2 与各笔子数赔付。
- **不支持一炮多响**（D-007、D-011）：一张弃牌同时只判一家胡。裁决顺序（官方口径）：若为自摸，摸牌者能胡则优先胡；否则（含点炮）按出牌/座位顺序，顺时针最近可胡者先胡，后面玩家不可胡。
- **翻醒**（D-008）：默认开启"上下翻醒"，胡牌后翻牌给胡家追加油数，规则见 2.7。
- "重招"是否纳入首版待确认，见第 9 节。

### 2.6 规则配置（GameConfig）

下列规则项在**创建房间时或开局前可编辑**（D-006），开局后锁定、一局内不变；变更需主机广播给所有座位。默认值即用户确认口径。

| 字段 | 含义 | 默认值 | 可编辑范围 | 依据 |
|---|---|---|---|---|
| `playerCount` | 玩家人数 | 3 | 电脑玩法 ≤3（不足 3 人由 AI 托管，D-014）；内核保留 2–4 能力 | D-005, D-014 |
| `oilThreshold` | 起胡油数 | 10 | 最少 10 油（低于 10 按 10 处理），可选 10/15/20… | D-005, D-014 |
| `multiWin` | 一炮多响 | false | true / false（建议首版锁 false）| D-007 |
| `wakeMode` | 翻醒方式 | `up-down` | `up-down` / `none` / `middle` `[ASSUMPTION]` | D-008 |
| `selfDrawMode` | 自摸结算方式 | `plus-one`（自摸 +1 子） | `plus-one` / `double`（自摸翻倍，每家付 totalDuo × 2） | D-016 |

- 编辑时机：`lobby` 阶段房主可改；`dealing` 起锁定，改配置需开新局。
- 联机：配置随 `RoomConfig` 消息下发，所有客户端以主机配置为唯一真相；中途加入者用当前配置校验。
- 单机：教学模式使用固定配置预设，避免教学与实战规则漂移。

### 2.7 上下翻醒

默认翻醒方式为"上下翻醒"（D-008），口径按官方（D-010），已确认：

1. 胡牌后，从剩余牌中翻出一张醒牌（不进手牌，不改变牌数守恒）。**海底规则（D-018）**：若最后一张牌被摸走即胡（牌墙已空、无牌可翻），醒牌就是最后一张摸出来的牌——该胡牌张本身同时作为醒牌，牌墙保持为空、不再续翻。
2. 以醒牌数字 `n` 为基准：**同大小写比 n 大 1 者为上醒，同大小写比 n 小 1 者为下醒**。例：翻出小写三 → 上醒小四、下醒小二；大写醒牌同理（大写三 → 上醒大写四、下醒大写二）。
3. **分大小写计算**（D-015，用户确认）：小写醒牌只算同数字的小写牌，大写牌不算；大写醒牌只算同数字的大写牌。例：翻出小写三时，小四、小二算醒，大四、大二不算。
4. 胡家手牌（含已亮副露）中，与上醒或下醒同牌面（同大小写同点数）者，**每张加 1 子**（官方称 1 舵，即 5 胡），醒数即加子数。
5. 若上醒或下醒凑齐 4 张（即该大小写该点数的 4 张全在胡家），则继续翻醒一次；醒数累加 `[ASSUMPTION]`（连续翻醒上限暂不设，先按官方"凑4则续翻"实现）。
6. 越界处理：醒牌为 1 时无下醒、为 10 时无上醒，该侧不计 `[ASSUMPTION]`（字牌无麻将的 9→1 回绕，按线性不回绕）。
7. 翻醒不改变"是否胡牌"的判定，只影响子数与赔付；`wakeMode=none` 时不翻醒。
8. 结算页标记（与胡牌张区分）：整套牌展示中，胡牌张 = 金框 + 右上角「胡」角标；命中醒牌的牌 = 青蓝框 + 左上角「醒」角标（同一张既是胡牌张又是醒牌时金框为主、外圈套青蓝光圈并保留两枚角标）；含醒牌的牌组标签追加「醒+N子」，顶部图例说明两种标记。翻醒面板列每轮「醒牌 → 上醒 / 下醒」：上下醒各展示该点数与醒牌同大小写的一张牌面（分大小写，只算同大小写），命中亮起并标「中 N 张 · +N 子」，未中置灰「未中」，醒牌为一时显示「无下醒」、为十时显示「无上醒」。`SettleResult.wakeRounds` 携带每轮 `wakeCard / upRank / downRank / hits[{cardId, rank, side}]`。

## 3. 数据结构

```ts
type Case = 'lower' | 'upper';
type Color = 'red' | 'black';
type Suit = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

interface Card {
  id: string;        // 全局唯一，如 'L3-2'
  case: Case;
  rank: Suit;
  color: Color;      // 由 case+rank 推导，冗余存储便于渲染
}

type MeldType = 'sequence' | 'one-two-three' | 'two-seven-ten'
              | 'big-small-pair' | 'triplet' | 'quad';

interface Meld {
  type: MeldType;
  cards: Card[];
  concealed: boolean;   // 扫/扫穿为 true
  fromPlayer?: number;  // 吃/碰来源
}

interface PlayerState {
  seat: number;         // 0..playerCount-1
  hand: Card[];         // 暗牌
  melds: Meld[];        // 已亮/已盖的副露
  online: boolean;
  isHost: boolean;
  isDealer: boolean;
}

type WakeMode = 'up-down' | 'none' | 'middle';
type SelfDrawMode = 'plus-one' | 'double';

interface GameConfig {
  playerCount: number;  // 默认 3
  oilThreshold: number; // 默认 10
  multiWin: boolean;    // 默认 false
  wakeMode: WakeMode;   // 默认 'up-down'
  selfDrawMode: SelfDrawMode; // 默认 'plus-one'；'double' = 自摸翻倍
}

type Phase = 'lobby' | 'dealing' | 'draw' | 'discard' | 'response' | 'settle' | 'game-over';

interface GameState {
  version: number;      // 每次 applyAction 递增
  phase: Phase;
  config: GameConfig;   // 本局锁定；lobby 阶段可编辑
  players: PlayerState[];
  wall: Card[];         // 牌墙
  lastDiscard?: { seat: number; card: Card };
  pendingResponses: Action[];  // 当前可响应的动作集合
  currentSeat: number;
  wakeCards?: Card[];   // 翻醒产生的醒牌（2.7）
  seed: number;         // 当前 RNG 状态，可序列化以重放
  log: Action[];        // 事件日志，用于重连与回放
}
```

`lobby` 阶段之外的 `config` 视为不可变；`createGame` 与 `setConfig` 是唯一写入口。

### 3.1 结算结果结构

```ts
interface SettleResult {
  winner: number;          // seat
  winType: 'self-draw' | 'discard';
  fromSeat?: number;       // 点炮者
  baseOil: number;         // 手牌"比"胡数
  wakeOil: number;         // 翻醒追加油数（2.7）
  totalOil: number;        // baseOil + wakeOil（胡数合计，核对用）
  baseDuo: number;         // toDuo(baseOil)
  wakeDuo: number;         // wakeOil / 5（每张醒 +1 子）
  totalDuo: number;        // toDuo(totalOil) = baseDuo + wakeDuo
  selfDrawDuo: number;     // 自摸 +1 子（默认）或翻倍多出的 totalDuo；点炮 0
  settleDuo: number;       // 自摸每家应付（默认 totalDuo + 1；翻倍 totalDuo × 2）；点炮 totalDuo（放铳者 ×2）
  selfDrawMode?: SelfDrawMode; // 本局自摸结算方式
  payouts: { from: number; to: number; amount: number }[]; // amount 单位：子（桂林称舵为子）
  wakeCards: Card[];
  wakeRounds: WakeRound[]; // 每轮：{ wakeCard, upRank|null, downRank|null, hits: { cardId, rank, side:'up'|'down' }[] }
  winningCard?: Card;      // 胡牌张
  tableMelds: Meld[];      // 桌上已亮/已盖门子
  handMelds: Meld[];       // 手牌拆出的门子（含将）
}
```

## 4. 模块接口

### 4.1 rules-core（纯函数）

```ts
createGame(config: GameConfig): GameState;
setConfig(state: GameState, patch: Partial<GameConfig>): GameState; // 仅 lobby 阶段
legalActions(state: GameState, seat: number): Action[];
applyAction(state: GameState, action: Action): ApplyResult;
checkWin(player: PlayerState, config: GameConfig): WinResult;      // 用 config.oilThreshold
scoreOil(melds: Meld[]): number;           // 纯查表累加
resolvePriority(actions: Action[], config: GameConfig): Action;    // 按 2.4 优先级裁决
resolveMultiWin(candidates: Action[], config: GameConfig): Action; // 一炮多响裁决（D-007）
applyWake(state: GameState, winner: number): WakeResult;          // 上下翻醒（2.7）
settle(state: GameState, win: WinResult): SettleResult;
stateHash(state: GameState): string;       // 确定性重放校验
```

`ApplyResult` 返回新状态与事件列表，绝不就地修改入参；非法动作返回 error 且状态不变。所有随机来自 `state.seed` 的确定性 RNG，禁止使用 `Math.random`。

### 4.2 transport

```ts
interface Transport {
  send(msg: NetMessage): void;
  onMessage(handler: (msg: NetMessage) => void): void;
  connect(): Promise<void>;
  disconnect(): void;
}
```

LocalTransport 用于单机（AI 直连内核），WebSocketTransport 用于联机。上层 Session 只依赖此接口，不感知底层。

### 4.3 session

主机侧为权威 reducer：`onIntent → legalActions 校验 → applyAction → 广播 StatePatch`。客户端只发送 `ActionIntent`，不执行规则。事件日志追加每条已接受动作，供重连快照使用。

## 5. 回合状态机

```
dealing ──> draw ──> discard ──> response ──┬─ 有人胡/扫穿成胡 ─> settle ─> dealing
    ^                                        ├─ 吃碰扫舵 ──────> discard
    |                                        └─ 无人响应 ──────> draw (下家)
    └──────────────── 荒牌 ───────────────────────────────────> settle
```

- `response` 阶段收集各 seat 的合法响应，超时视为放弃（超时时长 `[ASSUMPTION]`：10 秒）。
- 强制动作（扫/扫穿/过扫/开舵）在摸牌后立即触发，不进入玩家选择。
- 状态流转全部经 `applyAction`，保证单机与联机一致。

## 6. 局域网联机

- 主机在局域网暴露 WebSocket 端口；发现方式：主机显示 IP + 二维码，客户端扫码或手输 IP 入房 `[ASSUMPTION]`（自动广播发现作为增强）。
- 消息类型：`JoinRequest / JoinAck / RoomConfig / ConfigUpdate / ActionIntent / StatePatch / SyncRequest / SyncSnapshot / Ping`。
- `RoomConfig` 在入房时下发；`ConfigUpdate` 仅在 `lobby` 阶段由房主发出，开局后主机拒绝配置变更请求。
- 主机权威：客户端意图携带 `sessionToken + version`，版本不符则拒绝并要求同步。
- 重连：断线重连后客户端发 `SyncRequest`，主机用 `SyncSnapshot`（当前状态 + 从最近检查点起的事件日志）恢复。
- 安全：仅内网；主机校验一切动作，客户端永远只发意图。

## 7. AI 设计

- 枚举 `legalActions`，按难度用启发式打分选最高：
  - easy：随机合法动作，偏向保留高胡数牌。
  - normal：评估手牌向听进度、每组"比"的胡数贡献、打牌对下家的喂牌风险。
  - hard：在 normal 基础上做 1–2 层对手粗估（仅用公开信息：副露与弃牌），不读他人手牌。
- 托管：将玩家 seat 的 chooseAction 交给 AI。
- 信息隔离通过类型保证：AI 入参是"对某 seat 可见的投影视图"，物理上不含他人 hand。

## 8. 新手教学

已实现（D-021，代码在 `src/tutorial/lessons.ts` 与 `src/tutorial/scenarios.ts`，UI 在 `src/main.ts`）：

- 入口：开局页「新手教学」按钮（`#tutorial-btn`）进入教学首页，8 课按顺序解锁、已学完的课可重学，进度保存在 `localStorage`（键 `paohuzi_tutorial_progress_v1`，只存已完成课数），支持重置进度。
- 课程：① 认识牌与目标（80 张、红牌、定庄发牌/荒庄连庄、视角、单机规则）→ ② 认识「比」与油数（9 种牌型表 + 算油小测）→ ③ 上桌：摸牌/出牌与看牌桌（牌桌实操：打落单小九 + 看牌桌小测）→ ④ 碰与吃（牌桌实操：碰下家小五、吃上家小四顺子）→ ⑤ 扫、开舵与扫穿（牌桌实操：摸第三张扫、摸第四张扫穿）→ ⑥ 胡牌：自摸与点炮（牌桌实操：自摸胡、点炮胡）→ ⑦ 翻醒与「子」结算（子换算表、翻醒分大小写/续翻/海底 + 2 道计算题）→ ⑧ 出师考试（7 题：牌型油数、翻醒分大小写、海底醒牌、自摸折算、点炮赔付、动作优先级、荒庄连庄）。
- 教学牌桌使用 `createTutorialScenario` 手工构造的固定局面（与真实牌组同 id、牌数守恒、牌墙用剩余真牌补齐），直接走真实规则内核 `legalActions / applyAction`；每个操做任务只接受目标操作，做错只在教练条给出提示不扣分、不推进；做对后展示成功讲解卡片（含真实牌桌变化）。
- 讲解/测验卡片：选项点击即时判对错，答错锁定该选项并给提示、可重选；答对解锁「下一步」。答错次数只在出师考试里统计，出师页显示答错次数，全部完成即出师并可「去实战开局」。
- 测验题与牌桌任务由 `tests/tutorial.test.ts` 校验：8 课结构、单选唯一正确、每个预设局面牌 id 唯一且包含目标合法动作、目标动作可提交（胡牌局会正确结算）、点炮赔付按总子数 ×2。
- 旧规划（待补）：可选提示层开关、更多进阶沙盘局；当前实现已覆盖“从认牌到出师”的全部基础规则。

## 9. 规则口径确认清单

已确认口径（内核可按此实现）：

- 默认 3 人、10 油起胡（D-005）；规则项建房/开局可编辑（D-006）。
- 不支持一炮多响（D-007）；多家可胡按"自摸优先 → 出牌/座位顺序最近者"（D-011）。
- 纳入上下翻醒（D-008），方向按官方"大 1 上醒 / 小 1 下醒、每张 +1 舵、凑 4 续翻"（D-010）。
- **油数表按官方全量实现（D-009）**，见 2.3：扫穿 12/9、开舵 9/6、扫/坎 6/3、碰 3/1、一二三与二七十 6/3、普通顺子与搭子 0。

仍须确认（均不阻塞 M1 内核，可在实现中定默认值）：

1. **挡底与亮张**：亮张是否计入庄家 21 张；牌墙张数与荒牌条件；非 3 人时每人张数折算。
2. **配置边界**：`playerCount` 区间、`oilThreshold` 上下限、`wakeMode` 是否保留 `middle`。
3. **翻醒细节**：连续翻醒次数上限、越界是否回绕（大小写分算已由 D-015 确认）。
4. 是否纳入"重招""下比""臭牌""天胡/地胡/三拢/五坎/海底"等名堂；"有胡必胡"强制。
5. 赔付基数与计分单位（积分/筹码、起始分值）；醒舵是否计入赔付。
6. 平台与输入优先级（先手机还是先 PC）；超时时长。

## 10. 测试策略与用例

依据牌类内核的通用不变量，写入自动化测试；每条用例需可失败、可复现。

| 编号 | 用例 | 断言 | 类型 |
|---|---|---|---|
| T-01 | 牌数守恒 | 每 `applyAction` 后，每张 id 恰好属于手牌/副露/牌墙/弃牌之一，总数恒为 80 | 单测，10,000 随机合法回合 |
| T-02 | 洗牌均匀性 | 4 张子集洗 24,000 次，24 种排列分布卡方值 < 41.6（df=23） | 单测 |
| T-03 | 确定性重放 | 同 seed + 同动作序列 → 相同 `stateHash` | 单测 |
| T-04 | 牌型识别 | 各"比"正例/反例（大小写混搭不成顺、连续超过三张等）全部判对 | 单测，用例表 |
| T-05 | 胡牌判定 | 默认 10 油：手牌全成比且油数 9/10/11 → 分别 false/true/true | 单测 |
| T-05b | 起胡油数可配置 | `oilThreshold` 设为 15 时，12 油不成胡、15 油成胡 | 单测 |
| T-06 | 优先级裁决 | 扫穿、胡、碰、吃同时出现 → 按 2.4 顺序选中；构造冲突全集 | 单测 |
| T-07 | 强制动作 | 摸第三张同牌触发扫、第四张触发扫穿，且不可跳过 | 单测 |
| T-08 | 非作弊 | AI 视图不含他人 hand；hard AI 决策仅依赖公开信息 | 单测 + 代码审查 |
| T-09 | 联机一致性 | 三客户端意图经主机裁决后状态与单机同序列一致 | 集成 |
| T-10 | 断线重连 | 中途断开重连后状态与断开前一致，无重复动作 | 集成 |
| T-11 | 多端交互 | 手机/平板/PC 视口下牌桌可操作、按钮可点 | 浏览器检查（注明视口与日期） |
| T-12 | 一炮多响关闭 | 一张弃牌两家可胡时只判一家，`multiWin=false` 下无双胡结算 | 单测 |
| T-13 | 翻醒计分 | 翻醒小四、胡家 2 张小三+1 张小五（另加大三、大五不计）→ 下醒2+上醒1=3 醒=3 舵；小写三→上醒小四/下醒小二、大写不算；翻 1 无下醒；`wakeMode=none` 时 wakeOil=0；海底（牌墙空）自摸胡时以最后摸出的胡牌张作醒牌，命中照常计子且不凭空多出牌 | 单测 |
| T-14 | 配置可编辑且锁定 | lobby 阶段 `setConfig` 生效并广播；dealing 后 `setConfig` 被拒绝 | 单测 + 集成 |

真机多端联调与真实设备触控属于未验证项，交付时如实标注。油数表、翻醒方向、多家胡顺序的规则依据见第 9 节已确认口径。
