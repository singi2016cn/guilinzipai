import type { ActionType } from '../core/types';
import type { TutorialScenarioId } from './scenarios';

export interface QuizOption {
  label: string;
  correct?: boolean;
}

export interface TutorialQuiz {
  question: string;
  options: QuizOption[];
  explain: string;
  wrongHint?: string;
}

export interface SlideStep {
  kind: 'slide';
  title: string;
  body: string;
  quiz?: TutorialQuiz;
}

export interface BoardStep {
  kind: 'board';
  scenario: TutorialScenarioId;
  /** 牌桌上方教练条里的任务说明 */
  coach: string;
  /** 正确操作；cardId 可选，填了就必须点对那张牌 */
  expect: { type: ActionType; cardId?: string };
  /** 操作不对时的提示 */
  hint: string;
  successTitle: string;
  successBody: string;
}

export type TutorialStep = SlideStep | BoardStep;

export interface TutorialLesson {
  id: string;
  title: string;
  subtitle: string;
  icon: string;
  exam?: boolean;
  steps: TutorialStep[];
}

// ===== 规则页 / 教学页共用的小牌面标本 =====
const RED_CHARS = '二七十贰柒拾';
const chip = (ch: string) => `<span class="r-chip ${RED_CHARS.includes(ch) ? 'red' : ''}">${ch}</span>`;
const chips = (...chs: string[]) => `<span class="r-inline-cards">${chs.map((c) => chip(c)).join('')}</span>`;
const chipRow = (label: string, chars: string[]) =>
  `<div class="r-chip-row"><span class="r-lab">${label}</span>${chars.map((c) => chip(c)).join('')}</div>`;

