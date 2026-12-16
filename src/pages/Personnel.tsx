import { useState, useMemo, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { useData } from "@/context/DataContext";
import { usePermissions } from "@/hooks/usePermissions";
import { PageHeader } from "@/components/PageHeader";
import { personnelApi } from "@/lib/api";
import { formatCurrency, formatDate, formatDateTime, formatDisplayPersonName } from "@/lib/format";
import {
  EMPTY_SALARY,
  calculateMonthlySalary,
  filterByMonth,
  getFixedSalary,
  getInternalSalesRecipientId,
  getPersonalSales,
  isDistributionPosition,
  isExplicitNonInternalEmployee,
  isInternalEmployeePerson,
  isSalesBattlePosition,
  MONTHLY_STANDARD_HOURS,
} from "@/lib/salary";
import {
  getCostAllocationSharesInvalidReason,
  getFixedCostTotalForAllocation,
  isValidCostAllocationShares,
  normalizeCostAllocationMode,
  normalizeCostAllocationShares,
  parsePersonnelCostAllocation,
  resolveCostAllocation,
  validateFixedAmountSharesAgainstTotal,
} from "@/lib/costAllocation";
import { loadPayrollScopeUnitIds } from "@/lib/payrollCalc";
import { isOnDutyPerson } from "@/lib/personnelDuty";
import type {
  CostAllocationMode,
  CostAllocationMonthOverride,
  CostAllocationShare,
  Personnel,
  PersonnelUnitAssignment,
  SalaryStructure,
} from "@/types";
import {
  Plus,
  Search,
  Pencil,
  Trash2,
  Eye,
  CalendarRange,
  Percent,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Merge,
  ArrowRightLeft,
  RefreshCw,
  Stethoscope,
  FileUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import MPersonProductCommission from "./Personnel/components/m-person-product-commission";
import MPersonnelBatchImportDialog from "./Personnel/components/m-personnel-batch-import-dialog";
import MPersonnelBatchHireDialog from "./Personnel/components/m-personnel-batch-hire-dialog";
import MPayPlanDialog, {
  type PayPlanFocusField,
} from "./Personnel/components/m-pay-plan-dialog";
import MTaxProfileDialog from "./Personnel/components/m-tax-profile-dialog";

const PAY_PLAN_FOCUS_SET = new Set<string>([
  'baseSalary',
  'confidentialityFee',
  'performance',
  'positionAllowance',
])

// 默认表单
const DEFAULT_FORM = {
  name: "",
  salesUnitId: "",
  position: "",
  phone: "",
  email: "",
  salary: { ...EMPTY_SALARY },
  socialInsurance: 0,
  housingFund: 0,
  /** 社保个人代扣（工资核算，同步个税档案） */
  socialInsurancePersonal: 0,
  /** 公积金个人代扣 */
  housingFundPersonal: 0,
  hireDate: "",
  resignDate: "",
  status: "active" as Personnel["status"],
  /** 默认内部员工，核算底薪/社保；关闭后只核算提成 */
  isInternalEmployee: true,
  /** 分摊模式：按比例 / 固定金额 */
  costAllocationMode: 'ratio' as CostAllocationMode,
  /** 固定金额：未配满部分由归属单位承担 */
  costAllocationRemainderToPrimary: true,
  /** 默认分摊生效起始月 YYYY-MM */
  costAllocationEffectiveFrom: '',
  /** 固定成本默认分摊（单位+比例%或金额） */
  costAllocationShares: [] as CostAllocationShare[],
  /** 月度覆盖 */
  costAllocationMonthOverrides: [] as CostAllocationMonthOverride[],
};

// 销售总额时间范围
type SalesRange = "all" | "year" | "quarter" | "month" | "custom";

function getDateRange(range: SalesRange, customStart?: string, customEnd?: string): { start: string; end: string } | null {
  if (range === "all") return null;
  const now = new Date();
  if (range === "year") {
    return {
      start: `${now.getFullYear()}-01-01`,
      end: `${now.getFullYear()}-12-31`,
    };
  }
  if (range === "quarter") {
    const q = Math.floor(now.getMonth() / 3);
    const startMonth = q * 3;
    const endMonth = startMonth + 2;
    const lastDay = new Date(now.getFullYear(), endMonth + 1, 0).getDate();
    return {
      start: `${now.getFullYear()}-${String(startMonth + 1).padStart(2, "0")}-01`,
      end: `${now.getFullYear()}-${String(endMonth + 1).padStart(2, "0")}-${lastDay}`,
    };
  }
  if (range === "month") {
    const year = now.getFullYear();
    const month = now.getMonth();
    const lastDay = new Date(year, month + 1, 0).getDate();
    return {
      start: `${year}-${String(month + 1).padStart(2, "0")}-01`,
      end: `${year}-${String(month + 1).padStart(2, "0")}-${lastDay}`,
    };
  }
  if (range === "custom" && customStart && customEnd) {
    return { start: customStart, end: customEnd };
  }
  return null;
}

const RANGE_LABELS: Record<SalesRange, string> = {
  all: "全部时间",
  year: "本年度",
  quarter: "本季度",
  month: "本月",
  custom: "自定义",
};

function shortUnitName(name: string): string {
  const n = (name || "").trim();
  return n.replace(/运营中心$/u, "").trim() || n || "-";
}

/** 列表用：当前月有效成本分摊摘要 */
function getPersonCostAllocationLabel(
  person: Personnel,
  yearMonth: string,
  resolveUnitName: (id: string) => string,
): {
  modeLabel: string
  summary: string
  hasMonthOverride: boolean
} | null {
  const resolved = resolveCostAllocation(person, yearMonth)
  if (!resolved || resolved.shares.length === 0) return null
  const hasMonthOverride = Boolean(
    person.costAllocation?.monthOverrides?.some((m) => m.yearMonth === yearMonth),
  )
  const isFixed = resolved.mode === "fixedAmount"
  const parts = resolved.shares.map((s) => {
    const unit = shortUnitName(resolveUnitName(s.salesUnitId))
    if (isFixed) return `${unit} ¥${Math.round(Number(s.amount) || 0)}`
    return `${unit} ${Number(s.ratio) || 0}%`
  })
  if (
    isFixed
    && resolved.remainderToPrimary
    && resolved.primaryUnitId
    && !resolved.shares.some((s) => s.salesUnitId === resolved.primaryUnitId)
  ) {
    parts.push(
      `${shortUnitName(resolveUnitName(resolved.primaryUnitId))} 余额`,
    )
  }
  return {
    modeLabel: isFixed ? "分摊·金额" : "分摊",
    summary: parts.join(" · "),
    hasMonthOverride,
  }
}

export default function PersonnelPage() {
  const { addPersonnel, updatePersonnel, deletePersonnel, mergePersonnel, transferPersonnel, refreshAll, products, monthlyAdjustments, productPersonCommissions, teamMgmtCommissionRules, performanceTargets, unitProductSettlements } = useData();
  const { visiblePersonnel: personnel, visibleSalesUnits: salesUnits, visibleSalesRecords: salesRecords, canEditPersonnel, isReadOnly, role, canEditCost } = usePermissions();
  const teamMgmtContext = useMemo(() => ({
    rules: teamMgmtCommissionRules,
    targets: performanceTargets,
    upsList: unitProductSettlements,
    personnel,
  }), [teamMgmtCommissionRules, performanceTargets, unitProductSettlements, personnel]);
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const [filterUnit, setFilterUnit] = useState(() => searchParams.get("unit") || "all");
  /** all | active | inactive — 在职/离职（与列表「在岗/离职」一致）；默认只看在职便于梳理 */
  const [filterStatus, setFilterStatus] = useState<"all" | "active" | "inactive">("active");
  /** all | internal | external — 内部员工 / 非内部（合作方） */
  const [filterInternal, setFilterInternal] = useState<"all" | "internal" | "external">("all");
  /** all | missing — 缺产品提成配置筛选（仅工资核算已纳入单位） */
  const [filterCommission, setFilterCommission] = useState<"all" | "missing">("all");
  /** 仅看已配置成本分摊 */
  const [filterCostAllocation, setFilterCostAllocation] = useState(false);
  const [scrollToCostAllocation, setScrollToCostAllocation] = useState(false);
  const costAllocationViewYm = useMemo(
    () => new Date().toISOString().slice(0, 7),
    [],
  );
  /** 工资核算「纳入核算单位」名单（本机）；名单外单位不催配销售提成 */
  const [payrollScopeUnitIds, setPayrollScopeUnitIds] = useState<string[]>(() =>
    loadPayrollScopeUnitIds(),
  );

  useEffect(() => {
    function refreshScope() {
      setPayrollScopeUnitIds(loadPayrollScopeUnitIds());
    }
    refreshScope();
    window.addEventListener("focus", refreshScope);
    window.addEventListener("storage", refreshScope);
    window.addEventListener("payroll-scope-changed", refreshScope);
    return () => {
      window.removeEventListener("focus", refreshScope);
      window.removeEventListener("storage", refreshScope);
      window.removeEventListener("payroll-scope-changed", refreshScope);
    };
  }, []);
  /** none | desc | asc — 销售总额排序 */
  const [salesSortOrder, setSalesSortOrder] = useState<"none" | "desc" | "asc">("none");
  const [salesRange, setSalesRange] = useState<SalesRange>("year");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingPerson, setEditingPerson] = useState<Personnel | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [batchImportOpen, setBatchImportOpen] = useState(false);
  const [batchHireOpen, setBatchHireOpen] = useState(false);
  const [mergeKeepId, setMergeKeepId] = useState("");
  const [mergeRemoveId, setMergeRemoveId] = useState("");
  const [merging, setMerging] = useState(false);
  const [transferPerson, setTransferPerson] = useState<Personnel | null>(null);
  const [payPerson, setPayPerson] = useState<Personnel | null>(null);
  const [taxPerson, setTaxPerson] = useState<Personnel | null>(null);
  const [payFocusField, setPayFocusField] = useState<PayPlanFocusField | null>(null);
  const [transferUnitId, setTransferUnitId] = useState("");
  const [transferDate, setTransferDate] = useState(
    () => new Date().toISOString().slice(0, 10),
  );
  const [transferRemark, setTransferRemark] = useState("");
  const [transferring, setTransferring] = useState(false);

  useEffect(() => {
    const unit = searchParams.get("unit");
    if (!unit || salesUnits.length === 0) return;
    if (salesUnits.some((u) => u.id === unit)) {
      setFilterUnit(unit);
      setFilterStatus("all");
    }
  }, [searchParams, salesUnits]);

  /** 工资核算等入口：/personnel?pay=人员ID&focus=保密费等字段 → 打开调整薪酬 */
  useEffect(() => {
    const payId = searchParams.get('pay')
    if (!payId || personnel.length === 0) return
    const person = personnel.find((p) => p.id === payId)
    if (!person) return
    const focus = searchParams.get('focus') || ''
    setPayFocusField(
      PAY_PLAN_FOCUS_SET.has(focus) ? (focus as PayPlanFocusField) : null,
    )
    setPayPerson(person)
    const next = new URLSearchParams(searchParams)
    next.delete('pay')
    next.delete('focus')
    setSearchParams(next, { replace: true })
  }, [searchParams, personnel, setSearchParams])

  /** 工资提成明细：/personnel?commission=人员ID&product=产品ID → 打开该人产品提成并编辑 */
  useEffect(() => {
    const commissionId = searchParams.get('commission')
    if (!commissionId || personnel.length === 0) return
    const person = personnel.find((p) => p.id === commissionId)
    if (!person) return
    setCommissionPerson(person)
    setCommissionProductId(searchParams.get('product') || null)
    const next = new URLSearchParams(searchParams)
    next.delete('commission')
    next.delete('product')
    setSearchParams(next, { replace: true })
  }, [searchParams, personnel, setSearchParams])

  /** 业务域结算等入口：/personnel?commissionGap=1 → 打开未配提成清单 */
  useEffect(() => {
    const gap = searchParams.get('commissionGap')
    if (gap !== '1' && gap !== 'true') return
    setFilterCommission('missing')
    const next = new URLSearchParams(searchParams)
    next.delete('commissionGap')
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])
  const [editingAssignment, setEditingAssignment] = useState<PersonnelUnitAssignment | null>(null);
  const [editAssignmentUnitId, setEditAssignmentUnitId] = useState("");
  const [editAssignmentStart, setEditAssignmentStart] = useState("");
  const [editAssignmentEnd, setEditAssignmentEnd] = useState("");
  const [editAssignmentRemark, setEditAssignmentRemark] = useState("");
  const [savingAssignment, setSavingAssignment] = useState(false);
  const [reconcilingUnits, setReconcilingUnits] = useState(false);
  const [diagnosisOpen, setDiagnosisOpen] = useState(false);
  const [diagnosisLoading, setDiagnosisLoading] = useState(false);
  const [diagnosisName, setDiagnosisName] = useState("");
  const [diagnosisMonth, setDiagnosisMonth] = useState("2026-08");
  const [diagnosisOnlyIssues, setDiagnosisOnlyIssues] = useState(true);
  const [diagnosisResult, setDiagnosisResult] = useState<Awaited<
    ReturnType<typeof personnelApi.unitDiagnosis>
  > | null>(null);
  const [commissionPerson, setCommissionPerson] = useState<Personnel | null>(null);
  const [commissionProductId, setCommissionProductId] = useState<string | null>(null);
  const [salaryDetailPerson, setSalaryDetailPerson] = useState<Personnel | null>(null);
  const [salaryDetailMonth, setSalaryDetailMonth] = useState(new Date().toISOString().slice(0, 7));

  const [form, setForm] = useState(DEFAULT_FORM);

  // 组织部只能编辑入离职日期
  const isOrgDept = role === "org_department";
  const isSuperadmin = role === "superadmin";
  const datesOnly = isOrgDept && !canEditPersonnel;

  const payrollScopeSet = useMemo(
    () => new Set(payrollScopeUnitIds),
    [payrollScopeUnitIds],
  );

  /** 每人：已售产品数 / 已配提成数 / 缺少提成的产品数与名称（仅纳入工资核算的单位计 missing） */
  const commissionStatusByPersonId = useMemo(() => {
    const map: Record<
      string,
      {
        soldCount: number
        configuredCount: number
        missingCount: number
        missingNames: string[]
        missingProductIds: string[]
        /** 所属单位是否在工资核算纳入名单 */
        inPayrollScope: boolean
      }
    > = {};

    const productNameById = new Map(products.map((p) => [p.id, p.name || '']));
    const hasPayrollScope = payrollScopeSet.size > 0;

    for (const person of personnel) {
      const inPayrollScope = hasPayrollScope && payrollScopeSet.has(person.salesUnitId);

      const soldIds = new Set<string>();
      for (const s of salesRecords) {
        const hitPerson =
          s.personnelId === person.id
          || (s.collaborators || []).some((c) => c.personnelId === person.id)
          || (!s.personnelId
            && (!s.collaborators || s.collaborators.length === 0)
            && (s.salesPersonName || '').trim() === person.name);
        if (!hitPerson) continue;
        if (s.productId) soldIds.add(s.productId);
      }
      // 已配置的产品也计入「相关产品」
      for (const ppc of productPersonCommissions) {
        if (ppc.personnelId === person.id) soldIds.add(ppc.productId);
      }

      const missingPairs: { id: string; name: string }[] = []
      let configuredCount = 0
      for (const productId of soldIds) {
        const hasPpc = productPersonCommissions.some(
          (x) =>
            x.personnelId === person.id &&
            x.productId === productId &&
            x.salesUnitId === person.salesUnitId,
        )
        if (hasPpc) {
          configuredCount += 1
        } else if (inPayrollScope) {
          // 未纳入工资核算的单位：不算「待配提成」
          missingPairs.push({
            id: productId,
            name: productNameById.get(productId) || productId,
          })
        }
      }
      missingPairs.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
      map[person.id] = {
        soldCount: soldIds.size,
        configuredCount,
        missingCount: missingPairs.length,
        missingNames: missingPairs.map((x) => x.name),
        missingProductIds: missingPairs.map((x) => x.id),
        inPayrollScope,
      }
    }
    return map;
  }, [personnel, salesRecords, productPersonCommissions, products, payrollScopeSet]);

  const missingCommissionPersonCount = useMemo(() => {
    return personnel.filter((p) => (commissionStatusByPersonId[p.id]?.missingCount || 0) > 0).length
  }, [personnel, commissionStatusByPersonId])

  const missingCommissionProductCount = useMemo(() => {
    return personnel.reduce(
      (sum, p) => sum + (commissionStatusByPersonId[p.id]?.missingCount || 0),
      0,
    )
  }, [personnel, commissionStatusByPersonId])

  /** 同名（去空格）出现 2 次及以上 → 疑似重复人员 */
  const duplicateNameSet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of personnel) {
      const key = (p.name || "").trim();
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const dup = new Set<string>();
    for (const [name, n] of counts) {
      if (n >= 2) dup.add(name);
    }
    return dup;
  }, [personnel]);

  const duplicatePersonCount = useMemo(
    () => personnel.filter((p) => duplicateNameSet.has((p.name || "").trim())).length,
    [personnel, duplicateNameSet],
  );

  const filteredPersonnel = useMemo(() => {
    return personnel.filter((p) => {
      const matchSearch =
        p.name.toLowerCase().includes(search.toLowerCase()) ||
        p.position.toLowerCase().includes(search.toLowerCase());
      const matchUnit = filterUnit === "all" || p.salesUnitId === filterUnit;
      const onDuty = isOnDutyPerson(p);
      const matchStatus =
        filterStatus === "all"
        || (filterStatus === "active" && onDuty)
        || (filterStatus === "inactive" && !onDuty);
      const isInternal = isInternalEmployeePerson(p);
      const matchInternal =
        filterInternal === "all"
        || (filterInternal === "internal" && isInternal)
        || (filterInternal === "external" && !isInternal);
      const missing = commissionStatusByPersonId[p.id]?.missingCount || 0;
      const matchCommission = filterCommission === "all" || missing > 0;
      const matchAlloc =
        !filterCostAllocation
        || resolveCostAllocation(p, costAllocationViewYm) != null;
      return (
        matchSearch
        && matchUnit
        && matchStatus
        && matchInternal
        && matchCommission
        && matchAlloc
      );
    });
  }, [
    personnel,
    search,
    filterUnit,
    filterStatus,
    filterInternal,
    filterCommission,
    filterCostAllocation,
    costAllocationViewYm,
    commissionStatusByPersonId,
  ]);

  const getUnitName = (id: string) => salesUnits.find((u) => u.id === id)?.name || "-";

  // 销售总额时间范围
  const activeDateRange = useMemo(
    () => getDateRange(salesRange, customStart, customEnd),
    [salesRange, customStart, customEnd]
  );

  const salesTotalByPersonId = useMemo(() => {
    const map: Record<string, { count: number; total: number }> = {}
    for (const p of personnel) {
      map[p.id] = { count: 0, total: 0 }
    }
    for (const s of salesRecords) {
      const pid = s.personnelId
      if (!pid || !map[pid]) continue
      if (activeDateRange) {
        const d = (s.saleDate || '').slice(0, 10)
        if (d < activeDateRange.start || d > activeDateRange.end) continue
      }
      map[pid].count += 1
      map[pid].total += s.totalAmount || 0
    }
    return map
  }, [personnel, salesRecords, activeDateRange])

  function getPersonnelSales(personId: string) {
    return salesTotalByPersonId[personId] || { count: 0, total: 0 }
  }

  /** 按姓名分组的疑似重复名单（用于提示与合并预选） */
  const duplicateGroups = useMemo(() => {
    const map = new Map<string, Personnel[]>();
    for (const p of personnel) {
      const key = (p.name || "").trim();
      if (!key || !duplicateNameSet.has(key)) continue;
      const list = map.get(key);
      if (list) list.push(p);
      else map.set(key, [p]);
    }
    return Array.from(map.entries())
      .map(([name, people]) => ({
        name,
        people: [...people].sort((a, b) => {
          const salesDiff = getPersonnelSales(b.id).total - getPersonnelSales(a.id).total;
          if (salesDiff !== 0) return salesDiff;
          return (a.hireDate || "").localeCompare(b.hireDate || "");
        }),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh"));
  }, [personnel, duplicateNameSet, salesTotalByPersonId]);

  /** 合并下拉：同名重复的排前面，方便找到 */
  const mergeCandidatePersonnel = useMemo(() => {
    const dup = personnel.filter((p) => duplicateNameSet.has((p.name || "").trim()));
    const rest = personnel.filter((p) => !duplicateNameSet.has((p.name || "").trim()));
    const byName = (a: Personnel, b: Personnel) =>
      (a.name || "").localeCompare(b.name || "", "zh")
      || getUnitName(a.salesUnitId).localeCompare(getUnitName(b.salesUnitId), "zh");
    return [...dup.sort(byName), ...rest.sort(byName)];
  }, [personnel, duplicateNameSet, salesUnits]);

  function handleToggleSalesSort() {
    setSalesSortOrder((prev) => {
      if (prev === 'none') return 'desc'
      if (prev === 'desc') return 'asc'
      return 'none'
    })
  }

  /** 展示优先级：在岗内部 → 在岗分销/非内部 → 离职 */
  function getPersonnelDisplayRank(p: Personnel): number {
    if (!isOnDutyPerson(p)) return 2
    if (!isInternalEmployeePerson(p)) return 1
    return 0
  }

  const displayedPersonnel = useMemo(() => {
    const list = [...filteredPersonnel]
    list.sort((a, b) => {
      const ra = getPersonnelDisplayRank(a)
      const rb = getPersonnelDisplayRank(b)
      if (ra !== rb) return ra - rb

      if (salesSortOrder !== 'none') {
        const dir = salesSortOrder === 'desc' ? -1 : 1
        const ta = getPersonnelSales(a.id).total
        const tb = getPersonnelSales(b.id).total
        if (ta !== tb) return (ta - tb) * dir
      }

      // 离职组：按离职日近→远
      if (ra === 2) {
        const da = (a.resignDate || '').slice(0, 10)
        const db = (b.resignDate || '').slice(0, 10)
        if (da !== db) return db.localeCompare(da)
      }

      return a.name.localeCompare(b.name, 'zh')
    })
    return list
  }, [filteredPersonnel, salesSortOrder, salesTotalByPersonId])

  const openAdd = () => {
    setEditingPerson(null);
    setForm({
      ...DEFAULT_FORM,
      salary: { ...EMPTY_SALARY },
      socialInsurance: 0,
      housingFund: 0,
      socialInsurancePersonal: 0,
      housingFundPersonal: 0,
      costAllocationMode: 'ratio',
      costAllocationEffectiveFrom: new Date().toISOString().slice(0, 7),
      costAllocationShares: [],
      costAllocationMonthOverrides: [],
      salesUnitId: salesUnits[0]?.id || "",
      hireDate: new Date().toISOString().slice(0, 10),
    });
    setDialogOpen(true);
  };

  useEffect(() => {
    if (!dialogOpen || !scrollToCostAllocation) return
    const timer = window.setTimeout(() => {
      document
        .getElementById("personnel-cost-allocation")
        ?.scrollIntoView({ behavior: "smooth", block: "start" })
      setScrollToCostAllocation(false)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [dialogOpen, scrollToCostAllocation])

  const openEdit = (
    person: Personnel,
    options?: { focusCostAllocation?: boolean },
  ) => {
    setEditingPerson(person);
    setScrollToCostAllocation(Boolean(options?.focusCostAllocation))
    const internal =
      person.isInternalEmployee === false
        ? false
        : person.isInternalEmployee === true
          ? true
          : !(person.position || '').includes('分销');
    const openPlans = (person.payPlans || []).filter((p) => !p.endDate)
    const latestPlan = openPlans.length > 0
      ? [...openPlans].sort((a, b) =>
        (a.startDate || '').localeCompare(b.startDate || ''),
      ).pop()
      : null
    const tax = person.taxProfile
    const alloc = parsePersonnelCostAllocation(person.costAllocation)
    setForm({
      name: person.name,
      salesUnitId: person.salesUnitId,
      position: person.position,
      phone: person.phone,
      email: person.email,
      salary: { ...EMPTY_SALARY, ...person.salary },
      socialInsurance: person.socialInsurance || 0,
      housingFund: person.housingFund || 0,
      socialInsurancePersonal:
        Number(latestPlan?.socialInsurancePersonal)
        || Number(tax?.socialInsurancePersonal)
        || 0,
      housingFundPersonal:
        Number(latestPlan?.housingFundPersonal)
        || Number(tax?.housingFundPersonal)
        || 0,
      hireDate: person.hireDate,
      resignDate: person.resignDate || "",
      status: person.status,
      isInternalEmployee: internal,
      costAllocationMode: normalizeCostAllocationMode(alloc?.mode),
      costAllocationRemainderToPrimary: alloc?.remainderToPrimary !== false,
      costAllocationEffectiveFrom:
        alloc?.effectiveFrom
        || (alloc?.shares?.length
          ? new Date().toISOString().slice(0, 7)
          : ''),
      costAllocationShares: alloc?.shares
        ? alloc.shares.map((s) => ({ ...s }))
        : [],
      costAllocationMonthOverrides: alloc?.monthOverrides
        ? alloc.monthOverrides.map((m) => ({
          yearMonth: m.yearMonth,
          mode: normalizeCostAllocationMode(m.mode ?? alloc?.mode),
          shares: m.shares.map((s) => ({ ...s })),
        }))
        : [],
    });
    setDialogOpen(true);
  };

  // 更新薪资字段
  const updateSalary = (field: keyof SalaryStructure, value: string | number) => {
    setForm((prev) => ({
      ...prev,
      salary: { ...prev.salary, [field]: value },
    }));
  };

  function getFormDutyStatus(resignDate: string): Personnel['status'] {
    const resign = resignDate.trim()
    if (!resign) return 'active'
    const today = new Date().toISOString().slice(0, 10)
    return resign < today ? 'inactive' : 'active'
  }

  const handleSubmit = async () => {
    if (!form.name.trim() || !form.salesUnitId) return;
    const resignDate = form.resignDate.trim();
    const status = getFormDutyStatus(resignDate);
    const isInternal = form.isInternalEmployee !== false
    const {
      socialInsurancePersonal,
      housingFundPersonal,
      costAllocationMode,
      costAllocationRemainderToPrimary,
      costAllocationEffectiveFrom,
      costAllocationShares,
      costAllocationMonthOverrides,
      ...formRest
    } = form
    // 非内部/合作方：不缴纳也不保留社保公积金与固定月薪
    const salary = isInternal
      ? form.salary
      : {
          ...form.salary,
          baseSalary: 0,
          confidentialityFee: 0,
          performance: 0,
          positionAllowance: 0,
        }
    const mode = normalizeCostAllocationMode(costAllocationMode)
    const shares = isInternal
      ? normalizeCostAllocationShares(costAllocationShares, mode)
      : []
    const effectiveFrom = String(costAllocationEffectiveFrom || '').slice(0, 7)
    if (isInternal && shares.length > 0) {
      const reason = getCostAllocationSharesInvalidReason(shares, mode)
      if (reason) {
        alert(reason)
        return
      }
      if (mode === 'fixedAmount') {
        const estimate = getFixedCostTotalForAllocation({
          baseSalary: Number(salary.baseSalary) || 0,
          confidentialityFee: Number(salary.confidentialityFee) || 0,
          performance: Number(salary.performance) || 0,
          positionAllowance: Number(salary.positionAllowance) || 0,
          leaveDeduction: 0,
          socialInsurance: Number(form.socialInsurance) || 0,
          housingFund: Number(form.housingFund) || 0,
        })
        const remainderToPrimary = costAllocationRemainderToPrimary !== false
        const fixedReason = validateFixedAmountSharesAgainstTotal(
          shares,
          estimate,
          remainderToPrimary,
        )
        if (fixedReason) {
          alert(fixedReason)
          return
        }
      }
    }
    if (isInternal && shares.length > 0 && !/^\d{4}-\d{2}$/.test(effectiveFrom)) {
      alert('请填写成本分摊的生效月份')
      return
    }
    const monthOverrides = isInternal
      ? (costAllocationMonthOverrides || [])
        .map((m) => {
          const mMode = normalizeCostAllocationMode(m.mode ?? mode)
          return {
            yearMonth: String(m.yearMonth || '').slice(0, 7),
            mode: mMode,
            shares: normalizeCostAllocationShares(m.shares, mMode),
          }
        })
        .filter((m) => m.yearMonth && isValidCostAllocationShares(m.shares, m.mode))
      : []
    const remainderToPrimary = costAllocationRemainderToPrimary !== false
    const fixedEstimate = getFixedCostTotalForAllocation({
      baseSalary: Number(salary.baseSalary) || 0,
      confidentialityFee: Number(salary.confidentialityFee) || 0,
      performance: Number(salary.performance) || 0,
      positionAllowance: Number(salary.positionAllowance) || 0,
      leaveDeduction: 0,
      socialInsurance: Number(form.socialInsurance) || 0,
      housingFund: Number(form.housingFund) || 0,
    })
    for (const m of costAllocationMonthOverrides || []) {
      const mMode = normalizeCostAllocationMode(m.mode ?? mode)
      const normalized = normalizeCostAllocationShares(m.shares, mMode)
      if (
        String(m.yearMonth || '').slice(0, 7)
        && normalized.length > 0
        && !isValidCostAllocationShares(normalized, mMode)
      ) {
        const reason = getCostAllocationSharesInvalidReason(normalized, mMode)
        alert(`月度分摊 ${m.yearMonth}：${reason || '配置无效'}`)
        return
      }
      if (mMode === 'fixedAmount' && normalized.length > 0) {
        const fixedReason = validateFixedAmountSharesAgainstTotal(
          normalized,
          fixedEstimate,
          remainderToPrimary,
        )
        if (fixedReason) {
          alert(`月度分摊 ${m.yearMonth}：${fixedReason}`)
          return
        }
      }
    }
    const costAllocation = isInternal && (shares.length > 0 || monthOverrides.length > 0)
      ? {
        mode,
        remainderToPrimary:
          mode === 'fixedAmount' ? remainderToPrimary : undefined,
        effectiveFrom: shares.length > 0 ? effectiveFrom : undefined,
        shares: shares.length > 0 ? shares : undefined,
        monthOverrides: monthOverrides.length > 0 ? monthOverrides : undefined,
      }
      : null
    const prevSpecial = editingPerson?.taxProfile?.special
    const taxProfile = {
      personnelId: editingPerson?.id || '',
      special: prevSpecial && typeof prevSpecial === 'object' ? prevSpecial : {},
      socialInsurancePersonal: isInternal ? (Number(socialInsurancePersonal) || 0) : 0,
      housingFundPersonal: isInternal ? (Number(housingFundPersonal) || 0) : 0,
      updatedAt: new Date().toISOString(),
    }
    // 显式传 null，服务端才能清空离职日（undefined 会被 JSON 省略并保留旧值）
    const data = {
      ...formRest,
      salary,
      socialInsurance: isInternal ? (Number(form.socialInsurance) || 0) : 0,
      housingFund: isInternal ? (Number(form.housingFund) || 0) : 0,
      resignDate: resignDate ? resignDate : null,
      status,
      taxProfile,
      costAllocation,
    } as typeof formRest & {
      resignDate: string | null
      taxProfile: typeof taxProfile
      costAllocation: typeof costAllocation
    }
    try {
      if (editingPerson) {
        // costAllocation 传 null 清空服务端 JSON（undefined 会被省略）
        await updatePersonnel(
          editingPerson.id,
          data as Parameters<typeof updatePersonnel>[1],
        );
      } else {
        await addPersonnel(data as Omit<Personnel, 'id'>);
      }
      setDialogOpen(false);
    } catch (error: any) {
      alert("操作失败: " + (error.message || "未知错误"));
    }
  };

  const handleDelete = async () => {
    if (deleteId) {
      try {
        await deletePersonnel(deleteId);
        setDeleteId(null);
      } catch (error: any) {
        alert("删除失败: " + (error.message || "未知错误"));
      }
    }
  };

  function openMergeDialog(preferKeepId?: string, preferRemoveId?: string) {
    if (preferKeepId || preferRemoveId) {
      setMergeKeepId(preferKeepId || "");
      setMergeRemoveId(preferRemoveId || "");
      setMergeOpen(true);
      return;
    }
    // 从「去合并」进入：仅一对同名时自动预选（销售额高的保留）
    if (duplicateGroups.length === 1 && duplicateGroups[0].people.length === 2) {
      const [keep, remove] = duplicateGroups[0].people;
      setMergeKeepId(keep.id);
      setMergeRemoveId(remove.id);
    } else {
      setMergeKeepId("");
      setMergeRemoveId("");
    }
    setMergeOpen(true);
  }

  /** 选中某一组同名：默认销售额高的保留，另一条删除；多于 2 人只预填保留 */
  function selectDuplicateGroup(people: Personnel[]) {
    if (people.length < 2) return;
    setMergeKeepId(people[0].id);
    setMergeRemoveId(people.length === 2 ? people[1].id : "");
  }

  function openMergeForPerson(person: Personnel) {
    const name = (person.name || "").trim();
    const others = personnel.filter(
      (p) => p.id !== person.id && (p.name || "").trim() === name,
    );
    // 默认保留当前点的这条，另一条作被合并（若同名多人则留给用户再选）
    setMergeKeepId(person.id);
    setMergeRemoveId(others.length === 1 ? others[0].id : "");
    setMergeOpen(true);
  }

  function openTransfer(person: Personnel) {
    const fresh = personnel.find((p) => p.id === person.id) || person;
    setTransferPerson(fresh);
    setTransferUnitId("");
    setTransferDate(new Date().toISOString().slice(0, 10));
    setTransferRemark("");
  }

  const transferAssignmentRows = useMemo(() => {
    if (!transferPerson?.unitAssignments?.length) return [];
    return [...transferPerson.unitAssignments].sort((a, b) =>
      a.startDate.localeCompare(b.startDate),
    );
  }, [transferPerson]);

  async function handleTransfer() {
    if (!transferPerson) return;
    if (!transferUnitId) {
      alert("请选择目标部门");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(transferDate)) {
      alert("请填写调动生效日");
      return;
    }
    if (transferUnitId === transferPerson.salesUnitId) {
      alert("目标部门与当前所属单位相同");
      return;
    }
    const fromName = getUnitName(transferPerson.salesUnitId);
    const toName = getUnitName(transferUnitId);
    if (
      !confirm(
        `确认将「${transferPerson.name}」于 ${transferDate} 从「${fromName}」转到「${toName}」？\n\n`
        + "调动日前的业绩与人力成本仍归原部门；从调动日起归新部门。",
      )
    ) {
      return;
    }
    setTransferring(true);
    try {
      const updated = await transferPersonnel(transferPerson.id, {
        salesUnitId: transferUnitId,
        effectiveDate: transferDate,
        remark: transferRemark.trim() || undefined,
      });
      setTransferPerson(updated);
      setTransferUnitId("");
      setTransferRemark("");
      setTransferDate(new Date().toISOString().slice(0, 10));
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "转岗失败");
    } finally {
      setTransferring(false);
    }
  }

  async function handleReconcileUnitData() {
    if (
      !window.confirm(
        "将清洗调岗/归属时间轴：\n"
          + "· 删除与人事单位不一致的「至今」段\n"
          + "· 截断重叠时间段\n"
          + "· 补全与人事一致的当前归属段\n\n"
          + "不会修改销售记录。是否继续？",
      )
    ) {
      return;
    }
    setReconcilingUnits(true);
    try {
      const report = await personnelApi.reconcileUnitData();
      await refreshAll();
      alert(
        `${report.message}\n\n`
          + `重叠截断：${report.overlapFixed} 条\n`
          + `删除错误调岗段：${report.assignmentsDeleted} 条\n`
          + `补全/重建归属段：${report.assignmentFixed} 条`
          + (report.remainingIssues.length > 0
            ? `\n\n仍须人工检查：\n${report.remainingIssues.join('\n')}`
            : ''),
      );
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "清洗失败");
    } finally {
      setReconcilingUnits(false);
    }
  }

  function openEditAssignment(row: PersonnelUnitAssignment) {
    setEditingAssignment(row);
    setEditAssignmentUnitId(row.salesUnitId);
    setEditAssignmentStart(String(row.startDate || "").slice(0, 10));
    setEditAssignmentEnd(row.endDate ? String(row.endDate).slice(0, 10) : "");
    setEditAssignmentRemark(row.remark || "");
  }

  async function handleSaveAssignment() {
    if (!transferPerson || !editingAssignment) return;
    if (!editAssignmentUnitId) {
      alert("请选择归属单位");
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(editAssignmentStart)) {
      alert("请填写有效的开始日");
      return;
    }
    if (editAssignmentEnd && editAssignmentEnd <= editAssignmentStart) {
      alert("结束日须晚于开始日");
      return;
    }
    setSavingAssignment(true);
    try {
      const updated = await personnelApi.updateAssignment(
        transferPerson.id,
        editingAssignment.id,
        {
          salesUnitId: editAssignmentUnitId,
          startDate: editAssignmentStart,
          endDate: editAssignmentEnd || null,
          remark: editAssignmentRemark.trim() || undefined,
        },
      );
      setTransferPerson(updated);
      setEditingAssignment(null);
      await refreshAll();
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSavingAssignment(false);
    }
  }

  async function handleDeleteAssignment(assignmentId: string) {
    if (!transferPerson) return;
    const row = transferPerson.unitAssignments?.find((a) => a.id === assignmentId);
    if (
      !window.confirm(
        `确认删除这条归属记录？\n${getUnitName(row?.salesUnitId || "")} · `
          + `${formatDate(row?.startDate || "")} → `
          + `${row?.endDate ? formatDate(row.endDate) : "至今"}`,
      )
    ) {
      return;
    }
    setTransferring(true);
    try {
      const updated = await personnelApi.deleteAssignment(
        transferPerson.id,
        assignmentId,
      );
      setTransferPerson(updated);
      await refreshAll();
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "删除失败");
    } finally {
      setTransferring(false);
    }
  }

  async function loadUnitDiagnosis(
    name = diagnosisName,
    month = diagnosisMonth,
    onlyIssues = diagnosisOnlyIssues,
  ) {
    setDiagnosisLoading(true);
    try {
      const result = await personnelApi.unitDiagnosis({
        name: name.trim() || undefined,
        yearMonth: month,
        onlyIssues,
      });
      setDiagnosisResult(result);
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "加载诊断失败");
    } finally {
      setDiagnosisLoading(false);
    }
  }

  function openUnitDiagnosis(name?: string) {
    const nextName = name ?? diagnosisName;
    if (name !== undefined) setDiagnosisName(name);
    setDiagnosisOpen(true);
    void loadUnitDiagnosis(nextName, diagnosisMonth, diagnosisOnlyIssues);
  }

  async function handleMerge() {
    if (!mergeKeepId || !mergeRemoveId) {
      alert("请选择保留人员与被合并人员");
      return;
    }
    if (mergeKeepId === mergeRemoveId) {
      alert("保留人员与被合并人员不能相同");
      return;
    }
    const keep = personnel.find((p) => p.id === mergeKeepId);
    const remove = personnel.find((p) => p.id === mergeRemoveId);
    if (!keep || !remove) return;
    if (
      !confirm(
        `确认将「${remove.name}」（${remove.position || "无职位"}）合并到「${keep.name}」（${keep.position || "无职位"}）？\n\n`
        + `会迁移销售/提成等到保留人，然后删除被合并人员。冲突项保留「${keep.name}」侧。此操作不可撤销。`,
      )
    ) {
      return;
    }
    setMerging(true);
    try {
      const result = await mergePersonnel(mergeKeepId, mergeRemoveId);
      const s = result.stats;
      alert(
        `${result.message}\n`
        + `销售 ${s.sales} 条；提成迁入 ${s.commissionsMoved}`
        + (s.commissionsDropped ? `（冲突丢弃 ${s.commissionsDropped}）` : "")
        + `；调整迁入 ${s.adjustmentsMoved}`
        + (s.adjustmentsDropped ? `（冲突丢弃 ${s.adjustmentsDropped}）` : "")
        + (s.hrRelinked ? "；人事档案已改挂保留人" : "")
        + (s.hrDropped ? "；重复人事档案已删" : "")
        + (s.fieldsFilled.length ? `；补全：${s.fieldsFilled.join("、")}` : ""),
      );
      setMergeOpen(false);
      setMergeKeepId("");
      setMergeRemoveId("");
    } catch (error: any) {
      alert("合并失败: " + (error.message || "未知错误"));
    } finally {
      setMerging(false);
    }
  }

  const showActions = canEditPersonnel || datesOnly;

  const mergeKeepPerson = personnel.find((p) => p.id === mergeKeepId) || null;
  const mergeRemovePerson = personnel.find((p) => p.id === mergeRemoveId) || null;

  // 薪资明细计算（按月度）
  const salaryDetail = useMemo(() => {
    if (!salaryDetailPerson) return null;
    const adj = monthlyAdjustments.find(
      (a) => a.personnelId === salaryDetailPerson.id && a.yearMonth === salaryDetailMonth
    );
    return calculateMonthlySalary(
      salaryDetailPerson,
      salesRecords,
      products,
      salaryDetailMonth,
      adj,
      productPersonCommissions,
      teamMgmtContext,
      undefined,
      { allPersonnel: personnel },
    );
  }, [salaryDetailPerson, salaryDetailMonth, salesRecords, products, monthlyAdjustments, productPersonCommissions, teamMgmtContext, personnel]);

  const internalSalesPartnerSources = useMemo(() => {
    if (!salaryDetailPerson) return [];
    return personnel.filter(
      (p) =>
        p.id !== salaryDetailPerson.id
        && getInternalSalesRecipientId(p, false) === salaryDetailPerson.id
        && (p.salary.internalSalesCommissionRate || 0) > 0,
    );
  }, [salaryDetailPerson, personnel]);

  // 月度销售额（含订单分业绩）
  const monthlyPersonnelSales = useMemo(() => {
    if (!salaryDetailPerson) return 0;
    return getPersonalSales(
      salaryDetailPerson.id,
      filterByMonth(salesRecords, salaryDetailMonth),
      salaryDetailPerson.name,
    );
  }, [salaryDetailPerson, salaryDetailMonth, salesRecords]);

  return (
    <div>
      <PageHeader
        title="人员管理"
        description="管理各销售单位人员信息、入离职时间、薪资结构与销售业绩"
        action={
          showActions && !isReadOnly && (
            <div className="flex flex-wrap gap-2">
              {isSuperadmin && (
                <>
                  <Button
                    variant="outline"
                    disabled={diagnosisLoading}
                    onClick={() => openUnitDiagnosis()}
                  >
                    <Stethoscope className={`mr-2 h-4 w-4 ${diagnosisLoading ? "animate-pulse" : ""}`} />
                    查看归属诊断
                  </Button>
                  <Button
                    variant="outline"
                    disabled={reconcilingUnits}
                    onClick={() => void handleReconcileUnitData()}
                  >
                    <RefreshCw className={`mr-2 h-4 w-4 ${reconcilingUnits ? "animate-spin" : ""}`} />
                    {reconcilingUnits ? "清洗中…" : "清洗调岗记录"}
                  </Button>
                </>
              )}
              <Button variant="outline" onClick={() => openMergeDialog()}>
                <Merge className="mr-2 h-4 w-4" />
                合并人员
              </Button>
              {canEditPersonnel && !isReadOnly && (
                <>
                  <Button variant="outline" onClick={() => setBatchImportOpen(true)}>
                    <FileUp className="mr-2 h-4 w-4" />
                    表格导入
                  </Button>
                  <Button
                    variant="outline"
                    disabled={filteredPersonnel.length === 0}
                    onClick={() => setBatchHireOpen(true)}
                  >
                    <CalendarRange className="mr-2 h-4 w-4" />
                    批量改入职
                  </Button>
                </>
              )}
              <Button onClick={openAdd}>
                <Plus className="mr-2 h-4 w-4" />
                新增人员
              </Button>
            </div>
          )
        }
      />

      {duplicatePersonCount > 0 && canEditPersonnel && !isReadOnly && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
          <span>
            检测到 {duplicateNameSet.size} 个同名、共 {duplicatePersonCount} 条人员，可能是重复录入
            {duplicateGroups.length > 0 && (
              <>
                ：
                {duplicateGroups.map((g, idx) => (
                  <span key={g.name}>
                    {idx > 0 ? "；" : ""}
                    <button
                      type="button"
                      className="font-medium underline underline-offset-2 hover:text-amber-700"
                      onClick={() => {
                        selectDuplicateGroup(g.people);
                        setMergeOpen(true);
                      }}
                    >
                      {g.name}（{g.people.length} 条）
                    </button>
                  </span>
                ))}
              </>
            )}
            。
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-7 border-amber-300 bg-white"
            onClick={() => openMergeDialog()}
          >
            <Merge className="mr-1 h-3.5 w-3.5" />
            去合并
          </Button>
        </div>
      )}

      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="搜索姓名或职位..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-10"
          />
        </div>
        <Select value={filterUnit} onValueChange={setFilterUnit}>
          <SelectTrigger className="w-48">
            <SelectValue placeholder="筛选单位" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部单位</SelectItem>
            {salesUnits.map((u) => (
              <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={filterStatus}
          onValueChange={(v) => setFilterStatus(v as "all" | "active" | "inactive")}
        >
          <SelectTrigger className="w-32">
            <SelectValue placeholder="在职状态" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="active">在职</SelectItem>
            <SelectItem value="inactive">离职</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={filterInternal}
          onValueChange={(v) => setFilterInternal(v as "all" | "internal" | "external")}
        >
          <SelectTrigger className="w-36">
            <SelectValue placeholder="内部/合作" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部人员</SelectItem>
            <SelectItem value="internal">内部员工</SelectItem>
            <SelectItem value="external">非内部人员</SelectItem>
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant={filterCostAllocation ? "default" : "outline"}
          size="sm"
          className={
            filterCostAllocation
              ? "h-9 border-sky-500 bg-sky-600 hover:bg-sky-700"
              : "h-9 border-sky-300 text-sky-800 hover:bg-sky-50"
          }
          onClick={() => setFilterCostAllocation((prev) => !prev)}
          title={`按 ${costAllocationViewYm} 有效分摊配置筛选`}
        >
          {filterCostAllocation ? "仅看已分摊 ✓" : "仅看已分摊"}
        </Button>
        <Button
          type="button"
          variant={filterCommission === "missing" ? "default" : "outline"}
          size="sm"
          className={
            filterCommission === "missing"
              ? "h-9 border-amber-500 bg-amber-500 hover:bg-amber-600"
              : "h-9 border-amber-400 text-amber-900 hover:bg-amber-50"
          }
          onClick={() =>
            setFilterCommission((prev) => (prev === "missing" ? "all" : "missing"))
          }
        >
          <AlertTriangle className="mr-1 h-3.5 w-3.5" />
          {filterCommission === "missing"
            ? "显示全部人员"
            : `未配提成清单${missingCommissionPersonCount > 0 ? `（${missingCommissionPersonCount}人）` : ""}`}
        </Button>
        <div className="flex items-center gap-1.5">
          <CalendarRange className="h-4 w-4 text-muted-foreground" />
          <Select value={salesRange} onValueChange={(v) => setSalesRange(v as SalesRange)}>
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="year">本年度</SelectItem>
              <SelectItem value="quarter">本季度</SelectItem>
              <SelectItem value="month">本月</SelectItem>
              <SelectItem value="all">全部时间</SelectItem>
              <SelectItem value="custom">自定义</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {salesRange === "custom" && (
          <div className="flex items-center gap-1.5">
            <Input
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="w-36 h-9"
            />
            <span className="text-muted-foreground text-sm">至</span>
            <Input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="w-36 h-9"
            />
          </div>
        )}
        <Badge variant="secondary">共 {filteredPersonnel.length} 人</Badge>
      </div>

      {filterCommission === "missing" ? (
        <Card className="mb-4 border-amber-300 bg-amber-50/50">
          <CardContent className="p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-amber-950">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <span className="font-medium">未配提成清单</span>
                <span className="text-sm text-amber-800/80">
                  {filteredPersonnel.length} 人 · {filteredPersonnel.reduce(
                    (n, p) => n + (commissionStatusByPersonId[p.id]?.missingCount || 0),
                    0,
                  )} 个产品待配
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
                onClick={() => setFilterCommission("all")}
              >
                返回全部人员
              </Button>
            </div>
            {filteredPersonnel.length === 0 ? (
              <div className="rounded-md border border-dashed border-amber-200 bg-white/70 px-3 py-6 text-center text-sm text-muted-foreground">
                {payrollScopeUnitIds.length === 0
                  ? "尚未设置工资核算纳入单位，暂无待配提成人员。请先到「工资核算」勾选并保存纳入单位。"
                  : "当前单位/搜索条件下，纳入核算单位中没有未配提成的人"}
              </div>
            ) : (
              <div className="space-y-2">
                {displayedPersonnel.map((person) => {
                  const st = commissionStatusByPersonId[person.id]
                  const names = st?.missingNames || []
                  return (
                    <div
                      key={person.id}
                      className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-white p-3 sm:flex-row sm:items-center"
                    >
                      <div className="min-w-[140px] max-w-[180px] shrink-0">
                        <div
                          className="truncate font-medium text-foreground"
                          title={person.name}
                        >
                          {formatDisplayPersonName(person.name, {
                            stripDistributionPrefix: isDistributionPosition(person.position),
                          })}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {getUnitName(person.salesUnitId)} · {person.position || "-"}
                        </div>
                      </div>
                      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                        <span className="mr-1 self-center text-xs text-muted-foreground">未配产品：</span>
                        {names.map((name) => (
                          <Badge
                            key={`${person.id}-${name}`}
                            className="border border-red-200 bg-red-50 font-normal text-red-700 hover:bg-red-50"
                          >
                            {name}
                          </Badge>
                        ))}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        className="h-8 shrink-0 bg-amber-500 hover:bg-amber-600"
                        onClick={() => {
                          setCommissionProductId(null);
                          setCommissionPerson(person);
                        }}
                      >
                        <Percent className="mr-1 h-3.5 w-3.5" />
                        去配置
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          {missingCommissionPersonCount > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
              <span>
                有 <strong>{missingCommissionPersonCount}</strong> 人、共{" "}
                <strong>{missingCommissionProductCount}</strong>{" "}
                个「人员×产品」未配个人提成
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 border-amber-400 text-amber-900 hover:bg-amber-100"
                onClick={() => setFilterCommission("missing")}
              >
                一键查看清单
              </Button>
            </div>
          )}
          <div className="mb-4 rounded-lg border border-violet-200 bg-violet-50/70 px-3 py-2 text-sm text-violet-900">
            <span className="font-medium">个人提成怎么配：</span>
            仅「工资核算」已纳入的单位需要配销售提成；未纳入单位不提示。
            点「未配提成清单」可看到待配产品，再到「提成配置」按产品设置。
            团队管理提成请到成本管理。
            {payrollScopeUnitIds.length === 0 && (
              <span className="mt-1 block text-amber-800">
                当前尚未保存工资核算纳入名单，暂不提示未配提成。请先到工资核算勾选并保存纳入单位。
              </span>
            )}
          </div>
        </>
      )}

      {/* Table：清单模式下隐藏，避免和未配清单重复 */}
      {filterCommission !== "missing" && (
      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>姓名</TableHead>
                  <TableHead className="min-w-[160px]">人事单位 / 成本承担</TableHead>
                  <TableHead>职位</TableHead>
                  <TableHead className="text-right">底薪</TableHead>
                  <TableHead className="text-right">固定月薪</TableHead>
                  <TableHead className="text-right">
                    <button
                      type="button"
                      className="ml-auto flex flex-col items-end gap-0.5 rounded px-1 py-0.5 hover:bg-muted/80"
                      onClick={handleToggleSalesSort}
                      title="点击按销售总额排序"
                    >
                      <span className="inline-flex items-center gap-1 font-medium">
                        销售总额
                        {salesSortOrder === "desc" ? (
                          <ArrowDown className="h-3.5 w-3.5 text-blue-600" />
                        ) : salesSortOrder === "asc" ? (
                          <ArrowUp className="h-3.5 w-3.5 text-blue-600" />
                        ) : (
                          <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
                        )}
                      </span>
                      <span className="text-[10px] font-normal text-blue-600">
                        {RANGE_LABELS[salesRange]}
                        {salesRange === "custom" && customStart && customEnd
                          ? `（${customStart} ~ ${customEnd}）`
                          : ""}
                        {salesSortOrder === "desc"
                          ? " · 高→低"
                          : salesSortOrder === "asc"
                            ? " · 低→高"
                            : ""}
                      </span>
                    </button>
                  </TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>入职日期</TableHead>
                  <TableHead>离职日期</TableHead>
                  <TableHead className="min-w-[220px]">个人提成（未配产品）</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayedPersonnel.map((person) => {
                  const sales = getPersonnelSales(person.id);
                  const isInternal = isInternalEmployeePerson(person);
                  const fixed = isInternal ? getFixedSalary(person.salary) : 0;
                  const allocLabel = getPersonCostAllocationLabel(
                    person,
                    costAllocationViewYm,
                    getUnitName,
                  );
                  return (
                    <TableRow
                      key={person.id}
                      className={
                        isInternal
                          ? undefined
                          : 'bg-violet-50/70 hover:bg-violet-100/80'
                      }
                    >
                      <TableCell className="max-w-[200px]">
                        <div className="flex items-center gap-2">
                          <Avatar className="h-8 w-8 shrink-0">
                            <AvatarFallback
                              className={
                                isInternal
                                  ? 'bg-primary/10 text-primary text-xs'
                                  : 'bg-violet-100 text-violet-700 text-xs'
                              }
                            >
                              {formatDisplayPersonName(person.name, {
                                stripDistributionPrefix: isDistributionPosition(person.position),
                              })[0] || person.name[0]}
                            </AvatarFallback>
                          </Avatar>
                          <span
                            className="truncate font-medium"
                            title={person.name}
                          >
                            {formatDisplayPersonName(person.name, {
                              stripDistributionPrefix:
                                isDistributionPosition(person.position)
                                || !isInternal,
                            })}
                          </span>
                          {isExplicitNonInternalEmployee(person) && (
                            <Badge
                              variant="outline"
                              className="shrink-0 border-violet-300 bg-violet-100/80 text-violet-800"
                            >
                              非内部
                            </Badge>
                          )}
                          {!isInternal
                            && !isExplicitNonInternalEmployee(person)
                            && isDistributionPosition(person.position) && (
                            <Badge
                              variant="outline"
                              className="shrink-0 border-sky-300 bg-sky-50 text-sky-800"
                              title="未勾选「内部员工」，工资按仅提成；在编请编辑并开启内部员工"
                            >
                              分销岗
                            </Badge>
                          )}
                          {allocLabel && (
                            <Badge
                              variant="outline"
                              className="shrink-0 cursor-pointer border-sky-300 bg-sky-50 px-1.5 py-0 text-[10px] text-sky-800 hover:bg-sky-100"
                              title={`${allocLabel.summary}（点击编辑分摊）`}
                              onClick={(e) => {
                                e.stopPropagation()
                                if (!canEditPersonnel) {
                                  alert('无人员管理编辑权限，无法调整成本分摊')
                                  return
                                }
                                openEdit(person, { focusCostAllocation: true })
                              }}
                            >
                              {allocLabel.modeLabel}
                            </Badge>
                          )}
                          {duplicateNameSet.has((person.name || "").trim()) && (
                            <Badge
                              variant="outline"
                              className="shrink-0 border-amber-400 text-amber-800"
                            >
                              同名
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="space-y-0.5">
                          <div className="text-sm">{getUnitName(person.salesUnitId)}</div>
                          {allocLabel ? (
                            <button
                              type="button"
                              className="max-w-[220px] truncate text-left text-[11px] text-sky-700 hover:underline"
                              title={allocLabel.summary}
                              onClick={() => {
                                if (!canEditPersonnel) {
                                  alert('无人员管理编辑权限，无法调整成本分摊')
                                  return
                                }
                                openEdit(person, { focusCostAllocation: true })
                              }}
                            >
                              承担：{allocLabel.summary}
                              {allocLabel.hasMonthOverride ? ' · 本月覆盖' : ''}
                            </button>
                          ) : (
                            <div className="text-[11px] text-muted-foreground">承担：同人事单位</div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>{person.position}</TableCell>
                      <TableCell className="text-right text-muted-foreground">
                        {isInternal
                          ? formatCurrency(person.salary.baseSalary)
                          : '—'}
                      </TableCell>
                      <TableCell className="text-right font-medium">
                        {isInternal ? formatCurrency(fixed) : (
                          <span className="text-violet-700">仅提成</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right font-medium text-blue-600">{formatCurrency(sales.total)}</TableCell>
                      <TableCell>
                        <Badge variant={isOnDutyPerson(person) ? "default" : "secondary"}>
                          {isOnDutyPerson(person) ? "在岗" : "离职"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-muted-foreground">{formatDate(person.hireDate)}</TableCell>
                      <TableCell className="text-muted-foreground">{person.resignDate ? formatDate(person.resignDate) : "-"}</TableCell>
                      <TableCell className="min-w-[220px]">
                        {(() => {
                          const st = commissionStatusByPersonId[person.id] || {
                            soldCount: 0,
                            configuredCount: 0,
                            missingCount: 0,
                            missingNames: [] as string[],
                            missingProductIds: [] as string[],
                          }
                          const needWarn = st.missingCount > 0
                          return (
                            <div className="flex flex-col items-start gap-1.5">
                              {needWarn ? (
                                <div className="flex max-w-[280px] flex-wrap gap-1">
                                  {st.missingNames.slice(0, 6).map((name) => (
                                    <Badge
                                      key={name}
                                      className="border border-red-200 bg-red-50 font-normal text-red-700 hover:bg-red-50"
                                    >
                                      {name}
                                    </Badge>
                                  ))}
                                  {st.missingNames.length > 6 ? (
                                    <Badge
                                      variant="secondary"
                                      className="font-normal"
                                    >
                                      +{st.missingNames.length - 6}
                                    </Badge>
                                  ) : null}
                                </div>
                              ) : st.soldCount > 0 ? (
                                <span className="text-xs text-emerald-700">
                                  已配齐 {st.configuredCount} 个产品
                                </span>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  {isSalesBattlePosition(person.position)
                                    ? "暂无关联产品"
                                    : "非销售岗"}
                                </span>
                              )}
                              <Button
                                variant="outline"
                                size="sm"
                                className={
                                  needWarn
                                    ? "h-8 border-amber-400 text-amber-800 hover:bg-amber-50"
                                    : "h-8 border-violet-300 text-violet-700 hover:bg-violet-50"
                                }
                                onClick={() => {
                                  setCommissionProductId(null);
                                  setCommissionPerson(person);
                                }}
                              >
                                <Percent className="mr-1 h-3.5 w-3.5" />
                                {needWarn ? "去配置" : "提成配置"}
                              </Button>
                            </div>
                          )
                        })()}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="icon" title="薪资明细" onClick={() => setSalaryDetailPerson(person)}>
                            <Eye className="h-4 w-4" />
                          </Button>
                          {showActions && !isReadOnly ? (
                            <>
                              {canEditPersonnel
                                && duplicateNameSet.has((person.name || "").trim()) && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  title="合并同名人员"
                                  onClick={() => openMergeForPerson(person)}
                                >
                                  <Merge className="h-4 w-4 text-amber-700" />
                                </Button>
                              )}
                              {canEditPersonnel && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 px-2 text-xs"
                                  title="调岗"
                                  onClick={() => openTransfer(person)}
                                >
                                  调岗
                                </Button>
                              )}
                              {canEditPersonnel && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 px-2 text-xs"
                                  title="试用转正或调薪，按生效日分段"
                                  onClick={() => setPayPerson(person)}
                                >
                                  调整薪酬
                                </Button>
                              )}
                              {canEditPersonnel && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 px-2 text-xs"
                                  title="专项附加扣除与社保公积金个人代扣默认"
                                  onClick={() => setTaxPerson(person)}
                                >
                                  个税扣除
                                </Button>
                              )}
                              <Button variant="ghost" size="icon" onClick={() => openEdit(person)}>
                                <Pencil className="h-4 w-4" />
                              </Button>
                              {canEditPersonnel && (
                                <Button variant="ghost" size="icon" onClick={() => setDeleteId(person.id)}>
                                  <Trash2 className="h-4 w-4 text-destructive" />
                                </Button>
                              )}
                            </>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {displayedPersonnel.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={11} className="text-center py-12 text-muted-foreground">
                      暂无数据
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
      )}

      <MPayPlanDialog
        person={payPerson}
        open={!!payPerson}
        onOpenChange={(open) => {
          if (!open) {
            setPayPerson(null);
            setPayFocusField(null);
          }
        }}
        canEdit={showActions && !isReadOnly && canEditPersonnel}
        focusField={payFocusField}
      />

      <MTaxProfileDialog
        person={taxPerson}
        open={!!taxPerson}
        onOpenChange={(open) => {
          if (!open) setTaxPerson(null);
        }}
      />

      <MPersonProductCommission
        person={commissionPerson}
        open={!!commissionPerson}
        onOpenChange={(open) => {
          if (!open) {
            setCommissionPerson(null);
            setCommissionProductId(null);
          }
        }}
        canEdit={showActions && !isReadOnly && (canEditPersonnel || canEditCost)}
        initialProductId={commissionProductId}
      />

      {/* Add/Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingPerson ? (datesOnly ? "编辑入离职时间" : "编辑人员") : "新增人员"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {/* 组织部只能编辑入离职日期 */}
            {datesOnly ? (
              <>
                <div className="rounded-lg bg-blue-50 p-3 text-sm text-blue-700">
                  组织部模式下仅可编辑入离职日期，其他信息不可修改
                </div>
                <div className="space-y-2">
                  <Label>姓名</Label>
                  <Input value={form.name} disabled />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>入职日期</Label>
                    <Input type="date" value={form.hireDate} onChange={(e) => setForm({ ...form, hireDate: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>离职日期</Label>
                    <div className="flex items-center gap-2">
                      <Input type="date" value={form.resignDate} onChange={(e) => setForm({ ...form, resignDate: e.target.value })} />
                      {form.resignDate ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setForm({ ...form, resignDate: '', status: 'active' })}
                        >
                          清除
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>状态</Label>
                  <Select value={getFormDutyStatus(form.resignDate)} onValueChange={(v) => setForm({ ...form, status: v as Personnel["status"] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">在岗</SelectItem>
                      <SelectItem value="inactive">离职</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>姓名 *</Label>
                    <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="姓名" />
                  </div>
                  <div className="space-y-2">
                    <Label>所属单位 *</Label>
                    {editingPerson ? (
                      <>
                        <Input
                          readOnly
                          value={getUnitName(form.salesUnitId)}
                        />
                        <p className="text-xs text-muted-foreground">
                          调整部门请用行内「调岗」，并填写调动生效日。
                        </p>
                      </>
                    ) : (
                      <Select value={form.salesUnitId} onValueChange={(v) => setForm({ ...form, salesUnitId: v })}>
                        <SelectTrigger><SelectValue placeholder="选择单位" /></SelectTrigger>
                        <SelectContent>
                          {salesUnits.map((u) => (
                            <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>职位</Label>
                    <Input
                      value={form.position}
                      onChange={(e) => {
                        const position = e.target.value
                        setForm((prev) => ({ ...prev, position }))
                      }}
                      placeholder="如：销售经理 / 分销"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>状态</Label>
                    <Select value={getFormDutyStatus(form.resignDate)} onValueChange={(v) => setForm({ ...form, status: v as Personnel["status"] })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="active">在岗</SelectItem>
                        <SelectItem value="inactive">离职</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex items-start justify-between gap-4 rounded-md border border-violet-200 bg-violet-50/40 px-3 py-2.5">
                  <div className="space-y-0.5">
                    <Label htmlFor="is-internal-employee">内部员工</Label>
                    <p className="text-[11px] text-muted-foreground leading-snug">
                      开启：核算底薪、保密费、补贴、绩效、社保公积金与出勤；本单位在编分销也应开启。
                      关闭：工资核算只计提成（仅对外合作方）。
                    </p>
                  </div>
                  <Switch
                    id="is-internal-employee"
                    checked={form.isInternalEmployee}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setForm({ ...form, isInternalEmployee: true })
                        return
                      }
                      // 关闭内部员工：清空底薪/社保/分摊等，只保留提成相关
                      setForm({
                        ...form,
                        isInternalEmployee: false,
                        socialInsurance: 0,
                        housingFund: 0,
                        socialInsurancePersonal: 0,
                        housingFundPersonal: 0,
                        costAllocationMode: 'ratio',
                        costAllocationEffectiveFrom: '',
                        costAllocationShares: [],
                        costAllocationMonthOverrides: [],
                        salary: {
                          ...form.salary,
                          baseSalary: 0,
                          confidentialityFee: 0,
                          performance: 0,
                          positionAllowance: 0,
                        },
                      })
                    }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>手机号</Label>
                    <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="手机号" />
                  </div>
                  <div className="space-y-2">
                    <Label>邮箱</Label>
                    <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="邮箱" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>入职日期</Label>
                    <Input type="date" value={form.hireDate} onChange={(e) => setForm({ ...form, hireDate: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>离职日期</Label>
                    <div className="flex items-center gap-2">
                      <Input type="date" value={form.resignDate} onChange={(e) => setForm({ ...form, resignDate: e.target.value })} />
                      {form.resignDate ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setForm({ ...form, resignDate: '', status: 'active' })}
                        >
                          清除
                        </Button>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">可点「清除」去掉离职日；离职日已过显示离职，未来日期仍为在岗</p>
                  </div>
                </div>

                {/* 薪资结构 */}
                <div className="space-y-3 rounded-lg border p-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold">薪资结构</h4>
                    {form.isInternalEmployee ? (
                      <Badge variant="secondary">
                        固定月薪：{formatCurrency(getFixedSalary(form.salary))}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="border-violet-200 text-violet-700">
                        合作方 · 仅提成
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {form.isInternalEmployee
                      ? '月薪 = 底薪 + 保密费 + 绩效 + 岗位补贴 + 管理提成 + 个人提成（提成根据销售业绩动态计算）。保密费不受考勤影响；试用转正、调薪请用列表「调整薪酬」并填写生效日，否则会改掉历史月份成本。'
                      : '非内部员工（合作方）只核算提成，不发底薪/绩效/补贴，也不缴纳社保公积金。'}
                  </p>

                  {form.isInternalEmployee && (
                    <>
                      {/* 底薪 / 保密费 */}
                      <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-1">
                          <Label className="text-xs">底薪 (¥)</Label>
                          <Input type="number" value={form.salary.baseSalary} onChange={(e) => updateSalary("baseSalary", Number(e.target.value))} placeholder="0" />
                          <p className="text-[10px] text-muted-foreground">受出勤影响</p>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">保密费 (¥)</Label>
                          <Input
                            type="number"
                            value={form.salary.confidentialityFee ?? 0}
                            onChange={(e) => updateSalary('confidentialityFee', Number(e.target.value))}
                            placeholder="0"
                          />
                          <p className="text-[10px] text-muted-foreground">不受考勤影响，按月全额</p>
                        </div>
                      </div>

                      {/* 绩效 */}
                      <div className="space-y-2 rounded-md bg-muted/30 p-3">
                        <div className="flex items-center gap-2">
                          <Badge className="bg-blue-100 text-blue-700">绩效</Badge>
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-1">
                            <Label className="text-xs">绩效金额 (¥)</Label>
                            <Input type="number" value={form.salary.performance} onChange={(e) => updateSalary("performance", Number(e.target.value))} placeholder="0" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">发放条件</Label>
                            <Input value={form.salary.performanceCondition} onChange={(e) => updateSalary("performanceCondition", e.target.value)} placeholder="如：完成月度销售目标80%以上发放" />
                          </div>
                        </div>
                      </div>

                      {/* 岗位补贴 */}
                      <div className="space-y-2 rounded-md bg-muted/30 p-3">
                        <div className="flex items-center gap-2">
                          <Badge className="bg-purple-100 text-purple-700">岗位补贴</Badge>
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-1">
                            <Label className="text-xs">补贴金额 (¥)</Label>
                            <Input type="number" value={form.salary.positionAllowance} onChange={(e) => updateSalary("positionAllowance", Number(e.target.value))} placeholder="0" />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">发放条件</Label>
                            <Input value={form.salary.positionAllowanceCondition} onChange={(e) => updateSalary("positionAllowanceCondition", e.target.value)} placeholder="如：管理岗位或特定职级发放" />
                          </div>
                        </div>
                      </div>
                    </>
                  )}

                  {/* 提成默认（无产品级配置时使用） */}
                  <div className="space-y-2 rounded-md bg-muted/30 p-3">
                    <div className="flex items-center gap-2">
                      <Badge className="bg-orange-100 text-orange-700">提成默认</Badge>
                      <span className="text-xs text-muted-foreground">产品级未配置时使用；内部销售不计业绩</span>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <Label className="text-xs">个人/分销提成 (%)</Label>
                        <Input
                          type="number"
                          step="0.1"
                          value={form.salary.personalCommissionRate}
                          onChange={(e) => updateSalary('personalCommissionRate', Number(e.target.value))}
                          placeholder="如：25"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">内部销售提成 (%)</Label>
                        <Input
                          type="number"
                          step="0.1"
                          value={form.salary.internalSalesCommissionRate}
                          onChange={(e) =>
                            updateSalary('internalSalesCommissionRate', Number(e.target.value))
                          }
                          placeholder="如：5"
                        />
                      </div>
                    </div>
                    {(form.salary.internalSalesCommissionRate || 0) > 0 && (
                      <div className="space-y-1">
                        <Label className="text-xs">内部销售受益人</Label>
                        <Select
                          value={form.salary.internalSalesCommissionRecipientId || '__self__'}
                          onValueChange={(v) =>
                            updateSalary(
                              'internalSalesCommissionRecipientId',
                              v === '__self__' ? '' : v,
                            )
                          }
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="选择受益人" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__self__">成交人本人</SelectItem>
                            {personnel
                              .filter(
                                (p) =>
                                  p.status === 'active'
                                  && p.salesUnitId === form.salesUnitId
                                  && p.id !== editingPerson?.id,
                              )
                              .map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                  {p.name}
                                  {p.position ? `（${p.position}）` : ''}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                        <p className="text-[10px] text-muted-foreground">
                          仅显示本单位在职同事；固定搭档时选对应内部销售
                        </p>
                      </div>
                    )}
                  </div>

                </div>

                {/* 社保公积金：仅内部员工；合作方不缴纳也不展示 */}
                {form.isInternalEmployee && (
                  <div className="space-y-3 rounded-lg border p-4">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-semibold">社保公积金</h4>
                      <Badge variant="secondary">
                        企业合计：
                        {formatCurrency((form.socialInsurance || 0) + (form.housingFund || 0))}
                        {' · '}
                        个人合计：
                        {formatCurrency(
                          (form.socialInsurancePersonal || 0) + (form.housingFundPersonal || 0),
                        )}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      企业部分计入成本管理；个人部分用于工资代扣，并同步到个税扣除档案与薪酬方案
                    </p>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2 rounded-md bg-red-50/50 p-3">
                        <div className="flex items-center gap-2">
                          <Badge className="bg-red-100 text-red-700">社保 · 企业</Badge>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">企业承担 (¥/月)</Label>
                          <Input
                            type="number"
                            value={form.socialInsurance}
                            onChange={(e) => setForm({
                              ...form,
                              socialInsurance: Number(e.target.value),
                            })}
                            placeholder="0"
                          />
                          <p className="text-[10px] text-muted-foreground">
                            养老、医疗、失业、工伤、生育（企业）
                          </p>
                        </div>
                      </div>
                      <div className="space-y-2 rounded-md bg-rose-50/50 p-3">
                        <div className="flex items-center gap-2">
                          <Badge className="bg-rose-100 text-rose-700">社保 · 个人</Badge>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">个人代扣 (¥/月)</Label>
                          <Input
                            type="number"
                            value={form.socialInsurancePersonal}
                            onChange={(e) => setForm({
                              ...form,
                              socialInsurancePersonal: Number(e.target.value),
                            })}
                            placeholder="0"
                          />
                          <p className="text-[10px] text-muted-foreground">
                            工资核算代扣，默认进个税累计
                          </p>
                        </div>
                      </div>
                      <div className="space-y-2 rounded-md bg-cyan-50/50 p-3">
                        <div className="flex items-center gap-2">
                          <Badge className="bg-cyan-100 text-cyan-700">公积金 · 企业</Badge>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">企业承担 (¥/月)</Label>
                          <Input
                            type="number"
                            value={form.housingFund}
                            onChange={(e) => setForm({
                              ...form,
                              housingFund: Number(e.target.value),
                            })}
                            placeholder="0"
                          />
                          <p className="text-[10px] text-muted-foreground">
                            住房公积金（企业）
                          </p>
                        </div>
                      </div>
                      <div className="space-y-2 rounded-md bg-sky-50/50 p-3">
                        <div className="flex items-center gap-2">
                          <Badge className="bg-sky-100 text-sky-700">公积金 · 个人</Badge>
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">个人代扣 (¥/月)</Label>
                          <Input
                            type="number"
                            value={form.housingFundPersonal}
                            onChange={(e) => setForm({
                              ...form,
                              housingFundPersonal: Number(e.target.value),
                            })}
                            placeholder="0"
                          />
                          <p className="text-[10px] text-muted-foreground">
                            工资核算代扣，默认进个税累计
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* 固定成本跨单位分摊：按比例 / 固定金额 */}
                {form.isInternalEmployee && (() => {
                  const mode = normalizeCostAllocationMode(form.costAllocationMode)
                  const isFixed = mode === 'fixedAmount'
                  const remainderToPrimary = form.costAllocationRemainderToPrimary !== false
                  const shareSum = form.costAllocationShares.reduce(
                    (s, r) => s + (isFixed
                      ? (Number(r.amount) || 0)
                      : (Number(r.ratio) || 0)),
                    0,
                  )
                  const fixedCostEstimate = getFixedCostTotalForAllocation({
                    baseSalary: Number(form.salary.baseSalary) || 0,
                    confidentialityFee: Number(form.salary.confidentialityFee) || 0,
                    performance: Number(form.salary.performance) || 0,
                    positionAllowance: Number(form.salary.positionAllowance) || 0,
                    leaveDeduction: 0,
                    socialInsurance: Number(form.socialInsurance) || 0,
                    housingFund: Number(form.housingFund) || 0,
                  })
                  const normalizedShares = normalizeCostAllocationShares(
                    form.costAllocationShares,
                    mode,
                  )
                  const fixedValid = !isFixed
                    || fixedCostEstimate <= 0.5
                    || !validateFixedAmountSharesAgainstTotal(
                      normalizedShares,
                      fixedCostEstimate,
                      remainderToPrimary,
                    )
                  const sharesOk =
                    form.costAllocationShares.length === 0
                    || (
                      isValidCostAllocationShares(normalizedShares, mode)
                      && fixedValid
                    )
                  const primaryUnit = salesUnits.find((u) => u.id === form.salesUnitId)
                  const remainderAmt = isFixed
                    && remainderToPrimary
                    && fixedCostEstimate > 0.5
                    && shareSum < fixedCostEstimate - 1
                    ? fixedCostEstimate - shareSum
                    : 0
                  return (
                    <div
                      id="personnel-cost-allocation"
                      className="scroll-mt-4 space-y-3 rounded-lg border border-sky-200 bg-sky-50/30 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-sm font-semibold">成本分摊（多单位）</h4>
                        <Badge
                          variant="outline"
                          className={
                            form.costAllocationShares.length === 0
                              ? 'text-muted-foreground'
                              : sharesOk
                                ? 'border-emerald-300 text-emerald-700'
                                : 'border-red-300 text-red-700'
                          }
                        >
                          {form.costAllocationShares.length === 0
                            ? '未启用 · 按调岗天数'
                            : isFixed
                              ? (
                                  `已配 ¥${shareSum.toFixed(0)}`
                                  + (remainderAmt > 0
                                    ? ` · 归属单位 ¥${remainderAmt.toFixed(0)}`
                                    : '')
                                  + (fixedCostEstimate > 0.5
                                    ? ` / 成本 ¥${fixedCostEstimate.toFixed(0)}`
                                    : '')
                                )
                              : `合计 ${shareSum.toFixed(1)}%`}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-end gap-3">
                        <div className="space-y-1">
                          <Label className="text-xs text-muted-foreground">分摊方式</Label>
                          <div className="inline-flex rounded-md border bg-white p-0.5">
                            <Button
                              type="button"
                              size="sm"
                              variant={mode === 'ratio' ? 'default' : 'ghost'}
                              className="h-8 px-3 text-xs"
                              onClick={() => setForm({
                                ...form,
                                costAllocationMode: 'ratio',
                              })}
                            >
                              按比例
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant={mode === 'fixedAmount' ? 'default' : 'ghost'}
                              className="h-8 px-3 text-xs"
                              onClick={() => setForm({
                                ...form,
                                costAllocationMode: 'fixedAmount',
                                costAllocationRemainderToPrimary: true,
                              })}
                            >
                              固定金额
                            </Button>
                          </div>
                        </div>
                        {isFixed && (
                          <div className="flex items-center gap-2">
                            <Switch
                              id="cost-alloc-remainder-primary"
                              checked={remainderToPrimary}
                              onCheckedChange={(on) => setForm({
                                ...form,
                                costAllocationRemainderToPrimary: on,
                              })}
                            />
                            <Label
                              htmlFor="cost-alloc-remainder-primary"
                              className="text-xs font-normal"
                            >
                              剩余由归属单位
                              {primaryUnit ? `（${primaryUnit.name}）` : ''}
                              承担
                            </Label>
                          </div>
                        )}
                        <div className="space-y-1">
                          <Label className="text-xs">生效月份 *</Label>
                          <Input
                            type="month"
                            className="h-8 w-40"
                            value={form.costAllocationEffectiveFrom}
                            onChange={(e) => setForm({
                              ...form,
                              costAllocationEffectiveFrom: e.target.value,
                            })}
                          />
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        从生效月份（含）起按下方规则分摊；更早月份仍按调岗天数。
                        底薪、保密费、绩效、岗位补贴、社保/公积金企业部分计入各单位；提成仍跟成交单位。
                        {isFixed
                          ? (
                              remainderToPrimary
                                ? ' 固定金额：只填需分摊的单位与金额即可，差额自动进归属单位；无需把归属单位行填 0 或满额。'
                                : ' 固定金额（全额自配）：各行合计须等于人员固定成本；与实际月成本不一致时按配置等比缩放。'
                            )
                          : ' 按比例：至少 1 个单位且合计 100%（成本全在某单位时填该单位 100% 即可）。'}
                        「月度覆盖」可单独改某一个月。
                      </p>
                      <div className="space-y-2">
                        {form.costAllocationShares.map((row, idx) => (
                          <div key={idx} className="flex flex-wrap items-end gap-2">
                            <div className="min-w-[160px] flex-1 space-y-1">
                              <Label className="text-xs">单位</Label>
                              <Select
                                value={row.salesUnitId || undefined}
                                onValueChange={(v) => {
                                  const next = [...form.costAllocationShares]
                                  next[idx] = { ...next[idx], salesUnitId: v }
                                  setForm({ ...form, costAllocationShares: next })
                                }}
                              >
                                <SelectTrigger className="h-9">
                                  <SelectValue placeholder="选择单位" />
                                </SelectTrigger>
                                <SelectContent>
                                  {salesUnits.map((u) => (
                                    <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="w-32 space-y-1">
                              <Label className="text-xs">
                                {isFixed ? '金额 (¥)' : '比例 %'}
                              </Label>
                              <Input
                                type="number"
                                className="h-9"
                                value={isFixed ? (row.amount ?? '') : (row.ratio ?? '')}
                                onChange={(e) => {
                                  const next = [...form.costAllocationShares]
                                  const n = Number(e.target.value)
                                  next[idx] = isFixed
                                    ? { ...next[idx], amount: n, ratio: 0 }
                                    : { ...next[idx], ratio: n, amount: 0 }
                                  setForm({ ...form, costAllocationShares: next })
                                }}
                                placeholder={isFixed ? '3000' : '50'}
                              />
                            </div>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-9 text-red-600"
                              onClick={() => {
                                setForm({
                                  ...form,
                                  costAllocationShares: form.costAllocationShares.filter(
                                    (_, i) => i !== idx,
                                  ),
                                })
                              }}
                            >
                              删除
                            </Button>
                          </div>
                        ))}
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8"
                            onClick={() => {
                              const defaultUnit = isFixed && remainderToPrimary
                                ? (
                                  salesUnits.find((u) => u.id !== form.salesUnitId)?.id
                                  || salesUnits[0]?.id
                                  || ''
                                )
                                : (form.salesUnitId || salesUnits[0]?.id || '')
                              setForm({
                                ...form,
                                costAllocationShares: [
                                  ...form.costAllocationShares,
                                  {
                                    salesUnitId: defaultUnit,
                                    ratio: isFixed ? 0 : 0,
                                    amount: isFixed ? 0 : 0,
                                  },
                                ],
                              })
                            }}
                          >
                            + 添加单位
                          </Button>
                          {form.costAllocationShares.length > 0 && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-8 text-muted-foreground"
                              onClick={() => setForm({
                                ...form,
                                costAllocationShares: [],
                              })}
                            >
                              清空（改回按天）
                            </Button>
                          )}
                        </div>
                      </div>

                      <div className="space-y-2 border-t border-sky-100 pt-3">
                        <div className="flex items-center justify-between">
                          <Label className="text-xs font-medium">月度覆盖（可选）</Label>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs"
                            onClick={() => {
                              const ym = new Date().toISOString().slice(0, 7)
                              const fallbackShares: CostAllocationShare[] = isFixed
                                ? [
                                  {
                                    salesUnitId: form.salesUnitId || '',
                                    amount: fixedCostEstimate > 0 ? fixedCostEstimate : 0,
                                  },
                                ]
                                : [
                                  {
                                    salesUnitId: form.salesUnitId || '',
                                    ratio: 100,
                                  },
                                ]
                              setForm({
                                ...form,
                                costAllocationMonthOverrides: [
                                  ...form.costAllocationMonthOverrides,
                                  {
                                    yearMonth: ym,
                                    mode,
                                    shares: form.costAllocationShares.length >= 1
                                      ? form.costAllocationShares.map((s) => ({ ...s }))
                                      : fallbackShares,
                                  },
                                ],
                              })
                            }}
                          >
                            + 添加月份
                          </Button>
                        </div>
                        {form.costAllocationMonthOverrides.map((mo, mi) => {
                          const moMode = normalizeCostAllocationMode(mo.mode ?? mode)
                          const moFixed = moMode === 'fixedAmount'
                          return (
                          <div
                            key={mi}
                            className="space-y-2 rounded-md border bg-white/80 p-3"
                          >
                            <div className="flex flex-wrap items-end gap-2">
                              <div className="space-y-1">
                                <Label className="text-xs">月份</Label>
                                <Input
                                  type="month"
                                  className="h-8 w-40"
                                  value={mo.yearMonth}
                                  onChange={(e) => {
                                    const next = [...form.costAllocationMonthOverrides]
                                    next[mi] = {
                                      ...next[mi],
                                      yearMonth: e.target.value,
                                    }
                                    setForm({
                                      ...form,
                                      costAllocationMonthOverrides: next,
                                    })
                                  }}
                                />
                              </div>
                              <div className="inline-flex rounded-md border p-0.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={moMode === 'ratio' ? 'secondary' : 'ghost'}
                                  className="h-7 px-2 text-[11px]"
                                  onClick={() => {
                                    const next = [...form.costAllocationMonthOverrides]
                                    next[mi] = { ...next[mi], mode: 'ratio' }
                                    setForm({
                                      ...form,
                                      costAllocationMonthOverrides: next,
                                    })
                                  }}
                                >
                                  比例
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={moMode === 'fixedAmount' ? 'secondary' : 'ghost'}
                                  className="h-7 px-2 text-[11px]"
                                  onClick={() => {
                                    const next = [...form.costAllocationMonthOverrides]
                                    next[mi] = { ...next[mi], mode: 'fixedAmount' }
                                    setForm({
                                      ...form,
                                      costAllocationMonthOverrides: next,
                                    })
                                  }}
                                >
                                  金额
                                </Button>
                              </div>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 text-red-600"
                                onClick={() => {
                                  setForm({
                                    ...form,
                                    costAllocationMonthOverrides:
                                      form.costAllocationMonthOverrides.filter(
                                        (_, i) => i !== mi,
                                      ),
                                  })
                                }}
                              >
                                删除本月
                              </Button>
                            </div>
                            {mo.shares.map((row, si) => (
                              <div key={si} className="flex flex-wrap items-end gap-2">
                                <Select
                                  value={row.salesUnitId || undefined}
                                  onValueChange={(v) => {
                                    const next = [...form.costAllocationMonthOverrides]
                                    const shares = [...next[mi].shares]
                                    shares[si] = { ...shares[si], salesUnitId: v }
                                    next[mi] = { ...next[mi], shares }
                                    setForm({
                                      ...form,
                                      costAllocationMonthOverrides: next,
                                    })
                                  }}
                                >
                                  <SelectTrigger className="h-8 w-44">
                                    <SelectValue placeholder="单位" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {salesUnits.map((u) => (
                                      <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                <Input
                                  type="number"
                                  className="h-8 w-28"
                                  value={moFixed ? (row.amount ?? '') : (row.ratio ?? '')}
                                  onChange={(e) => {
                                    const next = [...form.costAllocationMonthOverrides]
                                    const shares = [...next[mi].shares]
                                    const n = Number(e.target.value)
                                    shares[si] = moFixed
                                      ? { ...shares[si], amount: n, ratio: 0 }
                                      : { ...shares[si], ratio: n, amount: 0 }
                                    next[mi] = { ...next[mi], shares }
                                    setForm({
                                      ...form,
                                      costAllocationMonthOverrides: next,
                                    })
                                  }}
                                />
                                <span className="text-xs text-muted-foreground">
                                  {moFixed ? '元' : '%'}
                                </span>
                              </div>
                            ))}
                          </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })()}
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>取消</Button>
            <Button onClick={handleSubmit}>{editingPerson ? "保存" : "新增"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 薪资明细弹窗 */}
      <Dialog open={!!salaryDetailPerson} onOpenChange={(open) => !open && setSalaryDetailPerson(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between">
              <span>薪资明细 - {salaryDetailPerson?.name}</span>
            </DialogTitle>
          </DialogHeader>
          {salaryDetailPerson && salaryDetail && (() => {
            const isInternal = isInternalEmployeePerson(salaryDetailPerson)
            const si = isInternal ? (salaryDetail.socialInsurance || 0) : 0
            const hf = isInternal ? (salaryDetail.housingFund || 0) : 0
            return (
            <div className="space-y-3 py-2">
              {/* 月份选择器 */}
              <div className="flex items-center gap-2">
                <Label className="text-sm">月份</Label>
                <Input
                  type="month"
                  value={salaryDetailMonth}
                  onChange={(e) => setSalaryDetailMonth(e.target.value)}
                  className="h-8 w-40"
                />
                {!isInternal && (
                  <Badge variant="outline" className="border-violet-200 text-violet-700">
                    合作方 · 仅提成
                  </Badge>
                )}
              </div>

              {/* 月度业绩 */}
              <div className="flex justify-between rounded-md border border-blue-200 bg-blue-50/30 px-3 py-2 text-sm">
                <span className="text-muted-foreground">本月销售额</span>
                <span className="font-medium text-blue-600">{formatCurrency(monthlyPersonnelSales)}</span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-sm">
                {isInternal && (
                  <>
                    <div className="flex justify-between rounded-md border px-3 py-2">
                      <span className="text-muted-foreground">底薪</span>
                      <span className="font-medium">{formatCurrency(salaryDetail.baseSalary)}</span>
                    </div>
                    <div className="flex justify-between rounded-md border px-3 py-2">
                      <span className="text-muted-foreground">保密费</span>
                      <span className="font-medium">{formatCurrency(salaryDetail.confidentialityFee)}</span>
                    </div>
                    <div className="flex justify-between rounded-md border px-3 py-2">
                      <span className="text-muted-foreground">绩效</span>
                      <span className="font-medium">{formatCurrency(salaryDetail.performance)}</span>
                    </div>
                    <div className="flex justify-between rounded-md border px-3 py-2">
                      <span className="text-muted-foreground">岗位补贴</span>
                      <span className="font-medium">{formatCurrency(salaryDetail.positionAllowance)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between rounded-md border px-3 py-2">
                  <span className="text-muted-foreground">管理提成</span>
                  <span className="font-medium text-emerald-600">{formatCurrency(salaryDetail.managementCommission)}</span>
                </div>
                <div className="flex justify-between rounded-md border px-3 py-2">
                  <span className="text-muted-foreground">个人提成</span>
                  <span className="font-medium text-orange-600">{formatCurrency(salaryDetail.personalCommission)}</span>
                </div>
                {salaryDetail.internalSalesCommission > 0 && (
                  <div className="flex justify-between rounded-md border border-sky-200 bg-sky-50/30 px-3 py-2 col-span-2">
                    <div>
                      <span className="text-muted-foreground">内部销售提成</span>
                      {internalSalesPartnerSources.length > 0 && (
                        <p className="text-[10px] text-sky-700 mt-0.5">
                          含搭档：{internalSalesPartnerSources.map((p) => p.name).join('、')}
                        </p>
                      )}
                    </div>
                    <span className="font-medium text-sky-600">
                      {formatCurrency(salaryDetail.internalSalesCommission)}
                    </span>
                  </div>
                )}
                {isInternal && salaryDetail.leaveDeduction > 0 && (
                  <div className="flex justify-between rounded-md border border-red-200 bg-red-50/30 px-3 py-2">
                    <span className="text-muted-foreground">请假扣款</span>
                    <span className="font-medium text-red-600">-{formatCurrency(salaryDetail.leaveDeduction)}</span>
                  </div>
                )}
                {salaryDetail.otherBonus > 0 && (
                  <div className="flex justify-between rounded-md border border-amber-200 bg-amber-50/30 px-3 py-2">
                    <span className="text-muted-foreground">其他加项</span>
                    <span className="font-medium text-amber-600">+{formatCurrency(salaryDetail.otherBonus)}</span>
                  </div>
                )}
                {salaryDetail.otherDeduction > 0 && (
                  <div className="flex justify-between rounded-md border border-red-200 bg-red-50/30 px-3 py-2">
                    <span className="text-muted-foreground">其他减项</span>
                    <span className="font-medium text-red-600">-{formatCurrency(salaryDetail.otherDeduction)}</span>
                  </div>
                )}
                <div className={`flex justify-between rounded-md border px-3 py-2 ${isInternal ? '' : 'col-span-2'}`}>
                  <span className="text-muted-foreground">{isInternal ? '实际月薪' : '提成合计'}</span>
                  <span className="font-bold text-blue-600">{formatCurrency(salaryDetail.total)}</span>
                </div>
              </div>

              {isInternal && (
                <>
                  {/* 社保公积金 */}
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <div className="flex justify-between rounded-md border border-red-200 bg-red-50/30 px-3 py-2">
                      <span className="text-muted-foreground">社保（企业承担）</span>
                      <span className="font-medium text-red-600">{formatCurrency(si)}</span>
                    </div>
                    <div className="flex justify-between rounded-md border border-cyan-200 bg-cyan-50/30 px-3 py-2">
                      <span className="text-muted-foreground">公积金（企业承担）</span>
                      <span className="font-medium text-cyan-600">{formatCurrency(hf)}</span>
                    </div>
                  </div>

                  <div className="flex justify-between rounded-lg bg-primary/5 px-4 py-3">
                    <span className="font-semibold">总人力成本（薪资+社保+公积金）</span>
                    <span className="text-lg font-bold text-primary">
                      {formatCurrency(salaryDetail.total + si + hf)}
                    </span>
                  </div>

                  {/* 时薪参考：月出勤系数 21.75×7.5 */}
                  <div className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
                    时薪参考：底薪 / {MONTHLY_STANDARD_HOURS}（21.75×7.5） ={' '}
                    {formatCurrency(salaryDetailPerson.salary.baseSalary / MONTHLY_STANDARD_HOURS)} / 小时
                  </div>
                </>
              )}

              {!isInternal && (
                <div className="flex justify-between rounded-lg bg-primary/5 px-4 py-3">
                  <span className="font-semibold">人力成本（仅提成）</span>
                  <span className="text-lg font-bold text-primary">
                    {formatCurrency(salaryDetail.total)}
                  </span>
                </div>
              )}

              {/* 条件说明 */}
              <div className="space-y-1.5 rounded-md border p-3">
                <p className="text-xs font-medium text-muted-foreground">条件说明：</p>
                {isInternal && salaryDetailPerson.salary.performanceCondition && (
                  <p className="text-xs">· 绩效：{salaryDetailPerson.salary.performanceCondition}</p>
                )}
                {isInternal && salaryDetailPerson.salary.positionAllowanceCondition && (
                  <p className="text-xs">· 岗位补贴：{salaryDetailPerson.salary.positionAllowanceCondition}</p>
                )}
                {salaryDetailPerson.salary.managementCommissionCondition && (
                  <p className="text-xs">· 管理提成：{salaryDetailPerson.salary.managementCommissionCondition}（团队销售额超 {formatCurrency(salaryDetailPerson.salary.managementCommissionThreshold)} 部分按 {salaryDetailPerson.salary.managementCommissionRate}% 计算）</p>
                )}
                {salaryDetailPerson.salary.personalCommissionCondition && (
                  <p className="text-xs">· 个人提成：{salaryDetailPerson.salary.personalCommissionCondition}（个人销售额超 {formatCurrency(salaryDetailPerson.salary.personalCommissionThreshold)} 部分按 {salaryDetailPerson.salary.personalCommissionRate}% 计算）</p>
                )}
                {(salaryDetailPerson.salary.internalSalesCommissionRate || 0) > 0 && (() => {
                  const recipientId = getInternalSalesRecipientId(salaryDetailPerson, false);
                  const recipientName =
                    recipientId === salaryDetailPerson.id
                      ? '成交人本人'
                      : (personnel.find((p) => p.id === recipientId)?.name || '指定销售');
                  return (
                    <p className="text-xs">
                      · 内部销售提成：
                      {salaryDetailPerson.salary.internalSalesCommissionCondition || '关联内部销售，不计业绩'}
                      （按 {salaryDetailPerson.salary.internalSalesCommissionRate}% 计算，不计入业额
                      {recipientId !== salaryDetailPerson.id ? `，发给 ${recipientName}` : ''}）
                    </p>
                  );
                })()}
                {!isInternal && (
                  <p className="text-xs text-violet-700">· 合作方不发底薪/绩效/补贴，不缴纳社保公积金</p>
                )}
              </div>
            </div>
            )
          })()}
          <DialogFooter>
            <Button variant="outline" onClick={() => setSalaryDetailPerson(null)}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 转岗 */}
      <Dialog
        open={!!transferPerson}
        onOpenChange={(open) => {
          if (!open) setTransferPerson(null);
        }}
      >
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-hidden flex flex-col">
          <DialogHeader className="shrink-0">
            <DialogTitle className="flex items-center gap-2">
              <ArrowRightLeft className="h-5 w-5" />
              人员转岗
            </DialogTitle>
          </DialogHeader>
          {transferPerson && (
            <div className="flex-1 min-h-0 overflow-y-auto space-y-4 py-1 pr-1">
              <p className="text-sm text-muted-foreground">
                「{transferPerson.name}」当前：{getUnitName(transferPerson.salesUnitId)}。
                调动日前业绩与人力成本留在原部门，从调动日起归新部门。
                若成本仍出现在旧单位，请检查下方是否有多条「至今」记录，可编辑或删除多余段。
              </p>

              {transferAssignmentRows.length > 0 && (
                <div className="space-y-2">
                  <Label>归属 / 调岗记录</Label>
                  <div className="rounded-md border overflow-x-auto max-h-[32vh] overflow-y-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>归属单位</TableHead>
                          <TableHead>开始日</TableHead>
                          <TableHead>结束日</TableHead>
                          <TableHead>说明</TableHead>
                          <TableHead>操作人</TableHead>
                          <TableHead>记录时间</TableHead>
                          {isSuperadmin && <TableHead className="w-[120px]">操作</TableHead>}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {transferAssignmentRows.map((row) => (
                          <TableRow key={row.id}>
                            <TableCell>{getUnitName(row.salesUnitId)}</TableCell>
                            <TableCell>{formatDate(row.startDate)}</TableCell>
                            <TableCell>
                              {row.endDate ? formatDate(row.endDate) : "至今"}
                            </TableCell>
                            <TableCell className="max-w-[120px] truncate">
                              {row.remark || "—"}
                            </TableCell>
                            <TableCell>{row.operator || "—"}</TableCell>
                            <TableCell className="text-muted-foreground text-xs">
                              {row.createdAt ? formatDateTime(row.createdAt) : "—"}
                            </TableCell>
                            {isSuperadmin && (
                              <TableCell>
                                <div className="flex gap-1">
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 px-2"
                                    disabled={transferring || savingAssignment}
                                    onClick={() => openEditAssignment(row)}
                                  >
                                    编辑
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 px-2 text-destructive hover:text-destructive"
                                    disabled={transferring || savingAssignment}
                                    onClick={() => {
                                      if (transferAssignmentRows.length <= 1) {
                                        alert(
                                          "至少保留一条归属记录。\n"
                                            + "若单位不对，请点「编辑」改归属单位，不必删除。",
                                        );
                                        return;
                                      }
                                      void handleDeleteAssignment(row.id);
                                    }}
                                  >
                                    删除
                                  </Button>
                                </div>
                              </TableCell>
                            )}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    结束日为空表示当前仍在该单位。成本管理按此时间轴切分固定薪；
                    {isSuperadmin
                      ? " 单位填错可直接点「编辑」改归属单位，不必删记录。"
                      : ""}
                  </p>
                </div>
              )}

              <div className="space-y-2 border-t pt-4">
                <Label className="text-base font-medium">新建调动</Label>
              </div>
              <div className="space-y-2">
                <Label>目标部门 *</Label>
                <Select value={transferUnitId || undefined} onValueChange={setTransferUnitId}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="选择目标部门" />
                  </SelectTrigger>
                  <SelectContent className="max-h-[min(16rem,var(--radix-select-content-available-height))]">
                    {salesUnits
                      .filter((u) => u.id !== transferPerson.salesUnitId)
                      .map((u) => (
                        <SelectItem key={u.id} value={u.id}>
                          {u.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>调动生效日 *</Label>
                <Input
                  type="date"
                  value={transferDate}
                  onChange={(e) => setTransferDate(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label>备注</Label>
                <Input
                  value={transferRemark}
                  onChange={(e) => setTransferRemark(e.target.value)}
                  placeholder="可选"
                />
              </div>
            </div>
          )}
          <DialogFooter className="shrink-0 border-t pt-4 mt-2">
            <Button variant="outline" onClick={() => setTransferPerson(null)} disabled={transferring}>
              取消
            </Button>
            <Button onClick={() => void handleTransfer()} disabled={transferring}>
              {transferring ? "提交中…" : "确认转岗"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 合并人员 */}
      <Dialog
        open={mergeOpen}
        onOpenChange={(open) => {
          setMergeOpen(open);
          if (!open) {
            setMergeKeepId("");
            setMergeRemoveId("");
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Merge className="h-5 w-5" />
              合并人员
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-1">
            <p className="text-sm text-muted-foreground">
              将「被合并人员」的销售、提成、月度调整、业绩目标迁到「保留人员」，并删除被合并人员。
              同产品提成 / 同月调整冲突时保留「保留人员」侧；空白字段会用被合并人员补全。
            </p>

            {duplicateGroups.length > 0 && (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/80 p-3">
                <p className="text-xs font-medium text-amber-950">
                  疑似重复名单（点一组即可填入下方）
                </p>
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {duplicateGroups.map((g) => (
                    <button
                      key={g.name}
                      type="button"
                      className="w-full rounded-md border border-amber-200 bg-white px-3 py-2 text-left text-sm hover:border-amber-400 hover:bg-amber-50"
                      onClick={() => selectDuplicateGroup(g.people)}
                    >
                      <div className="mb-1 flex items-center gap-2">
                        <Badge className="bg-amber-100 text-amber-800 text-xs">{g.name}</Badge>
                        <span className="text-xs text-muted-foreground">{g.people.length} 条</span>
                      </div>
                      <ul className="space-y-1 text-xs text-muted-foreground">
                        {g.people.map((p, idx) => (
                          <li key={p.id}>
                            {idx === 0 ? "建议保留" : "可删除"}：
                            {getUnitName(p.salesUnitId)} · {p.position || "无职位"} · 入职{" "}
                            {formatDate(p.hireDate) || "—"} · 销售{" "}
                            {formatCurrency(getPersonnelSales(p.id).total)}
                          </li>
                        ))}
                      </ul>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <Label>保留人员（合并后留下）</Label>
              <Select value={mergeKeepId || undefined} onValueChange={setMergeKeepId}>
                <SelectTrigger>
                  <SelectValue placeholder="选择保留人员" />
                </SelectTrigger>
                <SelectContent>
                  {mergeCandidatePersonnel.map((p) => (
                    <SelectItem key={p.id} value={p.id} disabled={p.id === mergeRemoveId}>
                      {p.name} · {getUnitName(p.salesUnitId)} · {p.position || "无职位"}
                      {duplicateNameSet.has((p.name || "").trim()) ? " · 同名" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {mergeKeepPerson && (
                <p className="text-xs text-muted-foreground">
                  底薪 {formatCurrency(mergeKeepPerson.salary.baseSalary)} · 固定月薪{" "}
                  {formatCurrency(getFixedSalary(mergeKeepPerson.salary))} · 入职{" "}
                  {formatDate(mergeKeepPerson.hireDate) || "—"} · 销售{" "}
                  {formatCurrency(getPersonnelSales(mergeKeepPerson.id).total)}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label>被合并人员（合并后删除）</Label>
              <Select value={mergeRemoveId || undefined} onValueChange={setMergeRemoveId}>
                <SelectTrigger>
                  <SelectValue placeholder="选择将被删除的人员" />
                </SelectTrigger>
                <SelectContent>
                  {mergeCandidatePersonnel.map((p) => (
                    <SelectItem key={p.id} value={p.id} disabled={p.id === mergeKeepId}>
                      {p.name} · {getUnitName(p.salesUnitId)} · {p.position || "无职位"}
                      {duplicateNameSet.has((p.name || "").trim()) ? " · 同名" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {mergeRemovePerson && (
                <p className="text-xs text-muted-foreground">
                  底薪 {formatCurrency(mergeRemovePerson.salary.baseSalary)} · 固定月薪{" "}
                  {formatCurrency(getFixedSalary(mergeRemovePerson.salary))} · 入职{" "}
                  {formatDate(mergeRemovePerson.hireDate) || "—"} · 销售{" "}
                  {formatCurrency(getPersonnelSales(mergeRemovePerson.id).total)}
                </p>
              )}
            </div>
            {mergeKeepPerson
              && mergeRemovePerson
              && (mergeKeepPerson.name || "").trim() !== (mergeRemovePerson.name || "").trim() && (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                注意：两人姓名不同，请确认确为同一人后再合并。
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={merging} onClick={() => setMergeOpen(false)}>
              取消
            </Button>
            <Button
              disabled={merging || !mergeKeepId || !mergeRemoveId}
              onClick={() => void handleMerge()}
            >
              {merging ? "合并中…" : "确认合并"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!editingAssignment}
        onOpenChange={(open) => {
          if (!open) setEditingAssignment(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Pencil className="h-4 w-4" />
              编辑归属记录
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-2">
              <Label>归属单位 *</Label>
              <Select
                value={editAssignmentUnitId || undefined}
                onValueChange={setEditAssignmentUnitId}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择单位" />
                </SelectTrigger>
                <SelectContent className="max-h-[min(16rem,var(--radix-select-content-available-height))]">
                  {salesUnits.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>开始日 *</Label>
              <Input
                type="date"
                value={editAssignmentStart}
                onChange={(e) => setEditAssignmentStart(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>结束日（留空表示至今）</Label>
              <Input
                type="date"
                value={editAssignmentEnd}
                onChange={(e) => setEditAssignmentEnd(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>说明</Label>
              <Input
                value={editAssignmentRemark}
                onChange={(e) => setEditAssignmentRemark(e.target.value)}
                placeholder="可选"
              />
            </div>
            {!editAssignmentEnd && (
              <p className="text-xs text-muted-foreground">
                当前段无结束日时，保存后会同步更新人员管理里的「所属单位」。
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={savingAssignment}
              onClick={() => setEditingAssignment(null)}
            >
              取消
            </Button>
            <Button disabled={savingAssignment} onClick={() => void handleSaveAssignment()}>
              {savingAssignment ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={diagnosisOpen} onOpenChange={setDiagnosisOpen}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>单位归属诊断</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            对照「人事所属单位」「归属时间轴」「当月成交挂账」，排查成本为何出现在某单位（如海南）。
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="diagnosisName">姓名（可选）</Label>
              <Input
                id="diagnosisName"
                placeholder="如：李燚、星雨"
                value={diagnosisName}
                onChange={(e) => setDiagnosisName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="diagnosisMonth">月份</Label>
              <Input
                id="diagnosisMonth"
                type="month"
                value={diagnosisMonth}
                onChange={(e) => setDiagnosisMonth(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 pb-2 text-sm">
              <input
                type="checkbox"
                checked={diagnosisOnlyIssues}
                onChange={(e) => setDiagnosisOnlyIssues(e.target.checked)}
              />
              仅显示有异常
            </label>
            <Button
              disabled={diagnosisLoading}
              onClick={() => void loadUnitDiagnosis()}
            >
              {diagnosisLoading ? "查询中…" : "查询"}
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {["李燚", "星雨", "卞星雨"].map((n) => (
              <Button
                key={n}
                variant="secondary"
                size="sm"
                onClick={() => openUnitDiagnosis(n)}
              >
                {n}
              </Button>
            ))}
          </div>
          {diagnosisResult && (
            <div className="space-y-4 pt-2">
              <p className="text-sm font-medium">
                {diagnosisResult.yearMonth} · 共 {diagnosisResult.items.length} 人
              </p>
              {diagnosisResult.items.length === 0 ? (
                <p className="text-sm text-muted-foreground">未找到符合条件的人员。</p>
              ) : (
                diagnosisResult.items.map((item) => (
                  <Card key={item.personnelId}>
                    <CardContent className="space-y-3 pt-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{item.name}</span>
                        <Badge variant="outline">人事：{item.hrUnitName}</Badge>
                        {item.belongsUnitsInMonth.length > 0 && (
                          <Badge variant="secondary">
                            当月归属：{item.belongsUnitsInMonth.join("、")}
                          </Badge>
                        )}
                      </div>
                      {item.issues.length > 0 && (
                        <ul className="list-disc space-y-1 pl-5 text-sm text-amber-800">
                          {item.issues.map((issue) => (
                            <li key={issue}>{issue}</li>
                          ))}
                        </ul>
                      )}
                      <div>
                        <p className="mb-1 text-xs font-medium text-muted-foreground">归属时间轴</p>
                        {item.assignments.length === 0 ? (
                          <p className="text-sm text-muted-foreground">无记录（按人事当前单位）</p>
                        ) : (
                          <ul className="space-y-1 text-sm">
                            {item.assignments.map((a, idx) => (
                              <li key={`${a.unitId}-${a.startDate}-${idx}`}>
                                {a.unitName} · {a.startDate}
                                {a.endDate ? ` → ${a.endDate}` : " → 至今"}
                                {a.isOpen ? "（当前段）" : ""}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <div>
                        <p className="mb-1 text-xs font-medium text-muted-foreground">当月成交挂账</p>
                        {item.salesSummaryInMonth.length === 0 ? (
                          <p className="text-sm text-muted-foreground">无成交</p>
                        ) : (
                          <ul className="space-y-1 text-sm">
                            {item.salesSummaryInMonth.map((s) => (
                              <li key={s.unitName}>
                                {s.unitName}：整单 {s.wholeOrder} 笔
                                {s.splitShare > 0 ? `，分业绩 ${s.splitShare} 笔` : ""}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <MPersonnelBatchImportDialog
        open={batchImportOpen}
        onOpenChange={setBatchImportOpen}
        units={salesUnits}
        personnel={personnel}
      />

      <MPersonnelBatchHireDialog
        open={batchHireOpen}
        onOpenChange={setBatchHireOpen}
        people={filteredPersonnel}
        scopeLabel={
          filterUnit === "all"
            ? `全部单位（当前筛选 ${filteredPersonnel.length} 人）`
            : (salesUnits.find((u) => u.id === filterUnit)?.name || "本单位")
        }
      />

      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除</AlertDialogTitle>
            <AlertDialogDescription>确定要删除该人员吗？此操作不可撤销。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
