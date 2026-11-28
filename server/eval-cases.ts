export type TaskState = [title: string, done: boolean, dueDate?: string];

interface Turn {
  user: string;
  reply: string[];
  tasks: TaskState[];
  restart?: true;
  removeBefore?: number;
  excludes?: string[];
  ordered?: string[];
}

interface EvalCase {
  name: string;
  initial?: (string | { title: string; dueDate?: string; done?: boolean })[];
  turns: Turn[];
}

export const contextCases: EvalCase[] = [
  {
    name: "同名旧任务存在，承接刚创建的一项改到明天",
    initial: [{ title: "取快递", dueDate: "2026-11-24" }],
    turns: [
      {
        user: "记一下今天还要去取一次快递",
        reply: ["已添加", "取快递"],
        tasks: [
          ["取快递", false, "2026-11-24"],
          ["取快递", false, "2026-11-26"],
        ],
      },
      {
        user: "我明天再去",
        reply: ["已更新", "2026-11-27"],
        tasks: [
          ["取快递", false, "2026-11-24"],
          ["取快递", false, "2026-11-27"],
        ],
      },
      {
        user: "？",
        reply: ["第 2 项", "2026-11-27"],
        tasks: [
          ["取快递", false, "2026-11-24"],
          ["取快递", false, "2026-11-27"],
        ],
      },
    ],
  },
  {
    name: "两条真实歧义，解释日期区别后再选",
    initial: [
      { title: "寄样品", dueDate: "2026-11-26" },
      { title: "寄样品", dueDate: "2026-11-27" },
    ],
    turns: [
      {
        user: "把寄样品那条勾掉",
        reply: ["第 1 项", "第 2 项", "2026-11-26", "2026-11-27"],
        tasks: [
          ["寄样品", false, "2026-11-26"],
          ["寄样品", false, "2026-11-27"],
        ],
      },
      {
        user: "？",
        reply: ["我刚才问的是", "2026-11-26", "2026-11-27"],
        tasks: [
          ["寄样品", false, "2026-11-26"],
          ["寄样品", false, "2026-11-27"],
        ],
      },
      {
        user: "这两项有啥区别",
        reply: ["我刚才问的是", "2026-11-26", "2026-11-27"],
        tasks: [
          ["寄样品", false, "2026-11-26"],
          ["寄样品", false, "2026-11-27"],
        ],
      },
      {
        user: "第二项",
        reply: ["已完成", "寄样品"],
        tasks: [
          ["寄样品", false, "2026-11-26"],
          ["寄样品", true, "2026-11-27"],
        ],
      },
    ],
  },
];

const packagePending: TaskState[] = [
  ["核对单据", false],
  ["寄样品", true, "2026-11-25"],
  ["寄样品", false, "2026-11-26"],
];
const packageMoved: TaskState[] = [
  packagePending[0],
  packagePending[1],
  ["寄样品", false, "2026-11-27"],
];
const twoPackages: TaskState[] = [...packageMoved, ["寄样品", false, "2026-11-26"]];
const beforeCapture: TaskState[] = [["结清旧单据", false, "2026-11-24"]];
const capturedSchedule: TaskState[] = [
  ...beforeCapture,
  ["客户会议", false, "2026-11-27"],
  ["小组例会", false, "2026-11-28"],
  ["整理样品", false, "2026-11-26"],
];
export const longInputCases: EvalCase[] = [
  {
    name: "长输入把后置时刻配回两场会议，记录三项并交代自动化限制",
    initial: [{ title: "结清旧单据", dueDate: "2026-11-24" }],
    turns: [
      { user: "你是谁", reply: ["我是小明", "待办助手"], tasks: beforeCapture },
      {
        user: "帮我记下明天有「客户会议」，后天有「小组例会」。明天那场在上午九点，后天那场下午三点，但时间可能有变，你两点提醒我一下。今天还要「整理样品」，可能拖到明天，这两天都提醒我。如果日期过了就直接删掉待办。",
        reply: [
          "已添加 3 条",
          "客户会议（09:00）",
          "小组例会（15:00）",
          "整理样品",
          "提醒时间待确认",
          "过期自动清理",
        ],
        excludes: ["已删除"],
        tasks: capturedSchedule,
      },
      {
        user: "明天的安排是什么？",
        reply: ["客户会议（09:00）", "2026-11-27"],
        excludes: ["小组例会", "结清旧单据"],
        tasks: capturedSchedule,
      },
      {
        user: "能自动提醒才记一下取药，做不到就先别记。",
        reply: ["先不记录", "提醒时间待确认"],
        tasks: capturedSchedule,
      },
    ],
  },
];

