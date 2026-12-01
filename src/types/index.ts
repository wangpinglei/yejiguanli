// ===================== 类型定义 =====================

// 用户角色
export type UserRole =
  | "superadmin"
  | "user"
  | "group_admin" // 集团管理（兼容旧数据）
  | "military_cadre" // 军工干部（只读）
  | "org_department" // 组织部（人员入离职 + 成本录入）
  | "unit_leader" // 单位负责人
  | "unit_manager"; // 单位管理员

/** 销售单位运营状态：运营中 / 已停用 */
export type SalesUnitStatus = "active" | "inactive";

/** 销售单位所属战区 */
export type SalesUnitTheater =
  | "east"
  | "south"
  | "west"
  | "central"
  | "north"
  | "other";

// 销售单位（公司/部门/团队）
export interface SalesUnit {
  id: string;
  name: string;
  type: "company" | "department" | "team";
  address: string;
  contact: string;
  contactPhone: string;
  createdAt: string;
  description: string;
  /** 运营中 active / 已停用 inactive；停用后不参与日常录入与选择 */
  status: SalesUnitStatus;
  /** 开始运营日期 YYYY-MM-DD */
  openedAt: string;
  /** 停用日期 YYYY-MM-DD；运营中可为空 */
  closedAt: string;
  /** 所属战区：东/南/西/中/北/其他 */
  theater: SalesUnitTheater;
  // 管理人员姓名（从人员名单点选，仅展示；登录权限另在「权限分配」开通）
  groupAdminId?: string; // 兼容旧数据
  militaryCadreId?: string;
  orgDeptId?: string;
  unitLeaderId?: string;
  groupAdminName?: string;
  militaryCadreName?: string;
  orgDeptName?: string;
  unitLeaderName?: string;
}

// 薪资结构（月薪 = 底薪 + 保密费 + 绩效 + 岗位补贴 + 管理提成 + 个人提成）
export interface SalaryStructure {
  // 底薪（受考勤影响）
  baseSalary: number;
  /** 保密费（不受考勤/请假影响，按标准全额） */
  confidentialityFee?: number;
  // 绩效
  performance: number;
  performanceCondition: string; // 绩效发放条件描述
  // 岗位补贴
  positionAllowance: number;
  positionAllowanceCondition: string; // 岗位补贴条件描述
  // 管理提成
  managementCommissionRate: number; // 管理提成比例（%）
  managementCommissionThreshold: number; // 管理提成起算门槛（团队销售额达到此值才开始计算）
  managementCommissionCondition: string; // 管理提成条件描述
  // 个人提成
  personalCommissionRate: number; // 个人提成比例（%）
  personalCommissionThreshold: number; // 个人提成起算门槛（个人销售额达到此值才开始计算）
  personalCommissionCondition: string; // 个人提成条件描述
  // 关联内部销售提成（不计入销售业额，计入人力成本）
  internalSalesCommissionType?: 'percentage' | 'fixed';
  internalSalesCommissionRate: number; // 内部销售提成比例（%）
  internalSalesCommissionAmount?: number; // 按件固定金额
  internalSalesCommissionThreshold: number;
  internalSalesCommissionCondition: string;
  /** 内部销售提成受益人；空 = 成交人本人 */
  internalSalesCommissionRecipientId?: string;
}

// 人员
export interface Personnel {
  id: string;
  name: string;
  salesUnitId: string;
  position: string;
  phone: string;
  email: string;
  salary: SalaryStructure; // 薪资结构（启用分销后为分销段当前值，固定项多为 0）
  socialInsurance: number; // 社保（企业承担部分，月度 ¥）
  housingFund: number; // 公积金（企业承担部分，月度 ¥）
  hireDate: string; // 入职日期
  resignDate?: string; // 离职日期
  status: "active" | "inactive";
  /**
   * 是否内部员工。false = 不计底薪/社保公积金，工资核算只计提成。
   * 缺省按 true（内部员工）处理。
   */
  isInternalEmployee?: boolean;
  /**
   * 个税扣除档案：专项附加 + 社保/公积金个人代扣默认（存服务器）。
   * 工资表代扣优先用这里的个人缴纳默认。
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  taxProfile?: any
  /**
   * 分销/高提成生效日（含当天）。成交日 ≥ 此日用当前提成；此前用 regularCompensation 快照。
   * 空 = 未启用分销分段。
   */
  highCommissionFrom?: string;
  /** 分销生效前的固定薪酬 + 产品提成快照 */
  regularCompensation?: PersonnelRegularCompensation;
  /** 单位归属时间轴（转岗历史）；缺省则仅认当前 salesUnitId */
  unitAssignments?: PersonnelUnitAssignment[];
  /** 薪酬时间轴（试用/转正/调薪）；缺省则仅认当前 salary/社保公积金 */
  payPlans?: PersonnelPayPlan[];
  /**
   * 固定人力成本跨单位分摊（底薪/绩效/补贴/社保公积金企业）。
   * 支持按比例或固定金额；有效配置时优先生效，否则走调岗按天归属。
   */
  costAllocation?: PersonnelCostAllocation;
}

