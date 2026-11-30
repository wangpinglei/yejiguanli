import { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useData } from "@/context/DataContext";
import { useAuth } from "@/context/AuthContext";
import { usePermissions } from "@/hooks/usePermissions";
import { PageHeader } from "@/components/PageHeader";
import { formatCurrency, getYearMonth } from "@/lib/format";
import { getTotalSalaryCost, filterByMonth, isPersonnelOnDutyInMonth } from "@/lib/salary";
import { getEffectiveConfirmAmount, getEffectiveManualCost } from "@/lib/confirmAmount";
import { calcSaleSettlementIncome } from "@/lib/settlement";
import type { SalesUnit, SalesUnitStatus, SalesUnitTheater } from "@/types";
import {
  getSalesUnitStatusLabel,
  isSalesUnitActive,
  todayYmd,
} from "@/lib/salesUnitStatus";
import {
  SALES_UNIT_THEATER_OPTIONS,
  getSalesUnitTheaterLabel,
  normalizeSalesUnitTheater,
} from "@/lib/salesUnitTheater";
import {
  Plus,
  Search,
  Pencil,
  Trash2,
  Building2,
  Users,
  Swords,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarDays,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const NONE_PERSON = "__none__";

/** 从人员名单点选姓名（仅展示用，不开通账号） */
function PersonnelNameSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
}) {
  const current = (value || "").trim();
  const names = Array.from(
    new Set([
      ...options.map((n) => n.trim()).filter(Boolean),
      ...(current ? [current] : []),
    ]),
  ).sort((a, b) => a.localeCompare(b, "zh-CN"));

  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <Select
        value={current || NONE_PERSON}
        onValueChange={(v) => onChange(v === NONE_PERSON ? "" : v)}
      >
        <SelectTrigger>
          <SelectValue placeholder={`请选择${label}`} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE_PERSON}>未指定</SelectItem>
          {names.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export default function SalesUnits() {
  const navigate = useNavigate();
  const {
    addSalesUnit,
    updateSalesUnit,
    deleteSalesUnit,
    products,
    monthlyAdjustments,
    productPersonCommissions,
    teamMgmtCommissionRules,
    performanceTargets,
  } = useData();
  const { users } = useAuth();
  const {
    canEditUnit,
    managedSalesUnits: salesUnits,
    visiblePersonnel: personnel,
    visibleSalesRecords: salesRecords,
    visibleCostRecords: costRecords,
    visibleIncomeRecords: incomeRecords,
    visibleUnitProductSettlements,
    visibleRevenueSettlements: revenueSettlements,
    visibleCostSettlements: costSettlements,
  } = usePermissions();
  const [search, setSearch] = useState("");
  /** all | active | inactive */
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("active");
  /** all | east | ... | other */
  const [theaterFilter, setTheaterFilter] = useState<"all" | SalesUnitTheater>("all");
  /** none | desc | asc — 利润排序 */
  const [profitSortOrder, setProfitSortOrder] = useState<"none" | "desc" | "asc">("none");
  /** 与盈亏分析同口径：按月看净利润 */
  const [selectedMonth, setSelectedMonth] = useState(
    () => new Date().toISOString().slice(0, 7),
  );
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingUnit, setEditingUnit] = useState<SalesUnit | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  const [form, setForm] = useState({
    name: "",
    description: "",
    status: "active" as SalesUnitStatus,
    openedAt: todayYmd(),
    closedAt: "",
    theater: "other" as SalesUnitTheater,
    groupAdminName: "",
    militaryCadreName: "",
    orgDeptName: "",
    unitLeaderName: "",
  });

  /** 点选管理人员用：优先本单位在职人员，再补全其他可见人员姓名 */
  const personnelNameOptions = useMemo(() => {
    const unitId = editingUnit?.id;
    const onDuty = personnel.filter((p) => {
      const st = String(p.status || "").toLowerCase();
      return st !== "resigned" && st !== "离职";
    });
    const preferred = unitId
      ? onDuty.filter((p) => p.salesUnitId === unitId)
      : onDuty;
    const rest = unitId
      ? onDuty.filter((p) => p.salesUnitId !== unitId)
      : [];
    const names: string[] = [];
    const seen = new Set<string>();
    for (const p of [...preferred, ...rest]) {
      const n = (p.name || "").trim();
      if (!n || seen.has(n)) continue;
      seen.add(n);
      names.push(n);
    }
    return names;
  }, [personnel, editingUnit?.id]);

  // 按角色筛选用户
  const getUserName = (id?: string) => (id ? users.find((u) => u.id === id)?.name || users.find((u) => u.id === id)?.username || "-" : "-");
  const getManagerDisplay = (name?: string, id?: string) => {
    const n = (name || "").trim();
    if (n) return n;
    return getUserName(id);
  };

  // 录入人名后，若已有同名登录账号则自动关联用户ID（用于权限）
  function resolveUserIdByName(personName: string, preferredRole?: string): string | undefined {
    const key = personName.trim().toLowerCase();
    if (!key) return undefined;
    const matched = users.find((u) => {
      const uname = (u.username || "").trim().toLowerCase();
      const name = (u.name || "").trim().toLowerCase();
      return uname === key || name === key;
    });
    if (!matched) return undefined;
    if (preferredRole && matched.role !== preferredRole && matched.role !== "superadmin") {
      return matched.id;
    }
    return matched.id;
  }

  const filteredUnits = useMemo(() => {
    const q = search.toLowerCase();
    return salesUnits.filter((u) => {
      if (q && !u.name.toLowerCase().includes(q)) return false;
      if (statusFilter === "active" && !isSalesUnitActive(u)) return false;
      if (statusFilter === "inactive" && isSalesUnitActive(u)) return false;
      if (
        theaterFilter !== "all"
        && normalizeSalesUnitTheater(u.theater) !== theaterFilter
      ) {
        return false;
      }
      return true;
    });
  }, [salesUnits, search, statusFilter, theaterFilter]);

  const teamMgmtContext = useMemo(
    () => ({
      rules: teamMgmtCommissionRules,
      targets: performanceTargets,
      upsList: visibleUnitProductSettlements,
    }),
    [teamMgmtCommissionRules, performanceTargets, visibleUnitProductSettlements],
  )

  const monthOptions = useMemo(() => {
    const options: { value: string; label: string }[] = []
    const now = new Date()
    for (let i = 0; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      options.push({ value, label: `${d.getFullYear()}年${d.getMonth() + 1}月` })
    }
    return options
  }, [])

  const unitStatsById = useMemo(() => {
    const map: Record<
      string,
      {
        personnelCount: number
        settlementIncome: number
        otherIncome: number
        manualCost: number
        salaryPayCost: number
        socialHousingFundCost: number
        salaryCost: number
        profit: number
      }
    > = {}
    const monthNum = parseInt(selectedMonth.slice(5, 7), 10)

    // 预索引，避免每个单位重复扫全量数据
    const onDutyCountByUnit = new Map<string, number>()
    for (const p of personnel) {
      if (!isPersonnelOnDutyInMonth(p)) continue
      onDutyCountByUnit.set(
        p.salesUnitId,
        (onDutyCountByUnit.get(p.salesUnitId) || 0) + 1,
      )
    }

    const monthSales = filterByMonth(salesRecords, selectedMonth)
    const monthSettlementByUnit = new Map<string, number>()
    for (const s of monthSales) {
      const uid = s.salesUnitId
      if (!uid) continue
      monthSettlementByUnit.set(
        uid,
        (monthSettlementByUnit.get(uid) || 0)
          + calcSaleSettlementIncome(s, visibleUnitProductSettlements, products),
      )
    }

    const otherIncomeByUnit = new Map<string, number>()
    for (const r of incomeRecords) {
      const uid = r.salesUnitId
      if (!uid) continue
      let hit = false
      if (r.isRecurring) {
        const months = r.recurringMonths || [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
        if (!months.includes(monthNum)) continue
        if (r.recurringStartDate && selectedMonth < r.recurringStartDate.slice(0, 7)) continue
        if (r.recurringEndDate && selectedMonth > r.recurringEndDate.slice(0, 7)) continue
        hit = true
      } else {
        hit = getYearMonth(r.date) === selectedMonth
      }
      if (!hit) continue
      otherIncomeByUnit.set(
        uid,
        (otherIncomeByUnit.get(uid) || 0) + (r.totalAmount || 0),
      )
    }

    // 工资成本只算一次（原先按单位循环调用，主线程会卡）
    const allUnitIds = salesUnits.map((u) => u.id)
    const salaryAll = getTotalSalaryCost(
      allUnitIds,
      personnel,
      salesRecords,
      products,
      selectedMonth,
      monthlyAdjustments,
      productPersonCommissions,
      teamMgmtContext,
    )
    const salaryByUnit = new Map(
      salaryAll.units.map((u) => [u.unitId, u] as const),
    )

    for (const u of salesUnits) {
      const estimatedSettlement = monthSettlementByUnit.get(u.id) || 0
      const settlementIncome = getEffectiveConfirmAmount(
        revenueSettlements,
        u.id,
        selectedMonth,
        estimatedSettlement,
      )
      const otherIncome = otherIncomeByUnit.get(u.id) || 0
      const manualCost = getEffectiveManualCost(
        costSettlements,
        costRecords,
        u.id,
        selectedMonth,
        u,
      )
      const salaryUnit = salaryByUnit.get(u.id)
      const salaryPayCost = salaryUnit?.totalSalary || 0
      const socialHousingFundCost =
        (salaryUnit?.totalSocialInsurance || 0) + (salaryUnit?.totalHousingFund || 0)
      const salaryCost = salaryUnit?.totalCost || 0
      map[u.id] = {
        personnelCount: onDutyCountByUnit.get(u.id) || 0,
        settlementIncome,
        otherIncome,
        manualCost,
        salaryPayCost,
        socialHousingFundCost,
        salaryCost,
        profit: settlementIncome + otherIncome - manualCost - salaryCost,
      }
    }
    return map
  }, [
    salesUnits,
    personnel,
    salesRecords,
    costRecords,
    incomeRecords,
    products,
    selectedMonth,
    monthlyAdjustments,
    productPersonCommissions,
    visibleUnitProductSettlements,
    teamMgmtContext,
    revenueSettlements,
    costSettlements,
  ])

  function getUnitStats(unitId: string) {
    return (
      unitStatsById[unitId] || {
        personnelCount: 0,
        settlementIncome: 0,
        otherIncome: 0,
        manualCost: 0,
        salaryPayCost: 0,
        socialHousingFundCost: 0,
        salaryCost: 0,
        profit: 0,
      }
    )
  }

  function handleToggleProfitSort() {
    setProfitSortOrder((prev) => {
      if (prev === 'none') return 'desc'
      if (prev === 'desc') return 'asc'
      return 'none'
    })
  }

  const displayedUnits = useMemo(() => {
    const list = [...filteredUnits]
    if (profitSortOrder === 'none') return list
    const dir = profitSortOrder === 'desc' ? -1 : 1
    list.sort((a, b) => {
      const pa = getUnitStats(a.id).profit
      const pb = getUnitStats(b.id).profit
      if (pa === pb) return a.name.localeCompare(b.name, 'zh')
      return (pa - pb) * dir
    })
    return list
  }, [filteredUnits, profitSortOrder, unitStatsById])

  const openAdd = () => {
    setEditingUnit(null);
    setForm({
      name: "",
      description: "",
      status: "active",
      openedAt: todayYmd(),
      closedAt: "",
      theater: "other",
      groupAdminName: "",
      militaryCadreName: "",
      orgDeptName: "",
      unitLeaderName: "",
    });
    setDialogOpen(true);
  };

  const openEdit = (unit: SalesUnit) => {
    setEditingUnit(unit);
    setForm({
      name: unit.name,
      description: unit.description,
      status: unit.status === "inactive" ? "inactive" : "active",
      openedAt: unit.openedAt || (unit.createdAt || "").slice(0, 10) || todayYmd(),
      closedAt: unit.closedAt || "",
      theater: normalizeSalesUnitTheater(unit.theater),
      groupAdminName: unit.groupAdminName || getUserName(unit.groupAdminId).replace(/^-$/, ""),
      militaryCadreName: unit.militaryCadreName || getUserName(unit.militaryCadreId).replace(/^-$/, ""),
      orgDeptName: unit.orgDeptName || getUserName(unit.orgDeptId).replace(/^-$/, ""),
      unitLeaderName: unit.unitLeaderName || getUserName(unit.unitLeaderId).replace(/^-$/, ""),
    });
    setDialogOpen(true);
  };

  const handleSubmit = async () => {
    if (!form.name.trim()) return;
    if (!form.openedAt) {
      alert("请填写开始运营日期");
      return;
    }
    if (form.status === "inactive" && !form.closedAt) {
      alert("停用单位请填写停用日期");
      return;
    }
    const groupAdminName = form.groupAdminName.trim();
    const militaryCadreName = form.militaryCadreName.trim();
    const orgDeptName = form.orgDeptName.trim();
    const unitLeaderName = form.unitLeaderName.trim();

    // 类型/联系人/电话/地址已从界面移除，提交时保留兼容后端的默认值
    const data = {
      name: form.name,
      type: (editingUnit?.type || "company") as SalesUnit["type"],
      address: editingUnit?.address || "",
      contact: editingUnit?.contact || "",
      contactPhone: editingUnit?.contactPhone || "",
      description: form.description,
      status: form.status,
      openedAt: form.openedAt,
      closedAt: form.status === "inactive" ? form.closedAt : "",
      theater: normalizeSalesUnitTheater(form.theater),
      groupAdminName,
      militaryCadreName,
      orgDeptName,
      unitLeaderName,
      // 仅按已有登录账号软关联；无账号则为空，不自动开通
      groupAdminId: resolveUserIdByName(groupAdminName, "group_admin"),
      militaryCadreId: resolveUserIdByName(militaryCadreName, "military_cadre"),
      orgDeptId: resolveUserIdByName(orgDeptName, "org_department"),
      unitLeaderId: resolveUserIdByName(unitLeaderName, "unit_leader"),
    };
    try {
      if (editingUnit) {
        await updateSalesUnit(editingUnit.id, data);
      } else {
        await addSalesUnit(data);
      }
      setDialogOpen(false);
    } catch (error: any) {
      alert("操作失败: " + (error.message || "未知错误"));
    }
  };

  const handleDelete = async () => {
    if (deleteId) {
      try {
        await deleteSalesUnit(deleteId);
        setDeleteId(null);
      } catch (error: any) {
        alert("删除失败: " + (error.message || "未知错误"));
      }
    }
  };

  return (
    <div>
      <PageHeader
        title="销售单位管理"
        description="管理各销售单位运营/停用状态与时间；停用后不纳入日常录入与选择。登录权限请在「权限分配」中开通"
        action={
          canEditUnit && (
            <Button onClick={openAdd}>
              <Plus className="mr-2 h-4 w-4" />
              新增单位
            </Button>
          )
        }
      />

      {/* Search + 状态 + 月份 */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 max-w-sm min-w-[200px]">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="搜索单位名称..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-10"
          />
        </div>
        <Select
          value={statusFilter}
          onValueChange={(v) => setStatusFilter(v as "all" | "active" | "inactive")}
        >
          <SelectTrigger className="w-36">
            <SelectValue placeholder="运营状态" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="active">仅运营中</SelectItem>
            <SelectItem value="inactive">仅已停用</SelectItem>
            <SelectItem value="all">全部状态</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={theaterFilter}
          onValueChange={(v) =>
            setTheaterFilter(v as "all" | SalesUnitTheater)
          }
        >
          <SelectTrigger className="w-36">
            <SelectValue placeholder="战区" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部战区</SelectItem>
            {SALES_UNIT_THEATER_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <CalendarDays className="h-4 w-4 text-muted-foreground" />
          <Select value={selectedMonth} onValueChange={setSelectedMonth}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {monthOptions.map((m) => (
                <SelectItem key={m.value} value={m.value}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Badge variant="secondary">共 {filteredUnits.length} 个单位</Badge>
      </div>
      <p className="mb-4 text-xs text-muted-foreground">
        人员数仅统计当前在职。利润与「盈亏分析」同口径。已停用单位默认不出现在销售/成本等录入的单位选择中；本页可切换「全部状态」查看。
      </p>

      {/* Table */}
      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>单位名称</TableHead>
                  <TableHead>战区</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>军工干部</TableHead>
                  <TableHead>组织部</TableHead>
                  <TableHead>单位负责人</TableHead>
                  <TableHead className="text-right">人员数</TableHead>
                  <TableHead className="text-right">
                    <button
                      type="button"
                      className="ml-auto inline-flex items-center gap-1 rounded px-1 py-0.5 font-medium hover:bg-muted/80"
                      onClick={handleToggleProfitSort}
                      title="点击按本月利润排序（与盈亏分析同口径）"
                    >
                      本月利润
                      {profitSortOrder === "desc" ? (
                        <ArrowDown className="h-3.5 w-3.5 text-emerald-600" />
                      ) : profitSortOrder === "asc" ? (
                        <ArrowUp className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
                      )}
                      {profitSortOrder === "desc" ? (
                        <span className="text-[10px] font-normal text-emerald-600">高→低</span>
                      ) : profitSortOrder === "asc" ? (
                        <span className="text-[10px] font-normal text-emerald-600">低→高</span>
                      ) : null}
                    </button>
                  </TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayedUnits.map((unit) => {
                  const stats = getUnitStats(unit.id);
                  return (
                    <TableRow key={unit.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                            <Building2 className="h-4 w-4 text-primary" />
                          </div>
                          <div>
                            <p className="font-medium">{unit.name}</p>
                            <p className="text-xs text-muted-foreground">{unit.description}</p>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">
                        {getSalesUnitTheaterLabel(unit.theater)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={isSalesUnitActive(unit) ? "secondary" : "outline"}
                          className={
                            isSalesUnitActive(unit)
                              ? "bg-emerald-50 text-emerald-700"
                              : "border-slate-300 text-slate-600"
                          }
                        >
                          {getSalesUnitStatusLabel(unit.status)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">{getManagerDisplay(unit.militaryCadreName, unit.militaryCadreId)}</TableCell>
                      <TableCell className="text-sm">{getManagerDisplay(unit.orgDeptName, unit.orgDeptId)}</TableCell>
                      <TableCell className="text-sm">{getManagerDisplay(unit.unitLeaderName, unit.unitLeaderId)}</TableCell>
                      <TableCell className="text-right">
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-primary hover:underline"
                          title={`查看「${unit.name}」全部人员（含离职）`}
                          onClick={() => navigate(`/personnel?unit=${unit.id}`)}
                        >
                          <Users className="h-3 w-3 text-muted-foreground" />
                          {stats.personnelCount}
                        </button>
                      </TableCell>
                      <TableCell
                        className={`text-right font-semibold ${
                          stats.profit >= 0 ? 'text-emerald-600' : 'text-red-600'
                        }`}
                      >
                        <button
                          type="button"
                          className="rounded px-1 py-0.5 hover:underline"
                          title={`查看「${unit.name}」${selectedMonth} 盈亏分析。结算 ${formatCurrency(stats.settlementIncome)} + 其他 ${formatCurrency(stats.otherIncome)} - 录入 ${formatCurrency(stats.manualCost)} - 薪酬 ${formatCurrency(stats.salaryPayCost)} - 社保公积金 ${formatCurrency(stats.socialHousingFundCost)}`}
                          onClick={() => navigate(
                            `/profit-analysis?unit=${unit.id}&month=${selectedMonth}`,
                          )}
                        >
                          {formatCurrency(stats.profit)}
                        </button>
                      </TableCell>
                      <TableCell className="text-right">
                        {canEditUnit ? (
                          <div className="flex justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              title="查看战报"
                              onClick={() => navigate(`/sales-battle-report?unit=${unit.id}`)}
                              className="text-violet-600 hover:text-violet-700"
                            >
                              <Swords className="h-4 w-4" />
                            </Button>
                            <Button variant="ghost" size="icon" onClick={() => openEdit(unit)}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button variant="ghost" size="icon" onClick={() => setDeleteId(unit.id)}>
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                          </div>
                        ) : (
                          <Button
                            variant="ghost"
                            size="icon"
                            title="查看战报"
                            onClick={() => navigate(`/sales-battle-report?unit=${unit.id}`)}
                            className="text-violet-600 hover:text-violet-700"
                          >
                            <Swords className="h-4 w-4" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {displayedUnits.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center py-12 text-muted-foreground">
                      暂无数据
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Add/Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingUnit ? "编辑销售单位" : "新增销售单位"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>单位名称 *</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="请输入单位名称"
              />
            </div>

            <div className="rounded-lg border p-4 space-y-4">
              <p className="text-sm font-semibold">运营状态</p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-2">
                  <Label>状态 *</Label>
                  <Select
                    value={form.status}
                    onValueChange={(v) => {
                      const status = v as SalesUnitStatus;
                      setForm((prev) => ({
                        ...prev,
                        status,
                        closedAt:
                          status === "inactive"
                            ? prev.closedAt || todayYmd()
                            : "",
                      }));
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">运营中</SelectItem>
                      <SelectItem value="inactive">已停用</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>所属战区 *</Label>
                  <Select
                    value={form.theater}
                    onValueChange={(v) =>
                      setForm({ ...form, theater: v as SalesUnitTheater })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SALES_UNIT_THEATER_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>开始运营日期 *</Label>
                  <Input
                    type="date"
                    value={form.openedAt}
                    onChange={(e) => setForm({ ...form, openedAt: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label>停用日期{form.status === "inactive" ? " *" : ""}</Label>
                  <Input
                    type="date"
                    value={form.closedAt}
                    disabled={form.status !== "inactive"}
                    onChange={(e) => setForm({ ...form, closedAt: e.target.value })}
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">
                设为「已停用」后，该单位不会出现在销售记录、成本录入、战报、工资核算等日常选择中；历史数据仍保留。
              </p>
            </div>

            {/* 管理人员：从人员名单点选姓名，仅展示，不开通账号 */}
            <div className="rounded-lg border p-4 space-y-4">
              <p className="text-sm font-semibold">管理人员（展示）</p>
              <p className="text-xs text-muted-foreground">
                从人员名单中点选姓名即可，仅用于单位信息展示，不会开通登录账号。
              </p>
              <div className="grid grid-cols-2 gap-4">
                <PersonnelNameSelect
                  label="军工干部"
                  value={form.militaryCadreName}
                  onChange={(v) => setForm({ ...form, militaryCadreName: v })}
                  options={personnelNameOptions}
                />
                <PersonnelNameSelect
                  label="组织部"
                  value={form.orgDeptName}
                  onChange={(v) => setForm({ ...form, orgDeptName: v })}
                  options={personnelNameOptions}
                />
                <PersonnelNameSelect
                  label="单位负责人"
                  value={form.unitLeaderName}
                  onChange={(v) => setForm({ ...form, unitLeaderName: v })}
                  options={personnelNameOptions}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label>备注说明</Label>
              <Textarea
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="单位描述或备注"
                rows={2}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>取消</Button>
            <Button onClick={handleSubmit}>{editingUnit ? "保存" : "新增"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除</AlertDialogTitle>
            <AlertDialogDescription>
              删除该销售单位将同时删除其下所有人员数据，此操作不可撤销。
            </AlertDialogDescription>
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
