import { useCallback, useEffect, useMemo, useRef, useState, Fragment } from "react";
import { Link, useSearchParams } from "react-router-dom";
import ExcelJS from "exceljs";
import { useData } from "@/context/DataContext";
import { usePermissions } from "@/hooks/usePermissions";
import { useAuth } from "@/context/AuthContext";
import { PageHeader } from "@/components/PageHeader";
import { formatCurrency, formatDate, getYearMonth } from "@/lib/format";
import { getTotalSalaryCost, filterByMonth, getPersonalSales } from "@/lib/salary";
import { getPersonShareAmount } from "@/lib/saleCollaborators";
import {
  calcSaleSettlementIncome,
  formatSaleSettlementRatioForSale,
} from "@/lib/settlement";
import {
  findUnitForCost,
  getEffectiveConfirmAmount,
  getEstimatedManualCost,
  getEffectiveManualCost,
} from "@/lib/confirmAmount";
import {
  buildSalaryEstimateCostPayload,
  excludeSalaryEstimateCostRecords,
  findSalaryEstimateCostRecord,
  resolveSalaryCostAmounts,
} from "@/lib/salaryEstimateCost";
import { isSalesUnitOperatingInMonth } from "@/lib/salesUnitStatus";
import {
  listRecurringYearMonths,
  matchesRecurringYearMonth,
} from "@/utils/recurringRecord";
import type { CostRecord, CostSettlement, RevenueSettlement } from "@/types";
import {
  TrendingUp, DollarSign, Award, AlertTriangle,
  ChevronDown, ChevronRight, Pencil, Receipt, CheckCircle2, Clock,
  Calculator, Download, Upload,
} from "lucide-react";
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend, PieChart, Pie, Cell,
} from "recharts";

import MPerformanceEstimateSheet from "./ProfitAnalysis/components/m-performance-estimate-sheet";
import MCostConfirmDialog, {
  buildCostConfirmLines,
  type CostConfirmLine,
} from "./ProfitAnalysis/components/m-cost-confirm-dialog";

const COLORS = ["#3b82f6", "#f97316", "#10b981", "#8b5cf6", "#ef4444", "#06b6d4", "#eab308"];