/** 分摊模式：按比例 % / 固定金额 ¥ */
export type CostAllocationMode = 'ratio' | 'fixedAmount'

/** 单个单位的成本分摊 */
export interface CostAllocationShare {
  salesUnitId: string;
  /** 比例模式：百分比，如 60 = 60% */
  ratio?: number;
  /** 固定金额模式：元 */
  amount?: number;
}

/** 某月覆盖默认分摊 */
export interface CostAllocationMonthOverride {
  yearMonth: string;
  mode?: CostAllocationMode;
  shares: CostAllocationShare[];
}

/** 人员成本分摊配置 */
export interface PersonnelCostAllocation {
  /** 默认模式，缺省 ratio */
  mode?: CostAllocationMode;
  /**
   * 固定金额：未配置满额的差额由归属单位（salesUnitId）承担。
   * 缺省 true；false 时按已配置额等比缩放到总成本（旧行为）。
   */
  remainderToPrimary?: boolean;
  /**
   * 默认分摊生效起始月（YYYY-MM，含当月）。
   * 该月之前仍按调岗天数；空=不限（兼容旧数据）。
   */
  effectiveFrom?: string;
  /** 默认分摊 */
  shares?: CostAllocationShare[];
  /** 按月覆盖（仅覆盖指定月，不受 effectiveFrom 限制） */
  monthOverrides?: CostAllocationMonthOverride[];
}

/** 人员固定薪酬时间段：start 含当天，end 空=当前；有 end 则当天起用下一段 */
export interface PersonnelPayPlan {
  id: string;
  personnelId: string;
  startDate: string;
  endDate?: string;
  salary: SalaryStructure;
  /** 社保企业承担 */
  socialInsurance: number;
  /** 公积金企业承担 */
  housingFund: number;
  /** 社保个人代扣（工资核算） */
  socialInsurancePersonal?: number;
  /** 公积金个人代扣（工资核算） */
  housingFundPersonal?: number;
  remark?: string;
  createdAt?: string;
  operator?: string;
  operatorId?: string;
}

/** 人员在销售单位的归属时间段：start 含当天，end 空=当前；有 end 则当天起归下一段 */
export interface PersonnelUnitAssignment {
  id: string;
  personnelId: string;
  salesUnitId: string;
  startDate: string;
  endDate?: string;
  remark?: string;
  createdAt?: string;
  operator?: string;
  operatorId?: string;
}

/** 分销切换前快照：保证历史成交仍按原底薪/原产品提成计算 */
export interface PersonnelRegularCompensation {
  salary: SalaryStructure;
  socialInsurance: number;
  housingFund: number;
  /** 切换瞬间的产品×人提成副本（无 id） */
  productCommissions: Array<{
    salesUnitId: string;
    productId: string;
    personnelId: string;
    managementCommissionRate: number;
    managementCommissionThreshold: number;
    managementCommissionCondition: string;
    personalCommissionType?: "percentage" | "fixed";
    personalCommissionRate: number;
    personalCommissionAmount?: number;
    personalCommissionThreshold: number;
    personalCommissionCondition: string;
    internalSalesCommissionType?: 'percentage' | 'fixed';
    internalSalesCommissionRate: number;
    internalSalesCommissionAmount?: number;
    internalSalesCommissionThreshold: number;
    internalSalesCommissionCondition: string;
    internalSalesCommissionRecipientId?: string;
    rewardAmount?: number;
    rewardFrom?: string;
    rewardTo?: string;
  }>;
}

