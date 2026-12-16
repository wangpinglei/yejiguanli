import { buildUnitBattleReport } from '@/lib/battleReport'
import { getYearMonth } from '@/lib/format'
import {
  isProductInPerformance,
  isProductInTeamMgmtBase,
} from '@/lib/unitProductFlags'
import type {
  PerformanceTarget,
  Personnel,
  SalesRecord,
  TeamMgmtCommissionRule,
  TeamMgmtCommissionTier,
  UnitProductSettlement,
} from '@/types'

export { isProductInPerformance, isProductInTeamMgmtBase }

function filterSalesByMonth(records: SalesRecord[], yearMonth?: string): SalesRecord[] {
  if (!yearMonth) return records
  return records.filter((r) => getYearMonth(r.saleDate) === yearMonth)
}

export const DEFAULT_TEAM_MGMT_TIERS: TeamMgmtCommissionTier[] = [
  { minCompletionPercent: 0, commissionRatePercent: 0 },
  { minCompletionPercent: 80, commissionRatePercent: 1 },
  { minCompletionPercent: 100, commissionRatePercent: 2 },
]

/** 单位当月可计实收（按开单单位；仅作无人员档案时的回退） */
export function calcTeamMgmtEligibleSales(
  unitId: string,
  salesRecords: SalesRecord[],
  upsList: UnitProductSettlement[],
  yearMonth?: string,
): number {
  const monthly = filterSalesByMonth(salesRecords, yearMonth)
  return monthly
    .filter(
      (s) =>
        s.salesUnitId === unitId
        && isProductInTeamMgmtBase(upsList, s.productId, unitId),
    )
    .reduce((sum, s) => sum + (s.totalAmount || 0), 0)
}

/** 单位月目标 = 该单位当月人员个人目标合计（回退；优先用战报目标） */
export function getUnitMonthTarget(
  targets: PerformanceTarget[],
  unitId: string,
  yearMonth: string,
): number {
  return targets
    .filter(
      (x) =>
        x.salesUnitId === unitId
        && x.yearMonth === yearMonth
        && Boolean(x.personnelId),
    )
    .reduce((sum, x) => sum + (x.targetAmount || 0), 0)
}

/** 按完成率匹配档位（取 minCompletionPercent <= 完成率 的最高档） */
export function matchTeamMgmtTier(
  tiers: TeamMgmtCommissionTier[],
  completionPercent: number,
): TeamMgmtCommissionTier {
  const list = (tiers?.length ? tiers : DEFAULT_TEAM_MGMT_TIERS)
    .slice()
    .sort((a, b) => b.minCompletionPercent - a.minCompletionPercent)
  const hit = list.find((t) => completionPercent >= t.minCompletionPercent)
  return hit || { minCompletionPercent: 0, commissionRatePercent: 0 }
}

export type TeamMgmtCommissionResult = {
  unitId: string
  eligibleSales: number
  targetAmount: number
  completionPercent: number
  commissionRatePercent: number
  pool: number
  allocations: { personnelId: string; weight: number; amount: number }[]
}

export type CalcUnitTeamMgmtOptions = {
  /** 传入后与单位战报共用目标、团队业绩与完成率口径 */
  personnel?: Personnel[]
}

/**
 * 计算某单位当月团队管理提成池及按权重分摊。
 * 有 personnel 时：完成率/目标/可计实收与「单位战报」团队总完成率口径一致。
 */
export function calcUnitTeamMgmtCommission(
  unitId: string,
  yearMonth: string,
  salesRecords: SalesRecord[],
  upsList: UnitProductSettlement[],
  targets: PerformanceTarget[],
  rule?: TeamMgmtCommissionRule,
  options?: CalcUnitTeamMgmtOptions,
): TeamMgmtCommissionResult {
  let eligibleSales: number
  let targetAmount: number
  let completionPercent: number

  if (options?.personnel && options.personnel.length > 0) {
    const battle = buildUnitBattleReport({
      salesUnitId: unitId,
      salesUnitName: '',
      yearMonth,
      personnel: options.personnel,
      salesRecords,
      performanceTargets: targets,
      matchPositionLabel: () => null,
      upsList,
    })
    eligibleSales = battle.teamTotal
    targetAmount = battle.effectiveTeamTarget
    completionPercent = battle.effectiveTeamCompletionRate
  } else {
    eligibleSales = calcTeamMgmtEligibleSales(
      unitId, salesRecords, upsList, yearMonth,
    )
    targetAmount = getUnitMonthTarget(targets, unitId, yearMonth)
    completionPercent = targetAmount > 0
      ? (eligibleSales / targetAmount) * 100
      : 0
  }

  const tier = matchTeamMgmtTier(rule?.tiers || [], completionPercent)
  const commissionRatePercent = targetAmount > 0
    ? (tier.commissionRatePercent || 0)
    : 0
  const pool = eligibleSales * (commissionRatePercent / 100)
  const managers = (rule?.managers || []).filter((m) => m.weight > 0)
  const totalWeight = managers.reduce((s, m) => s + m.weight, 0)
  const allocations = managers.map((m) => ({
    personnelId: m.personnelId,
    weight: m.weight,
    amount: totalWeight > 0 ? pool * (m.weight / totalWeight) : 0,
  }))
  return {
    unitId,
    eligibleSales,
    targetAmount,
    completionPercent,
    commissionRatePercent,
    pool,
    allocations,
  }
}

/** 某人当月分到的团队管理提成 */
export function getPersonTeamMgmtCommission(
  personnelId: string,
  unitId: string,
  yearMonth: string | undefined,
  salesRecords: SalesRecord[],
  upsList: UnitProductSettlement[],
  targets: PerformanceTarget[],
  rules: TeamMgmtCommissionRule[],
  personnel?: Personnel[],
): number {
  if (!yearMonth) return 0
  const rule = rules.find((r) => r.salesUnitId === unitId)
  if (!rule) return 0
  const result = calcUnitTeamMgmtCommission(
    unitId,
    yearMonth,
    salesRecords,
    upsList,
    targets,
    rule,
    { personnel },
  )
  return result.allocations.find((a) => a.personnelId === personnelId)?.amount || 0
}
