/* CrossCheck v2 · 规则与证据数据
 * 口径：R1_口径说明.md（继续冻结 R0 第 2/6 节）
 * 2026-12-03 全量迁移（S3 已做）：
 *   - evidence[]：R0 第 6.1 节 15 条证据卡全量，逐条与原项目 js/evidence.js 实物对照。
 *   - sops[]：原项目 js/app.js 的 PLAYBOOK 6 类全量。
 *   - rules[] 仍保持 6 条「可明文命中」的线索规则，未把 15 条证据硬塞进 signal：
 *     证据是背景与出处，不是检测触发器；硬塞会造出假命中，并改变模拟页的命中预期。
 * 纪律：不抄具体金额/百分比；无有效 URL 写「未核实」；每条给「相反观点 / 出处 / 边界」。
 * 姿态：提示不是判决。
 */
window.CC_DATA = (function () {
  var rules = [
    {
      id: 'E01',
      type: '贸易风险 · 冒充海外买方',
      signal: ['全额赊销', '主动建议买信保', '公共邮箱', '相似域名', '只谈付款不谈产品', '货发第三国'],
      why: '这些是官方提示里列举的冒充买方特征，组合出现时应在放款/发货前人工复核。',
      counter: '单项特征也可能是正常新客户的谈判习惯，不能据此判定对方是诈骗。',
      source: '中山市商务局《关于提防不法分子冒充海外买方欺诈骗货的提示及建议》',
      url: 'https://www.zs.gov.cn/zsswj/gkmlpt/content/2/2087/post_2087808.html',
      level: '已核 · 官方原文',
      checkable: true,
      boundary: '只提示特征命中，不判决、不阻断交易；最终判断由人做。'
    },
    {
      id: 'E02',
      type: '贸易风险 · 小额建信任后大额失联',
      signal: ['先小额试单', 'OA60', '赊销', '随后失联'],
      why: '官方案例里出现过先小额建立信任、再大额赊销后失联的模式。',
      counter: '小额试单本身是常见且合理的采购流程，命中不等于风险成立。',
      source: '江门市政府 / 湛江市商务局同文 PDF（中国信保实际索赔案）',
      url: '',
      level: '已核 · 官方原文',
      checkable: true,
      boundary: '个案，不外推比例；不替代信保与资信调查。'
    },
    {
      id: 'E03',
      type: '贸易风险 · 相似域名伪造',
      signal: ['相似域名', '邮箱劫持', '形式发票', '改一个字母'],
      why: '商务部通报过通过相似域名伪造形式发票、劫持邮箱的做法。',
      counter: '域名相近也可能是集团下不同主体，需人工核对而不是自动判假。',
      source: '商务部驻塞浦路斯经商处',
      url: 'https://cy.mofcom.gov.cn/zytz/art/2020/art_3a960391c72f4656a496ea209888626d.html',
      level: '已核 · 官方原文',
      checkable: true,
      boundary: '提示核对发件域与历史往来，不做域名信誉评分。'
    },
    {
      id: 'E05',
      type: '合规 · 绝对化宣传',
      signal: ['No.1', '第一', '最', '绝对', '全网最低'],
      why: '日本景品表示法下，无合理依据的最高级表述有被处置的风险。',
      counter: '有合理依据与可核查数据支撑时，最高级表述未必违法；三档罚则不可混用。',
      source: '吉川综合律师事务所 / 明伦国际法律事务所（2024-10-01 修法）/ e-Gov 法条转引',
      url: '',
      level: '二手 · 律所解读，法条层成立',
      checkable: false,
      boundary: '二手解读，不进可核查结果；不做法律意见。'
    },
    {
      id: 'E09',
      type: '本地化 · 失效机制',
      signal: ['术语不一致', '敬语层级', 'may refund', '宗教赠礼', '阿语 RTL', '单位换算'],
      why: '多源定性一致地指出过术语跨页不一致、法务限定词被削平等失效机制。',
      counter: '机制可用，但来源里的百分比数字未经核实，不采信、不外推。',
      source: '芒果店长 ERP、zovps、meisoft、易营宝、VentureLab（多源定性一致）',
      url: '',
      level: '中 · 机制可用，百分比不采信',
      checkable: false,
      boundary: '只列检查维度，不给「风险分数」。'
    },
    {
      id: 'E13',
      type: '行业 · 人工编辑需求',
      signal: ['机翻直接对外', '无需人工', '全自动发布'],
      why: 'Slator 2025 调查里 84% 受访者称客户过去一年要求人工编辑以改进 AI 翻译。',
      counter: '调查是受访者自述，覆盖特定样本，不代表全部客户与场景。',
      source: 'Slator 2025 LSI 调查',
      url: 'https://slator.com/resources/why-ai-models-still-need-human-linguists',
      level: '已核 · 机构原文',
      checkable: true,
      boundary: '单个调查数字，不外推为全行业比例。'
    }
  ];

  /* 6 类 SOP：从原项目 js/app.js 的 PLAYBOOK 实物迁移（2026-12-03）。
   * 按风险类型组织，与 v2 原先按场景分的 3 条合并为 6 类，不新增数字、不编出处。 */
  var sops = [
    { id: 'S1', title: '冒充海外买方骗货', watch: '新买方首次下单、全额赊销/OA、主动建议买信保、公共邮箱或相似域名、货发第三国、只谈付款不谈产品、通用易转卖品；共现两条以上才提示', refs: ['E01', 'E02'] },
    { id: 'S2', title: '相似域名与收款账户变更', watch: '要求变更收款账户；发件域名与自方仅差一个字母或 TLD 不同；只提供邮件内联系方式。未登记自方域名时该项不参与检测', refs: ['E03'] },
    { id: 'S3', title: 'HS 编码申报不实', watch: 'HS code / 海关申报 / 商品归类 / 申报不实；回海关官网按案号查原文，不照抄他人编码', refs: ['E04'] },
    { id: 'S4', title: '绝对化宣传用语', watch: '营销语境出现 No.1 / 最佳 / 世界第一 且有销量品质服务等修饰对象；需有可举证的合理依据', refs: ['E05'] },
    { id: 'S5', title: '文化争议表态', watch: '骄傲月 / Pride Month / 彩虹旗 + 品牌表态动作；女性专用 + 粉色 + 小尺寸 + 食品。只给相反观点，不是规则', refs: ['E06', 'E07', 'E08'] },
    { id: 'S6', title: '规格履约与本地化失效', watch: 'same as sample / 规格确认 / 整批不可售；may refund 被削平；敬语、RTL、字符变长、单位换算；机翻直出用于对外输出', refs: ['E09', 'E11', 'E12', 'E13'] }
  ];

  /* 证据卡全量：R0 第 6.1 节 15 条 + 原项目 js/evidence.js 实物 10 条对照。
   * 这是「证据」不是「检测规则」——不进 signal 匹配，避免造出假命中。
   * 纪律：不抄具体金额/百分比（R0 已标注部分为二手或个案）；无有效 URL 一律写「未核实」，置灰不进可核查结果。 */
  var evidence = [
    { id: 'E01', category: '询盘贸易风险', title: '冒充海外买方七条特征', source: '中山市商务局《关于提防不法分子冒充海外买方欺诈骗货的提示及建议》', url: 'https://www.zs.gov.cn/zsswj/gkmlpt/content/2/2087/post_2087808.html', level: '已核 · 官方原文', impl: '原版实现有', note: '特征清单不是定罪标准；单条命中不足以定性。' },
    { id: 'E02', category: '询盘贸易风险', title: '小单建立信任后放大赊销（实际索赔案）', source: '江门市政府 / 湛江市商务局同文 PDF', url: '未核实', level: '线索 · 未取得原文', impl: '原版实现有', note: '已发生的个案，不外推为「所有小额试单都是骗局」；原版已降级为低置信。' },
    { id: 'E03', category: '询盘贸易风险', title: '相似域名伪造形式发票（邮箱劫持）', source: '商务部驻塞浦路斯经商处 2020 年通报', url: 'https://cy.mofcom.gov.cn/zytz/art/2020/art_3a960391c72f4656a496ea209888626d.html', level: '已核 · 官方原文', impl: '原版实现有', note: '相似域名只是线索；nttank.com 单独出现不算命中。' },
    { id: 'E04', category: '合规申报', title: 'HS 编码申报不实（海关行政处罚）', source: '海关官网行政处罚决定书', url: '未核实', level: '已核 · 官方原文', impl: '原版实现有', note: '个案金额不构成固定罚则；R0 记载的其余数笔未回原源，不进结论。' },
    { id: 'E05', category: '合规宣传', title: '日本景品表示法 · 绝对化宣传', source: '律所解读 / e-Gov 法条转引', url: '未核实', level: '二手 · 法条层成立', impl: '原版实现有', note: '三档罚则不可混用；有合理依据的表示不当然违法；已排除第一批 / Best regards 等误报。' },
    { id: 'E06', category: '文化差异', title: 'totwoo 骄傲月转发掉粉', source: '虎嗅 2024-03 周月明（新浪 / 腾讯 / Nestia 转载一致）', url: '未核实', level: '已核 · 具名采访多源交叉', impl: '原版实现有', note: '单一品牌个案，不是普适规则，不外推为「所有市场都不能发」。' },
    { id: 'E07', category: '文化差异', title: '女性专用蛋白棒方案被营销专家反对', source: '同 E06 虎嗅具名采访', url: '未核实', level: '已核 · 具名采访多源交叉', impl: '原版实现有', note: '专家意见不是规则；粉色 / 蛋白棒本身不是风险。' },
    { id: 'E08', category: '本地化', title: '说明书仍是第一版、官网纯英文生硬', source: 'SocialBook Heidi Yu（虎嗅具名采访）', url: '未核实', level: '已核 · 具名采访', impl: '仅 R0 白名单', note: '个案；不进可核查结果。' },
    { id: 'E09', category: '本地化', title: '四类本地化失效机制', source: '芒果店长 ERP / zovps / meisoft / 易营宝 / VentureLab 多源定性一致', url: '未核实', level: '中 · 机制可用', impl: '原版实现有', note: '源材料里的百分比一律不采信；只采信机制描述。' },
    { id: 'E10', category: '用户认知', title: '「没真正理解海外用户需要什么」', source: '中国经营报 2026-11-26；凤凰财经 2026-11-28', url: '未核实', level: '已核 · 具名采访', impl: '仅 R0 白名单', note: '观点性材料，不作检测依据。' },
    { id: 'E11', category: '履约', title: '买家发详细规格仍收整批不可售货', source: 'Reddit r/ecommerce 一手社区帖', url: '未核实', level: '已核 · 一手社区', impl: '原版实现有', note: '一手个案不是行业规范。' },
    { id: 'E12', category: '翻译', title: '机翻把 인덕션 译错吃差评', source: 'ESG 跨境问答（一手经验帖）', url: '未核实', level: '一手经验帖', impl: '原版实现有', note: '规矩：涉及安全 / 兼容 / 规格一律人工复核，机翻只用于理解不用于输出。' },
    { id: 'E13', category: '翻译', title: '客户仍要求人工编辑以改进 AI 翻译', source: 'Slator 2025 LSI 调查', url: 'https://slator.com/resources/why-ai-models-still-need-human-linguists', level: '已核 · 机构原文', impl: 'v2 新增', note: '单个调查数字，不外推为全行业比例。' },
    { id: 'E14', category: '成本', title: '翻译 API 与 MTPE 价目', source: 'DeepL 官方页 / Azure Retail Prices / 语言桥价目', url: '未核实', level: '已核 · 官方原文', impl: '仅 R0 白名单', note: '价格随时间变动，用前须回原源；本卡不记具体数字。' },
    { id: 'E15', category: '软件采购', title: '订阅账号闲置（厂商内容）', source: '九数云', url: '未核实', level: '二手 · 厂商内容', impl: '仅 R0 白名单', note: '仅作线索，不进可核查结果；百分比不采信。' }
  ];

  return {
    version: 'v2.1.0-full-evidence',
    ruleCount: rules.length,
    sopCount: sops.length,
    evidenceCount: evidence.length,
    rules: rules,
    sops: sops,
    evidence: evidence,
    schema: ['id', 'type', 'signal', 'why', 'counter', 'source', 'url', 'level', 'checkable', 'boundary']
  };
})();