export default function ProfitAnalysis() {
  const {
    products,
    monthlyAdjustments,
    upsertRevenueSettlement,
    deleteRevenueSettlement,
    upsertCostSettlement,
    addCostRecord,
    updateCostRecord,
    productPersonCommissions,
    teamMgmtCommissionRules,
    performanceTargets,
  } = useData();
  const { user } = useAuth();
  const { visibleSalesUnits: salesUnits, visiblePersonnel: personnel, visibleSalesRecords: salesRecords, visibleCostRecords: costRecords, visibleIncomeRecords: incomeRecords, visibleRevenueSettlements: revenueSettlements, visibleCostSettlements: costSettlements, visibleUnitProductSettlements, canEditCost, isReadOnly } = usePermissions();
  const costRecordsForManual = useMemo(
    () => excludeSalaryEstimateCostRecords(costRecords),
    [costRecords],
  );
  const [writingSalaryUnitId, setWritingSalaryUnitId] = useState<string | null>(null);
  const teamMgmtContext = useMemo(() => ({
    rules: teamMgmtCommissionRules,
    targets: performanceTargets,
    upsList: visibleUnitProductSettlements,
    personnel,
  }), [teamMgmtCommissionRules, performanceTargets, visibleUnitProductSettlements, personnel]);

  const [searchParams] = useSearchParams();
  /** 空数组 = 全部单位 */
  const [filterUnitIds, setFilterUnitIds] = useState<string[]>(() => {
    const unit = searchParams.get("unit");
    return unit ? [unit] : [];
  });
  const [unitPickerOpen, setUnitPickerOpen] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState(() => {
    const month = searchParams.get("month");
    if (month && /^\d{4}-\d{2}$/.test(month)) return month;
    return new Date().toISOString().slice(0, 7);
  });

  useEffect(() => {
    const month = searchParams.get("month");
    if (month && /^\d{4}-\d{2}$/.test(month)) setSelectedMonth(month);
    const unit = searchParams.get("unit");
    if (!unit || salesUnits.length === 0) return;
    if (salesUnits.some((u) => u.id === unit)) setFilterUnitIds([unit]);
  }, [searchParams, salesUnits]);

  // 收入明细展开状态
  const [expandedIncomeRows, setExpandedIncomeRows] = useState<Set<string>>(new Set());
  // 成本明细展开状态
  const [expandedCostRows, setExpandedCostRows] = useState<Set<string>>(new Set());
  // 各单位盈亏明细展开
  const [expandedUnitPlRows, setExpandedUnitPlRows] = useState<Set<string>>(new Set());
  // 结算调整弹窗
  const [settlementDialog, setSettlementDialog] = useState<{
    unitId: string
    unitName: string
    estimated: number
  } | null>(null);
  const [settlementForm, setSettlementForm] = useState({ actualAmount: 0, remark: "" });
  const [costConfirmDialog, setCostConfirmDialog] = useState<{
    unitId: string
    unitName: string
    estimated: number
    existing?: CostSettlement
  } | null>(null);
  const [estimateOpen, setEstimateOpen] = useState(false);

  const isAllFilterUnits = filterUnitIds.length === 0;
  function matchFilterUnit(unitId: string): boolean {
    return isAllFilterUnits || filterUnitIds.includes(unitId);
  }
  const resolvedFilterUnitIds = useMemo(
    () => (isAllFilterUnits ? salesUnits.map((u) => u.id) : filterUnitIds),
    [isAllFilterUnits, salesUnits, filterUnitIds],
  );
  const filterUnitLabel = useMemo(() => {
    if (isAllFilterUnits) return "全部单位";
    if (filterUnitIds.length === 1) {
      return salesUnits.find((u) => u.id === filterUnitIds[0])?.name || "已选 1 个单位";
    }
    return `已选 ${filterUnitIds.length} 个单位`;
  }, [isAllFilterUnits, filterUnitIds, salesUnits]);

  function handleSelectAllFilterUnits() {
    setFilterUnitIds([]);
  }

  function handleToggleFilterUnit(unitId: string, checked: boolean) {
    // 全部模式下勾选某一单位 → 只选该单位（支持单选）
    if (isAllFilterUnits) {
      if (checked) setFilterUnitIds([unitId]);
      return;
    }
    let next = checked
      ? Array.from(new Set([...filterUnitIds, unitId]))
      : filterUnitIds.filter((id) => id !== unitId);
    // 取消到空或勾满全部 → 回到全部
    if (next.length === 0 || next.length === salesUnits.length) {
      next = [];
    }
    setFilterUnitIds(next);
  }

  // 按月过滤
  const monthlySales = useMemo(() => filterByMonth(salesRecords, selectedMonth), [salesRecords, selectedMonth]);
  const monthlyCosts = useMemo(
    () => costRecords.filter((c) => {
      if (!matchesRecurringYearMonth(c, selectedMonth)) return false
      return isSalesUnitOperatingInMonth(
        findUnitForCost(salesUnits, c.salesUnitId),
        selectedMonth,
      )
    }),
    [costRecords, selectedMonth, salesUnits],
  );

  // 筛选数据
  const filteredSales = useMemo(() => {
    return monthlySales.filter((s) => matchFilterUnit(s.salesUnitId));
  }, [monthlySales, filterUnitIds, isAllFilterUnits]);

  const filteredCosts = useMemo(() => {
    return monthlyCosts.filter((c) => matchFilterUnit(c.salesUnitId));
  }, [monthlyCosts, filterUnitIds, isAllFilterUnits]);

  function getEstimatedSettlement(unitId: string, yearMonth: string): number {
    return filterByMonth(salesRecords, yearMonth)
      .filter((s) => s.salesUnitId === unitId)
      .reduce(
        (sum, s) => sum + calcSaleSettlementIncome(s, visibleUnitProductSettlements, products),
        0,
      );
  }

  function getEffectiveSettlement(unitId: string, yearMonth: string): number {
    return getEffectiveConfirmAmount(
      revenueSettlements,
      unitId,
      yearMonth,
      getEstimatedSettlement(unitId, yearMonth),
    );
  }

  // 销售提成 = 单位×人员的管理提成 + 个人提成（来自成本管理配置，计入成本）
  function getSalesCommission(unitIds: string[], yearMonth: string): number {
    return getTotalSalaryCost(
unitIds,
      personnel,
      salesRecords,
      products,
      yearMonth,
      monthlyAdjustments,productPersonCommissions,
      teamMgmtContext,
    ).grandSalesCommission;
  }

  // 其他收入（录入侧）按月过滤；单位停用次月起不再计入
  const monthlyIncomeRecords = useMemo(() => {
    return incomeRecords
      .filter((r) => {
        if (!matchFilterUnit(r.salesUnitId)) return false;
        if (!matchesRecurringYearMonth(r, selectedMonth)) return false;
        return isSalesUnitOperatingInMonth(
          findUnitForCost(salesUnits, r.salesUnitId),
          selectedMonth,
        );
      })
      .sort((a, b) => (b.createdAt || b.date).localeCompare(a.createdAt || a.date));
  }, [incomeRecords, filterUnitIds, isAllFilterUnits, selectedMonth, salesUnits]);

  // 汇总（按月度）
  const summary = useMemo(() => {
    const totalSalesAmount = filteredSales.reduce((sum, s) => sum + s.totalAmount, 0); // 实收总额
    const unitIds = resolvedFilterUnitIds;
    const salaryData = getTotalSalaryCost(
      unitIds,
      personnel,
      salesRecords,
      products,
      selectedMonth,
      monthlyAdjustments,
      productPersonCommissions,
      teamMgmtContext,
    );
    const totalSettlementIncome = unitIds.reduce(
      (sum, uid) => sum + getEffectiveSettlement(uid, selectedMonth),
      0,
    );
    const totalCommission = salaryData.grandSalesCommission; // 销售提成（按人）
    const totalOtherIncome = monthlyIncomeRecords.reduce((sum, r) => sum + r.totalAmount, 0)
    const totalRevenue = totalSettlementIncome + totalOtherIncome
    const productProfit = totalSettlementIncome - totalCommission; // 产品利润 = 结算收入 - 提成
    const manualCost = unitIds.reduce(
      (sum, uid) =>
        sum + getEffectiveManualCost(
          costSettlements,
          costRecordsForManual,
          uid,
          selectedMonth,
          findUnitForCost(salesUnits, uid),
        ),
      0,
    );
    // 有写入成本的单位用成本金额，其余用实时测算
    let salaryPayCost = 0;
    let socialHousingFundCost = 0;
    for (const uid of unitIds) {
      const unitLive = getTotalSalaryCost(
        [uid],
        personnel,
        salesRecords,
        products,
        selectedMonth,
        monthlyAdjustments,
        productPersonCommissions,
        teamMgmtContext,
      );
      const resolved = resolveSalaryCostAmounts(
        costRecords,
        uid,
        selectedMonth,
        unitLive,
      );
      salaryPayCost += resolved.salaryPay;
      socialHousingFundCost += resolved.socialHousing;
    }
    const salaryCost = salaryPayCost + socialHousingFundCost;
    const totalCost = manualCost + salaryCost;
    // 净利润 =（结算收入 + 其他收入）- 总成本（总成本已含人员提成）
    const totalProfit = totalRevenue - totalCost;
    const profitMargin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;
    return {
      totalSalesAmount,
      totalSettlementIncome,
      totalOtherIncome,
      totalRevenue,
      totalCommission,
      productProfit,
      totalCost,
      manualCost,
      salaryCost,
      salaryPayCost,
      socialHousingFundCost,
      totalProfit,
      profitMargin,
    };
  }, [
    filteredSales,
    filteredCosts,
    resolvedFilterUnitIds,
    personnel,
    salesRecords,
    products,
    selectedMonth,
    monthlyAdjustments,
    visibleUnitProductSettlements,
    productPersonCommissions,
    teamMgmtContext,
    costRecords,
    costRecordsForManual,
    monthlyIncomeRecords,
    revenueSettlements,
    costSettlements,
    costRecords,
  ]);

  // 月度趋势
  const monthlyData = useMemo(() => {
    const monthMap = new Map<string, { salesAmount: number; settlementIncome: number; otherIncome: number; cost: number }>();
    salesRecords.forEach((s) => {
      if (!matchFilterUnit(s.salesUnitId)) return;
      const ym = getYearMonth(s.saleDate);
      const existing = monthMap.get(ym) || { salesAmount: 0, settlementIncome: 0, otherIncome: 0, cost: 0 };
      existing.salesAmount += s.totalAmount;
      existing.settlementIncome += calcSaleSettlementIncome(s, visibleUnitProductSettlements, products);
      monthMap.set(ym, existing);
    });
    costRecords.forEach((c) => {
      if (!matchFilterUnit(c.salesUnitId)) return;
      const yearMonths = listRecurringYearMonths(c, selectedMonth);
      yearMonths.forEach((ym) => {
        const existing = monthMap.get(ym) || { salesAmount: 0, settlementIncome: 0, otherIncome: 0, cost: 0 };
        existing.cost += c.totalCost;
        monthMap.set(ym, existing);
      });
    });
    incomeRecords.forEach((r) => {
      if (!matchFilterUnit(r.salesUnitId)) return;
      const months = r.isRecurring
        ? listRecurringYearMonths(r, selectedMonth)
        : [getYearMonth(r.date)]
      months.forEach((ym) => {
        if (!ym) return
        const existing = monthMap.get(ym) || {
          salesAmount: 0,
          settlementIncome: 0,
          otherIncome: 0,
          cost: 0,
        }
        existing.otherIncome += r.totalAmount || 0
        monthMap.set(ym, existing)
      })
    })
    const unitIds = resolvedFilterUnitIds;
    return Array.from(monthMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, data]) => {
        const monthSalaryData = getTotalSalaryCost(
          unitIds,
          personnel,
          salesRecords,
          products,
          month,
          monthlyAdjustments,
          productPersonCommissions,
          teamMgmtContext,
        );
        const monthSalary = monthSalaryData.grandTotal;
        const settlementIncome = unitIds.reduce(
          (sum, uid) => sum + getEffectiveSettlement(uid, month),
          0,
        );
        const manualCost = unitIds.reduce(
          (sum, uid) =>
            sum + getEffectiveManualCost(
              costSettlements,
              costRecords,
              uid,
              month,
              findUnitForCost(salesUnits, uid),
            ),
          0,
        );
        const revenue = settlementIncome + data.otherIncome
        const cost = manualCost + monthSalary
        const profit = revenue - cost
        return {
          month: month.split("-")[1] + "月",
          revenue,
          cost,
          profit,
          margin: revenue > 0 ? (profit / revenue) * 100 : 0,
        };
      });
  }, [filterUnitIds, isAllFilterUnits, resolvedFilterUnitIds, salesUnits, personnel, salesRecords, products, costRecords, incomeRecords, monthlyAdjustments, visibleUnitProductSettlements, productPersonCommissions, teamMgmtContext, selectedMonth, revenueSettlements, costSettlements]);

  // 各单位对比（按月度；跟随顶部单位筛选）
  const unitComparison = useMemo(() => {
    const unitsToShow =
      isAllFilterUnits
        ? salesUnits
        : salesUnits.filter((u) => filterUnitIds.includes(u.id));
    return unitsToShow.map((unit) => {
      const unitSales = monthlySales.filter((s) => s.salesUnitId === unit.id);
      const salesAmount = unitSales.reduce((sum, s) => sum + s.totalAmount, 0);
      const settlementIncome = getEffectiveSettlement(unit.id, selectedMonth);
      const unitSalary = getTotalSalaryCost(
        [unit.id],
        personnel,
        salesRecords,
        products,
        selectedMonth,
        monthlyAdjustments,
        productPersonCommissions,
        teamMgmtContext,
      );
      const commission = unitSalary.grandSalesCommission;
      const productProfit = settlementIncome - commission;
      const unitIncomeRecords = monthlyIncomeRecords.filter(
        (r) => r.salesUnitId === unit.id,
      );
      const otherIncome = unitIncomeRecords.reduce(
        (sum, r) => sum + r.totalAmount,
        0,
      );
      const settlement = costSettlements.find(
        (r) => r.salesUnitId === unit.id && r.yearMonth === selectedMonth,
      );
      const manualCost = getEffectiveManualCost(
        costSettlements,
        costRecordsForManual,
        unit.id,
        selectedMonth,
        unit,
      );
      const costLines = buildCostConfirmLines(
        costRecordsForManual,
        unit.id,
        selectedMonth,
        settlement?.actualAmount,
        unit,
      );
      const resolvedSalary = resolveSalaryCostAmounts(
        costRecords,
        unit.id,
        selectedMonth,
        unitSalary,
      );
      const salaryBase = resolvedSalary.salaryPay;
      const socialHousing = resolvedSalary.socialHousing;
      const salaryCost = salaryBase + socialHousing;
      const cost = manualCost + salaryCost;
      const revenue = settlementIncome + otherIncome
      const profit = revenue - cost;
      const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
      return {
        id: unit.id,
        name: unit.name,
        salesAmount,
        settlementIncome,
        otherIncome,
        commission,
        productProfit,
        cost,
        profit,
        margin,
        manualCost,
        salaryCost,
        salaryBase,
        socialHousing,
        salaryFromEstimateRecord: resolvedSalary.fromEstimateRecord,
        salaryCostSource: resolvedSalary.source || null,
        liveSalaryBase: unitSalary.grandSalary,
        liveSocialHousing: unitSalary.grandSocialHousingFund,
        costLines,
        unitIncomeRecords,
        salesCount: unitSales.length,
      };
    }).sort((a, b) => b.profit - a.profit);
  }, [
    salesUnits, filterUnitIds, isAllFilterUnits, monthlySales, monthlyCosts, monthlyIncomeRecords, personnel, salesRecords,
    products, selectedMonth, monthlyAdjustments, visibleUnitProductSettlements,
    productPersonCommissions, teamMgmtContext, revenueSettlements, costSettlements, costRecords,
    costRecordsForManual,
  ]);

  // 成本结构（按月度）
  const costStructure = useMemo(() => {
    const catMap = new Map<string, number>();
    excludeSalaryEstimateCostRecords(filteredCosts).forEach((c) => {
      (c.items || []).forEach((item) => {
        catMap.set(item.category, (catMap.get(item.category) || 0) + item.amount);
      });
    });
    let salaryPay = 0;
    let socialHousing = 0;
    let commission = 0;
    for (const uid of resolvedFilterUnitIds) {
      const live = getTotalSalaryCost(
        [uid],
        personnel,
        salesRecords,
        products,
        selectedMonth,
        monthlyAdjustments,
        productPersonCommissions,
        teamMgmtContext,
      );
      const resolved = resolveSalaryCostAmounts(
        costRecords,
        uid,
        selectedMonth,
        live,
      );
      salaryPay += resolved.salaryPay;
      socialHousing += resolved.socialHousing;
      commission += live.grandSalesCommission;
    }
    if (salaryPay > 0) catMap.set("薪酬成本", salaryPay);
    if (socialHousing > 0) catMap.set("社保公积金成本", socialHousing);
    if (commission > 0) {
      catMap.set("销售提成（单位×人员）", commission);
    }
    return Array.from(catMap.entries())
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);
  }, [filteredCosts, resolvedFilterUnitIds, personnel, salesRecords, products, selectedMonth, monthlyAdjustments, productPersonCommissions, teamMgmtContext, costRecords]);

  // 人员业绩排行（含订单分业绩）
  const personnelRanking = useMemo(() => {
    return personnel
      .map((p) => {
        const totalRevenue = getPersonalSales(p.id, filteredSales, p.name, products);
        const count = filteredSales.filter(
          (s) => getPersonShareAmount(s, p.id) > 0,
        ).length;
        return {
          name: p.name,
          unit: salesUnits.find((u) => u.id === p.salesUnitId)?.name || "-",
          count,
          revenue: totalRevenue,
        };
      })
      .filter((p) => p.revenue > 0)
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 8);
  }, [personnel, filteredSales, salesUnits]);

  // 产品销售占比
  const productSales = useMemo(() => {
    const prodMap = new Map<string, number>();
    filteredSales.forEach((s) => {
      prodMap.set(s.productId, (prodMap.get(s.productId) || 0) + s.totalAmount);
    });
    return Array.from(prodMap.entries())
      .map(([pid, value]) => ({ name: products.find((p) => p.id === pid)?.name || "-", value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 6);
  }, [filteredSales, products]);

  // ===================== 收入明细与结算 =====================
  // 按月过滤收入记录（含月度固定）

  // 按单位计算收入明细
  const incomeDetail = useMemo(() => {
    const unitsToShow = isAllFilterUnits
      ? salesUnits
      : salesUnits.filter((u) => filterUnitIds.includes(u.id));
    return unitsToShow.map((unit) => {
      const unitSales = monthlySales.filter((s) => s.salesUnitId === unit.id);
      const estimatedAmount = unitSales.reduce(
        (sum, s) => sum + calcSaleSettlementIncome(s, visibleUnitProductSettlements, products),
        0,
      );
      const settlement = revenueSettlements.find(
        (r) => r.salesUnitId === unit.id && r.yearMonth === selectedMonth,
      );
      const isAdjusted = settlement?.isAdjusted || false;
      const actualAmount = isAdjusted && settlement?.actualAmount != null
        ? settlement.actualAmount
        : estimatedAmount;
      const unitIncomeRecords = monthlyIncomeRecords.filter((r) => r.salesUnitId === unit.id);
      const otherIncome = unitIncomeRecords.reduce((sum, r) => sum + r.totalAmount, 0);
      const totalIncome = actualAmount + otherIncome;
      const diff = actualAmount - estimatedAmount;
      return {
        unit,
        estimatedAmount,
        actualAmount,
        isAdjusted,
        settlement,
        unitSales,
        unitIncomeRecords,
        otherIncome,
        totalIncome,
        diff,
      };
    });
  }, [
    salesUnits,
    filterUnitIds,
    isAllFilterUnits,
    monthlySales,
    revenueSettlements,
    selectedMonth,
    monthlyIncomeRecords,
    visibleUnitProductSettlements,
  ]);

  // 收入合计
  const incomeTotals = useMemo(() => {
    const totalEstimated = incomeDetail.reduce((sum, d) => sum + d.estimatedAmount, 0);
    const totalActual = incomeDetail.reduce((sum, d) => sum + d.actualAmount, 0);
    const totalOther = incomeDetail.reduce((sum, d) => sum + d.otherIncome, 0);
    const grandTotal = incomeDetail.reduce((sum, d) => sum + d.totalIncome, 0);
    const adjustedCount = incomeDetail.filter((d) => d.isAdjusted).length;
    return { totalEstimated, totalActual, totalOther, grandTotal, adjustedCount };
  }, [incomeDetail]);

  const confirmDialogOpenedRef = useRef<string | null>(null);

  useEffect(() => {
    if (searchParams.get("confirm") !== "1") return;
    const unitId = searchParams.get("unit");
    if (!unitId) return;
    const key = `${selectedMonth}:${unitId}`;
    if (confirmDialogOpenedRef.current === key) return;
    const row = incomeDetail.find((d) => d.unit.id === unitId);
    if (!row) return;
    confirmDialogOpenedRef.current = key;
    setExpandedIncomeRows((prev) => new Set(prev).add(unitId));
    window.setTimeout(() => {
      document.getElementById("section-profit-income")?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
      openSettlement(
        row.unit.id,
        row.unit.name,
        row.estimatedAmount,
        row.settlement,
      );
    }, 200);
  }, [searchParams, incomeDetail, selectedMonth]);

  // 展开/折叠收入明细行
  const toggleIncomeRow = (unitId: string) => {
    setExpandedIncomeRows((prev) => {
      const next = new Set(prev);
      if (next.has(unitId)) next.delete(unitId);
      else next.add(unitId);
      return next;
    });
  };

  async function handleExportIncomeDetail() {
    if (incomeDetail.length === 0) {
      alert("当前没有可导出的收入明细，请先选择月份与单位");
      return;
    }
    const monthLabel = /^\d{4}-\d{2}$/.test(selectedMonth)
      ? `${selectedMonth.slice(0, 4)}年${Number(selectedMonth.slice(5, 7))}月`
      : selectedMonth;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "yejiguanli";

    const summarySheet = workbook.addWorksheet("单位汇总", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    summarySheet.addRow([
      "月份",
      "销售单位",
      "预估结算收入",
      "实际结算金额",
      "差额",
      "其他收入",
      "收入合计",
      "状态",
      "业绩笔数",
      "其他收入条数",
    ]);
    summarySheet.getRow(1).font = { bold: true };
    for (const d of incomeDetail) {
      summarySheet.addRow([
        monthLabel,
        d.unit.name,
        d.estimatedAmount,
        d.actualAmount,
        d.diff,
        d.otherIncome,
        d.totalIncome,
        d.isAdjusted ? "已调整" : "待确认",
        d.unitSales.length,
        d.unitIncomeRecords.length,
      ]);
    }
    summarySheet.addRow([
      monthLabel,
      "合计",
      incomeTotals.totalEstimated,
      incomeTotals.totalActual,
      incomeTotals.totalActual - incomeTotals.totalEstimated,
      incomeTotals.totalOther,
      incomeTotals.grandTotal,
      "",
      incomeDetail.reduce((n, d) => n + d.unitSales.length, 0),
      incomeDetail.reduce((n, d) => n + d.unitIncomeRecords.length, 0),
    ]);
    summarySheet.getRow(summarySheet.rowCount).font = { bold: true };

    const salesSheet = workbook.addWorksheet("业绩收入明细", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    salesSheet.addRow([
      "月份",
      "销售单位",
      "成交日期",
      "销售人员",
      "客户",
      "产品",
      "订单金额",
      "结算比例",
      "结算金额",
      "来源",
    ]);
    salesSheet.getRow(1).font = { bold: true };
    for (const d of incomeDetail) {
      for (const s of d.unitSales) {
        const person = personnel.find((p) => p.id === s.personnelId);
        const product = products.find((p) => p.id === s.productId);
        salesSheet.addRow([
          monthLabel,
          d.unit.name,
          s.saleDate || "",
          person?.name || s.salesPersonName || "",
          s.customerName || "",
          product?.name || s.productName || "",
          s.totalAmount,
          formatSaleSettlementRatioForSale(s, visibleUnitProductSettlements),
          calcSaleSettlementIncome(s, visibleUnitProductSettlements, products),
          s.synced ? "生态圈" : "手动",
        ]);
      }
    }

    const otherSheet = workbook.addWorksheet("其他收入明细", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    otherSheet.addRow([
      "月份",
      "销售单位",
      "日期",
      "类别",
      "说明",
      "金额",
      "是否每月",
      "录入人",
      "备注",
    ]);
    otherSheet.getRow(1).font = { bold: true };
    for (const d of incomeDetail) {
      for (const r of d.unitIncomeRecords) {
        if (r.items.length === 0) {
          otherSheet.addRow([
            monthLabel,
            d.unit.name,
            r.date || "",
            "",
            "",
            r.totalAmount,
            r.isRecurring ? "是" : "否",
            r.createdBy || "",
            r.remark || "",
          ]);
          continue;
        }
        for (const item of r.items) {
          otherSheet.addRow([
            monthLabel,
            d.unit.name,
            r.date || "",
            item.category || "",
            item.description || "",
            item.amount,
            r.isRecurring ? "是" : "否",
            r.createdBy || "",
            r.remark || "",
          ]);
        }
      }
    }

    for (const sheet of [summarySheet, salesSheet, otherSheet]) {
      sheet.columns.forEach((col) => {
        let max = 10;
        col.eachCell?.({ includeEmpty: true }, (cell) => {
          const len = String(cell.value ?? "").length;
          if (len > max) max = len;
        });
        col.width = Math.min(28, Math.max(10, max + 2));
      });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `收入明细与结算_${monthLabel}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function toggleCostRow(unitId: string) {
    setExpandedCostRows((prev) => {
      const next = new Set(prev);
      if (next.has(unitId)) next.delete(unitId);
      else next.add(unitId);
      return next;
    });
  }

  function toggleUnitPlRow(unitId: string) {
    setExpandedUnitPlRows((prev) => {
      const next = new Set(prev);
      if (next.has(unitId)) next.delete(unitId);
      else next.add(unitId);
      return next;
    });
  }

  function openSettlement(
    unitId: string,
    unitName: string,
    estimated: number,
    existing?: RevenueSettlement,
  ) {
    setSettlementDialog({ unitId, unitName, estimated });
    setSettlementForm({
      actualAmount: existing?.actualAmount ?? estimated,
      remark: existing?.remark || "",
    });
  }

  async function handleRevokeSettlement(
    settlement: RevenueSettlement | undefined,
    unitName: string,
  ) {
    if (!settlement?.id) return;
    if (
      !window.confirm(
        `撤回「${unitName}」${selectedMonth} 的结算确认？撤回后可重新确认。`,
      )
    ) {
      return;
    }
    await deleteRevenueSettlement(settlement.id);
  }

  async function handleSettlementSubmit() {
    if (!settlementDialog) return;
    if (!settlementForm.remark.trim()) {
      alert("请填写确认说明");
      return;
    }
    await upsertRevenueSettlement({
      salesUnitId: settlementDialog.unitId,
      yearMonth: selectedMonth,
      estimatedAmount: settlementDialog.estimated,
      actualAmount: settlementForm.actualAmount,
      isAdjusted: true,
      remark: settlementForm.remark.trim(),
      adjustedBy: user?.name,
      adjustedAt: new Date().toISOString(),
    });
    setSettlementDialog(null);
  }

  const costDetail = useMemo(() => {
    const unitsToShow = isAllFilterUnits
      ? salesUnits
      : salesUnits.filter((u) => filterUnitIds.includes(u.id));
    return unitsToShow.map((unit) => {
      const estimatedAmount = getEstimatedManualCost(
        costRecordsForManual,
        unit.id,
        selectedMonth,
        unit,
      );
      const settlement = costSettlements.find(
        (r) => r.salesUnitId === unit.id && r.yearMonth === selectedMonth,
      );
      const isAdjusted = settlement?.isAdjusted || false;
      const actualAmount = getEffectiveManualCost(
        costSettlements,
        costRecordsForManual,
        unit.id,
        selectedMonth,
        unit,
      );
      const diff = actualAmount - estimatedAmount;
      const lines = buildCostConfirmLines(
        costRecordsForManual,
        unit.id,
        selectedMonth,
        settlement?.actualAmount,
        unit,
      );
      return {
        unit,
        estimatedAmount,
        actualAmount,
        isAdjusted,
        settlement,
        diff,
        lines,
      };
    });
  }, [
    salesUnits,
    filterUnitIds,
    isAllFilterUnits,
    selectedMonth,
    costRecordsForManual,
    costSettlements,
    costRecords,
  ]);

  const costTotals = useMemo(() => {
    const totalEstimated = costDetail.reduce((sum, d) => sum + d.estimatedAmount, 0);
    const totalActual = costDetail.reduce((sum, d) => sum + d.actualAmount, 0);
    const adjustedCount = costDetail.filter((d) => d.isAdjusted).length;
    return { totalEstimated, totalActual, adjustedCount };
  }, [costDetail]);

  function openCostConfirm(
    unitId: string,
    unitName: string,
    estimated: number,
    existing?: CostSettlement,
  ) {
    setCostConfirmDialog({ unitId, unitName, estimated, existing });
  }

  async function handleWriteSalaryEstimate(unit: {
    id: string;
    name: string;
    liveSalaryBase: number;
    liveSocialHousing: number;
    commission: number;
    salaryFromEstimateRecord: boolean;
  }) {
    if (!canEditCost || isReadOnly) {
      alert("无成本编辑权限");
      return;
    }
    const tip = unit.salaryFromEstimateRecord
      ? `将用当前档案实时测算覆盖「${unit.name}」${selectedMonth} 已写入的测算薪酬成本？\n薪酬 ${formatCurrency(unit.liveSalaryBase)} + 社保公积金 ${formatCurrency(unit.liveSocialHousing)}`
      : `将「${unit.name}」${selectedMonth} 测算薪酬写入系统成本？\n薪酬 ${formatCurrency(unit.liveSalaryBase)} + 社保公积金 ${formatCurrency(unit.liveSocialHousing)}\n写入后盈亏以该成本为准，不再叠加实时测算（避免重复）。`;
    if (!confirm(tip)) return;
    setWritingSalaryUnitId(unit.id);
    try {
      const payload = buildSalaryEstimateCostPayload(
        unit.id,
        selectedMonth,
        {
          salaryPay: unit.liveSalaryBase,
          socialHousing: unit.liveSocialHousing,
          commission: unit.commission,
        },
        user?.name || user?.username || "",
      );
      const existing = findSalaryEstimateCostRecord(
        costRecords,
        unit.id,
        selectedMonth,
      );
      const reason = existing
        ? `覆盖写入 ${selectedMonth} 测算薪酬成本`
        : `首次写入 ${selectedMonth} 测算薪酬成本`;
      if (existing) {
        await updateCostRecord(existing.id, payload, reason, {
          name: user?.name || user?.username || "",
          id: user?.id || "",
        });
      } else {
        await addCostRecord(payload, reason, {
          name: user?.name || user?.username || "",
          id: user?.id || "",
        });
      }
    } catch (e: any) {
      alert("写入失败: " + (e?.message || "未知错误"));
    } finally {
      setWritingSalaryUnitId(null);
    }
  }

  async function handleCostConfirmSubmit(payload: {
    actualAmount: number
    remark: string
    recordsToUpdate: Array<{
      recordId: string
      items: CostRecord['items']
      totalCost: number
    }>
  }) {
    if (!costConfirmDialog) return;
    const operator = user ? { name: user.name, id: user.id } : undefined;
    for (const item of payload.recordsToUpdate) {
      await updateCostRecord(
        item.recordId,
        { items: item.items, totalCost: item.totalCost },
        '盈亏分析-成本确认调整明细',
        operator,
      );
    }
    await upsertCostSettlement({
      salesUnitId: costConfirmDialog.unitId,
      yearMonth: selectedMonth,
      estimatedAmount: costConfirmDialog.estimated,
      actualAmount: payload.actualAmount,
      isAdjusted: true,
      remark: payload.remark || '确认实际成本金额',
      adjustedBy: user?.name,
      adjustedAt: new Date().toISOString(),
    });
    setCostConfirmDialog(null);
  }

  const summaryCards = [
    {
      title: "结算收入",
      value: formatCurrency(summary.totalSettlementIncome),
      icon: DollarSign,
      color: "text-cyan-600",
      bg: "bg-cyan-50",
      hint: `实收 ${formatCurrency(summary.totalSalesAmount)} · 已确认优先`,
    },
    {
      title: "其他收入",
      value: formatCurrency(summary.totalOtherIncome),
      icon: Receipt,
      color: "text-emerald-600",
      bg: "bg-emerald-50",
      hint: "来自成本与收入录入",
    },
    {
      title: "总成本",
      value: formatCurrency(summary.totalCost),
      icon: Award,
      color: "text-orange-600",
      bg: "bg-orange-50",
      hint:
        `薪酬 ${formatCurrency(summary.salaryPayCost)}`
        + ` · 社保公积金 ${formatCurrency(summary.socialHousingFundCost)}`
        + ` · 手工 ${formatCurrency(summary.manualCost)}`,
    },
    {
      title: "净利润",
      value: formatCurrency(summary.totalProfit),
      icon: summary.totalProfit >= 0 ? Award : AlertTriangle,
      color: summary.totalProfit >= 0 ? "text-emerald-600" : "text-red-600",
      bg: summary.totalProfit >= 0 ? "bg-emerald-50" : "bg-red-50",
      hint: "结算收入+其他收入-总成本",
    },
  ];

  const monthOptions = useMemo(() => {
    const options: { value: string; label: string }[] = [];
    const now = new Date();
    for (let i = 0; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const label = `${d.getFullYear()}年${d.getMonth() + 1}月`;
      options.push({ value, label });
    }
    return options;
  }, []);

  /** 业绩测算：按弹窗内所选月份/单位汇总（unitIds 为空表示全部单位） */
  const getEstimateSummary = useCallback(
    (months: string[], unitIds: string[]) => {
      const monthList = months.length > 0
        ? months
        : monthOptions.map((m) => m.value);
      const unitIdSet = unitIds.length > 0 ? new Set(unitIds) : null;
      const matchUnit = (salesUnitId: string) =>
        !unitIdSet || unitIdSet.has(salesUnitId);

      let salesAmount = 0;
      let settlementIncome = 0;
      let otherIncome = 0;
      let manualCost = 0;
      let salaryPayCost = 0;
      let socialHousingFundCost = 0;
      let salaryCost = 0;
      let totalCommission = 0;
      const resolvedUnitIds =
        unitIds.length > 0 ? unitIds : salesUnits.map((u) => u.id);

      for (const month of monthList) {
        const monthSales = filterByMonth(salesRecords, month).filter((s) =>
          matchUnit(s.salesUnitId),
        );
        const targetM = parseInt(month.slice(5, 7), 10);
        const monthIncomes = incomeRecords.filter((r) => {
          if (!matchUnit(r.salesUnitId)) return false;
          if (r.isRecurring) {
            const monthsCfg = r.recurringMonths || [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
            if (!monthsCfg.includes(targetM)) return false;
            if (r.recurringStartDate && month < r.recurringStartDate.slice(0, 7)) {
              return false;
            }
            if (r.recurringEndDate && month > r.recurringEndDate.slice(0, 7)) {
              return false;
            }
            return true;
          }
          return getYearMonth(r.date) === month;
        });

        salesAmount += monthSales.reduce((sum, s) => sum + s.totalAmount, 0);
        settlementIncome += resolvedUnitIds.reduce(
          (sum, uid) => sum + getEffectiveSettlement(uid, month),
          0,
        );
        otherIncome += monthIncomes.reduce((sum, r) => sum + r.totalAmount, 0);
        manualCost += resolvedUnitIds.reduce(
          (sum, uid) =>
            sum + getEffectiveManualCost(
              costSettlements,
              excludeSalaryEstimateCostRecords(costRecords),
              uid,
              month,
              findUnitForCost(salesUnits, uid),
            ),
          0,
        );

        for (const uid of resolvedUnitIds) {
          const unitLive = getTotalSalaryCost(
            [uid],
            personnel,
            salesRecords,
            products,
            month,
            monthlyAdjustments,
            productPersonCommissions,
            teamMgmtContext,
          );
          const resolved = resolveSalaryCostAmounts(
            costRecords,
            uid,
            month,
            unitLive,
          );
          salaryPayCost += resolved.salaryPay;
          socialHousingFundCost += resolved.socialHousing;
          salaryCost += resolved.salaryPay + resolved.socialHousing;
          totalCommission += unitLive.grandSalesCommission;
        }
      }

      return {
        salesAmount,
        settlementIncome,
        otherIncome,
        totalCost: manualCost + salaryCost,
        manualCost,
        salaryCost,
        salaryPayCost,
        socialHousingFundCost,
        totalCommission,
      };
    },
    [
      salesRecords,
      costRecords,
      incomeRecords,
      salesUnits,
      personnel,
      products,
      monthlyAdjustments,
      productPersonCommissions,
      teamMgmtContext,
      visibleUnitProductSettlements,
      monthOptions,
      revenueSettlements,
    ],
  );

  return (
    <div>
      <PageHeader
        title="盈亏分析"
        description="本页负责看账：利润、趋势、结构与单位对比。成本/其他收入请到「成本与收入录入」。"
        action={
          <div className="flex gap-2">
            <Select value={selectedMonth} onValueChange={setSelectedMonth}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                {monthOptions.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Popover open={unitPickerOpen} onOpenChange={setUnitPickerOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  className="h-9 w-48 justify-between font-normal"
                >
                  <span className="truncate">{filterUnitLabel}</span>
                  <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-72 p-2" align="end">
                <div className="max-h-72 space-y-1 overflow-y-auto">
                  <p className="px-2 pb-1 text-xs text-muted-foreground">
                    点选单位可单选；可继续勾选多个
                  </p>
                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
                    onClick={handleSelectAllFilterUnits}
                  >
                    <Checkbox checked={isAllFilterUnits} />
                    <span>全部单位</span>
                  </button>
                  <div className="my-1 border-t" />
                  {salesUnits.map((u) => {
                    const checked =
                      !isAllFilterUnits && filterUnitIds.includes(u.id);
                    return (
                      <label
                        key={u.id}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(v) =>
                            handleToggleFilterUnit(u.id, v === true)
                          }
                        />
                        <span className="truncate">{u.name}</span>
                      </label>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>
          </div>
        }
      />

            <div className="mb-4 rounded-lg border border-cyan-200 bg-cyan-50/60 px-3 py-2 text-sm text-cyan-950">
        <span className="font-medium">本页 = 盈亏分析</span>
        <span className="mx-1 text-cyan-800/70">·</span>
        净利润已含「其他收入」；录入成本/其他收入请到
        <Link
          to="/cost-management"
          className="mx-1 font-medium text-cyan-800 underline-offset-2 hover:underline"
        >
          成本与收入录入
        </Link>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {[
          { id: 'section-profit-overview', label: '盈亏总览' },
          { id: 'section-profit-trend', label: '月度趋势' },
          { id: 'section-profit-units', label: '单位对比' },
          { id: 'section-profit-income', label: '收入构成' },
          { id: 'section-profit-cost', label: '成本确认' },
        ].map((item) => (
          <Button
            key={item.id}
            type="button"
            variant="outline"
            size="sm"
            className="h-8"
            onClick={() =>
              document.getElementById(item.id)?.scrollIntoView({
                behavior: 'smooth',
                block: 'start',
              })
            }
          >
            {item.label}
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          className="h-8"
          onClick={() => setEstimateOpen(true)}
        >
          <Calculator className="mr-1.5 h-4 w-4" />
          业绩测算
        </Button>
      </div>

      {/* Summary Cards */}
      <div id="section-profit-overview" className="mb-6 grid scroll-mt-20 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {summaryCards.map((card) => {
          const Icon = card.icon;
          return (
            <Card key={card.title}>
              <CardContent className="flex items-center gap-4 p-5">
                <div className={`flex h-12 w-12 items-center justify-center rounded-xl ${card.bg}`}>
                  <Icon className={`h-6 w-6 ${card.color}`} />
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">{card.title}</p>
                  <p className={`text-xl font-bold ${card.color}`}>{card.value}</p>
                  {"hint" in card && card.hint ? (
                    <p className="text-[10px] text-muted-foreground mt-0.5">{card.hint}</p>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Monthly Trend */}
      <Card id="section-profit-trend" className="mb-6 scroll-mt-20">
        <CardHeader>
          <CardTitle className="text-base">营收·成本·利润月度趋势</CardTitle>
          <CardDescription>营收=结算收入+其他收入；成本含人力与录入支出</CardDescription>
        </CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={320}>
            <ComposedChart data={monthlyData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="month" tick={{ fontSize: 12 }} />
              <YAxis yAxisId="left" tick={{ fontSize: 12 }} tickFormatter={(v) => `${(v / 10000).toFixed(0)}万`} />
              <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 12 }} tickFormatter={(v) => `${v.toFixed(0)}%`} />
              <Tooltip
                formatter={(value: number, name: string) => name === "利润率" ? `${value.toFixed(1)}%` : formatCurrency(value)}
                contentStyle={{ borderRadius: 8, border: "1px solid #e5e7eb", fontSize: 12 }}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar yAxisId="left" dataKey="revenue" name="营收" fill="#3b82f6" radius={[4, 4, 0, 0]} barSize={20} />
              <Bar yAxisId="left" dataKey="cost" name="成本" fill="#f97316" radius={[4, 4, 0, 0]} barSize={20} />
              <Bar yAxisId="left" dataKey="profit" name="利润" fill="#10b981" radius={[4, 4, 0, 0]} barSize={20} />
              <Line yAxisId="right" type="monotone" dataKey="margin" name="利润率" stroke="#8b5cf6" strokeWidth={2} dot={{ r: 4 }} />
            </ComposedChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      {/* Two Column Charts */}
      <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Cost Structure */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">成本结构分析</CardTitle>
            <CardDescription>按录入明细拆分（确认差额不拆类，总额以确认后为准）</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={280}>
              <PieChart>
                <Pie data={costStructure} cx="50%" cy="50%" outerRadius={100} dataKey="value" label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`} labelLine={false} style={{ fontSize: 11 }}>
                  {costStructure.map((_, index) => (
                    <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip formatter={(value: number) => formatCurrency(value)} contentStyle={{ borderRadius: 8, fontSize: 12 }} />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Product Sales */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">产品销售占比</CardTitle>
            <CardDescription>各产品营收贡献占比</CardDescription>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={280}>
              <PieChart>
                <Pie data={productSales} cx="50%" cy="50%" innerRadius={50} outerRadius={100} paddingAngle={2} dataKey="value">
                  {productSales.map((_, index) => (
                    <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip formatter={(value: number) => formatCurrency(value)} contentStyle={{ borderRadius: 8, fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      {/* Unit Comparison Table */}
      <Card id="section-profit-units" className="mb-6 scroll-mt-20">
        <CardHeader>
          <CardTitle className="text-base">各单位盈亏明细</CardTitle>
          <CardDescription>
            {isAllFilterUnits
              ? "按销售单位对比营收、成本与利润（当前：全部单位）；点击行可展开明细"
              : `仅显示所选单位：${filterUnitLabel}；点击行可展开明细`}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10"></TableHead>
                  <TableHead>排名</TableHead>
                  <TableHead>销售单位</TableHead>
                  <TableHead className="text-right">实收金额</TableHead>
                  <TableHead className="text-right">结算收入</TableHead>
                  <TableHead className="text-right">其他收入</TableHead>
                  <TableHead className="text-right">销售提成</TableHead>
                  <TableHead className="text-right">产品利润</TableHead>
                  <TableHead className="text-right">运营成本</TableHead>
                  <TableHead className="text-right">净利润</TableHead>
                  <TableHead>盈亏</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {unitComparison.map((unit, index) => {
                  const isExp = expandedUnitPlRows.has(unit.id);
                  return (
                    <Fragment key={unit.id}>
                      <TableRow
                        className="cursor-pointer hover:bg-accent/50"
                        onClick={() => toggleUnitPlRow(unit.id)}
                      >
                        <TableCell>
                          <button
                            type="button"
                            className="flex h-6 w-6 items-center justify-center rounded"
                            aria-label={isExp ? "收起明细" : "展开明细"}
                          >
                            {isExp ? (
                              <ChevronDown className="h-4 w-4" />
                            ) : (
                              <ChevronRight className="h-4 w-4" />
                            )}
                          </button>
                        </TableCell>
                        <TableCell>
                          <div className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${
                            index === 0 ? "bg-amber-100 text-amber-700" :
                            index === 1 ? "bg-gray-100 text-gray-600" :
                            index === 2 ? "bg-orange-100 text-orange-700" :
                            "bg-muted text-muted-foreground"
                          }`}>
                            {index + 1}
                          </div>
                        </TableCell>
                        <TableCell className="font-medium">{unit.name}</TableCell>
                        <TableCell className="text-right text-blue-600">{formatCurrency(unit.salesAmount)}</TableCell>
                        <TableCell className="text-right text-cyan-600 font-medium">{formatCurrency(unit.settlementIncome)}</TableCell>
                        <TableCell className="text-right text-emerald-600">{formatCurrency(unit.otherIncome || 0)}</TableCell>
                        <TableCell className="text-right text-violet-600">{formatCurrency(unit.commission)}</TableCell>
                        <TableCell className="text-right font-semibold text-emerald-600">{formatCurrency(unit.productProfit)}</TableCell>
                        <TableCell className="text-right text-orange-600">{formatCurrency(unit.cost)}</TableCell>
                        <TableCell className={`text-right font-bold ${unit.profit >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                          {formatCurrency(unit.profit)}
                        </TableCell>
                        <TableCell>
                          {unit.profit >= 0 ? (
                            <Badge className="bg-emerald-50 text-emerald-700">盈利</Badge>
                          ) : (
                            <Badge className="bg-red-50 text-red-700">亏损</Badge>
                          )}
                        </TableCell>
                      </TableRow>
                      {isExp && (
                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={11} className="py-3">
                            <div className="ml-4 grid gap-4 lg:grid-cols-2">
                              <div className="space-y-2 rounded-lg border bg-card p-3">
                                <p className="text-sm font-medium text-emerald-700">收入构成</p>
                                <div className="space-y-1.5 text-sm">
                                  <div className="flex justify-between gap-4">
                                    <span className="text-muted-foreground">
                                      实收金额（{unit.salesCount} 笔销售）
                                    </span>
                                    <span className="tabular-nums text-blue-600">
                                      {formatCurrency(unit.salesAmount)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <span className="text-muted-foreground">结算收入</span>
                                    <span className="tabular-nums font-medium text-cyan-600">
                                      {formatCurrency(unit.settlementIncome)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <span className="text-muted-foreground">
                                      其他收入（{unit.unitIncomeRecords.length} 条）
                                    </span>
                                    <span className="tabular-nums text-emerald-600">
                                      {formatCurrency(unit.otherIncome || 0)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4 border-t pt-1.5 font-medium">
                                    <span>收入合计（结算+其他）</span>
                                    <span className="tabular-nums text-emerald-700">
                                      {formatCurrency(
                                        unit.settlementIncome + (unit.otherIncome || 0),
                                      )}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <span className="text-muted-foreground">
                                      销售提成（产品利润=结算−提成）
                                    </span>
                                    <span className="tabular-nums text-violet-600">
                                      {formatCurrency(unit.commission)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <span className="text-muted-foreground">产品利润</span>
                                    <span className="tabular-nums font-semibold text-emerald-600">
                                      {formatCurrency(unit.productProfit)}
                                    </span>
                                  </div>
                                </div>
                                {unit.unitIncomeRecords.length > 0 && (
                                  <div className="mt-2 space-y-1 border-t pt-2">
                                    <p className="text-xs text-muted-foreground">其他收入明细</p>
                                    {unit.unitIncomeRecords.map((r) => (
                                      <div
                                        key={r.id}
                                        className="flex items-center justify-between gap-2 text-xs"
                                      >
                                        <span className="truncate text-muted-foreground">
                                          {formatDate(r.date)}
                                          {r.items?.[0]?.category
                                            ? ` · ${r.items[0].category}`
                                            : ""}
                                          {r.remark ? ` · ${r.remark}` : ""}
                                        </span>
                                        <span className="shrink-0 tabular-nums text-emerald-600">
                                          {formatCurrency(r.totalAmount)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>

                              <div className="space-y-2 rounded-lg border bg-card p-3">
                                <p className="text-sm font-medium text-orange-700">运营成本构成</p>
                                <div className="space-y-1.5 text-sm">
                                  <div className="flex justify-between gap-4">
                                    <span className="text-muted-foreground">手工成本（录入/确认）</span>
                                    <span className="tabular-nums text-orange-600">
                                      {formatCurrency(unit.manualCost)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <span className="text-muted-foreground">
                                      薪酬成本（含提成等，不含社保公积金）
                                      {unit.salaryFromEstimateRecord ? (
                                        <span className="ml-1 text-xs text-emerald-700">
                                          {unit.salaryCostSource === "payroll"
                                            ? "已写入·工资核算"
                                            : "已写入·盈亏测算"}
                                        </span>
                                      ) : (
                                        <span className="ml-1 text-xs">实时测算</span>
                                      )}
                                    </span>
                                    <span className="tabular-nums text-orange-600">
                                      {formatCurrency(unit.salaryBase)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <span className="text-muted-foreground">社保公积金成本</span>
                                    <span className="tabular-nums text-orange-600">
                                      {formatCurrency(unit.socialHousing)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4 text-xs text-muted-foreground">
                                    <span>其中销售提成（已含在薪酬成本）</span>
                                    <span className="tabular-nums">
                                      {formatCurrency(unit.commission)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4 border-t pt-1.5 font-medium">
                                    <span>运营成本合计</span>
                                    <span className="tabular-nums text-orange-700">
                                      {formatCurrency(unit.cost)}
                                    </span>
                                  </div>
                                  <div className={`flex justify-between gap-4 font-bold ${
                                    unit.profit >= 0 ? "text-emerald-700" : "text-red-700"
                                  }`}>
                                    <span>净利润</span>
                                    <span className="tabular-nums">
                                      {formatCurrency(unit.profit)}
                                    </span>
                                  </div>
                                  {canEditCost && !isReadOnly && (
                                    <div className="border-t pt-2">
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant={unit.salaryFromEstimateRecord ? "outline" : "default"}
                                        className="w-full"
                                        disabled={writingSalaryUnitId === unit.id}
                                        onClick={() => handleWriteSalaryEstimate(unit)}
                                      >
                                        <Upload className="mr-1.5 h-3.5 w-3.5" />
                                        {writingSalaryUnitId === unit.id
                                          ? "写入中…"
                                          : unit.salaryFromEstimateRecord
                                            ? "用最新测算覆盖成本"
                                            : "将测算薪酬写入成本"}
                                      </Button>
                                      <p className="mt-1 text-[11px] text-muted-foreground">
                                        写入后可在「成本与收入录入」看到「测算薪酬成本 / 测算社保公积金」；盈亏只扣这一次，不与实时测算重复。
                                      </p>
                                    </div>
                                  )}
                                </div>
                                {unit.costLines.length > 0 ? (
                                  <div className="mt-2 space-y-1 border-t pt-2">
                                    <p className="text-xs text-muted-foreground">手工成本明细</p>
                                    {unit.costLines.map((line) => (
                                      <div
                                        key={line.key}
                                        className="flex items-center justify-between gap-2 text-xs"
                                      >
                                        <span className="truncate text-muted-foreground">
                                          {line.category}
                                          {line.description ? ` · ${line.description}` : ""}
                                          {line.isRecurring ? " · 月度固定" : ""}
                                        </span>
                                        <span className="shrink-0 tabular-nums text-orange-600">
                                          {formatCurrency(line.actual)}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
                                    本月暂无手工成本明细
                                    {unit.manualCost > 0 || unit.salaryCost > 0
                                      ? "（成本主要来自薪酬/社保或已确认总额）"
                                      : ""}
                                  </p>
                                )}
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
                {unitComparison.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={11} className="py-12 text-center text-muted-foreground">
                      暂无数据
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* ===================== 收入明细与结算 ===================== */}
      <Card id="section-profit-income" className="mb-6 scroll-mt-20">
        <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
          <div className="space-y-1.5">
            <CardTitle className="flex items-center gap-2 text-base">
              <Receipt className="h-5 w-5 text-emerald-600" />
              收入明细与结算
            </CardTitle>
            <CardDescription>
              业绩结算可在此调整；其他收入请在「成本与收入录入」记账，本表只汇总
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => void handleExportIncomeDetail()}
          >
            <Download className="mr-1.5 h-4 w-4" />
            导出明细
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8"></TableHead>
                  <TableHead>销售单位</TableHead>
                  <TableHead className="text-right">预估结算收入</TableHead>
                  <TableHead className="text-right">实际结算金额</TableHead>
                  <TableHead className="text-right">差额</TableHead>
                  <TableHead className="text-right">其他收入</TableHead>
                  <TableHead className="text-right">收入合计</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {incomeDetail.map((d) => {
                  const isExp = expandedIncomeRows.has(d.unit.id);
                  return (
                    <>
                      <TableRow key={d.unit.id} className="cursor-pointer hover:bg-accent/50" onClick={() => toggleIncomeRow(d.unit.id)}>
                        <TableCell>
                          <button className="flex h-6 w-6 items-center justify-center rounded">
                            {isExp ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </button>
                        </TableCell>
                        <TableCell className="font-medium">{d.unit.name}</TableCell>
                        <TableCell className="text-right text-blue-600">{formatCurrency(d.estimatedAmount)}</TableCell>
                        <TableCell className={`text-right font-bold ${d.isAdjusted ? "text-amber-600" : "text-blue-600"}`}>
                          {formatCurrency(d.actualAmount)}
                        </TableCell>
                        <TableCell className={`text-right ${d.diff > 0 ? "text-emerald-600" : d.diff < 0 ? "text-red-600" : "text-muted-foreground"}`}>
                          {d.diff > 0 ? "+" : ""}{formatCurrency(d.diff)}
                        </TableCell>
                        <TableCell className="text-right text-emerald-600">{d.otherIncome > 0 ? formatCurrency(d.otherIncome) : "-"}</TableCell>
                        <TableCell className="text-right font-bold text-emerald-700">{formatCurrency(d.totalIncome)}</TableCell>
                        <TableCell>
                          {d.isAdjusted ? (
                            <Badge className="bg-amber-100 text-amber-700 text-xs">
                              <CheckCircle2 className="mr-1 h-3 w-3" />已确认
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-xs">待确认</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                          {canEditCost && !isReadOnly ? (
                            <div className="flex flex-col items-end gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => openSettlement(
                                  d.unit.id,
                                  d.unit.name,
                                  d.estimatedAmount,
                                  d.settlement,
                                )}
                              >
                                <Pencil className="mr-1 h-3.5 w-3.5" />
                                {d.isAdjusted ? "重新确认" : "确认结算"}
                              </Button>
                              {d.isAdjusted && d.settlement?.id ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 text-xs text-amber-800"
                                  onClick={() => void handleRevokeSettlement(
                                    d.settlement,
                                    d.unit.name,
                                  )}
                                >
                                  撤回确认
                                </Button>
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">仅查看</span>
                          )}
                        </TableCell>
                      </TableRow>
                      {isExp && (
                        <TableRow key={d.unit.id + "-detail"} className="bg-emerald-50/20">
                          <TableCell colSpan={9} className="py-3">
                            <div className="ml-4 space-y-4">
                              {/* 业绩收入明细：客户列在产品前，方便对照查阅 */}
                              <div>
                                <div className="mb-2 flex items-center gap-2 text-sm font-medium text-blue-700">
                                  <TrendingUp className="h-4 w-4" />
                                  业绩收入明细（{d.unitSales.length} 笔）
                                </div>
                                {d.unitSales.length > 0 ? (
                                  <div className="overflow-hidden rounded-lg border">
                                    <Table>
                                      <TableHeader>
                                        <TableRow className="bg-muted/50">
                                          <TableHead>成交日期</TableHead>
                                          <TableHead>销售人员</TableHead>
                                          <TableHead>客户</TableHead>
                                          <TableHead>产品</TableHead>
                                          <TableHead className="text-right">订单金额</TableHead>
                                          <TableHead className="text-right">结算比例</TableHead>
                                          <TableHead className="text-right">结算金额</TableHead>
                                          <TableHead>来源</TableHead>
                                        </TableRow>
                                      </TableHeader>
                                      <TableBody>
                                        {d.unitSales.map((s) => {
                                          const person = personnel.find((p) => p.id === s.personnelId);
                                          const product = products.find((p) => p.id === s.productId);
                                          const personName = person?.name || s.salesPersonName || "-";
                                          const prodName = product?.name || s.productName || "-";
                                          const settlementAmt = calcSaleSettlementIncome(
                                            s,
                                            visibleUnitProductSettlements,
                                            products,
                                          );
                                          const settlementRatio = formatSaleSettlementRatioForSale(
                                            s,
                                            visibleUnitProductSettlements,
                                          );
                                          return (
                                            <TableRow key={s.id}>
                                              <TableCell className="text-sm">{formatDate(s.saleDate)}</TableCell>
                                              <TableCell className="text-sm">{personName}</TableCell>
                                              <TableCell className="text-sm text-muted-foreground">{s.customerName || "-"}</TableCell>
                                              <TableCell className="text-sm">{prodName}</TableCell>
                                              <TableCell className="text-right text-sm text-muted-foreground">{formatCurrency(s.totalAmount)}</TableCell>
                                              <TableCell className="text-right text-sm text-muted-foreground">{settlementRatio}</TableCell>
                                              <TableCell className="text-right text-sm font-medium text-cyan-600">{formatCurrency(settlementAmt)}</TableCell>
                                              <TableCell>
                                                {s.synced ? (
                                                  <Badge className="bg-blue-100 text-blue-700 text-xs">生态圈</Badge>
                                                ) : (
                                                  <Badge variant="outline" className="text-xs">手动</Badge>
                                                )}
                                              </TableCell>
                                            </TableRow>
                                          );
                                        })}
                                        <TableRow className="bg-muted/30 font-medium">
                                          <TableCell colSpan={4} className="text-right text-sm">合计</TableCell>
                                          <TableCell className="text-right text-sm text-muted-foreground">{formatCurrency(d.unitSales.reduce((sum, s) => sum + s.totalAmount, 0))}</TableCell>
                                          <TableCell className="text-right text-sm text-muted-foreground">—</TableCell>
                                          <TableCell className="text-right text-sm font-bold text-cyan-600">{formatCurrency(d.estimatedAmount)}</TableCell>
                                          <TableCell></TableCell>
                                        </TableRow>
                                        <TableRow className="bg-violet-50/50">
                                          <TableCell colSpan={6} className="text-right text-sm text-violet-700">
                                            本单位销售提成（管理+个人，按人配置）
                                          </TableCell>
                                          <TableCell className="text-right text-sm font-bold text-violet-600">
                                            {formatCurrency(getSalesCommission([d.unit.id], selectedMonth))}
                                          </TableCell>
                                          <TableCell></TableCell>
                                        </TableRow>
                                      </TableBody>
                                    </Table>
                                  </div>
                                ) : (
                                  <p className="text-sm text-muted-foreground py-2">本月暂无销售记录</p>
                                )}
                              </div>

                              {/* 其他收入明细 */}
                              <div>
                                <div className="mb-2 flex items-center gap-2 text-sm font-medium text-emerald-700">
                                  <Receipt className="h-4 w-4" />
                                  其他收入明细（{d.unitIncomeRecords.length} 条）
                                </div>
                                {d.unitIncomeRecords.length > 0 ? (
                                  <div className="space-y-2">
                                    {d.unitIncomeRecords.map((r) => (
                                      <div key={r.id} className="rounded-lg border bg-card p-3">
                                        <div className="mb-2 flex items-center justify-between">
                                          <div className="flex items-center gap-2">
                                            {r.isRecurring && (
                                              <Badge className="bg-violet-100 text-violet-700 text-xs">每月</Badge>
                                            )}
                                            <span className="text-xs text-muted-foreground">{formatDate(r.date)}</span>
                                            {r.createdBy && (
                                              <span className="text-xs text-muted-foreground">录入: {r.createdBy}</span>
                                            )}
                                          </div>
                                          <span className="text-sm font-bold text-emerald-600">{formatCurrency(r.totalAmount)}</span>
                                        </div>
                                        <div className="space-y-1">
                                          {r.items.map((item) => (
                                            <div key={item.id} className="flex items-center gap-3 text-sm">
                                              <Badge variant="secondary" className="bg-emerald-100 text-emerald-700 text-xs">{item.category}</Badge>
                                              <span className="flex-1 text-muted-foreground">{item.description || "-"}</span>
                                              <span className="font-medium text-emerald-600">{formatCurrency(item.amount)}</span>
                                            </div>
                                          ))}
                                        </div>
                                        {r.remark && <p className="mt-1 text-xs text-muted-foreground">备注: {r.remark}</p>}
                                      </div>
                                    ))}
                                    <div className="flex justify-end border-t pt-2 text-sm">
                                      <span className="mr-3 text-muted-foreground">其他收入合计</span>
                                      <span className="font-bold text-emerald-600">{formatCurrency(d.otherIncome)}</span>
                                    </div>
                                  </div>
                                ) : (
                                  <p className="text-sm text-muted-foreground py-2">本月暂无其他收入</p>
                                )}
                              </div>

                              {/* 收入汇总 */}
                              <div className="flex items-center justify-between rounded-lg border-2 border-emerald-200 bg-emerald-50/50 px-4 py-3">
                                <div className="flex items-center gap-6 text-sm">
                                  <div>
                                    <span className="text-muted-foreground">预估业绩: </span>
                                    <span className="font-medium text-blue-600">{formatCurrency(d.estimatedAmount)}</span>
                                  </div>
                                  <div>
                                    <span className="text-muted-foreground">实际结算: </span>
                                    <span className="font-bold text-amber-600">{formatCurrency(d.actualAmount)}</span>
                                  </div>
                                  <div>
                                    <span className="text-muted-foreground">其他收入: </span>
                                    <span className="font-medium text-emerald-600">{formatCurrency(d.otherIncome)}</span>
                                  </div>
                                </div>
                                <div className="text-right">
                                  <span className="text-sm text-muted-foreground">收入合计 </span>
                                  <span className="text-lg font-bold text-emerald-700">{formatCurrency(d.totalIncome)}</span>
                                </div>
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </>
                  );
                })}
                {/* 合计行 */}
                <TableRow className="border-t-2 bg-muted/30 font-bold">
                  <TableCell></TableCell>
                  <TableCell>合计</TableCell>
                  <TableCell className="text-right text-blue-600">{formatCurrency(incomeTotals.totalEstimated)}</TableCell>
                  <TableCell className="text-right text-amber-600">{formatCurrency(incomeTotals.totalActual)}</TableCell>
                  <TableCell className="text-right text-muted-foreground">
                    {incomeTotals.totalActual - incomeTotals.totalEstimated > 0 ? "+" : ""}
                    {formatCurrency(incomeTotals.totalActual - incomeTotals.totalEstimated)}
                  </TableCell>
                  <TableCell className="text-right text-emerald-600">{formatCurrency(incomeTotals.totalOther)}</TableCell>
                  <TableCell className="text-right text-emerald-700">{formatCurrency(incomeTotals.grandTotal)}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-xs">{incomeTotals.adjustedCount} 个已调整</Badge>
                  </TableCell>
                  <TableCell></TableCell>
                </TableRow>
                {incomeDetail.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-12 text-muted-foreground">暂无数据</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card id="section-profit-cost" className="mb-6 scroll-mt-20">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Calculator className="h-5 w-5 text-orange-600" />
            成本明细与确认
          </CardTitle>
          <CardDescription>
            手工录入为预估成本；确认实际发生金额后，盈亏以确认为准。薪酬默认按档案实时测算；可在单位明细点「将测算薪酬写入成本」，写入后改用成本金额且不重复扣减。
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10"></TableHead>
                  <TableHead>销售单位</TableHead>
                  <TableHead className="text-right">预估成本（录入）</TableHead>
                  <TableHead className="text-right">实际成本</TableHead>
                  <TableHead className="text-right">差额</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {costDetail.map((d) => {
                  const isExp = expandedCostRows.has(d.unit.id);
                  return (
                    <Fragment key={d.unit.id}>
                      <TableRow
                        className="cursor-pointer hover:bg-accent/50"
                        onClick={() => toggleCostRow(d.unit.id)}
                      >
                        <TableCell>
                          <button className="flex h-6 w-6 items-center justify-center rounded">
                            {isExp ? (
                              <ChevronDown className="h-4 w-4" />
                            ) : (
                              <ChevronRight className="h-4 w-4" />
                            )}
                          </button>
                        </TableCell>
                        <TableCell className="font-medium">{d.unit.name}</TableCell>
                        <TableCell className="text-right text-orange-600">
                          {formatCurrency(d.estimatedAmount)}
                        </TableCell>
                        <TableCell
                          className={`text-right font-bold ${
                            d.isAdjusted ? 'text-amber-600' : 'text-orange-600'
                          }`}
                        >
                          {formatCurrency(d.actualAmount)}
                        </TableCell>
                        <TableCell
                          className={`text-right ${
                            d.diff > 0
                              ? 'text-red-600'
                              : d.diff < 0
                                ? 'text-emerald-600'
                                : 'text-muted-foreground'
                          }`}
                        >
                          {d.diff > 0 ? '+' : ''}{formatCurrency(d.diff)}
                        </TableCell>
                        <TableCell>
                          {d.isAdjusted ? (
                            <Badge className="bg-amber-100 text-amber-700 text-xs">
                              <CheckCircle2 className="mr-1 h-3 w-3" />已确认
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-xs">待确认</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                          {canEditCost && !isReadOnly ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                openCostConfirm(
                                  d.unit.id,
                                  d.unit.name,
                                  d.estimatedAmount,
                                  d.settlement,
                                )
                              }
                            >
                              <Pencil className="mr-1 h-3.5 w-3.5" />
                              {d.isAdjusted ? '重新确认' : '确认成本'}
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">仅查看</span>
                          )}
                        </TableCell>
                      </TableRow>
                      {isExp && (
                        <TableRow key={`${d.unit.id}-detail`} className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={7} className="p-0">
                            <div className="px-6 py-4">
                              {d.lines.length === 0 ? (
                                <p className="text-sm text-muted-foreground">
                                  本月暂无手工成本明细
                                </p>
                              ) : (
                                <Table>
                                  <TableHeader>
                                    <TableRow>
                                      <TableHead>类别</TableHead>
                                      <TableHead>说明</TableHead>
                                      <TableHead className="w-24">类型</TableHead>
                                      <TableHead className="text-right">预估金额</TableHead>
                                      <TableHead className="text-right">实际金额</TableHead>
                                      <TableHead className="text-right">差额</TableHead>
                                    </TableRow>
                                  </TableHeader>
                                  <TableBody>
                                    {d.lines.map((line: CostConfirmLine) => {
                                      const lineDiff = line.actual - line.estimated;
                                      return (
                                        <TableRow key={line.key}>
                                          <TableCell className="font-medium">{line.category}</TableCell>
                                          <TableCell className="max-w-[240px] text-muted-foreground">
                                            <span className="line-clamp-2">
                                              {line.description || line.recordRemark || '—'}
                                            </span>
                                          </TableCell>
                                          <TableCell>
                                            {line.isRecurring ? (
                                              <Badge variant="outline" className="text-xs">
                                                月度固定
                                              </Badge>
                                            ) : (
                                              <Badge variant="secondary" className="text-xs">
                                                单次
                                              </Badge>
                                            )}
                                          </TableCell>
                                          <TableCell className="text-right text-orange-600">
                                            {formatCurrency(line.estimated)}
                                          </TableCell>
                                          <TableCell className="text-right font-medium text-amber-600">
                                            {formatCurrency(line.actual)}
                                          </TableCell>
                                          <TableCell
                                            className={`text-right ${
                                              lineDiff > 0
                                                ? 'text-red-600'
                                                : lineDiff < 0
                                                  ? 'text-emerald-600'
                                                  : 'text-muted-foreground'
                                            }`}
                                          >
                                            {lineDiff > 0 ? '+' : ''}
                                            {formatCurrency(lineDiff)}
                                          </TableCell>
                                        </TableRow>
                                      );
                                    })}
                                  </TableBody>
                                </Table>
                              )}
                              {canEditCost && !isReadOnly && d.lines.length > 0 && (
                                <div className="mt-3 flex justify-end">
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() =>
                                      openCostConfirm(
                                        d.unit.id,
                                        d.unit.name,
                                        d.estimatedAmount,
                                        d.settlement,
                                      )
                                    }
                                  >
                                    <Pencil className="mr-1 h-3.5 w-3.5" />
                                    逐条修改并确认
                                  </Button>
                                </div>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
                <TableRow className="border-t-2 bg-muted/30 font-bold">
                  <TableCell></TableCell>
                  <TableCell>合计</TableCell>
                  <TableCell className="text-right text-orange-600">
                    {formatCurrency(costTotals.totalEstimated)}
                  </TableCell>
                  <TableCell className="text-right text-amber-600">
                    {formatCurrency(costTotals.totalActual)}
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground">
                    {costTotals.totalActual - costTotals.totalEstimated > 0 ? '+' : ''}
                    {formatCurrency(costTotals.totalActual - costTotals.totalEstimated)}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline" className="text-xs">
                      {costTotals.adjustedCount} 个已确认
                    </Badge>
                  </TableCell>
                  <TableCell></TableCell>
                </TableRow>
                {costDetail.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-12 text-center text-muted-foreground">
                      暂无数据
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Personnel Ranking */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">销售人员业绩排行 TOP 8</CardTitle>
          <CardDescription>按销售额排名展示Top销售人员</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {personnelRanking.map((person, index) => {
              const maxRevenue = personnelRanking[0]?.revenue || 1;
              const pct = (person.revenue / maxRevenue) * 100;
              return (
                <div key={person.name} className="flex items-center gap-4">
                  <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    index === 0 ? "bg-amber-100 text-amber-700" :
                    index === 1 ? "bg-gray-200 text-gray-600" :
                    index === 2 ? "bg-orange-100 text-orange-700" :
                    "bg-muted text-muted-foreground"
                  }`}>
                    {index + 1}
                  </div>
                  <div className="w-24 shrink-0">
                    <p className="text-sm font-medium">{person.name}</p>
                    <p className="text-xs text-muted-foreground">{person.unit}</p>
                  </div>
                  <div className="flex-1">
                    <div className="h-7 overflow-hidden rounded-full bg-muted">
                      <div
                        className="flex h-full items-center justify-end rounded-full bg-gradient-to-r from-blue-400 to-blue-600 px-2 transition-all"
                        style={{ width: `${Math.max(pct, 5)}%` }}
                      >
                        <span className="text-xs font-medium text-white">{formatCurrency(person.revenue)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="w-16 shrink-0 text-right">
                    <span className="text-xs text-muted-foreground">{person.count}笔</span>
                  </div>
                </div>
              );
            })}
            {personnelRanking.length === 0 && (
              <p className="text-center py-8 text-muted-foreground">暂无销售数据</p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* ===================== 单位结算调整弹窗 ===================== */}
      <Dialog
        open={!!settlementDialog}
        onOpenChange={(open) => { if (!open) setSettlementDialog(null) }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Receipt className="h-5 w-5 text-emerald-600" />
              确认实际结算金额
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="flex items-center justify-between rounded-lg bg-muted/50 px-4 py-3">
              <div>
                <p className="text-sm font-medium">{settlementDialog?.unitName}</p>
                <p className="text-xs text-muted-foreground">{selectedMonth}</p>
              </div>
              <div className="text-right">
                <p className="text-xs text-muted-foreground">预估结算（按结算比例）</p>
                <p className="text-lg font-bold text-blue-600">
                  {settlementDialog && formatCurrency(settlementDialog.estimated)}
                </p>
              </div>
            </div>
            <div className="space-y-2">
              <Label>实际结算金额（¥）</Label>
              <Input
                type="number"
                value={settlementForm.actualAmount}
                onChange={(e) =>
                  setSettlementForm({
                    ...settlementForm,
                    actualAmount: Number(e.target.value),
                  })
                }
                placeholder="输入实际结算金额"
              />
            </div>
            <div className="space-y-2">
              <Label>确认说明（必填）</Label>
              <Textarea
                value={settlementForm.remark}
                onChange={(e) =>
                  setSettlementForm({ ...settlementForm, remark: e.target.value })
                }
                placeholder="例：与预估核对无误 / 退款扣除、补差说明"
                rows={2}
              />
            </div>
            {settlementDialog
              && settlementForm.actualAmount !== settlementDialog.estimated && (
              <div className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-700">
                <AlertTriangle className="h-4 w-4" />
                差额:
                {" "}
                {settlementForm.actualAmount > settlementDialog.estimated ? "+" : ""}
                {formatCurrency(
                  settlementForm.actualAmount - settlementDialog.estimated,
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSettlementDialog(null)}>取消</Button>
            <Button onClick={() => void handleSettlementSubmit()}>
              <Clock className="mr-1 h-4 w-4" />保存确认
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <MCostConfirmDialog
        open={!!costConfirmDialog}
        unitId={costConfirmDialog?.unitId || ''}
        unitName={costConfirmDialog?.unitName || ''}
        yearMonth={selectedMonth}
        estimated={costConfirmDialog?.estimated || 0}
        existingActual={costConfirmDialog?.existing?.actualAmount}
        existingRemark={costConfirmDialog?.existing?.remark}
        costRecords={costRecords}
        unit={findUnitForCost(salesUnits, costConfirmDialog?.unitId || '')}
        onClose={() => setCostConfirmDialog(null)}
        onSubmit={handleCostConfirmSubmit}
      />

      <MPerformanceEstimateSheet
        open={estimateOpen}
        onOpenChange={setEstimateOpen}
        initialMonth={selectedMonth}
        initialUnitIds={filterUnitIds}
        monthOptions={monthOptions}
        salesUnits={salesUnits.map((u) => ({ id: u.id, name: u.name }))}
        getSummary={getEstimateSummary}
      />
    </div>
  );
}
