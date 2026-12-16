import { calcSaleCommissionReward } from "@/lib/commissionReward";
import {
  isDistributionDay,
  resolvePayForMonth,
  accumulateFixedPayInMonth,
  getFixedPayRatioInMonth,
  resolvePpcListForSaleDate,
} from "@/lib/compensation";
import {
  applyCostNetToScaledSale,
  findProductById,
  getPersonCommissionBaseAmount,
  getSaleNetAmount,
} from "@/lib/orderCostBase";
import { calcPersonalCommissionByTiers } from "@/lib/personalCommissionTiers";
import { findUnitProductSettlement } from "@/lib/settlement";
import {
  getPersonShareAmount,
  saleInvolvesPerson,
  scaleSaleForPerson,
  buildUnitScopedSalesRecords,
  getPersonIdsWithSalesInUnit,
} from "@/lib/saleCollaborators";
import { getPersonTeamMgmtCommission } from "@/lib/teamMgmtCommission";
import {
  getCostAllocationRatioForUnit,
  getCostAllocationUnitIds,
  getFixedCostTotalForAllocation,
  hasCostAllocation,
  resolveCostAllocation,
} from "@/lib/costAllocation";
import {
  getUnitFixedPayRatioInMonth,
  personBelongsToUnitInMonth,
  resolveUnitIdAt,
} from "@/lib/unitAssignment";
import type {
  SalaryStructure,
  SalesRecord,
  Personnel,
  Product,
  MonthlyAdjustment,
  ProductPersonCommission,
  TeamMgmtCommissionRule,
  PerformanceTarget,
  UnitProductSettlement,
} from "@/types";

/** 团队管理提成计算上下文（传入后用人头分摊替代旧管理提成） */
export type TeamMgmtSalaryContext = {
  rules: TeamMgmtCommissionRule[];
  targets: PerformanceTarget[];
  upsList: UnitProductSettlement[];
  /** 用于与单位战报对齐目标/完成率 */
  personnel?: Personnel[];
};

// 每月法定计薪天数（中国劳动法标准）
export const MONTHLY_WORK_DAYS = 21.75;
/** 标准日工时（小时） */
export const WORK_HOURS_PER_DAY = 7.5;
/** 月出勤系数（满勤小时）= 21.75 × 7.5 */
export const MONTHLY_STANDARD_HOURS = MONTHLY_WORK_DAYS * WORK_HOURS_PER_DAY;

// 默认空薪资结构
export const EMPTY_SALARY: SalaryStructure = {
  baseSalary: 0,
  confidentialityFee: 0,
  performance: 0,
  performanceCondition: "",
  positionAllowance: 0,
  positionAllowanceCondition: "",
  managementCommissionRate: 0,
  managementCommissionThreshold: 0,
  managementCommissionCondition: "",
  personalCommissionRate: 0,
  personalCommissionThreshold: 0,
  personalCommissionCondition: "",
  internalSalesCommissionType: "percentage",
  internalSalesCommissionRate: 0,
  internalSalesCommissionAmount: 0,
  internalSalesCommissionThreshold: 0,
  internalSalesCommissionCondition: "",
  internalSalesCommissionRecipientId: "",
};

type ProductCommissionKind = "personal" | "internalSales";

function getSalaryCommissionFields(s: SalaryStructure, kind: ProductCommissionKind) {
  if (kind === "personal") {
    return {
      type: "percentage" as const,
      rate: s.personalCommissionRate || 0,
      amount: 0,
      threshold: s.personalCommissionThreshold || 0,
    };
  }
  return {
    type: s.internalSalesCommissionType || "percentage",
    rate: s.internalSalesCommissionRate || 0,
    amount: s.internalSalesCommissionAmount || 0,
    threshold: s.internalSalesCommissionThreshold || 0,
  };
}

function getPpcCommissionFields(ppc: ProductPersonCommission, kind: ProductCommissionKind) {
  if (kind === "personal") {
    return {
      type: ppc.personalCommissionType || "percentage",
      rate: ppc.personalCommissionRate || 0,
      amount: ppc.personalCommissionAmount || 0,
      threshold: ppc.personalCommissionThreshold || 0,
    };
  }
  return {
    type: ppc.internalSalesCommissionType || "percentage",
    rate: ppc.internalSalesCommissionRate || 0,
    amount: ppc.internalSalesCommissionAmount || 0,
    threshold: ppc.internalSalesCommissionThreshold || 0,
  };
}

/**
 * 按年月过滤销售记录
 * yearMonth 格式: "2026-08"
 */
export function filterByMonth(records: SalesRecord[], yearMonth?: string): SalesRecord[] {
  if (!yearMonth) return records;
  return records.filter((s) => (s.saleDate || "").startsWith(yearMonth));
}

/** 某年月的起止日期 YYYY-MM-DD */
function getYearMonthRange(yearMonth: string): { start: string; end: string } {
  const [y, m] = yearMonth.split("-").map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    start: `${yearMonth}-01`,
    end: `${yearMonth}-${String(lastDay).padStart(2, "0")}`,
  };
}

/**
 * 判断人员在指定月份是否应计入人力成本 / 提成
 * - 有 yearMonth：按入职/离职日落在该月是否在岗（不依赖 status 字段）
 * - 无 yearMonth：与人员管理「在岗」一致（离职日未到 or status 非 inactive）
 */
export function isPersonnelOnDutyInMonth(
  person: { hireDate?: string; resignDate?: string; status?: string },
  yearMonth?: string,
): boolean {
  const hire = (person.hireDate || "").slice(0, 10);
  const resign = (person.resignDate || "").slice(0, 10);

  if (yearMonth) {
    const { start, end } = getYearMonthRange(yearMonth);
    if (hire && hire > end) return false;
    // 离职日早于当月 1 日 → 当月不计
    if (resign && resign < start) return false;
    return true;
  }

  if (resign) {
    const today = new Date().toISOString().slice(0, 10);
    return resign >= today;
  }
  return person.status !== "inactive";
}

/**
 * 计算个人销售额（给定销售记录）
 * 含订单分业绩：按比例或固定金额计入；无分摊时优先 personnelId，无 id 时按姓名兜底
 */