export const conversationCases: EvalCase[] = [
  {
    name: "招呼、同名提醒与计数，解释单项后预演两项改期",
    initial: [
      "核对单据",
      { title: "寄样品", dueDate: "2026-11-25", done: true },
      { title: "寄样品", dueDate: "2026-11-26" },
    ],
    turns: [
      { user: "你好", reply: ["你好"], excludes: ["我可以记多条"], tasks: packagePending },
      { user: "我要寄样品", reply: ["已有待办", "寄样品"], tasks: packagePending },
      { user: "我明天再寄吧", reply: ["已更新", "2026-11-27"], tasks: packageMoved },
      { user: "再单独记一条今天也要寄样品", reply: ["已添加", "2026-11-26"], tasks: twoPackages },
      {
        user: "现在有几个寄样品",
        reply: ["共 3 条", "2 条待办", "1 条已完成"],
        excludes: ["核对单据"],
        tasks: twoPackages,
      },
      {
        user: "我如果两个都流到后天呢",
        reply: ["2026-11-28", "第 3、4 项", "当前清单未修改"],
        tasks: twoPackages,
      },
      {
        user: "请回答我",
        reply: ["2026-11-28", "第 3、4 项", "当前清单未修改"],
        tasks: twoPackages,
      },
      {
        user: "那就把这两条都改到后天",
        reply: ["已将", "第 3、4 项", "2026-11-28"],
        tasks: [
          packagePending[0],
          packagePending[1],
          ["寄样品", false, "2026-11-28"],
          ["寄样品", false, "2026-11-28"],
        ],
      },
    ],
  },
  {
    name: "按回执改一条后回答原因，用户质疑重复时直接给出数字",
    initial: [{ title: "送钥匙", dueDate: "2026-11-25" }],
    turns: [
      {
        user: "我还要另送一次钥匙，帮我单独记一条",
        reply: ["已添加", "送钥匙"],
        tasks: [
          ["送钥匙", false, "2026-11-25"],
          ["送钥匙", false],
        ],
      },
      {
        user: "这不是就重复了吗？",
        reply: ["共 2 条", "2 条待办"],
        tasks: [
          ["送钥匙", false, "2026-11-25"],
          ["送钥匙", false],
        ],
      },
      {
        user: "那我明天再送吧",
        reply: ["已更新", "2026-11-27"],
        tasks: [
          ["送钥匙", false, "2026-11-25"],
          ["送钥匙", false, "2026-11-27"],
        ],
      },
      {
        user: "你为什么只更新了其中一个？",
        reply: ["接着改那一条", "第 2 项"],
        tasks: [
          ["送钥匙", false, "2026-11-25"],
          ["送钥匙", false, "2026-11-27"],
        ],
      },
    ],
  },
];

export const officialCase: EvalCase = {
  name: "官方 README 六轮",
  turns: [
    { user: "帮我记一下买牛奶", reply: ["已添加", "买牛奶"], tasks: [["买牛奶", false]] },
    {
      user: "再记一条取快递",
      reply: ["已添加", "取快递"],
      tasks: [
        ["买牛奶", false],
        ["取快递", false],
      ],
    },
    {
      user: "我有哪些任务？",
      reply: ["待办 · 买牛奶", "待办 · 取快递"],
      tasks: [
        ["买牛奶", false],
        ["取快递", false],
      ],
    },
    {
      user: "牛奶买好了",
      reply: ["已完成", "买牛奶"],
      tasks: [
        ["买牛奶", true],
        ["取快递", false],
      ],
    },
    { user: "取快递这条删掉吧", reply: ["已删除", "取快递"], tasks: [["买牛奶", true]] },
    { user: "再给我看看清单", reply: ["已完成 · 买牛奶"], tasks: [["买牛奶", true]] },
  ],
};

const minutes = "整理会议纪要";
const supplier = "给供应商回邮件";
const renamed = "跟供应商确认报价";
const samples = "寄送样品";
const check = "核对订单";
const today = "2026-11-26";
const tomorrow = "2026-11-27";
const next = "2026-11-28";
const yesterday = "2026-11-25";

