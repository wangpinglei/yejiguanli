import type {
  PayrollCalcPhase,
  PayrollEntryMode,
} from '@/pages/Payroll/components/m-payroll-entry-links'

/** 从工资表钻出前捕获的界面状态，返回时一次性恢复 */
export type PayrollResumeState = {
  yearMonth: string
  filterUnitId: string
  calcPhase: PayrollCalcPhase
  entryMode: PayrollEntryMode
}

export type PayrollLocationState = {
  payrollResume?: PayrollResumeState
}

/** 子页「返回上一层」目标 */
export type NavReturnTarget = {
  to: string
  label?: string
  state?: unknown
}

export type SalesRecordsLocationState = {
  returnTo?: NavReturnTarget
}

export function buildCommissionDetailPath(opts: {
  personnelId: string
  unitId: string
  yearMonth: string
}): string {
  const q = new URLSearchParams({
    personnelId: opts.personnelId,
    unitId: opts.unitId,
    yearMonth: opts.yearMonth,
  })
  return `/payroll/commission-detail?${q.toString()}`
}

export function scrollToPayrollMonthTable() {
  window.setTimeout(() => {
    document.getElementById('payroll-month-table')?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    })
  }, 50)
}