export function getPersonalSales(
  personId: string,
  salesRecords: SalesRecord[],
  personName?: string,
  products?: Product[],
): number {
  return salesRecords.reduce((sum, s) => {
    if (products) {
      const product = findProductById(products, s.productId);
      const base = getPersonCommissionBaseAmount(s, personId, product);
      if (base > 0) return sum + base;
      if (
        !s.personnelId
        && (!s.collaborators || s.collaborators.length === 0)
        && saleInvolvesPerson(s, personId, personName)
      ) {
        return sum + getSaleNetAmount(s, product);
      }
      return sum;
    }
    const share = getPersonShareAmount(s, personId);
    if (share > 0) return sum + share;
    if (
      !s.personnelId
      && (!s.collaborators || s.collaborators.length === 0)
      && saleInvolvesPerson(s, personId, personName)
    ) {
      return sum + (s.totalAmount || 0);
    }
    return sum;
  }, 0);
}

/** 非销售岗位关键词（命中则战报一定不展示；「销售」开头的岗位优先放行） */
const NON_SALES_POSITION_KEYWORDS = [
  "组织部",
  "组织",
  "售后",
  "人事",
  "财务",
  "行政",
  "后勤",
  "客服",
  "技术支持",
  "研发",
  "运维",
  "产品运营",
  "设计师",
  "法务",
  "军工",
] as const;

/** 销售相关岗位关键词（白名单：必须命中才展示） */
const SALES_POSITION_KEYWORDS = [
  "销售",
  "顾问",
  "业务员",
  "业务经理",
  "客户经理",
  "外援",
] as const;

/**
 * 是否为分销岗位（岗位名含「分销」）——展示/兼容用
 */
export function isDistributionPosition(position?: string): boolean {
  const pos = (position || "").trim().replace(/\s+/g, "");
  return pos.includes("分销");
}

/** 是否按内部员工核算固定薪酬（缺省 true） */
export function isInternalEmployeePerson(person: Pick<Personnel, "isInternalEmployee" | "position">): boolean {
  if (person.isInternalEmployee === false) return false;
  if (person.isInternalEmployee === true) return true;
  // 旧数据未写字段：岗位含分销视为非内部
  return !isDistributionPosition(person.position);
}

/**
 * 工资核算是否「仅提成」：非内部员工，或已启用分销且该月无固定计薪日
 */
export function isPayrollCommissionOnly(
  person: Personnel,
  yearMonth: string,
): boolean {
  if (!isInternalEmployeePerson(person)) return true;
  if (!person.highCommissionFrom) return false;
  return getFixedPayRatioInMonth(person, yearMonth) <= 0;
}

const SALARY_COST_DETAIL_EPS = 0.005;

/**
 * 人力成本明细是否展示该人。
 * 非内部/仅提成：无本单位业绩、无提成、无其他金额时默认不显示。
 */
export function shouldIncludeInUnitSalaryCostDetail(
  person: Personnel,
  detail: {
    personalCommission?: number;
    internalSalesCommission?: number;
    managementCommission?: number;
    productCommission?: number;
    otherBonus?: number;
    otherDeduction?: number;
    salaryTotal?: number;
    total?: number;
  },
  options: { yearMonth?: string; personalSales?: number } = {},
): boolean {
  const yearMonth = options.yearMonth || "";
  const commissionOnly = yearMonth
    ? isPayrollCommissionOnly(person, yearMonth)
    : !isInternalEmployeePerson(person);
  if (!commissionOnly) return true;

  const commission =
    (Number(detail.personalCommission) || 0)
    + (Number(detail.internalSalesCommission) || 0)
    + (Number(detail.managementCommission) || 0)
    + (Number(detail.productCommission) || 0);
  if (Math.abs(commission) > SALARY_COST_DETAIL_EPS) return true;
  if ((Number(options.personalSales) || 0) > SALARY_COST_DETAIL_EPS) return true;
  if (
    Math.abs(
      (Number(detail.otherBonus) || 0) - (Number(detail.otherDeduction) || 0),
    ) > SALARY_COST_DETAIL_EPS
  ) {
    return true;
  }
  if (Math.abs(Number(detail.salaryTotal) || 0) > SALARY_COST_DETAIL_EPS) return true;
  if (Math.abs(Number(detail.total) || 0) > SALARY_COST_DETAIL_EPS) return true;
  return false;
}

/**
 * 是否应作为「销售相关岗位」进入战报名单
 * 规则：含「销售」→ 是；命中非销售词 → 否；否则必须命中销售相关词
 * 注意：有当月业绩的非销售岗仍应进战报，见 shouldShowOnBattleReport
 */
export function isSalesBattlePosition(position?: string): boolean {
  const pos = (position || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!pos) return false;
  // 分销岗也进销售战报
  if (pos.includes("分销")) return true;
  // 含「销售」优先视为销售岗
  if (pos.includes("销售")) return true;
  if (NON_SALES_POSITION_KEYWORDS.some((k) => pos.includes(k.toLowerCase()))) {
    return false;
  }
  return SALES_POSITION_KEYWORDS.some((k) => pos.includes(k.toLowerCase()));
}

/**
 * 是否出现在单位战报：销售相关岗位，或当月本单位有个人业绩（如服务中心等）
 */
export function shouldShowOnBattleReport(
  person: Pick<Personnel, 'id' | 'name' | 'position' | 'isInternalEmployee'>,
  monthUnitSales: SalesRecord[],
): boolean {
  if (!isInternalEmployeePerson(person)) {
    return getPersonalSales(person.id, monthUnitSales, person.name) > 0;
  }
  if (isSalesBattlePosition(person.position)) return true;
  return getPersonalSales(person.id, monthUnitSales, person.name) > 0;
}

/** 已明确标记为对外合作方（内部员工开关关闭） */
export function isExplicitNonInternalEmployee(
  person: Pick<Personnel, "isInternalEmployee">,
): boolean {
  return person.isInternalEmployee === false;
}

/**
 * 战报零业绩占位：已勾选「内部员工」的销售岗无成交仍展示以便录目标；
 * 明确合作方或未勾选内部分销岗无成交不占位（有成交仍由销售记录归集）。
 */
export function shouldPadZeroSalesBattleRow(
  person: Pick<Personnel, "isInternalEmployee" | "position">,
): boolean {
  if (!isSalesBattlePosition(person.position)) return false;
  if (person.isInternalEmployee === false) return false;
  if (person.isInternalEmployee === true) return true;
  if (isDistributionPosition(person.position)) return false;
  return true;
}

/**
 * 人员在指定年月是否处于「在职期间」
 * - 入职日晚于该月最后一天 → 未入职
 * - 离职日早于该月第一天 → 已离职
 * - 有离职日且离职日落在该月或之后 → 该月仍算在职（含月中离职）
 * - 无离职日但 status=inactive → 不按在职算（由调用方结合当月业绩兜底）
 */