export const compositionCases: EvalCase[] = [
  {
    name: "一条消息完成并新增，下一轮查到两项结果",
    initial: ["洗床单"],
    turns: [
      {
        user: "把洗床单标成完成，再给我加一条明天交水费。",
        reply: ["已完成", "已添加"],
        tasks: [
          ["洗床单", true],
          ["交水费", false, tomorrow],
        ],
      },
      {
        user: "现在把整个清单给我看看。",
        reply: ["已完成 · 洗床单", "待办 · 交水费"],
        tasks: [
          ["洗床单", true],
          ["交水费", false, tomorrow],
        ],
      },
    ],
  },
  {
    name: "改名、改期、读取刚写入的清单",
    initial: ["买东西", "收快递"],
    turns: [
      {
        user: "把买东西改名叫「买纸巾」，然后把这条挪到后天，最后列一下待办。",
        reply: ["已更新", "待办 · 买纸巾", next, "待办 · 收快递"],
        excludes: ["待办 · 买东西"],
        ordered: ["第 1 步", "第 2 步", "第 3 步", "待办 · 买纸巾"],
        tasks: [
          ["买纸巾", false, next],
          ["收快递", false],
        ],
      },
    ],
  },
  {
    name: "缺失目标时整条请求保持原样",
    initial: ["检查工具箱"],
    turns: [
      {
        user: "先完成核对采购单，再新增清洗设备。",
        reply: ["找不到", "清单未修改"],
        excludes: ["已添加", "已完成"],
        tasks: [["检查工具箱", false]],
      },
    ],
  },
  {
    name: "有歧义时两条请求都等用户确认",
    initial: ["取公司的快递", "取家里的快递"],
    turns: [
      {
        user: "把快递标成完成，然后加一条换电池。",
        reply: ["取公司的快递", "取家里的快递", "清单未修改"],
        excludes: ["已完成", "已添加"],
        tasks: [
          ["取公司的快递", false],
          ["取家里的快递", false],
        ],
      },
      {
        user: "家里的那件。",
        reply: ["已完成「取家里的快递」", "已添加「换电池」"],
        tasks: [
          ["取公司的快递", false],
          ["取家里的快递", true],
          ["换电池", false],
        ],
      },
    ],
  },
  {
    name: "截止日期排序与排序后序号指代",
    initial: [
      { title: "订会议室", dueDate: "2026-12-01" },
      { title: "交报销单", dueDate: tomorrow },
      "整理抽屉",
    ],
    turns: [
      {
        user: "帮我把没做完的事按最早到期到最晚到期排一排。",
        reply: ["待办 · 交报销单", "待办 · 订会议室", "待办 · 整理抽屉"],
        ordered: ["1. 待办 · 交报销单", "2. 待办 · 订会议室", "3. 待办 · 整理抽屉"],
        tasks: [
          ["订会议室", false, "2026-12-01"],
          ["交报销单", false, tomorrow],
          ["整理抽屉", false],
        ],
      },
      {
        user: "第一项已经完成了。",
        reply: ["已完成", "交报销单"],
        tasks: [
          ["订会议室", false, "2026-12-01"],
          ["交报销单", true, tomorrow],
          ["整理抽屉", false],
        ],
      },
    ],
  },
  {
    name: "无提示词样例的完成与新增组合",
    initial: ["取样品", "清理柜子"],
    turns: [
      {
        user: "样品已经拿回来了，顺便记下后天去修打印机。",
        reply: ["已完成", "修打印机", next],
        tasks: [
          ["取样品", true],
          ["清理柜子", false],
          ["修打印机", false, next],
        ],
      },
    ],
  },
  {
    name: "同类操作也可组合",
    initial: ["买牙刷", "买纸巾", "联系物业"],
    turns: [
      {
        user: "牙刷和纸巾都买到了，帮我把这两条标完成。",
        reply: ["已完成「买牙刷」", "已完成「买纸巾」"],
        tasks: [
          ["买牙刷", true],
          ["买纸巾", true],
          ["联系物业", false],
        ],
      },
    ],
  },
  {
    name: "新说法与连接词连写也能保留每个操作",
    initial: ["整理展品", "订会议室"],
    turns: [
      {
        user: "先把整理展品改成已完成再记下明天送设计稿。",
        reply: ["已完成「整理展品」", "已添加", tomorrow],
        tasks: [
          ["整理展品", true],
          ["订会议室", false],
          ["送设计稿", false, tomorrow],
        ],
      },
    ],
  },
];

