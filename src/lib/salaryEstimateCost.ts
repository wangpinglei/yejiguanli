/**
 * 盈亏「测算薪酬」写入成本记录：写入后盈亏改用这笔金额，不再叠加档案实时测算。
 */
import { getYearMonth } from "@/lib/format";
import { matchesRecurringYearMonth } from "@/utils/recurringRecord";
import type { CostItem, CostRecord } from "@/types";

export const SALARY_ESTIMATE_REMARK_TAG = "[系统测算薪酬]";
export const SALARY_ESTIMATE_CATEGORY_PAY = "测算薪酬成本";
export const SALARY_ESTIMATE_CATEGORY_SOCIAL = "测算社保公积金";

export type SalaryEstimateAmounts = {
  salaryPay: number;
  socialHousing: number;
  commission?: number;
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

export function resolveSalaryCostAmounts(
  costRecords: CostRecord[],
  salesUnitId: string,
  yearMonth: string,
  live: { grandSalary: number; grandSocialHousingFund: number },
): SalaryEstimateAmounts & { fromEstimateRecord: boolean; recordId?: string } {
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
    };
  }
  return {
    salaryPay: live.grandSalary,
    socialHousing: live.grandSocialHousingFund,
    fromEstimateRecord: false,
  };
}

export function buildSalaryEstimateCostPayload(
  salesUnitId: string,
  yearMonth: string,
  amounts: SalaryEstimateAmounts,
  operatorName?: string,
): Omit<CostRecord, "id" | "totalCost" | "createdAt"> {
  const salaryPay = Math.round((Number(amounts.salaryPay) || 0) * 100) / 100;
  const socialHousing =
    Math.round((Number(amounts.socialHousing) || 0) * 100) / 100;
  const commission =
    amounts.commission != null
      ? Math.round((Number(amounts.commission) || 0) * 100) / 100
      : undefined;
  const items: CostItem[] = [
    {
      id: `ce-pay-${yearMonth}`,
      category: SALARY_ESTIMATE_CATEGORY_PAY,
      amount: salaryPay,
      description:
        commission != null
          ? `含销售提成 ${commission.toFixed(2)}（已计入本项）`
          : "含提成等，不含社保公积金",
    },
    {
      id: `ce-social-${yearMonth}`,
      category: SALARY_ESTIMATE_CATEGORY_SOCIAL,
      amount: socialHousing,
      description: "企业社保+公积金",
    },
  ];
  const who = (operatorName || "").trim();
  return {
    salesUnitId,
    date: `${yearMonth}-01`,
    items,
    remark:
      `${SALARY_ESTIMATE_REMARK_TAG} ${yearMonth}`
      + (who ? ` 由${who}从盈亏测算写入` : " 由盈亏测算写入")
      + (commission != null ? `；提成参考 ${commission.toFixed(2)}` : ""),
    createdBy: who || undefined,
    isRecurring: false,
  };
}

export function salaryEstimateCoversMonth(
  record: CostRecord,
  yearMonth: string,
): boolean {
  return getYearMonth(record.date) === yearMonth
    || matchesRecurringYearMonth(record, yearMonth);
}