export function wasEmployedInMonth(
  person: { hireDate?: string; resignDate?: string; status?: string },
  yearMonth: string
): boolean {
  if (!yearMonth || !/^\d{4}-\d{2}$/.test(yearMonth)) return person.status !== "inactive";
  const [y, m] = yearMonth.split("-").map(Number);
  const monthStart = `${yearMonth}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const monthEnd = `${yearMonth}-${String(lastDay).padStart(2, "0")}`;

  const hire = (person.hireDate || "").slice(0, 10);
  const resign = (person.resignDate || "").slice(0, 10);

  if (hire && hire > monthEnd) return false;
  if (resign) return resign >= monthStart;
  if (person.status === "inactive") return false;
  return true;
}

/**
 * 计算团队销售额（给定单位下所有人员的销售记录）
 */
export function getTeamSales(
  salesUnitId: string,
  salesRecords: SalesRecord[]
): number {
  return salesRecords
    .filter((s) => s.salesUnitId === salesUnitId)
    .reduce((sum, s) => sum + s.totalAmount, 0);
}

/**
 * 计算管理提成金额（原始，基于人员默认薪资结构）
 * = max(0, 团队销售额 - 起算门槛) x 管理提成比例 / 100
 */
export function calcManagementCommission(
  salary: SalaryStructure,
  teamSales: number
): number {
  if (teamSales <= salary.managementCommissionThreshold) return 0;
  return (
    (teamSales - salary.managementCommissionThreshold) *
    (salary.managementCommissionRate / 100)
  );
}

/**
 * 计算个人提成金额（原始，基于人员默认薪资结构）
 * = max(0, 个人销售额 - 起算门槛) x 个人提成比例 / 100
 */
export function calcPersonalCommission(
  salary: SalaryStructure,
  personalSales: number
): number {
  if (personalSales <= salary.personalCommissionThreshold) return 0;
  return (
    (personalSales - salary.personalCommissionThreshold) *
    (salary.personalCommissionRate / 100)
  );
}

/**
 * 按产品逐个计算管理提成（优先使用产品级配置，fallback 到默认薪资）
 * 遍历该人员本月有销售记录的每个产品：
 *   - 若存在 ProductPersonConfig（单位×产品×人员），用该产品的专属比例/门槛
 *   - 否则 fallback 到人员默认 SalaryStructure 的统一设置
 */
export function calcManagementCommissionByProduct(
  person: Personnel,
  monthlyRecords: SalesRecord[],
  _products: Product[],
  ppcList: ProductPersonCommission[]
): number {
  const s = person.salary || EMPTY_SALARY;
  // 找出该人员本月涉及的所有产品 ID
  const productIds = new Set(
    monthlyRecords
      .filter((r) => saleInvolvesPerson(r, person.id, person.name))
      .map((r) => r.productId),
  );
  // 也加上所有产品（用于计算团队销售额中各产品的占比）
  // const allProductIds = new Set(monthlyRecords.map((r) => r.productId));

  let totalMgmt = 0;

  // 对每个有专属配置的产品，用产品级参数计算
  const configuredProducts = new Set<string>();
  ppcList
    .filter((ppc) => ppc.personnelId === person.id && ppc.salesUnitId === person.salesUnitId)
    .forEach((ppc) => {
      if (!productIds.has(ppc.productId)) return; // 该人本月没卖这个产品
      configuredProducts.add(ppc.productId);
      // 管理提成：基于该产品在团队中的销售额
      const productTeamSales = monthlyRecords
        .filter((r) => r.productId === ppc.productId && r.salesUnitId === person.salesUnitId)
        .reduce((sum, r) => sum + r.totalAmount, 0);
      if (productTeamSales > (ppc.managementCommissionThreshold || 0)) {
        totalMgmt += (productTeamSales - ppc.managementCommissionThreshold) * (ppc.managementCommissionRate / 100);
      }
    });

  // 对于没有专属配置的产品，用默认薪资结构的统一参数（按剩余团队销售额计算）
  const unconfiguredTeamSales = monthlyRecords
    .filter((r) => !configuredProducts.has(r.productId) && r.salesUnitId === person.salesUnitId)
    .reduce((sum, r) => sum + r.totalAmount, 0);
  if (unconfiguredTeamSales > (s.managementCommissionThreshold || 0) && (s.managementCommissionRate || 0) > 0) {
    totalMgmt += (unconfiguredTeamSales - s.managementCommissionThreshold) * (s.managementCommissionRate / 100);
  }

  return totalMgmt;
}

/**
 * 按产品逐个计算个人提成（优先使用产品级配置，fallback 到默认薪资）
 * - 若人员启用了分销分段：按每笔成交日选择「常规快照」或「当前分销」提成配置
 * - percentage: max(0, 销售额 - 门槛) × 比例%（同一方案内按月汇总门槛）
 * - fixed: 销售数量 × 每件提成金额
 * - 另加：特殊时段按件奖励（rewardAmount × 数量，按销售日匹配区间）
 */
export function calcPersonalCommissionByProduct(
  person: Personnel,
  monthlyRecords: SalesRecord[],
  products: Product[],
  ppcList: ProductPersonCommission[],
  upsList: UnitProductSettlement[] = [],
): number {
  return calcProductCommissionByKind(
    person,
    monthlyRecords,
    ppcList,
    "personal",
    upsList,
    products,
  );
}

/** 关联内部销售提成（不计入销售业额） */
export function calcInternalSalesCommissionByProduct(
  person: Personnel,
  monthlyRecords: SalesRecord[],
  products: Product[],
  ppcList: ProductPersonCommission[],
): number {
  return calcProductCommissionByKind(
    person,
    monthlyRecords,
    ppcList,
    "internalSales",
    [],
    products,
  );
}

/** 某薪酬段内部销售提成的受益人；空 = 成交人本人 */
export function getInternalSalesRecipientId(
  person: Personnel,
  useRegularSalaryFallback: boolean,
): string {
  const s = useRegularSalaryFallback
    ? (person.regularCompensation?.salary || person.salary || EMPTY_SALARY)
    : (person.salary || EMPTY_SALARY);
  const rid = (s.internalSalesCommissionRecipientId || "").trim();
  return rid || person.id;
}

/** 产品级优先，否则沿用人员薪酬默认 */
export function resolveInternalSalesRecipientId(
  person: Personnel,
  useRegularSalaryFallback: boolean,
  ppc?: ProductPersonCommission,
): string {
  const ppcRid = (ppc?.internalSalesCommissionRecipientId || "").trim();
  if (ppcRid) return ppcRid;
  return getInternalSalesRecipientId(person, useRegularSalaryFallback);
}

function calcInternalCommissionChunkAmount(
  sales: number,
  qty: number,
  fields: ReturnType<typeof getPpcCommissionFields>,
): number {
  if (fields.type === "fixed") return qty * (fields.amount || 0);
  if (sales > (fields.threshold || 0) && (fields.rate || 0) > 0) {
    return (sales - fields.threshold) * (fields.rate / 100);
  }
  return 0;
}

function calcInternalCommissionForRecordsRouted(
  source: Personnel,
  personRecords: SalesRecord[],
  personPpcList: ProductPersonCommission[],
  useRegularSalaryFallback: boolean,
  recipientId: string,
): number {
  if (personRecords.length === 0) return 0;

  const s = useRegularSalaryFallback
    ? (source.regularCompensation?.salary || source.salary || EMPTY_SALARY)
    : (source.salary || EMPTY_SALARY);
  const salaryFields = getSalaryCommissionFields(s, "internalSales");

  let total = 0;
  const productSalesMap = new Map<string, number>();
  const productQtyMap = new Map<string, number>();
  personRecords.forEach((r) => {
    productSalesMap.set(r.productId, (productSalesMap.get(r.productId) || 0) + r.totalAmount);
    productQtyMap.set(r.productId, (productQtyMap.get(r.productId) || 0) + (r.quantity || 0));
  });

  const configuredProducts = new Set<string>();
  const saleUnitIds = new Set(personRecords.map((r) => r.salesUnitId).filter(Boolean));
  const scopedPpc = personPpcList.filter(
    (ppc) =>
      ppc.personnelId === source.id &&
      (ppc.salesUnitId === source.salesUnitId || saleUnitIds.has(ppc.salesUnitId)),
  );

  const productUnitKeys = new Map<string, Set<string>>();
  personRecords.forEach((r) => {
    if (!r.productId) return;
    if (!productUnitKeys.has(r.productId)) productUnitKeys.set(r.productId, new Set());
    if (r.salesUnitId) productUnitKeys.get(r.productId)!.add(r.salesUnitId);
  });

  productUnitKeys.forEach((unitIds, productId) => {
    unitIds.forEach((unitId) => {
      const ppc = scopedPpc.find(
        (x) => x.productId === productId && x.salesUnitId === unitId,
      ) || scopedPpc.find(
        (x) => x.productId === productId && x.salesUnitId === source.salesUnitId,
      );
      if (!ppc) return;

      const unitRecords = personRecords.filter(
        (r) => r.productId === productId && r.salesUnitId === unitId,
      );
      const sales = unitRecords.reduce((sum, r) => sum + r.totalAmount, 0);
      const qty = unitRecords.reduce((sum, r) => sum + (r.quantity || 0), 0);
      if (sales <= 0 && qty <= 0) return;
      if (resolveInternalSalesRecipientId(source, useRegularSalaryFallback, ppc) !== recipientId) {
        return;
      }
      configuredProducts.add(productId);
      const fields = getPpcCommissionFields(ppc, "internalSales");
      total += calcInternalCommissionChunkAmount(sales, qty, fields);
    });
  });

  let unconfiguredSales = 0;
  productSalesMap.forEach((sales, pid) => {
    if (!configuredProducts.has(pid)) unconfiguredSales += sales;
  });
  if (
    unconfiguredSales > 0
    && resolveInternalSalesRecipientId(source, useRegularSalaryFallback) === recipientId
    && salaryFields.type !== "fixed"
    && unconfiguredSales > (salaryFields.threshold || 0)
    && (salaryFields.rate || 0) > 0
  ) {
    total += (unconfiguredSales - salaryFields.threshold) * (salaryFields.rate / 100);
  }

  return total;
}

function calcInternalSalesRoutedToRecipient(
  source: Personnel,
  recipientId: string,
  monthlyRecords: SalesRecord[],
  ppcList: ProductPersonCommission[],
): number {
  const personRecords = monthlyRecords
    .map((r) => scaleSaleForPerson(r, source.id))
    .filter((r): r is SalesRecord => r != null);
  if (personRecords.length === 0) return 0;

  const regularRecords: SalesRecord[] = [];
  const distributionRecords: SalesRecord[] = [];
  for (const r of personRecords) {
    if (isDistributionDay(source, r.saleDate || "")) distributionRecords.push(r);
    else regularRecords.push(r);
  }

  let total = 0;
  if (regularRecords.length > 0) {
    total += calcInternalCommissionForRecordsRouted(
      source,
      regularRecords,
      resolvePpcListForSaleDate(
        source,
        regularRecords[0]?.saleDate || "1900-01-01",
        ppcList,
      ),
      true,
      recipientId,
    );
  }
  if (distributionRecords.length > 0) {
    total += calcInternalCommissionForRecordsRouted(
      source,
      distributionRecords,
      resolvePpcListForSaleDate(
        source,
        distributionRecords[0]?.saleDate || "9999-12-31",
        ppcList,
      ),
      false,
      recipientId,
    );
  }
  return total;
}

/** 汇总发给指定人员的内部销售提成（含他人指定其为受益人的部分） */
export function calcInternalSalesCommissionReceived(
  recipient: Personnel,
  allPersonnel: Personnel[],
  monthlyRecords: SalesRecord[],
  ppcList: ProductPersonCommission[],
): number {
  let total = 0;
  for (const source of allPersonnel) {
    total += calcInternalSalesRoutedToRecipient(
      source,
      recipient.id,
      monthlyRecords,
      ppcList,
    );
  }
  return total;
}

export type SalaryCalcOptions = {
  /** 用于内部销售受益人路由；默认仅本人 */
  allPersonnel?: Personnel[];
  /** 内部销售提成统计用的销售记录；默认同 salesRecords */
  internalSalesRecords?: SalesRecord[];
};

function calcProductCommissionByKind(
  person: Personnel,
  monthlyRecords: SalesRecord[],
  ppcList: ProductPersonCommission[],
  kind: ProductCommissionKind,
  upsList: UnitProductSettlement[] = [],
  products: Product[] = [],
): number {
  const personRecords = monthlyRecords
    .map((r) => {
      const scaled = scaleSaleForPerson(r, person.id);
      if (!scaled) return null;
      const product = findProductById(products, r.productId);
      return applyCostNetToScaledSale(r, scaled, product);
    })
    .filter((r): r is SalesRecord => r != null);
  if (personRecords.length === 0) return 0;

  const regularRecords: SalesRecord[] = [];
  const distributionRecords: SalesRecord[] = [];
  for (const r of personRecords) {
    if (isDistributionDay(person, r.saleDate || "")) distributionRecords.push(r);
    else regularRecords.push(r);
  }

  let total = 0;
  if (regularRecords.length > 0) {
    total += calcCommissionForRecords(
      person,
      regularRecords,
      resolvePpcListForSaleDate(
        person,
        regularRecords[0]?.saleDate || "1900-01-01",
        ppcList,
      ),
      true,
      kind,
      upsList,
    );
  }
  if (distributionRecords.length > 0) {
    total += calcCommissionForRecords(
      person,
      distributionRecords,
      resolvePpcListForSaleDate(
        person,
        distributionRecords[0]?.saleDate || "9999-12-31",
        ppcList,
      ),
      false,
      kind,
      upsList,
    );
  }
  return total;
}

function calcCommissionForRecords(
  person: Personnel,
  personRecords: SalesRecord[],
  personPpcList: ProductPersonCommission[],
  useRegularSalaryFallback: boolean,
  kind: ProductCommissionKind,
  upsList: UnitProductSettlement[] = [],
): number {
  if (personRecords.length === 0) return 0;

  const s = useRegularSalaryFallback
    ? (person.regularCompensation?.salary || person.salary || EMPTY_SALARY)
    : (person.salary || EMPTY_SALARY);
  const salaryFields = getSalaryCommissionFields(s, kind);

  let total = 0;

  const productSalesMap = new Map<string, number>();
  const productQtyMap = new Map<string, number>();
  personRecords.forEach((r) => {
    productSalesMap.set(r.productId, (productSalesMap.get(r.productId) || 0) + r.totalAmount);
    productQtyMap.set(r.productId, (productQtyMap.get(r.productId) || 0) + (r.quantity || 0));
  });

  const configuredProducts = new Set<string>();
  const saleUnitIds = new Set(personRecords.map((r) => r.salesUnitId).filter(Boolean));
  const scopedPpc = personPpcList.filter(
    (ppc) =>
      ppc.personnelId === person.id &&
      (ppc.salesUnitId === person.salesUnitId || saleUnitIds.has(ppc.salesUnitId)),
  );

  const productUnitKeys = new Map<string, Set<string>>();
  personRecords.forEach((r) => {
    if (!r.productId) return;
    if (!productUnitKeys.has(r.productId)) productUnitKeys.set(r.productId, new Set());
    if (r.salesUnitId) productUnitKeys.get(r.productId)!.add(r.salesUnitId);
  });

  productUnitKeys.forEach((unitIds, productId) => {
    unitIds.forEach((unitId) => {
      const ppc = scopedPpc.find(
        (x) => x.productId === productId && x.salesUnitId === unitId,
      ) || scopedPpc.find(
        (x) => x.productId === productId && x.salesUnitId === person.salesUnitId,
      );
      if (!ppc) return;

      const unitRecords = personRecords.filter(
        (r) => r.productId === productId && r.salesUnitId === unitId,
      );
      const sales = unitRecords.reduce((sum, r) => sum + r.totalAmount, 0);
      const qty = unitRecords.reduce((sum, r) => sum + (r.quantity || 0), 0);
      if (sales <= 0 && qty <= 0) return;
      configuredProducts.add(productId);
      const fields = getPpcCommissionFields(ppc, kind);
      if (fields.type === "fixed") {
        const billableQty = unitRecords.reduce(
          (sum, r) => sum + ((Number(r.totalAmount) || 0) > 0 ? (r.quantity || 0) : 0),
          0,
        );
        total += billableQty * (fields.amount || 0);
        return;
      }
      // 个人提成：有可选梯度则月度整段定档；按件/不计入业绩/未设置 → 原逻辑
      if (kind === "personal") {
        const ups = findUnitProductSettlement(upsList, productId, unitId)
          || findUnitProductSettlement(upsList, productId, person.salesUnitId);
        const tiered = calcPersonalCommissionByTiers(
          sales,
          ppc.personalCommissionTiers,
          {
            personalCommissionType: fields.type,
            ups,
          },
        );
        if (tiered != null) {
          total += tiered;
          return;
        }
      }
      if (sales > (fields.threshold || 0) && (fields.rate || 0) > 0) {
        total += (sales - fields.threshold) * (fields.rate / 100);
      }
    });
  });

  let unconfiguredSales = 0;
  productSalesMap.forEach((sales, pid) => {
    if (!configuredProducts.has(pid)) unconfiguredSales += sales;
  });
  if (
    unconfiguredSales > (salaryFields.threshold || 0) &&
    (salaryFields.rate || 0) > 0
  ) {
    if (salaryFields.type === "fixed") {
      // 默认 salary 无按件 internal 汇总逻辑，percentage 为主
    } else {
      total +=
        (unconfiguredSales - salaryFields.threshold) * (salaryFields.rate / 100);
    }
  }

  if (kind === "personal") {
    for (const r of personRecords) {
      if ((Number(r.totalAmount) || 0) <= 0) continue;
      const ppc = scopedPpc.find(
        (x) => x.productId === r.productId && x.salesUnitId === r.salesUnitId,
      ) || scopedPpc.find((x) => x.productId === r.productId);
      total += calcSaleCommissionReward(r, ppc);
    }
  }

  return total;
}

/**
 * 计算请假扣款（按小时）
 * 时薪 = 底薪 / (21.75 × 7.5)
 * 扣款 = 时薪 × 请假小时
 * @param leaveHours 请假小时（字段名 leaveDays 为历史兼容，语义为小时）
 */
export function calcLeaveDeduction(baseSalary: number, leaveHours: number): number {
  if (leaveHours <= 0) return 0;
  if (MONTHLY_STANDARD_HOURS <= 0) return 0;
  return (baseSalary / MONTHLY_STANDARD_HOURS) * leaveHours;
}

/**
 * 计算实际月薪（含动态提成、请假扣款、月度调整）
 * 月薪 = 底薪 + 绩效 + 岗位补贴 + 管理提成 + 个人提成 - 请假扣款 + 其他加项 - 其他减项
 * （已不再计入旧「产品级销售提成」）
 *
 * @param yearMonth 可选，按月过滤销售记录
 * @param adjustment 可选，月度调整（请假天数、其他加减项）
 */
export function calculateMonthlySalary(
  person: Personnel,
  salesRecords: SalesRecord[],
  products: Product[] = [],
  yearMonth?: string,
  adjustment?: MonthlyAdjustment,
  productPersonCommissions?: ProductPersonCommission[],
  teamMgmtContext?: TeamMgmtSalaryContext,
  forUnitId?: string,
  calcOptions?: SalaryCalcOptions,
): {
  baseSalary: number;
  confidentialityFee: number;
  performance: number;
  positionAllowance: number;
  managementCommission: number;
  personalCommission: number;
  internalSalesCommission: number;
  productCommission: number;
  leaveDeduction: number;
  otherBonus: number;
  otherDeduction: number;
  total: number;
  socialInsurance: number;
  housingFund: number;
  fixedRatio: number;
} {
  // 按月过滤销售记录
  const monthlyRecords = filterByMonth(salesRecords, yearMonth);

  const pay = yearMonth
    ? resolvePayForMonth(person, yearMonth)
    : {
        salary: person.salary || EMPTY_SALARY,
        socialInsurance: person.socialInsurance || 0,
        housingFund: person.housingFund || 0,
        isDistribution: false,
        fixedRatio: 1,
      };
  const s = pay.salary || EMPTY_SALARY;
  const acc = yearMonth
    ? accumulateFixedPayInMonth(
        person,
        yearMonth,
        forUnitId
          ? (day) => resolveUnitIdAt(person, day) === forUnitId
          : undefined,
      )
    : null;
  let fixedRatio = acc
    ? acc.fixedRatio
    : (Number.isFinite(pay.fixedRatio) ? pay.fixedRatio : 1);
  if (!acc && forUnitId && yearMonth) {
    fixedRatio = getUnitFixedPayRatioInMonth(person, forUnitId, yearMonth);
  }
  const personalSales = getPersonalSales(
    person.id,
    monthlyRecords,
    person.name,
    products,
  );

  // 个人提成：优先产品×单位×人员配置（按成交日分段）
  const usePpc = productPersonCommissions !== undefined;
  const personalCommission = usePpc
    ? calcPersonalCommissionByProduct(
        person,
        monthlyRecords,
        products,
        productPersonCommissions,
        teamMgmtContext?.upsList || [],
      )
    : calcPersonalCommission(s, personalSales);
  const internalRecords = filterByMonth(
    calcOptions?.internalSalesRecords ?? salesRecords,
    yearMonth,
  );
  const internalSources = calcOptions?.allPersonnel?.length
    ? calcOptions.allPersonnel
    : [person];
  const internalSalesCommission = usePpc
    ? calcInternalSalesCommissionReceived(
        person,
        internalSources,
        internalRecords,
        productPersonCommissions,
      )
    : 0;

  // 管理提成：仅团队规则分摊；未传上下文则为 0（停用旧每人×产品管理提成）
  const mgmtUnitId = forUnitId || person.salesUnitId;
  const managementCommission = teamMgmtContext && yearMonth
    ? getPersonTeamMgmtCommission(
        person.id,
        mgmtUnitId,
        yearMonth,
        salesRecords,
        teamMgmtContext.upsList,
        teamMgmtContext.targets,
        teamMgmtContext.rules,
        teamMgmtContext.personnel,
      )
    : 0;

  // 旧产品级提成已废弃
  const productCommission = 0;

  const baseSalary = acc ? acc.baseSalary : (s.baseSalary || 0) * fixedRatio;
  const confidentialityFee = acc
    ? acc.confidentialityFee
    : (Number(s.confidentialityFee) || 0) * fixedRatio;
  const performance = acc ? acc.performance : (s.performance || 0) * fixedRatio;
  const positionAllowance = acc
    ? acc.positionAllowance
    : (s.positionAllowance || 0) * fixedRatio;

  const leaveDeduction = adjustment
    ? calcLeaveDeduction(
        acc ? acc.leaveBaseSalary : (s.baseSalary || 0),
        adjustment.leaveDays || 0,
      )
    : 0;
  const otherBonus = adjustment?.otherBonus || 0;
  const otherDeduction = adjustment?.otherDeduction || 0;

  // 非内部/合作方：只保留提成与加减项，固定月薪与社保公积金一律为 0
  const commissionOnly = !isInternalEmployeePerson(person);
  const paidBase = commissionOnly ? 0 : baseSalary;
  const paidConfidentiality = commissionOnly ? 0 : confidentialityFee;
  const paidPerformance = commissionOnly ? 0 : performance;
  const paidAllowance = commissionOnly ? 0 : positionAllowance;
  const paidLeave = commissionOnly ? 0 : leaveDeduction;
  const paidSi = commissionOnly
    ? 0
    : (acc ? acc.socialInsurance : (pay.socialInsurance || 0) * fixedRatio);
  const paidHf = commissionOnly
    ? 0
    : (acc ? acc.housingFund : (pay.housingFund || 0) * fixedRatio);

  const total =
    paidBase +
    paidConfidentiality +
    paidPerformance +
    paidAllowance +
    managementCommission +
    personalCommission +
    internalSalesCommission -
    paidLeave +
    otherBonus -
    otherDeduction;

  return {
    baseSalary: paidBase,
    confidentialityFee: paidConfidentiality,
    performance: paidPerformance,
    positionAllowance: paidAllowance,
    managementCommission,
    personalCommission,
    internalSalesCommission,
    productCommission,
    leaveDeduction: paidLeave,
    otherBonus,
    otherDeduction,
    total,
    socialInsurance: paidSi,
    housingFund: paidHf,
    fixedRatio: commissionOnly ? 0 : fixedRatio,
  };
}

/**
 * 计算固定部分月薪（底薪 + 保密费 + 绩效 + 岗位补贴，不含提成）
 */
export function getFixedSalary(salary: SalaryStructure): number {
  const s = salary || EMPTY_SALARY;
  return (Number(s.baseSalary) || 0)
    + (Number(s.confidentialityFee) || 0)
    + (Number(s.performance) || 0)
    + (Number(s.positionAllowance) || 0);
}

// ===================== 薪酬成本汇总（含社保公积金） =====================

export interface UnitSalaryCost {
  unitId: string;
  activeCount: number;
  totalSalary: number; // 薪酬合计（不含社保公积金）
  totalSocialInsurance: number; // 社保合计
  totalHousingFund: number; // 公积金合计
  totalProductCommission: number; // 产品销售提成合计（产品级，已逐步废弃）
  totalSalesCommission: number; // 销售提成合计 = 管理提成 + 个人提成（单位×人员）
  totalLeaveDeduction: number; // 请假扣款合计
  totalOtherAdjustment: number; // 其他调整净额合计
  totalCost: number; // 总人力成本 = 薪酬 + 社保 + 公积金
  details: {
    personId: string;
    name: string;
    position: string;
    baseSalary: number;
    confidentialityFee: number;
    performance: number;
    positionAllowance: number;
    managementCommission: number;
    personalCommission: number;
    internalSalesCommission: number;
    productCommission: number;
    leaveDeduction: number;
    otherBonus: number;
    otherDeduction: number;
    salaryTotal: number; // 薪酬小计
    socialInsurance: number;
    housingFund: number;
    total: number; // 含社保公积金的总成本
    adjustment?: MonthlyAdjustment;
    /** 比例分摊时本单位占比 0~1；未分摊为 undefined */
    costAllocationRatio?: number;
  }[];
}

/**
 * 计算某个销售单位的在职人员薪酬总成本（含社保公积金）
 * @param yearMonth 可选，按月过滤销售记录
 * @param monthlyAdjustments 可选，月度调整列表
 * @param productPersonCommissions 可选，产品×单位×人员提成（成本管理配置）；传入后个人/管理提成按此计算
 */
export function getUnitSalaryCost(
  unitId: string,
  personnel: Personnel[],
  salesRecords: SalesRecord[],
  products: Product[] = [],
  yearMonth?: string,
  monthlyAdjustments: MonthlyAdjustment[] = [],
  productPersonCommissions?: ProductPersonCommission[],
  teamMgmtContext?: TeamMgmtSalaryContext,
): UnitSalaryCost {
  const monthlySales = filterByMonth(salesRecords, yearMonth);
  // 含分业绩：按 collaborators 上的单位归属，不单看整单 sales_unit_id
  const salesPersonIdSet = getPersonIdsWithSalesInUnit(monthlySales, unitId, personnel);

  const memberMap = new Map<string, Personnel>();
  personnel.forEach((p) => {
    const allocUnits = getCostAllocationUnitIds(p, yearMonth);
    const hasAllocShare = allocUnits.includes(unitId);
    const belongsUnit = yearMonth
      ? personBelongsToUnitInMonth(p, unitId, yearMonth)
      : p.salesUnitId === unitId;
    const hasSalesHere = salesPersonIdSet.has(p.id);
    // 分摊命中本单位时也纳入（即使当月无调岗归属日）
    if (!belongsUnit && !hasSalesHere && !hasAllocShare) return;
    if (
      belongsUnit
      && !isPersonnelOnDutyInMonth(p, yearMonth)
      && !hasSalesHere
      && !hasAllocShare
    ) {
      return;
    }
    if (
      hasAllocShare
      && !isPersonnelOnDutyInMonth(p, yearMonth)
      && !hasSalesHere
    ) {
      return;
    }
    memberMap.set(p.id, p);
  });
  const activeMembers = Array.from(memberMap.values());

  const unitSalesRecords = buildUnitScopedSalesRecords(salesRecords, unitId, personnel);
  const monthlyUnitSales = filterByMonth(unitSalesRecords, yearMonth);

  const rawDetails = activeMembers.map((p) => {
    const adj = monthlyAdjustments.find(
      (a) => a.personnelId === p.id && a.yearMonth === yearMonth
    );
    const alloc = resolveCostAllocation(p, yearMonth);
    const useAllocSplit = alloc != null;

    // 提成：始终按本单位成交；固定成本：分摊用全月口径再乘权重，否则按归属日
    const commissionCalc = calculateMonthlySalary(
      p,
      unitSalesRecords,
      products,
      yearMonth,
      adj,
      productPersonCommissions,
      teamMgmtContext,
      unitId,
      {
        allPersonnel: personnel,
        internalSalesRecords: salesRecords,
      },
    );

    let baseSalary = commissionCalc.baseSalary;
    let confidentialityFee = commissionCalc.confidentialityFee;
    let performance = commissionCalc.performance;
    let positionAllowance = commissionCalc.positionAllowance;
    let leaveDeduction = commissionCalc.leaveDeduction;
    let socialInsurance = commissionCalc.socialInsurance;
    let housingFund = commissionCalc.housingFund;
    let otherBonus = commissionCalc.otherBonus;
    let otherDeduction = commissionCalc.otherDeduction;
    let allocRatio: number | undefined;

    if (useAllocSplit) {
      const fullCalc = calculateMonthlySalary(
        p,
        salesRecords,
        products,
        yearMonth,
        adj,
        productPersonCommissions,
        teamMgmtContext,
        undefined,
        {
          allPersonnel: personnel,
          internalSalesRecords: salesRecords,
        },
      );
      const totalFixed = getFixedCostTotalForAllocation(fullCalc);
      const r = getCostAllocationRatioForUnit(p, unitId, yearMonth, totalFixed) || 0;
      allocRatio = r;
      baseSalary = fullCalc.baseSalary * r;
      confidentialityFee = fullCalc.confidentialityFee * r;
      performance = fullCalc.performance * r;
      positionAllowance = fullCalc.positionAllowance * r;
      leaveDeduction = fullCalc.leaveDeduction * r;
      socialInsurance = fullCalc.socialInsurance * r;
      housingFund = fullCalc.housingFund * r;
      const isPrimary = p.salesUnitId === unitId;
      otherBonus = isPrimary ? fullCalc.otherBonus : 0;
      otherDeduction = isPrimary ? fullCalc.otherDeduction : 0;
    } else if (hasCostAllocation(p, yearMonth)) {
      baseSalary = 0;
      confidentialityFee = 0;
      performance = 0;
      positionAllowance = 0;
      leaveDeduction = 0;
      socialInsurance = 0;
      housingFund = 0;
      otherBonus = 0;
      otherDeduction = 0;
    }

    const salaryTotal =
      baseSalary +
      confidentialityFee +
      performance +
      positionAllowance +
      commissionCalc.managementCommission +
      commissionCalc.personalCommission +
      commissionCalc.internalSalesCommission -
      leaveDeduction +
      otherBonus -
      otherDeduction;
    const total = salaryTotal + socialInsurance + housingFund;
    return {
      personId: p.id,
      name: p.name,
      position: p.position,
      baseSalary,
      confidentialityFee,
      performance,
      positionAllowance,
      managementCommission: commissionCalc.managementCommission,
      personalCommission: commissionCalc.personalCommission,
      internalSalesCommission: commissionCalc.internalSalesCommission,
      productCommission: commissionCalc.productCommission,
      leaveDeduction,
      otherBonus,
      otherDeduction,
      salaryTotal,
      socialInsurance,
      housingFund,
      total,
      adjustment: adj,
      costAllocationRatio: useAllocSplit && (allocRatio || 0) > 0
        ? allocRatio
        : undefined,
    };
  });

  const details = rawDetails.filter((d) => {
    const person = memberMap.get(d.personId);
    if (!person) return false;
    return shouldIncludeInUnitSalaryCostDetail(person, d, {
      yearMonth,
      personalSales: getPersonalSales(d.personId, monthlyUnitSales, d.name),
    });
  });

  const totalSalary = details.reduce((sum, d) => sum + d.salaryTotal, 0);
  const totalSocialInsurance = details.reduce((sum, d) => sum + d.socialInsurance, 0);
  const totalHousingFund = details.reduce((sum, d) => sum + d.housingFund, 0);
  const totalProductCommission = details.reduce((sum, d) => sum + d.productCommission, 0);
  const totalSalesCommission = details.reduce(
    (sum, d) => sum + d.managementCommission + d.personalCommission + d.internalSalesCommission,
    0
  );
  const totalLeaveDeduction = details.reduce((sum, d) => sum + d.leaveDeduction, 0);
  const totalOtherAdjustment = details.reduce((sum, d) => sum + d.otherBonus - d.otherDeduction, 0);
  const totalCost = totalSalary + totalSocialInsurance + totalHousingFund;

  return {
    unitId,
    activeCount: details.length,
    totalSalary,
    totalSocialInsurance,
    totalHousingFund,
    totalProductCommission,
    totalSalesCommission,
    totalLeaveDeduction,
    totalOtherAdjustment,
    totalCost,
    details,
  };
}

/**
 * 计算多个销售单位的薪酬总成本（含社保公积金）
 * @param yearMonth 可选，按月过滤销售记录
 * @param monthlyAdjustments 可选，月度调整列表
 * @param productPersonCommissions 可选，产品×单位×人员提成配置
 */
export function getTotalSalaryCost(
  unitIds: string[],
  personnel: Personnel[],
  salesRecords: SalesRecord[],
  products: Product[] = [],
  yearMonth?: string,
  monthlyAdjustments: MonthlyAdjustment[] = [],
  productPersonCommissions?: ProductPersonCommission[],
  teamMgmtContext?: TeamMgmtSalaryContext,
): {
  units: UnitSalaryCost[];
  grandTotal: number;
  /** 薪酬成本（不含社保公积金） */
  grandSalary: number;
  grandSocialInsurance: number;
  grandHousingFund: number;
  /** 社保公积金成本 = 社保 + 公积金 */
  grandSocialHousingFund: number;
  grandProductCommission: number;
  grandSalesCommission: number;
  grandLeaveDeduction: number;
  grandOtherAdjustment: number;
} {
  // 批量时先按月裁剪销售记录，避免每个单位重复扫全量
  const scopedSales = yearMonth
    ? filterByMonth(salesRecords, yearMonth)
    : salesRecords;
  const units = unitIds.map((id) =>
    getUnitSalaryCost(
      id,
      personnel,
      scopedSales,
      products,
      yearMonth,
      monthlyAdjustments,
      productPersonCommissions,
      teamMgmtContext,
    )
  );
  const grandTotal = units.reduce((sum, u) => sum + u.totalCost, 0);
  const grandSalary = units.reduce((sum, u) => sum + u.totalSalary, 0);
  const grandSocialInsurance = units.reduce((sum, u) => sum + u.totalSocialInsurance, 0);
  const grandHousingFund = units.reduce((sum, u) => sum + u.totalHousingFund, 0);
  /** 社保 + 公积金（与薪酬成本分列） */
  const grandSocialHousingFund = grandSocialInsurance + grandHousingFund;
  const grandProductCommission = units.reduce((sum, u) => sum + u.totalProductCommission, 0);
  const grandSalesCommission = units.reduce((sum, u) => sum + u.totalSalesCommission, 0);
  const grandLeaveDeduction = units.reduce((sum, u) => sum + u.totalLeaveDeduction, 0);
  const grandOtherAdjustment = units.reduce((sum, u) => sum + u.totalOtherAdjustment, 0);
  return {
    units,
    grandTotal,
    /** 薪酬成本（底薪/绩效/补贴/提成/请假与其他调整，不含社保公积金） */
    grandSalary,
    grandSocialInsurance,
    grandHousingFund,
    grandSocialHousingFund,
    grandProductCommission,
    grandSalesCommission,
    grandLeaveDeduction,
    grandOtherAdjustment,
  };
}

// ===================== 产品成本计算 =====================

/**
 * 计算产品的实际单位成本
 * - fixed: 直接返回 unitCost
 * - percentage: 返回 unitPrice x costRate / 100
 */
export function calcUnitCost(product: Product): number {
  if (product.costType === "percentage") {
    return product.unitPrice * ((product.costRate || 0) / 100);
  }
  return product.unitCost || 0;
}

// ===================== 产品销售提成计算 =====================

/**
 * 计算单笔销售记录的产品提成
 * - percentage: 提成 = 销售总额 x 提成比例 / 100
 * - fixed: 提成 = 销售数量 x 每件提成金额
 */
export function calcProductCommission(
  product: Product | undefined,
  quantity: number,
  totalAmount: number
): number {
  if (!product) return 0;
  if (product.commissionType === "fixed") {
    return quantity * (product.commissionAmount || 0);
  }
  // percentage
  return totalAmount * ((product.commissionRate || 0) / 100);
}

/**
 * 计算全部销售记录的产品提成总额
 */
export function getTotalProductCommission(
  salesRecords: SalesRecord[],
  products: Product[]
): number {
  return salesRecords.reduce((sum, s) => {
    const product = products.find((p) => p.id === s.productId);
    return sum + calcProductCommission(product, s.quantity, s.totalAmount);
  }, 0);
}

/**
 * 按销售单位计算产品提成
 */
export function getUnitProductCommission(
  salesUnitId: string,
  salesRecords: SalesRecord[],
  products: Product[]
): number {
  const unitSales = salesRecords.filter((s) => s.salesUnitId === salesUnitId);
  return getTotalProductCommission(unitSales, products);
}

/**
 * 按销售人员计算产品提成
 */
export function getPersonProductCommission(
  personId: string,
  salesRecords: SalesRecord[],
  products: Product[]
): number {
  const personSales = salesRecords
    .map((s) => scaleSaleForPerson(s, personId))
    .filter((s): s is SalesRecord => s != null);
  return getTotalProductCommission(personSales, products);
}