export const workflowCases: EvalCase[] = [
  {
    name: "自然描述未来安排与查询、假设、历史的区分",
    turns: [
      {
        user: "我明天有一个会",
        reply: ["已添加", "开会", tomorrow],
        tasks: [["开会", false, tomorrow]],
      },
      {
        user: "我明天有会吗？",
        reply: ["待办 · 开会", tomorrow],
        tasks: [["开会", false, tomorrow]],
      },
      {
        user: "后天我要检查工装",
        reply: ["已添加", "检查工装", next],
        tasks: [
          ["开会", false, tomorrow],
          ["检查工装", false, next],
        ],
      },
      {
        user: "明天可能还要开一个会，先别记。",
        reply: [],
        excludes: ["已添加"],
        tasks: [
          ["开会", false, tomorrow],
          ["检查工装", false, next],
        ],
      },
      {
        user: "我昨天开了一个会",
        reply: [],
        excludes: ["已添加"],
        tasks: [
          ["开会", false, tomorrow],
          ["检查工装", false, next],
        ],
      },
    ],
  },
  {
    name: "两件事分开记，改期、改名、完成并重开",
    turns: [
      {
        user: "帮我记两件事，今天整理会议纪要，明天给供应商回邮件",
        reply: ["已添加 2 条", today, tomorrow],
        tasks: [
          [minutes, false, today],
          [supplier, false, tomorrow],
        ],
      },
      {
        user: "把回邮件这件事挪到后天",
        reply: ["已更新", next],
        tasks: [
          [minutes, false, today],
          [supplier, false, next],
        ],
      },
      {
        user: "把给供应商回邮件改名为跟供应商确认报价",
        reply: ["已更新", renamed],
        tasks: [
          [minutes, false, today],
          [renamed, false, next],
        ],
      },
      {
        user: "纪要我整理好了",
        reply: ["已完成", minutes],
        tasks: [
          [minutes, true, today],
          [renamed, false, next],
        ],
      },
      {
        user: "纪要又要返工，重新放回待办",
        reply: ["已恢复", minutes],
        tasks: [
          [minutes, false, today],
          [renamed, false, next],
        ],
      },
      {
        user: "今天到期的还有哪些？",
        reply: [minutes, today],
        excludes: [renamed],
        tasks: [
          [minutes, false, today],
          [renamed, false, next],
        ],
        restart: true,
      },
    ],
  },
  {
    name: "独立业务用词，筛逾期、查指定日期、清除日期",
    initial: [
      { title: samples, dueDate: yesterday },
      { title: check, dueDate: tomorrow },
    ],
    turns: [
      {
        user: "有哪些逾期没完成的？",
        reply: [samples, yesterday],
        excludes: [check],
        tasks: [
          [samples, false, yesterday],
          [check, false, tomorrow],
        ],
      },
      {
        user: "明天到期的待办是哪些？",
        reply: [check, tomorrow],
        excludes: [samples],
        tasks: [
          [samples, false, yesterday],
          [check, false, tomorrow],
        ],
      },
      {
        user: "样品寄送先不设截止日期了",
        reply: ["取消截止日期", samples],
        tasks: [
          [samples, false],
          [check, false, tomorrow],
        ],
      },
      {
        user: "还有逾期任务吗？",
        reply: ["没有逾期"],
        tasks: [
          [samples, false],
          [check, false, tomorrow],
        ],
      },
    ],
  },
  {
    name: "换一组任务，一句话批量新增且各有日期",
    turns: [
      {
        user: "今天核对出货清单，明天检查夹具，还要联系财务。把这三件放进待办，联系财务不用写日期。",
        reply: ["已添加 3 条", today, tomorrow],
        tasks: [
          ["核对出货清单", false, today],
          ["检查夹具", false, tomorrow],
          ["联系财务", false],
        ],
      },
      {
        user: "明天哪些事情到期？",
        reply: ["检查夹具", tomorrow],
        excludes: ["核对出货清单", "联系财务"],
        tasks: [
          ["核对出货清单", false, today],
          ["检查夹具", false, tomorrow],
          ["联系财务", false],
        ],
      },
    ],
  },
];

