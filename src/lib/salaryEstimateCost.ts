/**
 * 盈亏「测算薪酬」写入成本记录：写入后盈亏改用这笔金额，不再叠加档案实时测算。
 */
import { getYearMonth } from "@/lib/format";
import { matchesRecurringYearMonth } from "@/utils/recurringRecord";
import type { CostItem, CostRecord } from "@/types";

export const SALARY_ESTIMATE_REMARK_TAG = "[系统测算薪酬]";
export const SALARY_ESTIMATE_CATEGORY_PAY = "测算薪酬成本";
export const SALARY_ESTIMATE_CATEGORY_SOCIAL = "测算社保公积金";

export type SalaryEstimateSource = "estimate" | "payroll";

export type SalaryEstimateAmounts = {
  salaryPay: number;
  socialHousing: number;
  commission?: number;
};

export type BuildSalaryEstimateOptions = {
  operatorName?: string;
  /** estimate=盈亏测算；payroll=工资核算应发 */
  source?: SalaryEstimateSource;
};

export function isSalaryEstimateCostRecord(record: CostRecord): boolean {
  const remark = String(record.remark || "");
  if (remark.includes(SALARY_ESTIMATE_REMARK_TAG)) return true;
  return (record.items || []).some(
    (it) =>
      it.category === SALARY_ESTIMATE_CATEGORY_PAY
      || it.category === SALARY_ESTIMATE_CATEGORY_SOCIAL,
  );
}

export function findSalaryEstimateCostRecord(
  costRecords: CostRecord[],
  salesUnitId: string,
  yearMonth: string,
): CostRecord | undefined {
  return costRecords.find(
    (r) =>
      r.salesUnitId === salesUnitId
      && isSalaryEstimateCostRecord(r)
      && matchesRecurringYearMonth(r, yearMonth),
  );
}

/** 手工成本合计时排除测算薪酬记录，避免与薪酬成本行重复 */
export function excludeSalaryEstimateCostRecords(
  costRecords: CostRecord[],
): CostRecord[] {
  return costRecords.filter((r) => !isSalaryEstimateCostRecord(r));
}

export function readSalaryEstimateAmounts(
  record: CostRecord | undefined | null,
): SalaryEstimateAmounts | null {
  if (!record) return null;
  let salaryPay = 0;
  let socialHousing = 0;
  for (const it of record.items || []) {
    if (it.category === SALARY_ESTIMATE_CATEGORY_PAY) {
      salaryPay += Number(it.amount) || 0;
    } else if (it.category === SALARY_ESTIMATE_CATEGORY_SOCIAL) {
      socialHousing += Number(it.amount) || 0;
    }
  }
  // 兼容：未分项时用总额当作薪酬（少见）
  if (
    salaryPay === 0
    && socialHousing === 0
    && (record.items || []).length === 0
  ) {
    salaryPay = Number(record.totalCost) || 0;
  }
  return { salaryPay, socialHousing };
}

export function getSalaryEstimateSource(
  record: CostRecord | undefined | null,
): SalaryEstimateSource | null {
  if (!record || !isSalaryEstimateCostRecord(record)) return null;
  const remark = String(record.remark || "");
  if (remark.includes("工资核算")) return "payroll";
  return "estimate";
}

export function resolveSalaryCostAmounts(
  costRecords: CostRecord[],
  salesUnitId: string,
  yearMonth: string,
  live: { grandSalary: number; grandSocialHousingFund: number },
): SalaryEstimateAmounts & {
  fromEstimateRecord: boolean;
  recordId?: string;
  source?: SalaryEstimateSource | null;
} {
  const record = findSalaryEstimateCostRecord(
    costRecords,
    salesUnitId,
    yearMonth,
  );
  const fromRecord = readSalaryEstimateAmounts(record);
  if (fromRecord) {
    return {
      ...fromRecord,
      fromEstimateRecord: true,
      recordId: record?.id,
      source: getSalaryEstimateSource(record),
    };
  }
  return {
    salaryPay: live.grandSalary,
    socialHousing: live.grandSocialHousingFund,
    fromEstimateRecord: false,
    source: null,
  };
}