export interface LaborCompany {
  id: string;
  name: string;
  remark?: string;
  createdAt?: string;
}

export type ContractAlert = "expired" | "due30" | "due60" | "ok" | "empty";

/** 人事档案签署文档（劳动合同扫描件等） */
export interface SignedDocument {
  id: string;
  fileName: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

/** 人事档案（机密字段 + 联动人员管理字段） */
export interface HrProfile {
  id: string;
  personnelId: string;
  gender: string;
  contractStartDate: string;
  contractEndDate: string;
  idNumber: string;
  birthDate: string;
  age: number | null;
  ethnicity: string;
  politicalStatus: string;
  education: string;
  school: string;
  major: string;
  bankAccount: string;
  bankName: string;
  address: string;
  emergencyContact: string;
  emergencyPhone: string;
  /** 劳动合同签署公司（独立字典 labor_companies，≠销售单位） */
  laborCompanyId: string;
  laborCompanyName?: string;
  /** 展示用镜像；业绩归属以人员管理 salesUnitId 为准 */
  salesCompanyId: string;
  companyTenure: string;
  regularizationDate: string;
  employmentType: string;
  maritalStatus: string;
  nativePlace: string;
  householdRegister: string;
  idAddress: string;
  graduationDate: string;
  emergencyRelation: string;
  internshipStartDate: string;
  internshipEndDate: string;
  contract1StartDate: string;
  contract1EndDate: string;
  contract2StartDate: string;
  contract2EndDate: string;
  contract3StartDate: string;
  contract3EndDate: string;
  /** 无固定期限合同；为 true 时不参与合同到期提醒（默认 false） */
  isIndefiniteContract: boolean;
  bankBelong: string;
  companyEmail: string;
  signedDocuments: SignedDocument[];
  updatedAt?: string;
  lastOperator?: string;
  lastOperatorId?: string;
  lastOperatedAt?: string;
  // 联动人员管理（只读展示；改单位请到人员管理）
  name: string;
  salesUnitId: string;
  position: string;
  phone: string;
  hireDate: string;
  resignDate?: string;
  status: "active" | "inactive";
  salary: SalaryStructure;
  socialInsurance: number;
  housingFund: number;
  contractAlert: ContractAlert;
  contractDaysLeft: number | null;
}

export interface HrReminders {
  expired: number;
  due30: number;
  due60: number;
  total: number;
}

export interface HrProfileLog {
  id: string;
  profileId: string;
  profileName: string;
  action: string;
  operator: string;
  operatorId: string;
  summary: string;
  detail?: unknown;
  createdAt: string;
}

// 产品
export interface Product {
  id: string;
  name: string;
  category: string;
  salesUnitId?: string; // 默认归属销售单位（编辑产品时设定，用于结算分组与默认匹配）
  unitPrice: number;
  // 成本设置
  costType: "percentage" | "fixed"; // 成本方式：按售价百分比 / 固定金额
  unitCost: number; // 固定成本金额（¥），当 costType 为 fixed 时生效
  costRate: number; // 成本比例（%），当 costType 为 percentage 时生效（如 60 表示成本为售价的 60%）
  description: string;
  // 销售提成设置
  commissionType: "percentage" | "fixed"; // 提成方式：按销售额百分比 / 按件固定金额
  commissionRate: number; // 提成比例（%），当 commissionType 为 percentage 时生效
  commissionAmount: number; // 每件提成金额（¥），当 commissionType 为 fixed 时生效
  commissionNote: string; // 提成条件说明
  // 产品结算设置（实际结算收入，可能与售价不同）
  settlementType?: "percentage" | "fixed"; // 结算方式：按售价百分比 / 固定金额
  settlementRate?: number; // 结算比例（%），当 settlementType 为 percentage 时生效（如 80 表示结算为售价的 80%）
  settlementAmount?: number; // 每件结算金额（¥），当 settlementType 为 fixed 时生效
  settlementNote?: string; // 结算说明
  /** 曾用名/同步别名，匹配后归到本产品 */
  aliases?: string[];
}

/** 订单分业绩方式 */
export type SaleShareMode = "percent" | "amount";

/** 订单分业绩人员 */
export interface SaleCollaborator {
  personnelId: string;
  /** 分摊时所属销售单位（支持跨单位；缺省可从人员归属推断） */
  salesUnitId?: string;
  /** 按比例时：0~100 */
  sharePercent?: number;
  /** 固定金额时：分到的实收金额 */
  shareAmount?: number;
}

// 销售记录
export interface SalesRecord {
  id: string;
  salesUnitId: string;
  /** 主责人（分业绩时通常为分摊列表第一人） */
  personnelId: string;
  productId: string;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  saleDate: string;
  remark: string;
  /**
   * 订单分业绩：多人分摊；空/未设 = 业绩与提成 100% 归 personnelId
   * 单位结算仍按整单金额，不受分摊影响
   */
  collaborators?: SaleCollaborator[];
  /** 分业绩方式：percent 按比例 / amount 固定金额 */
  shareMode?: SaleShareMode;
  // 生态圈同步标记
  synced?: boolean; // 是否来自生态圈同步
  externalOrderId?: string; // 生态圈订单号
  customerName?: string; // 客户名称
  salesUnitName?: string; // 销售单位名称（同步时可能未匹配到单位ID）
  salesPersonName?: string; // 销售人员姓名（同步时可能未匹配到人员ID）
  productName?: string; // 产品名称（同步时可能未匹配到产品ID）
  syncedAt?: string; // 同步时间
  /** 录入/批量导入时间（ISO）；旧数据可由 id 时间戳还原 */
  createdAt?: string;
  // 批量导入扩展字段
  orderNumber?: string; // 订单编号
  productModule?: string; // 产品模块
  orderAmount?: number; // 订单金额（原价）
  orderType?: string; // 订单类型（新购/续费/升级等）
  activityName?: string; // 参加活动（如：小游戏风月庆）
  /** 同步单是否已手工改过销售单位（刷新同步时保留） */
  unitOverride?: boolean;
  /** 同步单是否已手工改过参加活动（刷新同步时保留） */
  activityOverride?: boolean;
  /**
   * 本单成本扣除手工覆盖（元）。
   * undefined/null = 按产品成本配置自动算；number（含 0）= 手工指定。
   * 扣后净额同时用于结算与工资计佣业绩。
   */
  costDeductionOverride?: number | null;
}

/** 生态圈推送本系统时跳过/失败的记录 */
export interface SyncOrderFailure {
  id: string;
  createdAt: string;
  source: "push" | "pull" | string;
  failureCode: string;
  reason: string;
  externalOrderId: string;
  customerName: string;
  productName: string;
  salesUnitName: string;
  salesPersonName: string;
  saleDate: string;
  payloadJson: string;
}

// 生态圈同步的订单（后端存储格式 / GET synced-orders 返回）
export interface SyncedOrder {
  id: string;
  externalOrderId: string;
  synced: boolean;
  salesUnitId: string;
  salesUnitName: string;
  personnelId: string;
  salesPersonName: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  orderAmount?: number;
  orderType?: string;
  activityName?: string;
  saleDate: string;
  customerName: string;
  remark: string;
  syncedAt: string;
  updatedAt?: string;
}

// 成本项（动态行）
export interface CostItem {
  id: string;
  category: string;
  amount: number;
  description: string;
}

// 成本记录
export interface CostRecord {
  id: string;
  salesUnitId: string;
  date: string; // 发生月份（存 YYYY-MM-01；月度固定模式下表示起始月份）
  items: CostItem[];
  totalCost: number;
  remark: string;
  createdAt: string; // 录入时间
  createdBy?: string; // 录入人姓名
  changeReason?: string; // 最近一次变更原因
  // 月度固定模式：录入一次按月循环计入
  isRecurring?: boolean;
  recurringMonths?: number[]; // 适用月份（1-12）
  recurringStartDate?: string;
  recurringEndDate?: string;
}

// 收入项（动态行，用于其他收入录入）
export interface IncomeItem {
  id: string;
  category: string;
  amount: number;
  description: string;
}

// 其他收入记录（非业绩收入）
export interface IncomeRecord {
  id: string;
  salesUnitId: string;
  date: string; // 发生月份（存 YYYY-MM-01；月度固定模式下表示起始月份）
  items: IncomeItem[];
  totalAmount: number;
  remark: string;
  createdAt: string;
  createdBy?: string;
  changeReason?: string;
  // 月度固定模式：录入一次自动按月生效
  isRecurring?: boolean; // 是否为月度固定收入
  recurringMonths?: number[]; // 适用月份（1-12），默认 [1,2,3,4,5,6,7,8,9,10,11,12]
  recurringStartDate?: string; // 月度固定起始日期（可选）
  recurringEndDate?: string; // 月度固定结束日期（可选）
}

// 收入结算记录（按单位×月度，记录预估与实际结算）
export interface RevenueSettlement {
  id: string;
  salesUnitId: string;
  yearMonth: string; // "2026-08"
  estimatedAmount: number; // 预估收入（自动从销售记录计算）
  actualAmount?: number; // 实际结算金额（手动纠正后填入）
  isAdjusted: boolean; // 是否已手动调整
  remark?: string; // 调整说明
  adjustedBy?: string; // 调整人
  adjustedAt?: string; // 调整时间
  createdAt: string;
}

/** 成本确认（单位×月度）：手工录入为预估，确认后利润口径以实际为准 */
export interface CostSettlement {
  id: string;
  salesUnitId: string;
  yearMonth: string;
  /** 系统预估（当月手工成本合计） */
  estimatedAmount: number;
  /** 确认后的实际成本 */
  actualAmount?: number;
  isAdjusted: boolean;
  remark?: string;
  adjustedBy?: string;
  adjustedAt?: string;
  createdAt: string;
}

// 单位×产品结算设置（每个销售单位对每个产品的结算比例/金额）
export interface UnitProductSettlement {
  id: string;
  salesUnitId: string;
  productId: string;
  settlementType: "percentage" | "fixed"; // 按售价百分比 / 固定金额
  settlementRate?: number; // 结算比例（%），当 settlementType 为 percentage 时生效
  settlementAmount?: number; // 每件结算金额（¥），当 settlementType 为 fixed 时生效
  /** 结算规则生效起（YYYY-MM-DD），空=不限 */
  effectiveFrom?: string;
  /** 结算规则生效止（YYYY-MM-DD），空=不限 */
  effectiveTo?: string;
  /** 特殊时段结算奖励：每件额外金额（¥） */
  rewardAmount?: number;
  /** 奖励生效起，空则与结算生效时间相同 */
  rewardFrom?: string;
  /** 奖励生效止，空则与结算生效时间相同 */
  rewardTo?: string;
  /** 不参与团队管理提成基数（默认 false=参与） */
  excludeFromTeamMgmt?: boolean;
  /** 不参与业绩汇入（战报个人/团队业绩，默认 false=参与） */
  excludeFromPerformance?: boolean;
  note?: string; // 结算说明
  createdAt: string;
  updatedAt?: string;
}

/** 个人提成：月度业绩梯度（整段定档） */
export interface PersonalCommissionTier {
  /** 当月该产品累计业绩下限（¥，含） */
  minSalesAmount: number
  /** 命中该档后，全部业绩适用的比例 % */
  ratePercent: number
}

// 单位×产品×人员提成设置（每个销售人员在不同产品上的管理/个人提成）
export interface ProductPersonCommission {
  id: string;
  salesUnitId: string;
  productId: string;
  personnelId: string;
  // 管理提成（按团队销售额计算）
  managementCommissionRate: number; // %
  managementCommissionThreshold: number; // 起算门槛 ¥
  managementCommissionCondition: string; // 条件描述
  // 个人提成（按个人该产品：比例 或 按件固定金额）
  personalCommissionType?: "percentage" | "fixed"; // 默认 percentage；结算为固定金额时默认 fixed
  personalCommissionRate: number; // %，percentage 时生效
  personalCommissionAmount?: number; // 每件提成 ¥，fixed 时生效
  personalCommissionThreshold: number; // 起算门槛 ¥（仅 percentage；有梯度时不用）
  /**
   * 可选月度业绩梯度（整段定档）。
   * 未配置/空数组：仍用 personalCommissionRate + personalCommissionThreshold。
   * 有配置：按当月该产品累计业绩命中最高档，全部×该档比例。
   */
  personalCommissionTiers?: PersonalCommissionTier[];
  personalCommissionCondition: string; // 条件描述
  /** 关联内部销售提成（不计入销售业额） */
  internalSalesCommissionType?: 'percentage' | 'fixed';
  internalSalesCommissionRate: number;
  internalSalesCommissionAmount?: number;
  internalSalesCommissionThreshold: number;
  internalSalesCommissionCondition: string;
  /** 内部销售受益人；空 = 沿用人员默认或成交人本人 */
  internalSalesCommissionRecipientId?: string;
  /** 特殊时段提成奖励：每件额外金额（¥），计入个人提成 */
  rewardAmount?: number;
  /** 奖励生效起（YYYY-MM-DD），空=不限 */
  rewardFrom?: string;
  /** 奖励生效止（YYYY-MM-DD），空=不限 */
  rewardTo?: string;
  createdAt: string;
  updatedAt?: string;
}

/** 团队管理提成：完成率档位 */
export interface TeamMgmtCommissionTier {
  /** 完成率下限（%），匹配时取 <= 完成率 的最高档 */
  minCompletionPercent: number;
  /** 对该档适用的管理提成比例（%），基数为可计实收 */
  commissionRatePercent: number;
}

/** 团队管理提成：管理人员及权重 */
export interface TeamMgmtCommissionManager {
  personnelId: string;
  /** 分摊权重，>0；分摊 = 提成池 × weight / Σweight */
  weight: number;
}

/** 单位级团队管理提成规则（一单位一条） */
export interface TeamMgmtCommissionRule {
  id: string;
  salesUnitId: string;
  managers: TeamMgmtCommissionManager[];
  tiers: TeamMgmtCommissionTier[];
  note?: string;
  createdAt: string;
  updatedAt?: string;
}

// 成本变更日志
export interface CostChangeLog {
  id: string;
  costRecordId: string;
  action: "create" | "update" | "delete";
  reason: string; // 变更原因
  operator: string; // 操作人姓名
  operatorId: string; // 操作人ID
  timestamp: string; // 变更时间
  summary: string; // 变更摘要
  costRecordRemark?: string; // 成本记录备注（便于识别）
}

// 系统通知
export interface AppNotification {
  id: string;
  type: "cost_change";
  title: string;
  message: string;
  timestamp: string;
  read: boolean;
}

// 月度人员调整（请假扣款、其他加项/减项）
export interface MonthlyAdjustment {
  id: string;
  personnelId: string;
  yearMonth: string; // "2026-08"
  /** 请假小时（字段名历史兼容；满勤月系数 21.75×7.5） */
  leaveDays: number;
  otherBonus: number; // 其他加项（奖金等）
  otherDeduction: number; // 其他减项（罚款等）
  note: string; // 备注
  createdAt: string;
  createdBy?: string;
}

// 月度业绩目标（战报表用，仅人员个人目标）
export interface PerformanceTarget {
  id: string;
  salesUnitId: string; // 销售单位
  yearMonth: string; // "2026-08"
  personnelId: string; // 人员 ID
  targetAmount: number; // 目标金额
  note: string; // 备注
  createdAt: string;
  createdBy?: string;
}

// 岗位分组标签（战报中按岗位匹配的备注徽章）
export interface PositionGroupLabel {
  id: string;
  // 岗位关键词（任意一个匹配即生效，不区分大小写，支持"包含"匹配）
  keyword: string;
  // 战报表中显示的标签文字
  label: string;
  // 颜色主题：gray / blue / violet / orange / red / emerald
  color: string;
  // 备注说明（用于配置列表展示）
  description?: string;
  createdAt: string;
}

// 仪表盘统计
export interface DashboardStats {
  totalRevenue: number;
  totalCost: number;
  totalProfit: number;
  profitMargin: number;
  totalUnits: number;
  totalPersonnel: number;
  totalSales: number;
  activePersonnel: number;
}

// 月度趋势数据
export interface MonthlyTrend {
  month: string;
  revenue: number;
  cost: number;
  profit: number;
}