export const TUTORIAL_LESSONS: TutorialLesson[] = [
  // ================= 第 1 课：认识牌与目标 =================
  {
    id: 'cards-goal',
    title: '认识牌与目标',
    subtitle: '80 张牌、大小写、怎么算赢',
    icon: '牌',
    steps: [
      {
        kind: 'slide',
        title: '一副 80 张的字牌',
        body: `
          <p>跑胡子是 3 个人打的字牌游戏（又叫桂林字牌、扯大二、吃大二）。一副牌共 <b>80 张</b>，分小写、大写两套：</p>
          ${chipRow('小写', ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'])}
          ${chipRow('大写', ['壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖', '拾'])}
          <ul>
            <li>每种牌面各 <b>4 张</b>：小写 40 张 + 大写 40 张 = 80 张。</li>
            <li><b>红色牌</b>：小写 二、七、十，大写 贰、柒、拾。红黑只为方便辨认，<b>不额外加分</b>。</li>
            <li><b>大小写是两套牌</b>：顺子、一二三、翻醒都必须同大小写；只有「大小搭」会把同数字的大写和小写混在一起。</li>
          </ul>
          <div class="rule-note"><b>目标</b>：把手里的牌全部组成「比」，再凑够 <b>10 油</b>的起胡线，就可以胡牌！</div>`,
      },
      {
        kind: 'slide',
        title: '一局怎么打',
        body: `
          <ul>
            <li><b>定庄</b>：首局和荒庄后，每人从 80 张牌里抽一张比大小，最大者坐庄（平局并列者加抽）；抽完全部放回、重新洗牌再发牌。<b>胡牌者连庄</b>。</li>
            <li><b>发牌</b>：庄家 <b>21 张</b>，闲家各 <b>20 张</b>；庄家先出牌。</li>
            <li><b>摸打</b>：按逆时针轮转，每人摸一张、打一张；别人打出的牌可以吃、碰、胡，自己摸到三张同牌可以扫。</li>
            <li><b>结束</b>：有人胡牌就结算；牌墙摸完仍没人胡叫<b>荒庄</b>，本局流局，下局重新抽牌定庄。</li>
            <li><b>视角</b>：你永远坐在下方，右边是<b>下家</b>、上方是<b>对家</b>（4 人局左边是上家）；风位随庄家轮转——庄家是东家，依次是南家、西家。</li>
            <li><b>单机规则</b>：电脑玩法固定 3 人局，起胡线最少 10 油，开局可选 10 / 15 / 20 油。</li>
          </ul>`,
      },
      {
        kind: 'slide',
        title: '小测：认一认红牌',
        body: `<p>先来一道送分题，看看红色牌是哪些。</p>`,
        quiz: {
          question: '下面哪一组牌全部是红字牌？',
          options: [
            { label: '小写 二、七、十（以及大写 贰、柒、拾）', correct: true },
            { label: '小写 一、四、七' },
            { label: '大写 壹、贰、拾' },
            { label: '小写 二、五、八' },
          ],
          explain: '红色牌只有小写 二、七、十 和大写 贰、柒、拾；红黑只是方便辨认，不加分也不影响油数。',
          wrongHint: '再数一数：五、八、一、四、壹这些可都是黑字哦。',
        },
      },
    ],
  },

  // ================= 第 2 课：认识比与油数 =================
  {
    id: 'melds-oil',
    title: '认识「比」与油数',
    subtitle: '9 种牌型的油数，一眼看懂',
    icon: '比',
    steps: [
      {
        kind: 'slide',
        title: '「比」是什么？',
        body: `
          <p>三张或四张能凑成一组，就叫一个<b>比</b>。每个比都有油数（也叫胡数），<b>大字比小字值钱</b>：</p>
          <div class="rule-table-wrap"><table class="rule-table">
            <thead><tr><th>牌型</th><th>例子</th><th class="num">大字油数</th><th class="num">小字油数</th></tr></thead>
            <tbody>
              <tr><td><b>碰</b>（亮）</td><td>三张同牌：${chips('伍', '伍', '伍')}</td><td class="num">3</td><td class="num">1</td></tr>
              <tr><td><b>扫 / 坎</b>（盖）</td><td>三张同牌盖起来，起手三张叫坎</td><td class="num">6</td><td class="num">3</td></tr>
              <tr><td><b>开舵</b>（亮）</td><td>四张同牌：${chips('肆', '肆', '肆', '肆')}</td><td class="num">9</td><td class="num">6</td></tr>
              <tr><td><b>扫穿</b>（盖）</td><td>四张同牌全盖：${chips('肆', '肆', '肆', '肆')}</td><td class="num">12</td><td class="num">9</td></tr>
              <tr><td><b>一二三</b></td><td>${chips('一', '二', '三')} / ${chips('壹', '贰', '叁')}</td><td class="num">6</td><td class="num">3</td></tr>
              <tr><td><b>二七十</b></td><td>${chips('二', '七', '十')} / ${chips('贰', '柒', '拾')}</td><td class="num">6</td><td class="num">3</td></tr>
              <tr><td>普通顺子</td><td>同大小写连续三张：${chips('四', '五', '六')}</td><td class="num">0</td><td class="num">0</td></tr>
              <tr><td>大小搭</td><td>同数字 2+1 混搭：${chips('八', '八', '捌')}</td><td class="num">0</td><td class="num">0</td></tr>
              <tr><td>将（一对）</td><td>两张同牌，胡牌时正好留一对：${chips('八', '八')}</td><td class="num">0</td><td class="num">0</td></tr>
            </tbody>
          </table></div>
          <div class="rule-note">顺子、大小搭、将本身 <b>0 油</b>，但能帮你把手牌凑整齐。大字牌油数高，所以更容易凑到起胡线。</div>`,
      },
      {
        kind: 'slide',
        title: '小测：算一算这手牌',
        body: `<p>这手牌已经全部成比：</p>
          <p>大字坎 ${chips('叁', '叁', '叁')} + 小一二三 ${chips('一', '二', '三')} + 小顺子 ${chips('四', '五', '六')} + 将 ${chips('八', '八')}</p>`,
        quiz: {
          question: '一共几油？能胡吗？',
          options: [
            { label: '9 油，还差 1 油到 10 油起胡线，不能胡', correct: true },
            { label: '12 油，已经可以胡' },
            { label: '6 油，只有大字坎算油' },
            { label: '3 油，只有一二三算油' },
          ],
          explain: '大字坎 6 油 + 小一二三 3 油 = 9 油；普通顺子和将 0 油。起胡线最少 10 油，所以这手牌还不能胡。',
          wrongHint: '逐组算：大字坎 6 油，小一二三 3 油，顺子和将 0 油，再加起来看看。',
        },
      },
    ],
  },

  // ================= 第 3 课：摸打与看牌桌 =================
  {
    id: 'play-basics',
    title: '上桌：摸牌、出牌与看牌',
    subtitle: '第一次动手，打掉一张落单的牌',
    icon: '打',
    steps: [
      {
        kind: 'board',
        scenario: 'discard-basics',
        coach: '轮到你出牌了。你门子区里盖着的那组大字三张是「坎」——三张一样的牌不可拆开，已经整组盖在那里了。刚摸到的牌标着「摸」放在门子区，点击它把这张落单的散牌小九打出去。',
        expect: { type: 'discard', cardId: 'L9-1' },
        hint: '门子区里带「摸」字的小九就是刚摸到的牌，点击它打出去；手牌里剩下的牌都还能组成「比」。',
        successTitle: '出牌成功！',
        successBody: `
          <p>你打出了落单的 <b>小九</b>，手里剩下的牌都还能组成「比」。</p>
          <ul>
            <li><b>摸打</b>：每人摸一张、打一张；<b>刚摸到的牌会标着「摸」放在门子区</b>，不直接翻进手牌——想打掉它就点它，想留就点手牌里的其他牌打出。</li>
            <li><b>可操作提示</b>：摸到能胡、能扫或能扫穿的牌时，门子区的摸牌会亮起「可胡 / 可扫 / 可扫穿」提示，手牌里对应的牌也会被标记，点下方对应按钮即可。；摸到能扫的牌时摸牌还会标「盖」——扫是盖牌，不向其他玩家展示牌面。</li>
            <li><b>坎</b>：你门子区里盖着的那三张大字就是一坎——三张一样的牌不可拆开（不能拆开打、不能拆成对、不能拿去吃），起手带三张一样的会自动盖成坎。</li>
            <li><b>看牌桌</b>：你在下方，右边是<b>下家</b>，上方是<b>对家</b>；门子区在牌桌上、各家自己的<b>正前方</b>（你的在手牌上方、对家的在头像下方、下家的在头像左边），一组门子竖着堆成一摞——<b>从上往下数的第一张就是压在最下面那张</b>（被盖住、只露上端字），所以吃进来的那张放在第一张（手机上门子方框足够小，直接横排不堆叠）；出牌区在各自右手边角落（每 3 张堆一摞，第 4 张起横向另起一摞）。</li>
            <li><b>当前油</b>：手牌上方「油数 9 / 10」= 门子油 + 手牌能组成「比」的油（含刚摸到的牌）；凑到起胡线才能胡。</li>
            <li>轮到出牌有 <b>20 秒</b>、响应有 <b>15 秒</b>倒计时，超时会自动帮你出牌或过。</li>
          </ul>`,
      },
      {
        kind: 'slide',
        title: '小测：牌桌怎么看',
        body: `<p>刚打了一张牌，来确认一下牌桌上的方位。</p>`,
        quiz: {
          question: '牌桌上，你的下家和各家的门子区分别在哪里？',
          options: [
            { label: '下家在右边；门子区在牌桌上各自的正前方（你的在手牌上方、对家的在头像下方、下家的在头像左边）', correct: true },
            { label: '下家在上边；门子区在每家右手边' },
            { label: '下家在左边；门子区都在屏幕正中间' },
            { label: '下家在右边；门子区都在屏幕最下方' },
          ],
          explain: '视角固定以你为准：你在下方、右边下家、上面对家（4 人局左边上家）；门子区在牌桌上、各家的正前方，一组门子竖着堆叠成一摞（手机端横排不堆叠）；出牌区在各自右手边角落。',
          wrongHint: '回想刚才牌桌：你在下方，下家在右手边，门子区在各自的正前方。',
        },
      },
    ],
  },

  // ================= 第 4 课：碰与吃 =================
  {
    id: 'peng-chi',
    title: '碰与吃',
    subtitle: '别人打出的牌，什么时候能要',
    icon: '碰',
    steps: [
      {
        kind: 'board',
        scenario: 'peng-case',
        coach: '下家打出了「小五」，你手里正好有两张——点击「碰」！',
        expect: { type: 'peng' },
        hint: '你手里有两张小五，正好可以碰！找「碰」按钮，别点「过」。',
        successTitle: '碰！三张亮出来',
        successBody: `
          <p><b>碰</b> = 手里有两张同牌 + 别人打出第三张，三张<b>亮出</b>。</p>
          <ul>
            <li>油数：小字碰 <b>1 油</b>，大字碰 <b>3 油</b>。</li>
            <li>碰完不用摸牌，直接由你打出一张牌。</li>
            <li>碰是可选动作：不想要可以点「过」。</li>
          </ul>`,
      },
      {
        kind: 'board',
        scenario: 'chi-case',
        coach: '对家（也就是你的上家）打出「小四」，你手里有小五、小六——点击「吃·四五六」。',
        expect: { type: 'chi' },
        hint: '小四 + 手里的小五、小六正好连成四五六顺子，点「吃·四五六」。',
        successTitle: '吃！顺子凑好了',
        successBody: `
          <p><b>吃</b> = 下家用两张手牌接上家的弃牌，组成顺子、一二三、二七十或大小搭（同牌三张只能碰、不能吃）。</p>
          <ul>
            <li>只能吃<b>上家</b>打出的牌；吃、碰都亮出，不盖牌。</li>
            <li>只有一种吃法时直接点「吃」；有<b>多种吃法</b>时按钮会写明具体牌张（如「吃·三四五」「吃·四五六」），先点选一种（对应手牌会高亮），再点「确认吃」。</li>
            <li><b>下火</b>：吃进一张牌后，手里还有与它同牌面的牌能组成顺子 / 一二三 / 二七十 / 大小搭（例如吃小四后手里还有「小四小五小六」或「小四 大四 大四」），这些组合必须一并亮到门子区、紧跟主门子排开；每组门子竖着堆成一摞，吃进来的那张小四放在第一张，看上去就是被压在最下面。</li>
            <li>优先级：<b>扫穿 / 扫 &gt; 胡 &gt; 开舵 &gt; 碰 &gt; 吃</b>（吃最低）；扫、扫穿、开舵都是强制动作——能扫一定扫、能开舵一定开舵，不能碰。</li>
            <li>一张弃牌只响一家——按顺序由最近的可胡者先胡，其余家不能再胡。</li>
            <li><b>碰优先于吃</b>：有人要碰时先给碰的家；没人碰时只有下家能吃；大家都不响应，这张牌就留在出牌区作弃牌，由出牌者的下家摸牌。点「过」只代表自己不要，不影响其他家继续碰 / 吃 / 胡。</li>
          </ul>`,
      },
    ],
  },

  // ================= 第 5 课：扫、开舵与扫穿 =================
  {
    id: 'kan-saochuan',
    title: '扫、开舵与扫穿',
    subtitle: '自己摸到同牌，盖起来更值钱',
    icon: '扫',
    steps: [
      {
        kind: 'board',
        scenario: 'kan-case',
        coach: '你摸到了第三张小五。三张同牌盖起来叫「扫」，点击「扫」！',
        expect: { type: 'kan' },
        hint: '三张小五已经齐了，点手牌上方的「扫」把它盖起来。',
        successTitle: '扫！三张盖牌',
        successBody: `
          <p><b>扫 / 坎</b>：三张同牌<b>盖牌</b>（起手就有的三张叫「坎」）。</p>
          <ul>
            <li>油数：小字扫 <b>3 油</b>，大字扫 <b>6 油</b>。</li>
            <li><b>扫是强制动作</b>：摸到第三张一定要扫，不能把这张牌打出去给别人碰；扫完不用摸牌，直接由你打出一张牌。</li>
            <li><b>同牌不可拆开</b>：三张一样的牌是一整组，不能拆开打、不能拆成对、也不能拿去吃或下火；<b>起手就带三张一样的，会自动盖成坎放在门子区</b>；<b>四张一样的更不能拆</b>——起手就直接留在手上（标「锁」，打不出去），摸到第四张时才必须扫穿。</li>
            <li>对比一下：碰（亮）小 1 / 大 3 油，扫（盖）小 3 / 大 6 油——盖着更值钱。</li>
            <li><b>盖牌不展示给其他玩家</b>：扫放到门子区时，别人只看到盖着的牌背；你自己能看到牌面并标「盖」。碰、吃、开舵都直接亮出牌面。</li>
          </ul>`,
      },
      {
        kind: 'board',
        scenario: 'saochuan-case',
        coach: '你手里已有三张小五，又摸到第四张——四张全盖叫「扫穿」，点击「扫穿」！',
        expect: { type: 'saochuan' },
        hint: '四张同牌盖起来是「扫穿」，点手牌上方的「扫穿」。',
        successTitle: '扫穿！四张全盖',
        successBody: `
          <p><b>扫穿</b>：四张同牌<b>全盖</b>，小字 <b>9 油</b>、大字 <b>12 油</b>。</p>
          <ul>
            <li>四张亮出叫<b>开舵</b>（小 6 油、大 9 油）；盖着就是扫穿。</li>
            <li>已有扫 / 坎后再摸到第四张，<b>必须扫穿</b>；除扫穿本身成胡外，不得另胡。</li>
            <li>大字扫穿一组就 <b>12 油</b>，直接超过 10 油起胡线！</li>
          </ul>`,
      },
      {
        kind: 'board',
        scenario: 'kaiduo-case',
        coach: '你门子区已经亮着一组小五的「碰」，又摸到第四张小五——四张全亮叫「开舵」，点击「开舵」！',
        expect: { type: 'kaiduo' },
        hint: '碰亮的三张接上第四张就是开舵，点下方的「开舵」。',
        successTitle: '开舵！四张全亮',
        successBody: `
          <p><b>开舵</b>：四张同牌<b>全亮</b>，小字 <b>6 油</b>、大字 <b>9 油</b>。</p>
          <ul>
            <li>门子区已有三张同牌（碰亮或扫盖）又出现第四张，就会凑成四张：盖着接是扫穿，亮着接是开舵。</li>
            <li><b>能开舵一定开舵</b>：别人打出第四张、你手里正好有三张时，必须开舵，<b>不能碰</b>。</li>
            <li>开舵四张全亮，别人都看得见你的牌面。</li>
          </ul>`,
      },
    ],
  },

  // ================= 第 6 课：胡牌（自摸与点炮） =================
  {
    id: 'hu-cases',
    title: '胡牌：自摸与点炮',
    subtitle: '全部成比 + 一对将，凑够起胡线',
    icon: '胡',
    steps: [
      {
        kind: 'board',
        scenario: 'hu-selfdraw',
        coach: '这手牌已经全部成比：大字坎 + 小一二三 + 小坎 + 一对将，油数超过 10 油——点击「胡」！',
        expect: { type: 'hu' },
        hint: '已经够胡了！跑胡子有胡必胡，点「胡」自摸得分。',
        successTitle: '自摸胡牌！',
        successBody: `
          <p>恭喜！你摸到了成胡的那一张，这叫<b>自摸</b>。</p>
          <ul>
            <li><b>胡牌条件</b>：手牌全部成「比」+ 恰好一对「将」，总油数 ≥ 起胡线（10 油）。</li>
            <li>这手牌：大字坎 6 油 + 小一二三 3 油 + 小坎 3 油 = <b>12 油</b> → 折 <b>1 子</b>。</li>
            <li><b>自摸</b>：其余每家各付（总子数 + 1）；这里每家付 <b>2 子</b>（翻醒还会再加子，下一课学）。</li>
            <li>摸到能扫的牌时，<b>能胡就胡</b>；不能胡时能扫一定扫，不能打牌。</li>
          </ul>`,
      },
      {
        kind: 'board',
        scenario: 'hu-discard',
        coach: '对家打出「小五」，正好补成你缺的那一张！别碰，直接点击「胡」。',
        expect: { type: 'hu' },
        hint: '碰了会拆散胡牌！直接点「胡」点炮得分。',
        successTitle: '点炮胡牌！',
        successBody: `
          <p><b>点炮</b>：别人打出你缺的那张牌，你直接胡牌。</p>
          <ul>
            <li>放炮者一人付 <b>总子数 × 2</b>，其他家不付。</li>
            <li>这手牌 12 油 = 1 子 → 放炮者付 <b>2 子</b>。</li>
            <li><b>一炮只响一家</b>：同一张弃牌只判一家胡；能胡时按出牌顺序由最近的可胡者先胡。</li>
          </ul>`,
      },
    ],
  },

  // ================= 第 7 课：翻醒与按子结算 =================
  {
    id: 'wake-settle',
    title: '翻醒与「子」结算',
    subtitle: '胡数折子、上下醒、自摸与点炮赔付',
    icon: '醒',
    steps: [
      {
        kind: 'slide',
        title: '胡数怎么换成「子」',
        body: `
          <p>最终按<b>「子」</b>结算（桂林当地也叫「舵」）。每 5 胡折 1 子，逢 5 进 1，10 胡起胡对应 1 子：</p>
          <div class="rule-table-wrap"><table class="rule-table">
            <thead><tr><th>胡数</th><th>子数</th></tr></thead>
            <tbody>
              <tr><td>10–14 胡</td><td><b>1 子</b></td></tr>
              <tr><td>15–19 胡</td><td><b>2 子</b></td></tr>
              <tr><td>20–24 胡</td><td><b>3 子</b></td></tr>
              <tr><td>25–29 胡</td><td><b>4 子</b></td></tr>
            </tbody>
          </table></div>
          <p>公式：<b>子 = ⌊(胡 − 5) ÷ 5⌋</b>。翻醒每命中一张牌另 <b>+1 子</b>（等于 +5 胡）。</p>`,
      },
      {
        kind: 'slide',
        title: '翻醒：醒牌与上下醒',
        body: `
          <p>胡牌后从牌墙翻开一张<b>醒牌</b>（醒牌不进手牌），按醒牌给胡家加子：</p>
          <ul>
            <li><b>分大小写</b>：醒牌是小写就只算小写牌，是大写就只算大写牌；另一套大小写的同数字牌<b>不算</b>。</li>
            <li><b>上醒 / 下醒</b>：同大小写点数 +1 是上醒、−1 是下醒。例：醒牌 ${chips('三')} → 上醒 ${chips('四')}、下醒 ${chips('二')}（大写四、大写二不算）。</li>
            <li><b>越界</b>：醒牌是一没有下醒，是十没有上醒。</li>
            <li><b>命中加子</b>：胡家整套牌（门子 + 手牌）里每张上醒 / 下醒牌 <b>+1 子</b>。</li>
            <li><b>凑四续翻</b>：上醒或下醒的四张牌全在胡家，就再翻一张醒牌继续算，子数累加。</li>
            <li><b>海底醒牌</b>：牌墙最后一张被摸走即自摸胡时，这张胡牌张本身作为醒牌。</li>
            <li>开局可把翻醒设为<b>「不翻醒」</b>，不翻醒时就没有这些加子。</li>
          </ul>`,
      },
      {
        kind: 'slide',
        title: '小测：翻醒命中',
        body: `<p>醒牌是小写三，胡家手里有：小四 ×2、小二 ×1、大四 ×1。</p>`,
        quiz: {
          question: '翻醒命中几张？加几子？',
          options: [
            { label: '3 张，+3 子', correct: true },
            { label: '4 张，+4 子' },
            { label: '2 张，+2 子' },
            { label: '0 张，不加子' },
          ],
          explain: '小写醒牌只算小写：上醒小四 2 张 + 下醒小二 1 张 = 3 张命中，每张 +1 子，共 +3 子；大四不算。',
          wrongHint: '记住分大小写：小写醒牌只算小写牌，大四不算哦。',
        },
      },
      {
        kind: 'slide',
        title: '小测：算一算赔付',
        body: `<p>假如胡家底牌 <b>15 胡</b>，翻醒命中了 <b>3 张</b>，这局是<b>自摸</b>（默认「自摸 +1 子」）。</p>`,
        quiz: {
          question: '总子数是多少？每家各付几子？',
          options: [
            { label: '共 5 子，每家付 6 子', correct: true },
            { label: '共 5 子，每家付 5 子' },
            { label: '共 8 子，每家付 9 子' },
            { label: '共 2 子，每家付 3 子' },
          ],
          explain: '15 胡折 2 子，翻醒 +3 子，共 5 子；自摸默认 +1 子 → 每家付 6 子。若开局选了「自摸翻倍」，每家付 10 子；若是点炮，放炮者付 10 子。',
          wrongHint: '先算 15 胡折几子，再加翻醒的 3 子，最后别忘了自摸默认 +1 子。',
        },
      },
    ],
  },

  // ================= 第 8 课：出师考试 =================
  {
    id: 'graduation-exam',
    title: '出师考试',
    subtitle: '答对 7 题，正式出师',
    icon: '考',
    exam: true,
    steps: [
      {
        kind: 'slide',
        title: '第 1 题 · 牌型油数',
        body: `<p>这手牌全部成比：大字扫穿 ${chips('肆', '肆', '肆', '肆')} + 小一二三 ${chips('一', '二', '三')} + 一对将 ${chips('八', '八')}。</p>`,
        quiz: {
          question: '一共几油？',
          options: [
            { label: '15 油', correct: true },
            { label: '9 油' },
            { label: '12 油' },
            { label: '21 油' },
          ],
          explain: '大字扫穿 12 油 + 小一二三 3 油 + 将 0 油 = 15 油，折 2 子，超过 10 油起胡线。',
          wrongHint: '大字扫穿（四张同牌全盖）是 12 油，再加小一二三的 3 油。',
        },
      },
      {
        kind: 'slide',
        title: '第 2 题 · 翻醒分大小写',
        body: `<p>醒牌是<b>大写柒</b> ${chips('柒')}，胡家手里有：大写捌、大写陆、小写八、小写六、大写柒。</p>`,
        quiz: {
          question: '哪些牌会被算作翻醒命中？',
          options: [
            { label: '大写捌、大写陆', correct: true },
            { label: '小写八、小写六' },
            { label: '大写捌、大写陆、小写八、小写六' },
            { label: '只有大写柒' },
          ],
          explain: '大写醒牌只算大写牌：上醒大写捌、下醒大写陆；小写八、小写六和大写柒本身都不算。',
          wrongHint: '分大小写：醒牌是大写柒，就只能算大写的上醒和下醒。',
        },
      },
      {
        kind: 'slide',
        title: '第 3 题 · 海底醒牌',
        body: `<p>牌墙只剩最后一张，你摸到它并<b>自摸胡牌</b>，此时已经没有牌可以翻了。</p>`,
        quiz: {
          question: '这局的醒牌是什么？',
          options: [
            { label: '就是这张最后摸出的胡牌张，它同时当醒牌', correct: true },
            { label: '不翻醒，没有醒牌' },
            { label: '从牌墙底随便抽一张' },
            { label: '由庄家指定一张牌' },
          ],
          explain: '海底规则：最后一张牌被摸走即胡时，这张最后摸出的胡牌张本身就是醒牌；牌墙仍为空，不再续翻。',
          wrongHint: '想一想刚才学的海底醒牌：没有牌可翻时，用什么当醒牌？',
        },
      },
      {
        kind: 'slide',
        title: '第 4 题 · 自摸折算',
        body: `<p>胡家底牌 <b>20 胡</b>，没有翻醒命中，本局是<b>自摸</b>，开局用的是默认「自摸 +1 子」。</p>`,
        quiz: {
          question: '其余每家各付几子？',
          options: [
            { label: '每家付 4 子', correct: true },
            { label: '每家付 3 子' },
            { label: '每家付 6 子' },
            { label: '每家付 8 子' },
          ],
          explain: '20 胡折 3 子（20–24 胡 = 3 子），自摸默认 +1 子 → 每家付 4 子。',
          wrongHint: '20 胡在「20–24 胡 = 3 子」这一档，再算自摸 +1 子。',
        },
      },
      {
        kind: 'slide',
        title: '第 5 题 · 点炮赔付',
        body: `<p>胡家底牌 <b>10 胡</b>，没有翻醒命中，这局是<b>点炮</b>胡牌。</p>`,
        quiz: {
          question: '放炮者要付几子？',
          options: [
            { label: '付 2 子', correct: true },
            { label: '付 1 子' },
            { label: '付 3 子' },
            { label: '其他每家各付 2 子' },
          ],
          explain: '10 胡折 1 子；点炮由放炮者一人按总子数 × 2 付 → 1 × 2 = 2 子，其他家不付。',
          wrongHint: '10 胡 = 1 子，点炮要 ×2，而且只有放炮者付。',
        },
      },
      {
        kind: 'slide',
        title: '第 6 题 · 动作优先级',
        body: `<p>别人打出一张牌，你既能用这张牌凑成胡，手里又有两张同牌可以碰。</p>`,
        quiz: {
          question: '应该优先选择哪个动作？',
          options: [
            { label: '胡（胡 > 碰 > 吃；有胡必胡）', correct: true },
            { label: '碰（碰比胡优先）' },
            { label: '吃（吃最优先）' },
            { label: '先过，等下一张' },
          ],
          explain: '优先级：扫穿 / 扫 > 胡 > 开舵 > 碰 > 吃；有胡必胡，扫 / 开舵也是强制动作（能扫一定扫、能开舵一定开舵，不能碰）。',
          wrongHint: '口诀：扫穿、扫最优先，其次是胡，然后是开舵、碰，吃最低。',
        },
      },
      {
        kind: 'slide',
        title: '第 7 题 · 荒庄与连庄',
        body: `<p>最后一题，考考一局结束时怎么办。</p>`,
        quiz: {
          question: '牌墙摸完仍没有人胡牌（荒庄），接下来怎么处理？',
          options: [
            { label: '本局流局不结算，下一局重新抽牌定庄', correct: true },
            { label: '庄家继续连庄，直接发下一局' },
            { label: '大家各赔 1 子，庄家继续坐庄' },
            { label: '由本局最后一个出牌的人坐庄' },
          ],
          explain: '荒庄：牌墙摸尽仍无人胡则本局流局、不结算，下局重新抽牌定庄；只有有人胡牌时，才由胡牌者连庄。',
          wrongHint: '胡牌才连庄；荒庄没人胡，所以要重新抽牌定庄。',
        },
      },
    ],
  },
];