export function buildSalaryEstimateCostPayload(
  salesUnitId: string,
  yearMonth: string,
  amounts: SalaryEstimateAmounts,
  operatorNameOrOpts?: string | BuildSalaryEstimateOptions,
): Omit<CostRecord, "id" | "totalCost" | "createdAt"> {
  const opts: BuildSalaryEstimateOptions =
    typeof operatorNameOrOpts === "string" || operatorNameOrOpts == null
      ? { operatorName: operatorNameOrOpts || "", source: "estimate" }
      : operatorNameOrOpts;
  const source: SalaryEstimateSource = opts.source || "estimate";
  const salaryPay = Math.round((Number(amounts.salaryPay) || 0) * 100) / 100;
  const socialHousing =
    Math.round((Number(amounts.socialHousing) || 0) * 100) / 100;
  const commission =
    amounts.commission != null
      ? Math.round((Number(amounts.commission) || 0) * 100) / 100
      : undefined;
  const payDesc =
    source === "payroll"
      ? (
        commission != null
          ? `工资核算应发；含提成 ${commission.toFixed(2)}`
          : "工资核算应发（含提成等，不含企业社保公积金）"
      )
      : (
        commission != null
          ? `含销售提成 ${commission.toFixed(2)}（已计入本项）`
          : "含提成等，不含社保公积金"
      );
  const items: CostItem[] = [
    {
      id: `ce-pay-${yearMonth}`,
      category: SALARY_ESTIMATE_CATEGORY_PAY,
      amount: salaryPay,
      description: payDesc,
    },
    {
      id: `ce-social-${yearMonth}`,
      category: SALARY_ESTIMATE_CATEGORY_SOCIAL,
      amount: socialHousing,
      description:
        source === "payroll"
          ? "企业社保+公积金（按薪酬档案）"
          : "企业社保+公积金",
    },
  ];
  const who = (opts.operatorName || "").trim();
  const fromLabel =
    source === "payroll" ? "从工资核算应发写入" : "从盈亏测算写入";
  return {
    salesUnitId,
    date: `${yearMonth}-01`,
    items,
    remark:
      `${SALARY_ESTIMATE_REMARK_TAG} ${yearMonth}`
      + (who ? ` 由${who}${fromLabel}` : ` ${fromLabel}`)
      + (commission != null ? `；提成参考 ${commission.toFixed(2)}` : ""),
    createdBy: who || undefined,
    isRecurring: false,
  };
}

/** 按单位汇总工资核算成本口径：应发 + 企业社保公积金 */
export function sumPayrollCostForUnit(rows: Array<{
  unitId: string;
  payable: number;
  commission: number;
  personnelId: string;
  commissionOnly?: boolean;
}>, opts: {
  unitId: string;
  yearMonth: string;
  getEmployerSocialHousing: (personnelId: string) => number;
}): SalaryEstimateAmounts {
  let salaryPay = 0;
  let socialHousing = 0;
  let commission = 0;
  for (const row of rows) {
    if (row.unitId !== opts.unitId) continue;
    salaryPay += Number(row.payable) || 0;
    commission += Number(row.commission) || 0;
    if (!row.commissionOnly) {
      socialHousing += opts.getEmployerSocialHousing(row.personnelId) || 0;
    }
  }
  return {
    salaryPay: Math.round(salaryPay * 100) / 100,
    socialHousing: Math.round(socialHousing * 100) / 100,
    commission: Math.round(commission * 100) / 100,
  };
}

export function salaryEstimateCoversMonth(
  record: CostRecord,
  yearMonth: string,
): boolean {
  return getYearMonth(record.date) === yearMonth
    || matchesRecurringYearMonth(record, yearMonth);
}