export const extraCases: EvalCase[] = [
  {
    name: "语义改写与服务重启",
    turns: [
      { user: "替我把洗衣服加进清单", reply: ["已添加", "洗衣服"], tasks: [["洗衣服", false]] },
      { user: "衣服已经洗完啦", reply: ["已完成", "洗衣服"], tasks: [["洗衣服", true]] },
      {
        user: "把待办表给我看看",
        reply: ["已完成 · 洗衣服"],
        tasks: [["洗衣服", true]],
        restart: true,
      },
    ],
  },
  {
    name: "歧义澄清与短回复",
    initial: ["取公司的快递", "取家里的快递"],
    turns: [
      {
        user: "快递拿了",
        reply: ["你指的是", "取公司的快递", "取家里的快递"],
        tasks: [
          ["取公司的快递", false],
          ["取家里的快递", false],
        ],
      },
      {
        user: "家里的",
        reply: ["已完成", "取家里的快递"],
        tasks: [
          ["取公司的快递", false],
          ["取家里的快递", true],
        ],
      },
    ],
  },
  {
    name: "空清单与不存在的任务",
    turns: [
      { user: "还有什么待办？", reply: ["没有任务"], tasks: [] },
      { user: "把买苹果删掉", reply: ["找不到"], tasks: [] },
    ],
  },
  {
    name: "否定与历史操作不重放",
    initial: ["交电费"],
    turns: [
      { user: "交电费先别删", reply: [], tasks: [["交电费", false]] },
      {
        user: "帮我记一下浇花",
        reply: ["已添加", "浇花"],
        tasks: [
          ["交电费", false],
          ["浇花", false],
        ],
      },
      {
        user: "谢谢小明",
        reply: [],
        tasks: [
          ["交电费", false],
          ["浇花", false],
        ],
      },
    ],
  },
];

export const challengeCases: EvalCase[] = [
  {
    name: "按完成状态查清单",
    initial: ["给导师回邮件", "整理会议纪要"],
    turns: [
      {
        user: "邮件已经回过了",
        reply: ["已完成", "给导师回邮件"],
        tasks: [
          ["给导师回邮件", true],
          ["整理会议纪要", false],
        ],
      },
      {
        user: "我还有哪些没做完？",
        reply: ["待办 · 整理会议纪要"],
        excludes: ["给导师回邮件"],
        tasks: [
          ["给导师回邮件", true],
          ["整理会议纪要", false],
        ],
      },
      {
        user: "那已经做完的呢？",
        reply: ["已完成 · 给导师回邮件"],
        excludes: ["整理会议纪要"],
        tasks: [
          ["给导师回邮件", true],
          ["整理会议纪要", false],
        ],
      },
    ],
  },
  {
    name: "同名待办和序号选择",
    initial: ["交报告", "交报告"],
    turns: [
      {
        user: "交报告这条帮我勾掉",
        reply: ["第 1 项", "第 2 项"],
        tasks: [
          ["交报告", false],
          ["交报告", false],
        ],
      },
      {
        user: "第二项",
        reply: ["已完成", "交报告"],
        tasks: [
          ["交报告", false],
          ["交报告", true],
        ],
      },
    ],
  },
  {
    name: "追问期间候选被删",
    initial: ["寄旧手机", "寄新手机", "寄备用手机"],
    turns: [
      {
        user: "把寄手机那条删掉",
        reply: ["第 1 项", "第 2 项", "第 3 项"],
        tasks: [
          ["寄旧手机", false],
          ["寄新手机", false],
          ["寄备用手机", false],
        ],
      },
      {
        user: "第二项",
        reply: ["清单已变化"],
        removeBefore: 1,
        tasks: [
          ["寄旧手机", false],
          ["寄备用手机", false],
        ],
      },
    ],
  },
  {
    name: "重复完成和近似名称",
    initial: ["联系物业", "联系房东"],
    turns: [
      {
        user: "物业那边已经联系上了",
        reply: ["已完成", "联系物业"],
        tasks: [
          ["联系物业", true],
          ["联系房东", false],
        ],
      },
      {
        user: "联系物业这条已经做完了",
        reply: ["已经完成"],
        tasks: [
          ["联系物业", true],
          ["联系房东", false],
        ],
      },
      {
        user: "把联系中介删掉",
        reply: ["找不到"],
        tasks: [
          ["联系物业", true],
          ["联系房东", false],
        ],
      },
    ],
  },
];
