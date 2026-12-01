import {
  useState,
  useMemo,
  useRef,
  useEffect,
  useDeferredValue,
  useCallback,
  startTransition,
} from "react";
import * as XLSX from "xlsx";
import { useData } from "@/context/DataContext";
import { useAuth } from "@/context/AuthContext";
import { usePermissions } from "@/hooks/usePermissions";
import { ExpandableCellText } from "@/components/ExpandableCellText";
import { PageHeader } from "@/components/PageHeader";
import { formatCurrency, formatDate, formatDateTime, roundMoney } from "@/lib/format";
import {
  calcSalePersonCommissionPreview,
  calcSalePersonCommissionPreviewFromRecord,
  findProductPersonCommission,
} from "@/lib/commissionReward";
import {
  findProductById,
  formatOrderCostDeductionRemark,
  formatOrderCostDeductionRemarkBrief,
  resolveOrderCostDeduction,
} from "@/lib/orderCostBase";
import {
  formatSaleActivityDisplayName,
  saleRecordHasActivity,
} from "@/lib/activityCost";
import {
  buildDefaultShares,
  formatShareLabel,
  getCollaboratorsAmountSum,
  getCollaboratorsShareSum,
  getPersonShareAmount,
  getPersonShareQuantity,
  getSaleShareMode,
  getSaleShares,
  resolveCollaboratorUnitId,
  validatePerformanceSplit,
  type SaleCollaborator,
  type SaleShareMode,
} from "@/lib/saleCollaborators";
import { resolveUnitIdAt } from "@/lib/unitAssignment";
import {
  filterPersonnelForSelect,
  formatPersonnelOptionLabel,
  partitionPersonnelByDuty,
} from "@/lib/personnelDuty";
import {
  buildSaleNameMaps,
  buildSalesDuplicateFingerprint,
  collectSimilarRecordIds,
  compareSaleDateDesc,
  getSalesRecordFingerprint,
  getSalesRecordSimilarityKey,
  normalizeSaleDate,
  sortAndGroupSaleRecords,
  type SaleNameMaps,
  type SaleRecordGroupMeta,
} from "@/lib/salesDuplicate";
import { salesRecordsApi, syncOrdersApi } from "@/lib/api";
import { SyncOrderFailuresDialog } from "@/components/SyncOrderFailuresDialog";
import {
  buildSalesReconcileExportRows,
  buildSalesReconcilePersonSummary,
  downloadSalesOrderReconcileExcel,
} from "@/lib/salesOrderReconcileExport";
import type { SalesRecord } from "@/types";
import {
  Plus, Search, Pencil, Trash2, RefreshCw, CloudDownload, Upload, FileSpreadsheet,
  CheckCircle2, AlertCircle, ChevronLeft, ChevronRight, Users, ZoomIn, Download,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Tabs, TabsContent, TabsList, TabsTrigger,
} from "@/components/ui/tabs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  UNCATEGORIZED,
  UNCATEGORIZED_LABEL,
  getProductDomainKey,
} from "./ProductSettlement/components/m-business-domain-section";

const SALE_STICKY_OPS =
  "sticky right-0 z-20 border-l shadow-[-8px_0_12px_-8px_rgba(0,0,0,0.16)]";

const UI_SCALE_KEY = "yeji.salesRecordsUiScale";
const UI_SCALE_OPTIONS = [
  { value: "1", label: "标准" },
  { value: "1.2", label: "放大" },
  { value: "1.35", label: "更大" },
] as const;
type UiScale = (typeof UI_SCALE_OPTIONS)[number]["value"];

function readUiScale(): UiScale {
  try {
    const v = localStorage.getItem(UI_SCALE_KEY);
    if (v === "1" || v === "1.2" || v === "1.35") return v;
  } catch {
    /* ignore */
  }
  return "1.2";
}

// ===================== 批量导入类型 =====================
interface ImportRow {
  rowIndex: number;
  customerName: string;
  productCategory: string;
  productName: string;
  orderAmount: number; // 订单金额
  totalAmount: number; // 实收金额
  orderType: string; // 订单类型
  salesUnitName: string;
  salesPersonName: string;
  saleDate: string;
  activityName: string; // 参加活动
  // 匹配结果
  matchedUnitId: string;
  matchedPersonId: string;
  matchedProductId: string;
  unitMatched: boolean;
  personMatched: boolean;
  productMatched: boolean;
  selected: boolean; // 是否勾选导入
  isDuplicate?: boolean; // 与已有记录或表内其他行完全相同
  duplicateReason?: string;
  duplicateExistingId?: string; // 可覆盖的已有记录 id
}

/** 每组完全相同的记录保留 1 笔（优先留同步单），返回可删的多余 id */
function pickDeletableDuplicateIds(
  records: SalesRecord[],
  maps: SaleNameMaps,
): string[] {
  const groups = new Map<string, SalesRecord[]>();
  for (const s of records) {
    const key = getSalesRecordFingerprint(s, maps);
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  const extraIds: string[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const syncedList = group.filter((s) => s.synced);
    const manualList = group.filter((s) => !s.synced);
    if (syncedList.length > 0) {
      // 有同步单时：保留 1 笔同步，其余同步 + 全部手动可删
      const sortedSynced = [...syncedList].sort((a, b) => {
        const dateDiff = (a.saleDate || "").localeCompare(b.saleDate || "");
        if (dateDiff !== 0) return dateDiff;
        return a.id.localeCompare(b.id);
      });
      extraIds.push(...sortedSynced.slice(1).map((s) => s.id));
      extraIds.push(...manualList.map((s) => s.id));
      continue;
    }
    const sorted = [...manualList].sort((a, b) => {
      const dateDiff = (a.saleDate || "").localeCompare(b.saleDate || "");
      if (dateDiff !== 0) return dateDiff;
      return a.id.localeCompare(b.id);
    });
    extraIds.push(...sorted.slice(1).map((s) => s.id));
  }
  return extraIds;
}

function markDuplicateImportRows(
  rows: ImportRow[],
  existing: SalesRecord[],
  productList: { id: string; name: string }[],
  personList: { id: string; name: string }[],
  unitList: { id: string; name: string }[],
): ImportRow[] {
  const maps = buildSaleNameMaps(productList, personList, unitList);
  const existingByKey = new Map<string, string>();
  for (const s of existing) {
    const key = getSalesRecordFingerprint(s, maps);
    if (!existingByKey.has(key)) existingByKey.set(key, s.id);
  }

  const seenInFile = new Set<string>();
  return rows.map((row) => {
    const key = buildSalesDuplicateFingerprint({
      customerName: row.customerName,
      productName: maps.productNameById.get(row.matchedProductId) || row.productName,
      orderAmount: row.orderAmount,
      totalAmount: row.totalAmount,
      orderType: row.orderType,
      unitName: maps.unitNameById.get(row.matchedUnitId) || row.salesUnitName,
      personName: maps.personNameById.get(row.matchedPersonId) || row.salesPersonName,
      saleDate: row.saleDate,
      activityName: row.activityName,
    });
    const existingId = existingByKey.get(key);
    const inFileDup = seenInFile.has(key);
    seenInFile.add(key);
    const isDuplicate = Boolean(existingId) || inFileDup;
    return {
      ...row,
      isDuplicate,
      duplicateReason: existingId
        ? "与系统中已有记录完全相同"
        : inFileDup
          ? "导入表内重复行"
          : "",
      duplicateExistingId: existingId,
      // 重复行仍默认勾选，允许正常导入；列表/预览可用筛选查看
      selected: row.selected,
    };
  });
}

// 表头别名：短词仅精确匹配，避免「客户」「类型」等误伤其他列
const HEADER_EXACT_ALIASES: Record<string, string[]> = {
  customerName: ["客户姓名", "客户名称", "客户名", "客户", "customer", "customername", "customer_name"],
  productCategory: ["产品类别", "产品分类", "类别", "category"],
  productName: ["购买产品", "产品名称", "产品", "product", "productname", "product_name"],
  orderAmount: ["订单金额", "原价", "orderamount", "order_amount"],
  totalAmount: ["实收金额", "实收", "成交金额", "amount", "total", "totalamount"],
  orderType: ["订单类型", "ordertype", "order_type"],
  salesUnitName: ["销售单位", "单位名称", "门店", "salesunit", "sales_unit"],
  salesPersonName: ["销售人员", "销售员", "业务员", "salesperson", "sales_person"],
  saleDate: ["成交日期", "销售日期", "saledate", "sale_date"],
  activityName: ["参加活动", "活动名称", "活动", "activity", "activityname"],
};

// 模糊匹配只用较长关键词，避免短别名串列
const HEADER_FUZZY_ALIASES: Record<string, string[]> = {
  customerName: ["客户姓名", "客户名称", "客户名", "customername"],
  productCategory: ["产品类别", "产品分类"],
  productName: ["购买产品", "产品名称", "productname"],
  orderAmount: ["订单金额", "orderamount"],
  totalAmount: ["实收金额", "成交金额", "totalamount"],
  orderType: ["订单类型", "ordertype"],
  salesUnitName: ["销售单位", "salesunit"],
  salesPersonName: ["销售人员", "销售员", "salesperson"],
  saleDate: ["成交日期", "销售日期", "saledate"],
  activityName: ["参加活动", "活动名称", "activityname"],
};

const FIXED_IMPORT_FIELDS = [
  "customerName",
  "productCategory",
  "productName",
  "orderAmount",
  "totalAmount",
  "orderType",
  "salesUnitName",
  "salesPersonName",
  "saleDate",
  "activityName",
] as const;

function normalizeHeader(h: string): string {
  return String(h ?? "")
    .replace(/^\ufeff/, "")
    .replace(/[\u200b\u00a0]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[（(].*?[）)]/g, ""); // 去掉括号备注，如 客户姓名(必填)
}

function matchHeader(header: string): string | null {
  const norm = normalizeHeader(header);
  if (!norm) return null;

  for (const [field, aliases] of Object.entries(HEADER_EXACT_ALIASES)) {
    if (aliases.some((a) => normalizeHeader(a) === norm)) return field;
  }

  for (const [field, aliases] of Object.entries(HEADER_FUZZY_ALIASES)) {
    if (aliases.some((a) => {
      const alias = normalizeHeader(a);
      return alias.length >= 3 && (norm.includes(alias) || alias.includes(norm));
    })) {
      return field;
    }
  }

  // 兜底：含「客户」且含「名」→ 客户姓名
  if (norm.includes("客户") && (norm.includes("名") || norm.includes("customer"))) {
    return "customerName";
  }
  return null;
}

function cellToString(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "number") {
    // Excel 日期序列数留给 parseDate 处理；普通数字直接转字符串
    return String(cell);
  }
  if (cell instanceof Date) {
    return cell.toISOString().slice(0, 10);
  }
  return String(cell).replace(/^\ufeff/, "").trim();
}

function parseDate(dateStr: string): string {
  const s = dateStr.trim();
  if (!s) return "";
  const ymdCompact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (ymdCompact) {
    const [, y, m, d] = ymdCompact;
    return `${y}-${m}-${d}`;
  }
  const excelNum = parseFloat(s);
  if (/^\d+(\.\d+)?$/.test(s) && !isNaN(excelNum) && excelNum > 30000 && excelNum < 80000) {
    const date = new Date(Date.UTC(1899, 11, 30) + excelNum * 86400000);
    return date.toISOString().slice(0, 10);
  }
  const normalized = normalizeSaleDate(s);
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return normalized;
  return s;
}

function parseAmount(s: string): number {
  const cleaned = s.trim().replace(/[¥￥,，\s元]/g, "");
  const n = parseFloat(cleaned);
  return isNaN(n) ? 0 : n;
}

/** Prefer match salesperson within the same unit */
function findMatchedPerson(
  personnel: { id: string; name: string; salesUnitId?: string }[],
  personName: string,
  unitId?: string,
): { id: string; name: string; salesUnitId?: string } | undefined {
  const name = (personName || "").trim();
  if (!name) return undefined;
  const pool = unitId
    ? personnel.filter((p) => p.salesUnitId === unitId)
    : personnel;
  const exact = pool.find((p) => (p.name || "").trim() === name);
  if (exact) return exact;
  const fuzzy = pool.find((p) => {
    const pn = (p.name || "").trim();
    return pn.includes(name) || name.includes(pn);
  });
  if (fuzzy) return fuzzy;
  return undefined;
}
/** 将二维表（含表头）解析为导入行 */
function parseImportMatrix(
  matrix: string[][],
  salesUnits: { id: string; name: string }[],
  personnel: { id: string; name: string; salesUnitId?: string }[],
  products: { id: string; name: string }[]
): ImportRow[] {
  const rows = matrix
    .map((r) => r.map((c) => cellToString(c)))
    .filter((r) => r.some((c) => c.trim()));
  if (rows.length < 2) return [];

  // 找表头行：优先包含「客户姓名/购买产品」的行
  let headerIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 5); i++) {
    const joined = rows[i].map(normalizeHeader).join("|");
    if (
      joined.includes("客户") ||
      joined.includes("购买产品") ||
      joined.includes("实收") ||
      joined.includes("customer")
    ) {
      headerIdx = i;
      break;
    }
  }

  const headers = rows[headerIdx];
  const columnMap: Record<number, string> = {};
  headers.forEach((h, idx) => {
    const field = matchHeader(h);
    if (field) columnMap[idx] = field;
  });

  const mappedFields = new Set(Object.values(columnMap));
  const useFixedOrder = !mappedFields.has("customerName") && !mappedFields.has("productName");

  const result: ImportRow[] = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const cells = rows[i];
    // 跳过重复表头行
    const firstCellNorm = normalizeHeader(cells[0] || "");
    if (
      firstCellNorm === "客户姓名" ||
      firstCellNorm === "客户名称" ||
      firstCellNorm === "customername"
    ) {
      continue;
    }

    const data: Record<string, string> = {};
    if (useFixedOrder) {
      FIXED_IMPORT_FIELDS.forEach((field, idx) => {
        data[field] = cells[idx] || "";
      });
    } else {
      Object.entries(columnMap).forEach(([idx, field]) => {
        data[field] = cells[parseInt(idx, 10)] || "";
      });
      // 表头未识别到客户列时，尝试第 1 列兜底
      if (!data.customerName) {
        const first = cells[0] || "";
        if (first && !matchHeader(first)) data.customerName = first;
      }
    }

    const unitName = (data.salesUnitName || "").trim();
    const personName = (data.salesPersonName || "").trim();
    const productName = (data.productName || "").trim();
    const customerName = (data.customerName || "").trim();

    // 整行几乎为空则跳过
    if (!customerName && !productName && !unitName && !personName) continue;

    const matchedUnit = unitName
      ? salesUnits.find((u) => u.name === unitName || u.name.includes(unitName) || unitName.includes(u.name))
      : undefined;
    const matchedPerson = personName
      ? findMatchedPerson(personnel, personName, matchedUnit?.id)
      : undefined;
    const matchedProduct = productName
      ? products.find((p) => p.name === productName || p.name.includes(productName) || productName.includes(p.name))
      : undefined;

    result.push({
      rowIndex: result.length + 1,
      customerName,
      productCategory: (data.productCategory || "").trim(),
      productName,
      orderAmount: parseAmount(data.orderAmount || "0"),
      totalAmount: parseAmount(data.totalAmount || "0"),
      orderType: (data.orderType || "").trim(),
      salesUnitName: unitName,
      salesPersonName: personName,
      saleDate: parseDate(data.saleDate || ""),
      activityName: (data.activityName || "").trim(),
      matchedUnitId: matchedUnit?.id || "",
      matchedPersonId: matchedPerson?.id || "",
      matchedProductId: matchedProduct?.id || "",
      unitMatched: !!matchedUnit,
      personMatched: !!matchedPerson,
      productMatched: !!matchedProduct,
      selected: true,
    });
  }

  return result;
}

function textToMatrix(text: string): string[][] {
  const cleaned = text.replace(/^\ufeff/, "").trim();
  if (!cleaned) return [];
  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length === 0) return [];

  const sampleLine = lines[0];
  const delimiter = sampleLine.includes("\t")
    ? "\t"
    : (sampleLine.split(",").length >= sampleLine.split("，").length ? "," : "，");

  return lines.map((line) => line.split(delimiter).map((c) => c.trim()));
}

/** 销售记录「产品类型」筛选键：有 productId 用 id，否则用同步未匹配的产品名 */
function saleProductFilterKey(s: Pick<SalesRecord, "productId" | "productName">): string {
  if (s.productId) return s.productId;
  const name = (s.productName || "").trim();
  return name ? `name:${name}` : "__unknown__";
}

function saleProductFilterLabel(
  key: string,
  products: { id: string; name: string }[],
): string {
  if (key === "__unknown__") return "（未匹配产品）";
  if (key.startsWith("name:")) return key.slice(5);
  return products.find((p) => p.id === key)?.name || key;
}

/** 录入/导入时间：优先接口字段，旧数据从 id 时间戳还原 */
function resolveSalesRecordCreatedAt(
  record: Pick<SalesRecord, "id" | "createdAt">,
): string {
  const raw = (record.createdAt || "").trim();
  if (raw) return raw;
  const m = /^sr_(\d{13})_/i.exec(record.id || "");
  if (!m) return "";
  const d = new Date(Number(m[1]));
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** 比较用：归一成可 localeCompare 的本地时间串 */
function createdAtCompareKey(isoOrText: string): string {
  if (!isoOrText) return "";
  const d = new Date(isoOrText);
  if (Number.isNaN(d.getTime())) return isoOrText;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function createdAtHourKey(isoOrText: string): string {
  const key = createdAtCompareKey(isoOrText);
  return key ? key.slice(0, 13) : ""; // YYYY-MM-DD HH
}

type ImportBatchChip = {
  hourKey: string;
  label: string;
  count: number;
  from: string;
  to: string;
};

function readSalesRecordsQuery() {
  if (typeof window === "undefined") {
    return { unit: "all", person: "all", from: "", to: "", product: "all" };
  }
  const q = new URLSearchParams(window.location.search);
  return {
    unit: q.get("unit") || "all",
    person: q.get("person") || "all",
    from: q.get("from") || "",
    to: q.get("to") || "",
    product: q.get("product") || "all",
  };
}

export default function SalesRecords() {
  const {
    products, ensureProductByName, ensurePersonnelByName, addSalesRecord, updateSalesRecord, deleteSalesRecord,
    refreshSyncedOrders, refreshAll, syncedLoading, productPersonCommissions: ppcList,
  } = useData();
  const { user } = useAuth();
  const { visibleSalesUnits: salesUnits, visiblePersonnel: personnel, visibleSalesRecords: salesRecords, canEditSales, isReadOnly } = usePermissions();
  const initialQuery = readSalesRecordsQuery();
  const [search, setSearch] = useState("");
  const [filterUnit, setFilterUnit] = useState(initialQuery.unit);
  const [filterPerson, setFilterPerson] = useState(initialQuery.person);
  /** 筛选/录单人员下拉是否显示离职人员（默认隐藏，便于梳理） */
  const [showResignedPersonnel, setShowResignedPersonnel] = useState(false);
  const [filterSync, setFilterSync] = useState("all"); // all | manual | synced
  const [filterDomain, setFilterDomain] = useState("all");
  /** 购买产品（产品类型） */
  const [filterProduct, setFilterProduct] = useState(initialQuery.product);
  const [filterDuplicate, setFilterDuplicate] = useState<
    "all" | "duplicate" | "similar" | "unique"
  >("all");
  /** 是否参加活动：all | with | without */
  const [filterActivity, setFilterActivity] = useState<"all" | "with" | "without">("all");
  const [importDupFilter, setImportDupFilter] = useState<"all" | "duplicate" | "unique">("all");
  const [dateFrom, setDateFrom] = useState(initialQuery.from);
  const [dateTo, setDateTo] = useState(initialQuery.to);
  /** 录入/导入日期筛选（按本地日，与列表「录入时间」一致） */
  const [createdFrom, setCreatedFrom] = useState("");
  const [createdTo, setCreatedTo] = useState("");
  /** 精确到小时的批次筛选（点「近期导入批次」时写入） */
  const [createdHourFrom, setCreatedHourFrom] = useState("");
  const [createdHourTo, setCreatedHourTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<SalesRecord | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [similarityDismissals, setSimilarityDismissals] = useState<string[]>([]);
  // 批量删除
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [syncFailuresOpen, setSyncFailuresOpen] = useState(false);
  const [syncFailureTotal, setSyncFailureTotal] = useState(0);
  const [pullingSync, setPullingSync] = useState(false);

  // 批量导入状态
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importRows, setImportRows] = useState<ImportRow[]>([]);
  const [importStep, setImportStep] = useState<"input" | "preview">("input");
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const tableCardRef = useRef<HTMLDivElement>(null);
  const [highlightSynced, setHighlightSynced] = useState(false);
  const [uiScale, setUiScale] = useState<UiScale>(readUiScale);

  function handleChangeUiScale(next: UiScale) {
    setUiScale(next);
    try {
      localStorage.setItem(UI_SCALE_KEY, next);
    } catch {
      /* ignore */
    }
  }

  const [form, setForm] = useState({
    salesUnitId: "",
    salesUnitName: "",
    personnelId: "",
    productId: "",
    quantity: 1,
    unitPrice: 0,
    saleDate: new Date().toISOString().slice(0, 10),
    remark: "",
    orderAmount: 0,
    orderType: "",
    customerName: "",
    activityName: "",
    /** auto=按产品成本；manual=本单手工扣成本 */
    costDeductionMode: "auto" as "auto" | "manual",
    costDeductionManual: 0,
  });
  /** 是否开启订单分业绩（编辑对应订单时配置） */
  const [isSplitPerformance, setIsSplitPerformance] = useState(false);
  const [shareMode, setShareMode] = useState<SaleShareMode>("percent");
  const [collaborators, setCollaborators] = useState<SaleCollaborator[]>([]);
  const isEditingSynced = Boolean(editingRecord?.synced);

  const saleNameMaps = useMemo(
    () => buildSaleNameMaps(products, personnel, salesUnits),
    [products, personnel, salesUnits],
  );

  useEffect(() => {
    let cancelled = false;
    salesRecordsApi.listSimilarityDismissals()
      .then((list) => {
        if (!cancelled) setSimilarityDismissals(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (!cancelled) setSimilarityDismissals([]);
      });
    return () => { cancelled = true; };
  }, []);

  const refreshSyncFailureCount = () => {
    syncOrdersApi
      .listFailures({ limit: 1, offset: 0 })
      .then((r) => setSyncFailureTotal(r.total ?? 0))
      .catch(() => setSyncFailureTotal(0));
  };

  useEffect(() => {
    refreshSyncFailureCount();
  }, []);

  /** 系统中业务内容相同的销售记录 id（出现次数 > 1，忽略手动/生态圈来源） */
  const duplicateRecordIdSet = useMemo(() => {
    const keyCounts = new Map<string, number>();
    const idToKey = new Map<string, string>();
    for (const s of salesRecords) {
      const key = getSalesRecordFingerprint(s, saleNameMaps);
      idToKey.set(s.id, key);
      keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
    }
    const set = new Set<string>();
    idToKey.forEach((key, id) => {
      if ((keyCounts.get(key) || 0) > 1) set.add(id);
    });
    return set;
  }, [salesRecords, saleNameMaps]);

  const dismissedSimilaritySet = useMemo(
    () => new Set(similarityDismissals),
    [similarityDismissals],
  );

  /** 相似扫描较重：延后计算，避免拖慢勾选/筛选等轻量交互 */
  const deferredSalesForSimilar = useDeferredValue(salesRecords);
  const deferredNameMapsForSimilar = useDeferredValue(saleNameMaps);
  const deferredDupSetForSimilar = useDeferredValue(duplicateRecordIdSet);

  /** 疑似相似（单位/订单类型可不同），排除确定重复与已确认不重复 */
  const similarRecordIdSet = useMemo(
    () => collectSimilarRecordIds(deferredSalesForSimilar, deferredNameMapsForSimilar, {
      duplicateIdSet: deferredDupSetForSimilar,
      dismissedFingerprints: dismissedSimilaritySet,
    }),
    [
      deferredSalesForSimilar,
      deferredNameMapsForSimilar,
      deferredDupSetForSimilar,
      dismissedSimilaritySet,
    ],
  );

  const productById = useMemo(() => {
    const map = new Map(products.map((p) => [p.id, p]));
    return map;
  }, [products]);

  const personnelById = useMemo(() => {
    const map = new Map(personnel.map((p) => [p.id, p]));
    return map;
  }, [personnel]);

  const domainOptions = useMemo(() => {
    const set = new Set<string>();
    let hasUncategorized = false;
    products.forEach((p) => {
      const key = getProductDomainKey(p);
      if (key === UNCATEGORIZED) hasUncategorized = true;
      else set.add(key);
    });
    // 销售记录里找不到产品时，也视作未分类
    for (const s of salesRecords) {
      if (!productById.get(s.productId)) hasUncategorized = true;
    }
    const list = Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
    if (hasUncategorized) list.push(UNCATEGORIZED);
    return list;
  }, [products, salesRecords, productById]);

  const productTypeOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of salesRecords) {
      const key = saleProductFilterKey(s);
      if (map.has(key)) continue;
      map.set(key, saleProductFilterLabel(key, products));
    }
    return Array.from(map.entries())
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
  }, [salesRecords, products]);

  /** 系统内已出现过的活动名，供表单下拉选择 */
  const activityOptions = useMemo(() => {
    const set = new Set<string>();
    for (const s of salesRecords) {
      const name = (s.activityName || "").trim();
      if (!name || name === "无活动") continue;
      set.add(name);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [salesRecords]);

  /** 搜索延后过滤，避免每敲一字都扫全量销售记录 */
  const deferredSearch = useDeferredValue(search);
  const searchLower = deferredSearch.toLowerCase();
  const baseFilteredRecords = useMemo(() => {
    return salesRecords
      .filter((s) => {
        const person = personnelById.get(s.personnelId);
        const product = productById.get(s.productId);
        const personName = person?.name || s.salesPersonName || "";
        const productName = product?.name || s.productName || "";
        const matchSearch =
          !searchLower
          || personName.toLowerCase().includes(searchLower)
          || productName.toLowerCase().includes(searchLower)
          || (s.customerName || "").toLowerCase().includes(searchLower)
          || (s.externalOrderId || "").toLowerCase().includes(searchLower);
        const matchUnit =
          filterUnit === "all" || saleMatchesUnitFilter(s, filterUnit);
        const matchPerson =
          filterPerson === "all"
          || s.personnelId === filterPerson
          || (s.collaborators || []).some((c) => c.personnelId === filterPerson);
        const matchSync = filterSync === "all" || (filterSync === "synced" ? s.synced : !s.synced);
        const domainKey = product ? getProductDomainKey(product) : UNCATEGORIZED;
        const matchDomain = filterDomain === "all" || domainKey === filterDomain;
        const matchProduct =
          filterProduct === "all"
          || saleProductFilterKey(s) === filterProduct;
        const saleDate = normalizeSaleDate(s.saleDate);
        const matchFrom = !dateFrom || saleDate >= dateFrom;
        const matchTo = !dateTo || saleDate <= dateTo;
        const createdKey = createdAtCompareKey(resolveSalesRecordCreatedAt(s));
        const createdDay = createdKey.slice(0, 10);
        const matchCreatedDay =
          (!createdFrom || (createdDay && createdDay >= createdFrom))
          && (!createdTo || (createdDay && createdDay <= createdTo));
        const matchCreatedHour =
          (!createdHourFrom || (createdKey && createdKey >= createdHourFrom))
          && (!createdHourTo || (createdKey && createdKey <= createdHourTo));
        const actName = (s.activityName || "").trim();
        const hasActivity = !!actName && actName !== "无活动";
        const matchActivity =
          filterActivity === "all"
          || (filterActivity === "with" ? hasActivity : !hasActivity);
        return matchSearch && matchUnit && matchPerson && matchSync
          && matchDomain && matchProduct && matchFrom && matchTo
          && matchCreatedDay && matchCreatedHour && matchActivity;
      })
      .sort(compareSaleDateDesc);
  }, [
    salesRecords, personnelById, productById, searchLower, filterUnit, filterPerson, filterSync,
    filterDomain, filterProduct, filterActivity, dateFrom, dateTo,
    createdFrom, createdTo, createdHourFrom, createdHourTo, personnel,
  ]);

  const duplicateCountInFilters = useMemo(
    () => baseFilteredRecords.filter((s) => duplicateRecordIdSet.has(s.id)).length,
    [baseFilteredRecords, duplicateRecordIdSet],
  );

  const similarCountInFilters = useMemo(
    () => baseFilteredRecords.filter((s) => similarRecordIdSet.has(s.id)).length,
    [baseFilteredRecords, similarRecordIdSet],
  );

  const { filteredRecords, recordGroupMeta } = useMemo(() => {
    const emptyMeta = null as Map<string, SaleRecordGroupMeta> | null
    if (filterDuplicate === "duplicate") {
      const list = baseFilteredRecords.filter((s) => duplicateRecordIdSet.has(s.id));
      const { sorted, meta } = sortAndGroupSaleRecords(list, saleNameMaps, "duplicate");
      return { filteredRecords: sorted, recordGroupMeta: meta }
    }
    if (filterDuplicate === "similar") {
      const list = baseFilteredRecords.filter((s) => similarRecordIdSet.has(s.id));
      const { sorted, meta } = sortAndGroupSaleRecords(list, saleNameMaps, "similar");
      return { filteredRecords: sorted, recordGroupMeta: meta }
    }
    if (filterDuplicate === "unique") {
      return {
        filteredRecords: baseFilteredRecords.filter(
          (s) => !duplicateRecordIdSet.has(s.id) && !similarRecordIdSet.has(s.id),
        ),
        recordGroupMeta: emptyMeta,
      }
    }
    return { filteredRecords: baseFilteredRecords, recordGroupMeta: emptyMeta }
  }, [
    baseFilteredRecords,
    filterDuplicate,
    duplicateRecordIdSet,
    similarRecordIdSet,
    saleNameMaps,
  ]);

  // 筛选条件变化时回到第 1 页
  useEffect(() => {
    setPage(1);
  }, [
    search, filterUnit, filterPerson, filterSync, filterDomain, filterProduct,
    filterDuplicate, filterActivity, dateFrom, dateTo,
    createdFrom, createdTo, createdHourFrom, createdHourTo, pageSize,
  ]);

  /** 手工/导入记录按「录入小时」汇总，便于点选整批删除 */
  const recentImportBatches = useMemo((): ImportBatchChip[] => {
    const counts = new Map<string, number>();
    for (const s of salesRecords) {
      if (s.synced) continue;
      const hour = createdAtHourKey(resolveSalesRecordCreatedAt(s));
      if (!hour) continue;
      counts.set(hour, (counts.get(hour) || 0) + 1);
    }
    return Array.from(counts.entries())
      .filter(([, count]) => count >= 20)
      .sort((a, b) => b[0].localeCompare(a[0]))
      .slice(0, 8)
      .map(([hourKey, count]) => ({
        hourKey,
        label: `${hourKey}:00`,
        count,
        from: `${hourKey}:00:00`,
        to: `${hourKey}:59:59`,
      }));
  }, [salesRecords]);

  const hasCreatedFilter = Boolean(
    createdFrom || createdTo || createdHourFrom || createdHourTo,
  );

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedRecords = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredRecords.slice(start, start + pageSize);
  }, [filteredRecords, safePage, pageSize]);

  // 统计
  const syncedCount = useMemo(() => salesRecords.filter((s) => s.synced).length, [salesRecords]);
  const manualCount = useMemo(() => salesRecords.filter((s) => !s.synced).length, [salesRecords]);

  // 可批量删除的记录（当前页，含同步订单）
  const selectableRecords = useMemo(() => pagedRecords, [pagedRecords]);
  /** 重复筛选下：每组保留 1 笔后，其余可删 id */
  const duplicateExtraDeletableIdSet = useMemo(
    () => new Set(pickDeletableDuplicateIds(filteredRecords, saleNameMaps)),
    [filteredRecords, saleNameMaps],
  );
  const pageSelectTargets = useMemo(
    () => (filterDuplicate === "duplicate"
      ? selectableRecords.filter((s) => duplicateExtraDeletableIdSet.has(s.id))
      : selectableRecords),
    [filterDuplicate, selectableRecords, duplicateExtraDeletableIdSet],
  );
  const allSelected = pageSelectTargets.length > 0
    && pageSelectTargets.every((s) => selectedIds.has(s.id));
  const someSelected = pageSelectTargets.some((s) => selectedIds.has(s.id));

  // 根据筛选单位过滤人员（默认不含离职）
  const availablePersonnel = useMemo(() => {
    const byUnit = filterUnit === "all"
      ? personnel
      : personnel.filter((p) => p.salesUnitId === filterUnit);
    return filterPersonnelForSelect(byUnit, {
      includeResigned: showResignedPersonnel,
      keepIds: [filterPerson !== "all" ? filterPerson : undefined],
    });
  }, [personnel, filterUnit, showResignedPersonnel, filterPerson]);

  // 表单：按单位 + 成交日归属；默认只显示成交日仍在岗，已选离职人保留
  const formPersonnel = useMemo(() => {
    const byUnit = !form.salesUnitId
      ? personnel
      : personnel.filter(
        (p) =>
          resolveUnitIdAt(p, form.saleDate) === form.salesUnitId
          || p.salesUnitId === form.salesUnitId,
      );
    return filterPersonnelForSelect(byUnit, {
      includeResigned: showResignedPersonnel,
      asOfDate: form.saleDate,
      keepIds: [form.personnelId],
    });
  }, [personnel, form.salesUnitId, form.saleDate, form.personnelId, showResignedPersonnel]);

  const getUnitName = (s: SalesRecord) => {
    if (s.salesUnitId) return salesUnits.find((u) => u.id === s.salesUnitId)?.name || s.salesUnitName || "-";
    return s.salesUnitName || "（未匹配）";
  };
  const getPersonnelName = (s: SalesRecord) => {
    if (s.collaborators && s.collaborators.length > 1) {
      return s.collaborators
        .map((c) => {
          const person = personnel.find((p) => p.id === c.personnelId);
          const name = person?.name || "-";
          const unitId = c.salesUnitId
            || (person ? resolveUnitIdAt(person, s.saleDate) || person.salesUnitId : "");
          const unitName = salesUnits.find((u) => u.id === unitId)?.name;
          const label = unitName ? `${unitName}·${name}` : name;
          return formatShareLabel(s, c, label);
        })
        .join(" / ");
    }
    if (s.personnelId) return personnel.find((p) => p.id === s.personnelId)?.name || s.salesPersonName || "-";
    return s.salesPersonName || "（未匹配）";
  };

  function getShareUnitId(c: SaleCollaborator): string {
    if (c.salesUnitId) return c.salesUnitId;
    const person = personnel.find((p) => p.id === c.personnelId);
    if (!person) return "";
    return resolveUnitIdAt(person, form.saleDate) || person.salesUnitId || "";
  }

  function getPersonnelForShareUnit(unitId: string, keepPersonnelId?: string) {
    if (!unitId) return [];
    const byUnit = personnel.filter(
      (p) =>
        resolveUnitIdAt(p, form.saleDate) === unitId
        || p.salesUnitId === unitId,
    );
    return filterPersonnelForSelect(byUnit, {
      includeResigned: showResignedPersonnel,
      asOfDate: form.saleDate,
      keepIds: [keepPersonnelId],
    });
  }

  function renderPersonnelSelectItems(
    people: typeof personnel,
    options?: { withPosition?: boolean; asOfDate?: string },
  ) {
    const asOfDate = options?.asOfDate;
    const withPosition = options?.withPosition;
    const { onDuty, resigned } = partitionPersonnelByDuty(people, asOfDate);
    if (resigned.length === 0) {
      return people.map((p) => (
        <SelectItem key={p.id} value={p.id}>
          {formatPersonnelOptionLabel(p, { withPosition, asOfDate })}
        </SelectItem>
      ));
    }
    return (
      <>
        {onDuty.length > 0 && (
          <SelectGroup>
            <SelectLabel>在职</SelectLabel>
            {onDuty.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {formatPersonnelOptionLabel(p, { withPosition, asOfDate })}
              </SelectItem>
            ))}
          </SelectGroup>
        )}
        <SelectGroup>
          <SelectLabel>离职</SelectLabel>
          {resigned.map((p) => (
            <SelectItem key={p.id} value={p.id} className="text-muted-foreground">
              {formatPersonnelOptionLabel(p, { withPosition, asOfDate })}
            </SelectItem>
          ))}
        </SelectGroup>
      </>
    );
  }

  function enrichShareRow(c: SaleCollaborator, saleDate: string): SaleCollaborator {
    if (c.salesUnitId || !c.personnelId) return { ...c };
    const person = personnel.find((p) => p.id === c.personnelId);
    if (!person) return { ...c };
    return {
      ...c,
      salesUnitId: resolveUnitIdAt(person, saleDate) || person.salesUnitId || undefined,
    };
  }

  function getRecorderPerson() {
    if (!user?.name) return undefined;
    return personnel.find((p) => (p.name || "").trim() === user.name.trim());
  }

  function ensureRecorderOnForm() {
    if (form.personnelId && form.salesUnitId) {
      return { personnelId: form.personnelId, salesUnitId: form.salesUnitId };
    }
    const me = getRecorderPerson();
    const salesUnitId = me
      ? (resolveUnitIdAt(me, form.saleDate) || me.salesUnitId || form.salesUnitId || salesUnits[0]?.id || "")
      : (form.salesUnitId || salesUnits[0]?.id || "");
    const personnelId = me?.id || form.personnelId || "";
    if (personnelId !== form.personnelId || salesUnitId !== form.salesUnitId) {
      setForm((prev) => ({ ...prev, personnelId, salesUnitId }));
    }
    return { personnelId, salesUnitId };
  }

  function getPrimaryShareLabel(c: SaleCollaborator) {
    const person = personnel.find((p) => p.id === c.personnelId)
      || personnel.find((p) => p.id === form.personnelId);
    const unitId = c.salesUnitId || form.salesUnitId || getShareUnitId(c);
    const unitName = salesUnits.find((u) => u.id === unitId)?.name || "-";
    const name = person?.name || "-";
    return `${unitName} · ${name}`;
  }

  const totalAmount = form.quantity * form.unitPrice;
  const formProduct = findProductById(products, form.productId);
  const formCostResolved = resolveOrderCostDeduction(
    {
      totalAmount,
      quantity: form.quantity,
      unitPrice: form.unitPrice,
      costDeductionOverride:
        form.costDeductionMode === "manual" ? form.costDeductionManual : null,
    },
    formProduct,
  );

  const openAdd = () => {
    setEditingRecord(null);
    setIsSplitPerformance(false);
    setShareMode("percent");
    setCollaborators([]);
    const saleDate = new Date().toISOString().slice(0, 10);
    const me = getRecorderPerson();
    const defaultUnitId = me
      ? (resolveUnitIdAt(me, saleDate) || me.salesUnitId || salesUnits[0]?.id || "")
      : (salesUnits[0]?.id || "");
    setForm({
      salesUnitId: defaultUnitId,
      salesUnitName: salesUnits.find((u) => u.id === defaultUnitId)?.name || "",
      personnelId: me?.id || "",
      productId: "",
      quantity: 1,
      unitPrice: 0,
      saleDate,
      remark: "",
      orderAmount: 0,
      orderType: "",
      customerName: "",
      activityName: "无活动",
      costDeductionMode: "auto",
      costDeductionManual: 0,
    });
    setDialogOpen(true);
  };

  const openEdit = (record: SalesRecord) => {
    setEditingRecord(record);
    const cols = record.collaborators || [];
    const splitOn = cols.length >= 2;
    const mode = getSaleShareMode(record);
    setIsSplitPerformance(splitOn);
    setShareMode(mode);
    setCollaborators(
      splitOn
        ? cols.map((c, idx) => {
          const enriched = enrichShareRow(c, record.saleDate);
          if (idx === 0) {
            return {
              ...enriched,
              personnelId: record.personnelId || enriched.personnelId,
              salesUnitId: record.salesUnitId || enriched.salesUnitId,
            };
          }
          return enriched;
        })
        : buildDefaultShares(
          record.personnelId || "",
          mode,
          record.totalAmount || 0,
          "",
          record.salesUnitId || "",
          record.salesUnitId || "",
        ),
    );
    const isManualCost =
      record.costDeductionOverride !== undefined
      && record.costDeductionOverride !== null;
    setForm({
      salesUnitId: record.salesUnitId,
      salesUnitName:
        salesUnits.find((u) => u.id === record.salesUnitId)?.name
        || record.salesUnitName
        || "",
      personnelId: record.personnelId,
      productId: record.productId,
      quantity: record.quantity,
      unitPrice: record.unitPrice,
      saleDate: record.saleDate,
      remark: record.remark,
      orderAmount: record.orderAmount || 0,
      orderType: record.orderType || "",
      customerName: record.customerName || "",
      activityName: (record.activityName || "").trim() || "无活动",
      costDeductionMode: isManualCost ? "manual" : "auto",
      costDeductionManual: isManualCost
        ? Number(record.costDeductionOverride) || 0
        : resolveOrderCostDeduction(
          record,
          findProductById(products, record.productId),
        ).systemCost,
    });
    setDialogOpen(true);
  };

  /** 点击同步笔数：筛选仅同步订单并滚动到列表 */
  function handleJumpToSyncedOrders() {
    if (syncedCount <= 0) return;
    setSearch("");
    setFilterUnit("all");
    setFilterPerson("all");
    setFilterSync("synced");
    setFilterDomain("all");
    setFilterDuplicate("all");
    setDateFrom("");
    setDateTo("");
    setPage(1);
    setHighlightSynced(true);
    window.setTimeout(() => {
      tableCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
    window.setTimeout(() => setHighlightSynced(false), 2500);
  }

  function handleChangeShareMode(nextMode: SaleShareMode) {
    if (nextMode === shareMode) return;
    const orderTotal = form.quantity * form.unitPrice;
    setShareMode(nextMode);
    setCollaborators((prev) => {
      if (prev.length < 2) {
        return buildDefaultShares(
          form.personnelId,
          nextMode,
          orderTotal,
          "",
          form.salesUnitId,
          form.salesUnitId,
        );
      }
      if (nextMode === "amount") {
        return prev.map((c) => {
          const pct = Number(c.sharePercent) || 0;
          const amount = Math.round(orderTotal * pct) / 100;
          return { ...c, shareAmount: amount, sharePercent: pct };
        });
      }
      return prev.map((c) => {
        const amount = Number(c.shareAmount) || 0;
        const pct = orderTotal > 0
          ? Math.round((amount / orderTotal) * 1000) / 10
          : 0;
        return { ...c, sharePercent: pct, shareAmount: amount };
      });
    });
  }
  const getProductName = (s: SalesRecord) => {
    if (s.productId) return products.find((p) => p.id === s.productId)?.name || s.productName || "-";
    return s.productName || "（未匹配）";
  };

  const handleProductChange = (productId: string) => {
    const product = products.find((p) => p.id === productId);
    setForm({ ...form, productId, unitPrice: product?.unitPrice || 0 });
  };

  const handleUnitChange = (unitId: string) => {
    const unitName = salesUnits.find((u) => u.id === unitId)?.name || "";
    setForm({
      ...form,
      salesUnitId: unitId,
      salesUnitName: unitName,
      personnelId: isEditingSynced ? form.personnelId : "",
    });
  };

  function resolveUnitNameForPayload(unitId: string, fallback?: string) {
    return salesUnits.find((u) => u.id === unitId)?.name || fallback || "";
  }

  function buildSalesRecordPayload(extra: Record<string, unknown> = {}) {
    const {
      costDeductionMode,
      costDeductionManual,
      ...rest
    } = form;
    return {
      ...rest,
      ...extra,
      totalAmount: form.quantity * form.unitPrice,
      costDeductionOverride:
        costDeductionMode === "manual" ? Number(costDeductionManual) || 0 : null,
    };
  }

  const handleSubmit = async () => {
    if (!form.productId) return;
    if (!isSplitPerformance && (!form.salesUnitId || !form.personnelId)) return;
    const orderTotal = form.quantity * form.unitPrice;
    let payloadCollaborators: SaleCollaborator[] | undefined;
    let payloadShareMode: SaleShareMode | undefined;
    if (isSplitPerformance) {
      const list = collaborators.map((c, idx) => {
        if (idx === 0) {
          return {
            ...c,
            personnelId: form.personnelId || c.personnelId,
            salesUnitId: form.salesUnitId || c.salesUnitId || getShareUnitId(c) || undefined,
          };
        }
        return {
          ...c,
          salesUnitId: c.salesUnitId || getShareUnitId(c) || undefined,
        };
      });
      for (const c of list) {
        if (!c.salesUnitId) {
          alert("请为每一位分摊人选择销售单位");
          return;
        }
        if (!c.personnelId) {
          alert("请为每一位分摊人选择人员");
          return;
        }
      }
      const check = validatePerformanceSplit(shareMode, list, orderTotal);
      if (!check.ok) {
        alert(check.message);
        return;
      }
      payloadCollaborators = list;
      payloadShareMode = shareMode;
      const primary = list[0];
      const primaryUnitId = primary.salesUnitId || form.salesUnitId;
      try {
        const payload = buildSalesRecordPayload({
          salesUnitId: primaryUnitId,
          salesUnitName: resolveUnitNameForPayload(primaryUnitId, form.salesUnitName),
          personnelId: primary.personnelId,
          collaborators: payloadCollaborators,
          shareMode: payloadShareMode,
        });
        if (editingRecord) {
          await updateSalesRecord(editingRecord.id, payload);
        } else {
          await addSalesRecord(payload);
        }
        setDialogOpen(false);
      } catch (error: any) {
        alert("操作失败: " + (error.message || "未知错误"));
      }
      return;
    } else {
      payloadCollaborators = [];
      payloadShareMode = undefined;
    }
    try {
      const payload = buildSalesRecordPayload({
        salesUnitName: resolveUnitNameForPayload(form.salesUnitId, form.salesUnitName),
        collaborators: payloadCollaborators,
        shareMode: payloadShareMode,
      });
      if (editingRecord) {
        await updateSalesRecord(editingRecord.id, payload);
      } else {
        await addSalesRecord(payload);
      }
      setDialogOpen(false);
    } catch (error: any) {
      alert("操作失败: " + (error.message || "未知错误"));
    }
  };

  const handleDelete = async () => {
    if (deleteId) {
      try {
        await deleteSalesRecord(deleteId);
        setDeleteId(null);
      } catch (error: any) {
        alert("删除失败: " + (error.message || "未知错误"));
      }
    }
  };

  // 批量选择
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleSelectAll = (select: boolean) => {
    setSelectedIds(select ? new Set(pageSelectTargets.map((s) => s.id)) : new Set());
  };
  const clearSelection = () => setSelectedIds(new Set());

  /** 点击「重复 N 笔」：打开/关闭仅重复筛选，便于勾选后批量删除 */
  function handleToggleDuplicateFilter() {
    if (filterDuplicate === "duplicate") {
      setFilterDuplicate("all");
      return;
    }
    setFilterDuplicate("duplicate");
    setPage(1);
    clearSelection();
  }

  function handleToggleSimilarFilter() {
    if (filterDuplicate === "similar") {
      setFilterDuplicate("all");
      return;
    }
    setFilterDuplicate("similar");
    setPage(1);
    clearSelection();
  }

  async function handleConfirmNotSimilar(record: SalesRecord) {
    const fingerprint = getSalesRecordSimilarityKey(record, saleNameMaps);
    if (!fingerprint) return;
    try {
      await salesRecordsApi.confirmNotSimilar(fingerprint);
      setSimilarityDismissals((prev) => (
        prev.includes(fingerprint) ? prev : [...prev, fingerprint]
      ));
      if (filterDuplicate === "similar") {
        setFilterDuplicate("all");
      }
    } catch (error: any) {
      alert("确认失败: " + (error.message || "未知错误"));
    }
  }

  /** 自动勾选每组重复中的多余记录（每组留 1 笔，跨页；有同步单时优先保留 1 笔同步） */
  function handleSelectAllFilteredDeletable() {
    const ids = pickDeletableDuplicateIds(filteredRecords, saleNameMaps);
    if (ids.length === 0) {
      alert("没有可删除的多余重复（每组需至少保留 1 笔）");
      return;
    }
    setSelectedIds(new Set(ids));
  }

  /** 全选当前筛选结果（跨页），便于按录入批次批量删除 */
  function handleSelectAllFiltered() {
    const targets = filterDuplicate === "duplicate"
      ? filteredRecords.filter((s) => duplicateExtraDeletableIdSet.has(s.id))
      : filteredRecords;
    if (targets.length === 0) {
      alert("当前筛选没有可勾选的记录");
      return;
    }
    setSelectedIds(new Set(targets.map((s) => s.id)));
  }

  function applyImportBatchFilter(batch: ImportBatchChip) {
    setCreatedHourFrom(batch.from);
    setCreatedHourTo(batch.to);
    setCreatedFrom("");
    setCreatedTo("");
    setFilterSync("manual");
    clearSelection();
    setPage(1);
  }

  function clearCreatedFilters() {
    setCreatedFrom("");
    setCreatedTo("");
    setCreatedHourFrom("");
    setCreatedHourTo("");
  }

  // 批量删除（含同步订单；重复筛选下每组仍保留 1 笔）
  const handleBatchDelete = async () => {
    try {
      const extraSet = new Set(pickDeletableDuplicateIds(salesRecords, saleNameMaps));
      const ids = Array.from(selectedIds).filter((id) => {
        const r = salesRecords.find((s) => s.id === id);
        if (!r) return false;
        if (duplicateRecordIdSet.has(id) && !extraSet.has(id)) return false;
        return true;
      });
      if (ids.length === 0) {
        alert("已自动跳过每组需保留的 1 笔，没有可删除的记录");
        setBatchDeleteOpen(false);
        return;
      }
      for (const id of ids) {
        await deleteSalesRecord(id);
      }
      clearSelection();
      setBatchDeleteOpen(false);
    } catch (error: any) {
      alert("批量删除失败: " + (error.message || "未知错误"));
    }
  };

  const syncBusy = syncedLoading || pullingSync;

  const handleSyncRefresh = async () => {
    if (!canEditSales || isReadOnly) {
      await refreshSyncedOrders();
      return;
    }
    setPullingSync(true);
    try {
      const result = await syncOrdersApi.refreshFromSource();
      await refreshSyncedOrders();
      let msg = result.message || "同步完成";
      if (result.errors?.length) {
        const preview = result.errors.slice(0, 3).join("；");
        msg += `\n部分失败：${preview}${result.errors.length > 3 ? "…" : ""}`;
        msg += "\n可在「推送失败记录」查看详情。";
      }
      alert(msg);
    } catch (error: unknown) {
      await refreshSyncedOrders();
      alert(
        error instanceof Error
          ? error.message
          : "从生态圈拉取失败，已刷新本页已有数据",
      );
    } finally {
      setPullingSync(false);
    }
  };

  function saleMatchesUnitFilter(s: SalesRecord, unitId: string): boolean {
    const shares = getSaleShares(s);
    if (shares.length >= 2) {
      return shares.some(
        (c) => resolveCollaboratorUnitId(c, s.saleDate || "", personnel) === unitId,
      );
    }
    return s.salesUnitId === unitId;
  }

  /** 当前筛选下该单计入的业绩（按分业绩归属单位份额，非整单） */
  const getFilteredShareAmount = useCallback((s: SalesRecord): number => {
    if (filterPerson !== "all") {
      return getPersonShareAmount(s, filterPerson);
    }
    if (filterUnit !== "all") {
      const shares = getSaleShares(s);
      if (shares.length >= 2) {
        return shares
          .filter(
            (c) => resolveCollaboratorUnitId(c, s.saleDate || "", personnel) === filterUnit,
          )
          .reduce((sum, c) => sum + getPersonShareAmount(s, c.personnelId), 0);
      }
      return s.salesUnitId === filterUnit ? (Number(s.totalAmount) || 0) : 0;
    }
    return Number(s.totalAmount) || 0;
  }, [filterPerson, filterUnit, personnel]);

  /** 当前筛选下该单提成预估（扣成本后计佣基数，与工资核算一致） */
  const getFilteredCommission = useCallback((s: SalesRecord): number => {
    const product = productById.get(s.productId) || findProductById(products, s.productId);
    if (filterPerson !== "all") {
      const amount = getPersonShareAmount(s, filterPerson);
      if (!(amount > 0)) return 0;
      const collab = getSaleShares(s).find((c) => c.personnelId === filterPerson);
      const person = personnelById.get(filterPerson);
      const unitCandidates = [
        collab?.salesUnitId,
        person ? (resolveUnitIdAt(person, s.saleDate) || person.salesUnitId) : "",
        s.salesUnitId,
      ].filter(Boolean) as string[];
      for (const unitId of unitCandidates) {
        const c = calcSalePersonCommissionPreviewFromRecord(s, ppcList, [], {
          product,
          personnelId: filterPerson,
          salesUnitId: unitId,
          quantity: getPersonShareQuantity(s, filterPerson),
          shareAmount: amount,
        });
        if (c > 0) return c;
      }
      return calcSalePersonCommissionPreviewFromRecord(s, ppcList, [], {
        product,
        personnelId: filterPerson,
        salesUnitId: unitCandidates[0] || s.salesUnitId,
        quantity: getPersonShareQuantity(s, filterPerson),
        shareAmount: amount,
      });
    }
    if (filterUnit !== "all") {
      const shares = getSaleShares(s);
      if (shares.length >= 2) {
        return shares
          .filter(
            (c) => resolveCollaboratorUnitId(c, s.saleDate || "", personnel) === filterUnit,
          )
          .reduce((sum, c) => {
            const amount = getPersonShareAmount(s, c.personnelId);
            if (!(amount > 0)) return sum;
            const unitId = resolveCollaboratorUnitId(c, s.saleDate || "", personnel)
              || filterUnit;
            const part = calcSalePersonCommissionPreviewFromRecord(s, ppcList, [], {
              product,
              personnelId: c.personnelId,
              salesUnitId: unitId,
              quantity: getPersonShareQuantity(s, c.personnelId),
              shareAmount: amount,
            });
            return sum + part;
          }, 0);
      }
    }
    const primaryId = s.personnelId || getSaleShares(s)[0]?.personnelId || "";
    if (!primaryId) return 0;
    return calcSalePersonCommissionPreviewFromRecord(s, ppcList, [], {
      product,
      personnelId: primaryId,
      salesUnitId: s.salesUnitId,
    });
  }, [
    filterPerson,
    filterUnit,
    personnel,
    personnelById,
    productById,
    products,
    ppcList,
  ]);

  /**
   * 提成预估较重：按筛选结果缓存合计与逐行金额。
   * 勾选只改 selectedIds 时直接复用，避免每次点击重算上千笔。
   */
  const { totalRevenue, totalCommission, commissionById } = useMemo(() => {
    let revenue = 0;
    let commission = 0;
    const map = new Map<string, number>();
    for (const s of filteredRecords) {
      revenue += getFilteredShareAmount(s);
      const c = getFilteredCommission(s);
      commission += c;
      map.set(s.id, c);
    }
    return { totalRevenue: revenue, totalCommission: commission, commissionById: map };
  }, [filteredRecords, getFilteredShareAmount, getFilteredCommission]);

  const filterHintWeak = filterUnit === "all" && !dateFrom && !dateTo;

  async function handleExportReconcile() {
    if (filteredRecords.length === 0) {
      alert("当前筛选没有可导出的订单，请先调整筛选条件");
      return;
    }
    if (filterHintWeak) {
      const ok = window.confirm(
        `尚未选择单位或成交日期，将导出当前筛选的 ${filteredRecords.length} 笔。\n建议先选单位和月份再对账。是否继续导出？`,
      );
      if (!ok) return;
    } else {
      const ok = window.confirm(
        `将导出当前筛选结果：${filteredRecords.length} 笔，计入口径合计 ${formatCurrency(totalRevenue)}。\n确认导出订单核对表？`,
      );
      if (!ok) return;
    }
    try {
      const rows = buildSalesReconcileExportRows({
        records: filteredRecords,
        personnel,
        products,
        salesUnits,
        getAttributedAmount: getFilteredShareAmount,
      });
      const personSummary = buildSalesReconcilePersonSummary(filteredRecords, personnel);
      const unitName = filterUnit === "all"
        ? "全部单位"
        : (salesUnits.find((u) => u.id === filterUnit)?.name || filterUnit);
      const personName = filterPerson === "all"
        ? "全部人员"
        : (personnel.find((p) => p.id === filterPerson)?.name || filterPerson);
      const sourceLabel = filterSync === "synced"
        ? "仅同步"
        : filterSync === "manual"
          ? "仅手动"
          : "全部来源";
      const domainLabel = filterDomain === "all"
        ? ""
        : filterDomain === UNCATEGORIZED
          ? UNCATEGORIZED_LABEL
          : filterDomain;
      const duplicateLabel = filterDuplicate === "duplicate"
        ? "仅确定重复"
        : filterDuplicate === "similar"
          ? "仅疑似相似"
          : filterDuplicate === "unique"
            ? "仅非重复"
            : "";
      await downloadSalesOrderReconcileExcel({
        rows,
        personSummary,
        attributedTotal: totalRevenue,
        filterMeta: {
          unitId: filterUnit,
          unitName,
          personId: filterPerson,
          personName,
          dateFrom,
          dateTo,
          search,
          sourceLabel,
          domainLabel,
          duplicateLabel,
        },
      });
    } catch (err) {
      console.error(err);
      alert(err instanceof Error ? err.message : "导出失败");
    }
  }

  // ===================== 批量导入逻辑 =====================

  const parseImportText = (text: string): ImportRow[] => {
    return parseImportMatrix(textToMatrix(text), salesUnits, personnel, products);
  };

  const handleParsePreview = () => {
    const rows = parseImportText(importText);
    if (rows.length === 0) {
      alert("未能解析出有效数据行，请检查格式。\n确保第一行为表头，包含：客户姓名、产品类别、购买产品、订单金额、实收金额、订单类型、销售单位、销售人员、成交日期、参加活动");
      return;
    }
    const emptyCustomer = rows.filter((r) => !r.customerName).length;
    if (emptyCustomer === rows.length) {
      alert("已解析到数据，但「客户姓名」列全部为空。请确认表头第一列是「客户姓名」或「客户名称」。");
    } else if (emptyCustomer > 0) {
      console.warn(`导入预览：${emptyCustomer} 行客户姓名为空`);
    }
    const marked = markDuplicateImportRows(
      rows, salesRecords, products, personnel, salesUnits,
    );
    const dupCount = marked.filter((r) => r.isDuplicate).length;
    setImportRows(marked);
    setImportDupFilter("all");
    setImportStep("preview");
    if (dupCount > 0) {
      alert(`检测到 ${dupCount} 条与系统已有记录或表内完全相同的数据，仍会默认勾选并可正常导入。可用上方「重复信息」筛选查看。`);
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fileName = file.name.toLowerCase();
    const isExcel = fileName.endsWith(".xls") || fileName.endsWith(".xlsx");
    const isCsv = fileName.endsWith(".csv");

    if (isExcel) {
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const data = new Uint8Array(event.target?.result as ArrayBuffer);
          const workbook = XLSX.read(data, { type: "array", cellDates: true });
          const sheetName = workbook.SheetNames[0];
          const worksheet = workbook.Sheets[sheetName];
          if (!worksheet) {
            alert("未能读取到有效工作表，请检查文件内容");
            return;
          }
          // 用二维数组解析，避免 sheet_to_txt 丢列/错位导致客户姓名读不到
          const matrix = XLSX.utils.sheet_to_json<(string | number | Date | null)[]>(worksheet, {
            header: 1,
            defval: "",
            raw: false,
          });
          const textMatrix = matrix.map((row) =>
            (row || []).map((cell) => cellToString(cell))
          );
          const tsv = textMatrix.map((r) => r.join("\t")).join("\n");
          setImportText(tsv);
        } catch (err: any) {
          alert("Excel 文件解析失败: " + (err.message || "未知错误"));
        }
      };
      reader.readAsArrayBuffer(file);
    } else if (isCsv) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const text = event.target?.result as string;
        setImportText(text);
      };
      reader.readAsText(file, "UTF-8");
    } else {
      alert("不支持的文件格式，请上传 .xls、.xlsx 或 .csv 文件");
    }
    e.target.value = "";
  };

  const handleDownloadTemplate = () => {
    const headers = ["客户姓名", "产品类别", "购买产品", "订单金额", "实收金额", "订单类型", "销售单位", "销售人员", "成交日期", "参加活动"];
    const sampleData = [
      ["杭州科技有限公司", "智能硬件", "智能终端Pro", 50000, 48000, "新购", "华东销售部", "张三", "2026-08-03", "无活动"],
      ["深圳网络公司", "云服务", "云服务订阅", 12000, 12000, "续费", "华南销售部", "李四", "2026-08-03", "小游戏风月庆"],
    ];
    const ws = XLSX.utils.aoa_to_sheet([headers, ...sampleData]);
    // 设置列宽
    ws["!cols"] = [
      { wch: 20 }, { wch: 12 }, { wch: 16 }, { wch: 12 }, { wch: 12 },
      { wch: 10 }, { wch: 14 }, { wch: 10 }, { wch: 12 }, { wch: 20 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "销售记录导入模板");
    XLSX.writeFile(wb, "销售记录导入模板.xlsx");
  };

  const toggleRowSelection = (rowIndex: number) => {
    setImportRows((prev) =>
      prev.map((r) => (r.rowIndex === rowIndex ? { ...r, selected: !r.selected } : r))
    );
  };

  const toggleAllSelection = (select: boolean) => {
    setImportRows((prev) => prev.map((r) => ({ ...r, selected: select })));
  };

  const handleConfirmImport = async () => {
    const selectedRows = importRows.filter((r) => r.selected);
    if (selectedRows.length === 0) {
      alert("请至少选择一行数据导入");
      return;
    }

    setImporting(true);
    let successCount = 0;
    let failCount = 0;
    let createdProductCount = 0;
    let createdPersonCount = 0;
    let duplicateImportCount = 0;

    const nameToProductId = new Map<string, string>();
    products.forEach((p) => {
      const key = (p.name || "").trim().toLowerCase();
      if (key) nameToProductId.set(key, p.id);
    });

    const unitPersonKeyToId = new Map<string, string>();
    personnel.forEach((p) => {
      const n = (p.name || "").trim().toLowerCase();
      if (!n || !p.salesUnitId) return;
      unitPersonKeyToId.set(`${p.salesUnitId}::${n}`, p.id);
    });

    for (const row of selectedRows) {
      try {
        if (row.isDuplicate) duplicateImportCount++;

        let productId = row.matchedProductId;
        const productName = (row.productName || "").trim();
        if (productName) {
          const key = productName.toLowerCase();
          if (productId && nameToProductId.has(key)) {
            productId = nameToProductId.get(key)!;
          } else if (nameToProductId.has(key)) {
            productId = nameToProductId.get(key)!;
          } else {
            const created = await ensureProductByName(productName, {
              category: row.productCategory || "",
              unitPrice: row.totalAmount || row.orderAmount || 0,
              description: "由销售订单自动录入",
            });
            if (created) {
              productId = created.id;
              nameToProductId.set(key, created.id);
              createdProductCount++;
            }
          }
        }

        let personnelId = row.matchedPersonId || "";
        const personName = (row.salesPersonName || "").trim();
        const unitId = row.matchedUnitId || "";
        if (personName && unitId) {
          const personKey = `${unitId}::${personName.toLowerCase()}`;
          if (unitPersonKeyToId.has(personKey)) {
            personnelId = unitPersonKeyToId.get(personKey)!;
          } else {
            if (personnelId) {
              const existed = personnel.find((p) => p.id === personnelId);
              if (!existed || existed.salesUnitId !== unitId) personnelId = "";
            }
            if (!personnelId) {
              const ensured = await ensurePersonnelByName(personName, unitId);
              if (ensured) {
                const alreadyKnown = [...unitPersonKeyToId.values()].includes(ensured.id);
                personnelId = ensured.id;
                unitPersonKeyToId.set(personKey, ensured.id);
                unitPersonKeyToId.set(
                  `${unitId}::${(ensured.name || "").trim().toLowerCase()}`,
                  ensured.id,
                );
                if (!alreadyKnown) createdPersonCount++;
              }
            }
          }
        }

        const payload = {
          salesUnitId: row.matchedUnitId,
          personnelId,
          productId: productId || "",
          quantity: 1,
          unitPrice: row.totalAmount,
          saleDate: row.saleDate,
          remark: row.productCategory ? `产品类别: ${row.productCategory}` : "",
          customerName: (row.customerName || "").trim(),
          salesUnitName: row.salesUnitName,
          salesPersonName: row.salesPersonName,
          productName,
          orderAmount: row.orderAmount,
          orderType: row.orderType,
          activityName: row.activityName,
        };

        await addSalesRecord(payload);
        successCount++;
      } catch (err) {
        failCount++;
      }
    }

    setImporting(false);
    setImportOpen(false);
    setImportText("");
    setImportRows([]);
    setImportStep("input");
    const autoTips: string[] = [];
    if (createdProductCount > 0) {
      autoTips.push(`自动新建 ${createdProductCount} 个产品`);
    }
    if (createdPersonCount > 0) {
      autoTips.push(`自动新建 ${createdPersonCount} 名销售人员`);
    }
    const productTip = autoTips.length > 0
      ? `\n已${autoTips.join("，")}。请到「人员管理」完善岗位/薪资，到「产品结算设置」配置结算，到「成本管理」配置销售提成。`
      : "\n可在「产品结算设置」配置单位结算规则，在「成本管理」配置人员销售提成。";
    const extraTips = [
      duplicateImportCount > 0 ? `其中重复 ${duplicateImportCount} 条（已正常导入）` : "",
    ].filter(Boolean).join("，");
    alert(
      `导入完成：成功 ${successCount} 条` +
      `${failCount > 0 ? `，失败 ${failCount} 条` : ""}` +
      `${extraTips ? `（${extraTips}）` : ""}` +
      productTip
    );
  };

  const openImportDialog = () => {
    setImportText("");
    setImportRows([]);
    setImportStep("input");
    setImportDupFilter("all");
    setImportOpen(true);
  };

  // 导入预览统计
  const importStats = useMemo(() => {
    const selected = importRows.filter((r) => r.selected);
    const duplicates = importRows.filter((r) => r.isDuplicate);
    return {
      total: importRows.length,
      selected: selected.length,
      duplicates: duplicates.length,
      allMatched: selected.filter((r) => r.unitMatched && r.personMatched && r.productMatched).length,
      partialMatched: selected.filter((r) => !(r.unitMatched && r.personMatched && r.productMatched) && (r.unitMatched || r.personMatched || r.productMatched)).length,
      noMatch: selected.filter((r) => !r.unitMatched && !r.personMatched && !r.productMatched).length,
      totalAmount: selected.reduce((sum, r) => sum + r.totalAmount, 0),
    };
  }, [importRows]);

  const previewImportRows = useMemo(() => {
    if (importDupFilter === "duplicate") return importRows.filter((r) => r.isDuplicate);
    if (importDupFilter === "unique") return importRows.filter((r) => !r.isDuplicate);
    return importRows;
  }, [importRows, importDupFilter]);

  return (
    <div>
      <PageHeader
        title="销售记录管理"
        description="记录每笔销售：销售人员、销售产品、销售时间与金额（支持生态圈订单同步）"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg border bg-background p-1">
              <ZoomIn className="mx-1 h-4 w-4 text-muted-foreground" />
              {UI_SCALE_OPTIONS.map((opt) => (
                <Button
                  key={opt.value}
                  type="button"
                  size="sm"
                  variant={uiScale === opt.value ? "default" : "ghost"}
                  className="h-8 px-3"
                  onClick={() => handleChangeUiScale(opt.value)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
            {canEditSales && !isReadOnly && filteredRecords.length > 0 && (
              <Button
                variant="outline"
                onClick={handleSelectAllFiltered}
                title="勾选当前筛选下的全部记录（含其他页）"
              >
                全选筛选结果 ({filteredRecords.length})
              </Button>
            )}
            {canEditSales && !isReadOnly && selectedIds.size > 0 && (
              <>
                <Button variant="ghost" onClick={clearSelection}>
                  取消选择
                </Button>
                <Button variant="destructive" onClick={() => setBatchDeleteOpen(true)}>
                  <Trash2 className="mr-2 h-4 w-4" />批量删除 ({selectedIds.size})
                </Button>
              </>
            )}
            <Button
              variant="outline"
              onClick={() => void handleSyncRefresh()}
              disabled={syncBusy}
              title={
                canEditSales && !isReadOnly
                  ? "从生态圈拉取最新订单并写入本系统"
                  : "刷新本页已同步订单（只读账号不主动拉取）"
              }
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${syncBusy ? "animate-spin" : ""}`} />
              {syncBusy ? "同步中..." : "刷新同步"}
            </Button>
            {canEditSales && !isReadOnly && (
              <>
                <Button variant="outline" onClick={openImportDialog}>
                  <Upload className="mr-2 h-4 w-4" />批量导入
                </Button>
                <Button onClick={openAdd}>
                  <Plus className="mr-2 h-4 w-4" />新增销售记录
                </Button>
              </>
            )}
          </div>
        }
      />

      <div
        className="origin-top-left"
        style={{ zoom: Number(uiScale) }}
      >
      {/* 同步状态卡片 */}
      {(syncedCount > 0 || syncBusy) && (
        <div className="mb-4 flex items-center gap-3 rounded-lg border border-blue-200 bg-blue-50/50 px-4 py-2.5">
          <CloudDownload className="h-5 w-5 text-blue-500" />
          <div className="flex flex-1 items-center gap-4 text-sm">
            <span className="text-muted-foreground">生态圈同步：</span>
            <button
              type="button"
              className="inline-flex"
              onClick={handleJumpToSyncedOrders}
              disabled={syncedCount <= 0}
              title="点击查看同步订单"
            >
              <Badge
                className={
                  syncedCount > 0
                    ? "cursor-pointer bg-blue-100 text-blue-700 hover:bg-blue-200"
                    : "bg-blue-100 text-blue-700"
                }
              >
                {syncedCount} 笔同步订单
              </Badge>
            </button>
            <Badge variant="secondary">{manualCount} 笔手动记录</Badge>
            {syncBusy && <span className="text-blue-500">正在拉取最新订单...</span>}
          </div>
        </div>
      )}

      {/* 核对筛选条：先筛后导 */}
      <div className="mb-4 space-y-3 rounded-xl border border-sky-200 bg-sky-50/40 p-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-medium text-sky-900">
            订单核对筛选
            <span className="ml-2 font-normal text-sky-800/80">
              先选单位/人员/成交日期，再导出与销售对账
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge className="h-8 bg-white px-3 text-sm text-sky-900 border border-sky-200">
              已筛选 {filteredRecords.length} 笔
            </Badge>
            <Badge
              className="h-8 px-3 text-sm bg-blue-100 text-blue-800 border border-blue-200"
              title={
                filterPerson !== "all"
                  ? "按当前人员份额合计（分业绩只计本人）"
                  : filterUnit !== "all"
                    ? "按当前单位份额合计（分业绩只计本单位，不含其他单位分摊）"
                    : "当前列表实收合计"
              }
            >
              {filterPerson !== "all"
                ? "本人份额 "
                : filterUnit !== "all"
                  ? "本单位份额 "
                  : "合计 "}
              {formatCurrency(totalRevenue)}
            </Badge>
            <Badge
              className="h-8 px-3 text-sm bg-violet-100 text-violet-800 border border-violet-200"
              title="按人员管理「人×产品」个人提成+特殊奖励预估（比例不含月门槛）"
            >
              提成预估 {formatCurrency(totalCommission)}
            </Badge>
            <Button
              type="button"
              className="h-9 bg-sky-600 hover:bg-sky-700"
              onClick={() => void handleExportReconcile()}
              disabled={filteredRecords.length === 0}
            >
              <Download className="mr-1.5 h-4 w-4" />
              导出订单核对
            </Button>
          </div>
        </div>
        {filterHintWeak && (
          <p className="text-xs text-amber-800">
            尚未选择单位或成交日期，导出范围可能过大；建议先筛再对账。
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[16rem] max-w-sm">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="搜索人员/产品/客户/订单号..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-10 border-sky-200 bg-white pl-10 text-base"
            />
          </div>
          <Select
            value={filterUnit}
            onValueChange={(v) => {
              startTransition(() => {
                setFilterUnit(v);
                setFilterPerson("all");
              });
            }}
          >
            <SelectTrigger className="h-10 w-44 border-sky-200 bg-white text-base font-medium">
              <SelectValue placeholder="筛选单位" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部单位</SelectItem>
              {salesUnits.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select
            value={filterPerson}
            onValueChange={(v) => startTransition(() => setFilterPerson(v))}
          >
            <SelectTrigger className="h-10 w-44 border-sky-200 bg-white text-base font-medium">
              <SelectValue placeholder="筛选人员" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部人员</SelectItem>
              {renderPersonnelSelectItems(availablePersonnel)}
            </SelectContent>
          </Select>
          <label className="flex h-10 cursor-pointer items-center gap-2 whitespace-nowrap text-sm text-muted-foreground">
            <Checkbox
              checked={showResignedPersonnel}
              onCheckedChange={(v) => setShowResignedPersonnel(v === true)}
            />
            显示离职
          </label>
          <Select
            value={filterSync}
            onValueChange={(v) => startTransition(() => setFilterSync(v))}
          >
            <SelectTrigger className="h-10 w-40 border-sky-200 bg-white text-base">
              <SelectValue placeholder="数据来源" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部来源</SelectItem>
              <SelectItem value="synced">仅同步</SelectItem>
              <SelectItem value="manual">仅手动</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={filterDomain}
            onValueChange={(v) => startTransition(() => setFilterDomain(v))}
          >
            <SelectTrigger className="h-10 w-44 border-sky-200 bg-white text-base">
              <SelectValue placeholder="业务域" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部业务域</SelectItem>
              {domainOptions.map((d) => (
                <SelectItem key={d} value={d}>
                  {d === UNCATEGORIZED ? UNCATEGORIZED_LABEL : d}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={filterProduct}
            onValueChange={(v) => startTransition(() => setFilterProduct(v))}
          >
            <SelectTrigger className="h-10 min-w-[11rem] max-w-[14rem] border-sky-200 bg-white text-base">
              <SelectValue placeholder="产品类型" />
            </SelectTrigger>
            <SelectContent className="max-h-[min(24rem,70vh)]">
              <SelectItem value="all">全部产品类型</SelectItem>
              {productTypeOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={filterDuplicate}
            onValueChange={(v) =>
              startTransition(() =>
                setFilterDuplicate(v as "all" | "duplicate" | "similar" | "unique"),
              )
            }
          >
            <SelectTrigger className="h-10 w-44 border-sky-200 bg-white text-base">
              <SelectValue placeholder="重复信息" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部记录</SelectItem>
              <SelectItem value="duplicate">仅确定重复</SelectItem>
              <SelectItem value="similar">仅疑似相似</SelectItem>
              <SelectItem value="unique">仅非重复</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex items-center gap-1.5 rounded-md border border-sky-200 bg-white px-2 py-0.5">
            <span className="text-sm font-medium text-sky-900 whitespace-nowrap">成交日期</span>
            <Input
              type="date"
              value={dateFrom}
              max={dateTo || undefined}
              onChange={(e) => {
                const v = e.target.value;
                startTransition(() => setDateFrom(v));
              }}
              className="h-9 w-[150px] border-0 shadow-none text-base"
            />
            <span className="text-sm text-muted-foreground">至</span>
            <Input
              type="date"
              value={dateTo}
              min={dateFrom || undefined}
              onChange={(e) => {
                const v = e.target.value;
                startTransition(() => setDateTo(v));
              }}
              className="h-9 w-[150px] border-0 shadow-none text-base"
            />
            {(dateFrom || dateTo) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 px-3 text-sm"
                onClick={() => {
                  startTransition(() => {
                    setDateFrom("");
                    setDateTo("");
                  });
                }}
              >
                清除
              </Button>
            )}
          </div>
          <div className="flex items-center gap-1.5 rounded-md border border-violet-200 bg-white px-2 py-0.5">
            <span className="text-sm font-medium text-violet-900 whitespace-nowrap" title="手动录入或批量导入写入系统的时间">
              录入时间
            </span>
            <Input
              type="date"
              value={createdFrom}
              max={createdTo || undefined}
              onChange={(e) => {
                const v = e.target.value;
                startTransition(() => {
                  setCreatedFrom(v);
                  setCreatedHourFrom("");
                  setCreatedHourTo("");
                });
              }}
              className="h-9 w-[150px] border-0 shadow-none text-base"
            />
            <span className="text-sm text-muted-foreground">至</span>
            <Input
              type="date"
              value={createdTo}
              min={createdFrom || undefined}
              onChange={(e) => {
                const v = e.target.value;
                startTransition(() => {
                  setCreatedTo(v);
                  setCreatedHourFrom("");
                  setCreatedHourTo("");
                });
              }}
              className="h-9 w-[150px] border-0 shadow-none text-base"
            />
            {hasCreatedFilter && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 px-3 text-sm"
                onClick={() => startTransition(() => clearCreatedFilters())}
              >
                清除
              </Button>
            )}
          </div>
          <Select
            value={filterActivity}
            onValueChange={(v: "all" | "with" | "without") => {
              startTransition(() => setFilterActivity(v));
            }}
          >
            <SelectTrigger className="h-10 w-44 border-sky-200 bg-white text-base">
              <SelectValue placeholder="是否参加活动" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部活动状态</SelectItem>
              <SelectItem value="with">已参加活动</SelectItem>
              <SelectItem value="without">未参加活动</SelectItem>
            </SelectContent>
          </Select>
          {duplicateCountInFilters > 0 && (
            <Button
              type="button"
              variant={filterDuplicate === "duplicate" ? "default" : "outline"}
              size="sm"
              className={
                filterDuplicate === "duplicate"
                  ? "h-10 rounded-full bg-orange-500 hover:bg-orange-600 text-white border-orange-500 text-sm"
                  : "h-10 rounded-full border-orange-300 bg-orange-100 text-orange-800 hover:bg-orange-200 cursor-pointer text-sm"
              }
              onClick={handleToggleDuplicateFilter}
              title={filterDuplicate === "duplicate" ? "点击取消重复筛选" : "点击筛选重复记录并批量操作"}
            >
              确定重复 {duplicateCountInFilters} 笔
              {filterDuplicate === "duplicate" ? " · 已筛选" : " · 点击筛选"}
            </Button>
          )}
          {similarCountInFilters > 0 && (
            <Button
              type="button"
              variant={filterDuplicate === "similar" ? "default" : "outline"}
              size="sm"
              className={
                filterDuplicate === "similar"
                  ? "h-10 rounded-full bg-amber-500 hover:bg-amber-600 text-white border-amber-500 text-sm"
                  : "h-10 rounded-full border-amber-300 bg-amber-100 text-amber-800 hover:bg-amber-200 cursor-pointer text-sm"
              }
              onClick={handleToggleSimilarFilter}
              title={
                filterDuplicate === "similar"
                  ? "点击取消疑似相似筛选"
                  : "一年内同客户、同产品、同实收（成交日可不同），请人工确认是否重复"
              }
            >
              疑似相似 {similarCountInFilters} 笔
              {filterDuplicate === "similar" ? " · 已筛选" : " · 点击筛选"}
            </Button>
          )}
          <div className="ml-auto flex shrink-0 items-center">
            <Button
              type="button"
              variant="outline"
              className="h-10 border-rose-200 bg-white text-rose-900 hover:bg-rose-50"
              onClick={() => setSyncFailuresOpen(true)}
            >
              <AlertCircle className="mr-1.5 h-4 w-4 text-rose-600" />
              推送失败记录
              {syncFailureTotal > 0 && (
                <Badge className="ml-2 bg-rose-100 text-rose-800 hover:bg-rose-100">
                  {syncFailureTotal}
                </Badge>
              )}
            </Button>
          </div>
        </div>
        {recentImportBatches.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-sky-100 pt-2">
            <span className="text-sm font-medium text-violet-900 whitespace-nowrap">
              近期导入批次
            </span>
            <span className="text-xs text-muted-foreground">
              按录入小时汇总（≥20 笔），点选后可「全选筛选结果」再批量删除
            </span>
            {recentImportBatches.map((batch) => {
              const active =
                createdHourFrom === batch.from && createdHourTo === batch.to;
              return (
                <Button
                  key={batch.hourKey}
                  type="button"
                  size="sm"
                  variant={active ? "default" : "outline"}
                  className={
                    active
                      ? "h-8 rounded-full bg-violet-600 hover:bg-violet-700 text-white text-sm"
                      : "h-8 rounded-full border-violet-200 bg-violet-50 text-violet-900 hover:bg-violet-100 text-sm"
                  }
                  onClick={() => {
                    if (active) clearCreatedFilters();
                    else applyImportBatchFilter(batch);
                  }}
                  title={`${batch.label} 录入的 ${batch.count} 笔手工/导入单`}
                >
                  {batch.label} · {batch.count} 笔
                </Button>
              );
            })}
          </div>
        )}
        {hasCreatedFilter && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-violet-200 bg-violet-50/70 px-3 py-2 text-sm text-violet-950">
            <Badge className="bg-violet-100 text-violet-800">录入时间筛选中</Badge>
            <span>
              当前 {filteredRecords.length} 笔
              {createdHourFrom
                ? `（${createdHourFrom.slice(0, 16)} ~ ${createdHourTo.slice(11, 16)}）`
                : createdFrom || createdTo
                  ? `（${createdFrom || "…"} 至 ${createdTo || "…"}）`
                  : ""}
            </span>
            {canEditSales && !isReadOnly && filteredRecords.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 border-violet-300"
                onClick={handleSelectAllFiltered}
              >
                全选这批 ({filteredRecords.length})
              </Button>
            )}
            {canEditSales && !isReadOnly && selectedIds.size > 0 && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-8"
                onClick={() => setBatchDeleteOpen(true)}
              >
                <Trash2 className="mr-1 h-3.5 w-3.5" />
                批量删除 ({selectedIds.size})
              </Button>
            )}
          </div>
        )}
      </div>

      {filterDuplicate === "similar" && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-4 py-2.5">
          <Badge className="bg-amber-100 text-amber-800">疑似相似筛选中</Badge>
          <span className="text-sm text-amber-900">
            当前 {filteredRecords.length} 笔，已按组分在一起（同客户/产品/实收相邻）；组内按成交日新→旧。
            若确为不同订单，可点行内「确认不重复」。
          </span>
        </div>
      )}
      {filterDuplicate === "duplicate" && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-orange-200 bg-orange-50/60 px-4 py-2.5">
          <Badge className="bg-orange-100 text-orange-800">重复记录筛选中</Badge>
          <span className="text-sm text-orange-900">
            当前 {filteredRecords.length} 笔重复，已按组分在一起；每组自动保留 1 笔，其余可勾选删除
          </span>
          <div className="flex-1" />
          {canEditSales && !isReadOnly && (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 border-orange-300"
                onClick={handleSelectAllFilteredDeletable}
                title="每组完全相同的记录保留 1 笔，自动勾选其余可删项"
              >
                全选多余重复
              </Button>
              {selectedIds.size > 0 && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8"
                    onClick={clearSelection}
                  >
                    取消选择 ({selectedIds.size})
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    className="h-8"
                    onClick={() => setBatchDeleteOpen(true)}
                  >
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                    批量删除 ({selectedIds.size})
                  </Button>
                </>
              )}
            </>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 text-orange-800"
            onClick={() => setFilterDuplicate("all")}
          >
            退出筛选
          </Button>
        </div>
      )}

      <Card ref={tableCardRef}>
        <CardContent className="p-0">
          <Table className="min-w-[2080px] table-fixed text-base [&_th]:text-base [&_td]:overflow-hidden [&_th]:text-base [&_td]:text-base">
              <TableHeader>
                <TableRow>
                  <TableHead className="h-14 w-14 px-3 text-center text-base">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      ref={(el) => { if (el) el.indeterminate = someSelected && !allSelected; }}
                      onChange={(e) => toggleSelectAll(e.target.checked)}
                      className="h-5 w-5 cursor-pointer"
                      aria-label={
                        filterDuplicate === "duplicate" ? "全选本页多余重复" : "全选本页"
                      }
                    />
                  </TableHead>
                  <TableHead className="h-14 w-[10rem] min-w-[10rem] max-w-[10rem] px-3 text-base">
                    客户姓名
                  </TableHead>
                  <TableHead className="h-14 w-[12rem] min-w-[12rem] max-w-[12rem] px-3 text-base">
                    购买产品
                  </TableHead>
                  <TableHead className="h-14 min-w-[7rem] px-3 text-right text-base">订单金额</TableHead>
                  <TableHead className="h-14 min-w-[7rem] px-3 text-right text-base">实收金额</TableHead>
                  <TableHead
                    className="h-14 min-w-[7rem] px-3 text-right text-base"
                    title="整单只扣一次。筛选人员或单位时，主数字是本份额摊到的扣除，下方为整单扣除"
                  >
                    成本扣除
                  </TableHead>
                  <TableHead className="h-14 w-[11rem] min-w-[11rem] max-w-[11rem] px-3 text-left text-base">
                    扣除原因
                  </TableHead>
                  <TableHead
                    className="h-14 min-w-[7rem] px-3 text-right text-base"
                    title="扣成本后的计佣基数。筛选人员或单位时，主数字是本份额，下方为整单"
                  >
                    计佣基数
                  </TableHead>
                  <TableHead className="h-14 min-w-[7rem] px-3 text-base">订单类型</TableHead>
                  <TableHead className="h-14 w-[8rem] min-w-[8rem] max-w-[8rem] px-3 text-base">
                    销售单位
                  </TableHead>
                  <TableHead className="h-14 w-[10rem] min-w-[10rem] max-w-[10rem] px-3 text-base">
                    销售人员
                  </TableHead>
                  <TableHead className="h-14 min-w-[8rem] px-3 text-base">成交日期</TableHead>
                  <TableHead
                    className="h-14 w-[9.5rem] min-w-[9.5rem] max-w-[9.5rem] px-2 text-left text-base"
                    title="参加活动"
                  >
                    活动
                  </TableHead>
                  <TableHead className="h-14 min-w-[7rem] px-3 text-right text-base">提成预估</TableHead>
                  <TableHead className="h-14 min-w-[6rem] px-3 text-base">来源</TableHead>
                  <TableHead
                    className="h-14 min-w-[9.5rem] px-3 text-base"
                    title="手动录入或批量导入写入系统的时间；同步单为入库时间"
                  >
                    录入时间
                  </TableHead>
                  <TableHead
                    className={`h-14 min-w-[220px] px-3 text-right text-base bg-background ${SALE_STICKY_OPS}`}
                  >
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedRecords.map((record, rowIdx) => {
                  const isDup = duplicateRecordIdSet.has(record.id);
                  const isSimilar = similarRecordIdSet.has(record.id);
                  const groupInfo = recordGroupMeta?.get(record.id);
                  const prevGroupNo = rowIdx > 0
                    ? recordGroupMeta?.get(pagedRecords[rowIdx - 1].id)?.groupNo
                    : undefined;
                  const groupSep = groupInfo
                    && prevGroupNo !== undefined
                    && prevGroupNo !== groupInfo.groupNo;
                  const inGroupView = Boolean(recordGroupMeta && groupInfo);
                  const groupStripe = inGroupView
                    ? (
                      filterDuplicate === "duplicate"
                        ? (groupInfo!.groupNo % 2 === 0 ? "bg-orange-50" : "bg-orange-100/60")
                        : (groupInfo!.groupNo % 2 === 0 ? "bg-amber-50" : "bg-amber-100/55")
                    )
                    : "";
                  const rowTone = !inGroupView
                    ? (
                      isDup
                        ? "bg-orange-50"
                        : isSimilar
                          ? "bg-amber-50"
                          : record.synced
                            ? (highlightSynced ? "bg-blue-100" : "bg-blue-50")
                            : "bg-background"
                    )
                    : groupStripe;
                  const borderAccent = inGroupView
                    ? (
                      filterDuplicate === "duplicate"
                        ? "border-l-4 border-l-orange-400"
                        : "border-l-4 border-l-amber-400"
                    )
                    : "";
                  return (
                  <TableRow
                    key={record.id}
                    className={[
                      inGroupView ? groupStripe : (
                        isDup
                          ? "bg-orange-50"
                          : isSimilar
                            ? "bg-amber-50"
                            : record.synced
                              ? (highlightSynced
                                ? "bg-blue-100 ring-1 ring-inset ring-blue-300"
                                : "bg-blue-50")
                              : ""
                      ),
                      borderAccent,
                      groupSep
                        ? (
                          filterDuplicate === "duplicate"
                            ? "border-t-2 border-t-orange-200"
                            : "border-t-2 border-t-amber-200"
                        )
                        : "",
                    ].filter(Boolean).join(" ")}
                  >
                    <TableCell className={`px-3 py-3 text-center ${borderAccent ? rowTone : ""}`}>
                      <input
                        type="checkbox"
                        checked={selectedIds.has(record.id)}
                        onChange={() => toggleSelect(record.id)}
                        className="h-5 w-5 cursor-pointer"
                        aria-label="选择该行"
                      />
                    </TableCell>
                    <TableCell
                      className={`w-[10rem] min-w-[10rem] max-w-[10rem] px-3 py-3 align-top ${borderAccent ? rowTone : ""}`}
                    >
                      <div className="flex flex-col gap-1 min-w-0">
                        {groupInfo && groupInfo.size > 1 && (
                          <Badge
                            variant="outline"
                            className={
                              filterDuplicate === "duplicate"
                                ? "w-fit border-orange-300 bg-orange-50 px-1.5 py-0 text-[10px] font-medium text-orange-800"
                                : "w-fit border-amber-300 bg-amber-50 px-1.5 py-0 text-[10px] font-medium text-amber-900"
                            }
                          >
                            组 {groupInfo.groupNo} · {groupInfo.size} 笔
                          </Badge>
                        )}
                        <ExpandableCellText
                          text={record.customerName}
                          label="客户姓名"
                          maxLen={14}
                          lineClamp={2}
                        />
                      </div>
                    </TableCell>
                    <TableCell className="w-[12rem] min-w-[12rem] max-w-[12rem] px-3 py-3 align-top">
                      <ExpandableCellText
                        text={getProductName(record)}
                        label="购买产品"
                        maxLen={16}
                        lineClamp={2}
                      />
                    </TableCell>
                    <TableCell className="px-3 py-3 text-right text-muted-foreground whitespace-nowrap">
                      {record.orderAmount ? formatCurrency(record.orderAmount) : "-"}
                    </TableCell>
                    <TableCell className="px-3 py-3 text-right font-bold text-blue-600 whitespace-nowrap">
                      {formatCurrency(
                        filterPerson !== "all" || filterUnit !== "all"
                          ? getFilteredShareAmount(record)
                          : record.totalAmount,
                      )}
                      {(filterPerson !== "all" || filterUnit !== "all")
                        && getSaleShares(record).length >= 2
                        && getFilteredShareAmount(record) !== record.totalAmount
                        && (
                          <div className="text-xs font-normal text-muted-foreground">
                            整单 {formatCurrency(record.totalAmount)}
                          </div>
                        )}
                    </TableCell>
                    {(() => {
                      const product = findProductById(products, record.productId);
                      const costInfo = resolveOrderCostDeduction(record, product);
                      const costRemarkFull = formatOrderCostDeductionRemark(
                        record,
                        product,
                      );
                      const costRemarkBrief = formatOrderCostDeductionRemarkBrief(
                        record,
                        product,
                      );
                      const fullAmount = Number(record.totalAmount) || 0;
                      const shareAmount =
                        filterPerson !== "all" || filterUnit !== "all"
                          ? getFilteredShareAmount(record)
                          : fullAmount;
                      const showingShare =
                        (filterPerson !== "all" || filterUnit !== "all")
                        && getSaleShares(record).length >= 2
                        && shareAmount !== fullAmount
                        && fullAmount > 0;
                      const shareRatio = showingShare ? shareAmount / fullAmount : 1;
                      const displayCost = showingShare
                        ? roundMoney(costInfo.cost * shareRatio)
                        : costInfo.cost;
                      const displayNet = showingShare
                        ? roundMoney(Math.max(0, shareAmount - displayCost))
                        : costInfo.netAmount;
                      const costBrief = costInfo.cost <= 0
                        ? "无业绩扣除"
                        : showingShare
                          ? `${costRemarkBrief}（本份额摊扣，整单只扣一次）`
                          : costRemarkBrief;
                      return (
                        <>
                          <TableCell className="px-3 py-3 text-right text-amber-800 whitespace-nowrap">
                            {formatCurrency(displayCost)}
                            {showingShare && costInfo.cost > 0 && (
                              <div className="text-xs font-normal text-muted-foreground">
                                整单 {formatCurrency(costInfo.cost)}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="w-[11rem] min-w-[11rem] max-w-[11rem] px-3 py-3 align-top">
                            <ExpandableCellText
                              text={costBrief}
                              detailText={
                                costInfo.cost <= 0
                                  ? undefined
                                  : showingShare
                                    ? `${costRemarkFull}。整单只扣 ${formatCurrency(costInfo.cost)}，本份额按实收比例摊 ${formatCurrency(displayCost)}。`
                                    : costRemarkFull
                              }
                              label="扣除原因"
                              emptyText="无业绩扣除"
                              maxLen={48}
                              lineClamp={2}
                              textClassName="text-xs leading-snug text-muted-foreground"
                            />
                          </TableCell>
                          <TableCell className="px-3 py-3 text-right font-medium text-sky-800 whitespace-nowrap">
                            {formatCurrency(displayNet)}
                            {showingShare && (
                              <div className="text-xs font-normal text-muted-foreground">
                                整单 {formatCurrency(costInfo.netAmount)}
                              </div>
                            )}
                          </TableCell>
                        </>
                      );
                    })()}
                    <TableCell className="px-3 py-3">
                      {record.orderType ? (
                        <Badge variant="outline" className="text-sm">{record.orderType}</Badge>
                      ) : "-"}
                    </TableCell>
                    <TableCell className="w-[8rem] min-w-[8rem] max-w-[8rem] px-3 py-3 align-top">
                      <ExpandableCellText
                        text={getUnitName(record)}
                        label="销售单位"
                        maxLen={10}
                        lineClamp={2}
                        textClassName="text-sm"
                      />
                    </TableCell>
                    <TableCell className="w-[10rem] min-w-[10rem] max-w-[10rem] px-3 py-3 align-top">
                      <div className="flex items-start gap-2 min-w-0">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-medium text-primary">
                          {getPersonnelName(record)[0]}
                        </div>
                        <ExpandableCellText
                          text={getPersonnelName(record)}
                          label="销售人员"
                          maxLen={8}
                          lineClamp={2}
                          className="min-w-0 flex-1"
                        />
                      </div>
                    </TableCell>
                    <TableCell className="px-3 py-3 font-medium whitespace-nowrap">
                      {formatDate(record.saleDate)}
                    </TableCell>
                    <TableCell className="w-[9.5rem] min-w-[9.5rem] max-w-[9.5rem] px-2 py-3 align-top">
                      {saleRecordHasActivity(record.activityName) ? (
                        <span className="inline-flex w-full min-w-0 max-w-full rounded-md bg-amber-50 px-1.5 py-0.5 ring-1 ring-amber-200/80">
                          <ExpandableCellText
                            text={formatSaleActivityDisplayName(record.activityName)}
                            detailText={(record.activityName || "").trim()}
                            label="参加活动"
                            maxLen={14}
                            lineClamp={1}
                            textClassName="text-xs font-normal text-amber-900"
                            className="w-full min-w-0"
                          />
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">-</span>
                      )}
                    </TableCell>
                    <TableCell className="px-3 py-3 text-right text-violet-600 font-medium whitespace-nowrap">
                      {(() => {
                        const commission = commissionById.get(record.id) || 0;
                        return commission > 0 ? formatCurrency(commission) : "-";
                      })()}
                    </TableCell>
                    <TableCell className="px-3 py-3">
                      <div className="flex flex-col gap-1 items-start">
                        {record.synced ? (
                          <Badge className="bg-blue-100 text-blue-700 text-sm">生态圈</Badge>
                        ) : (
                          <Badge variant="outline" className="text-sm">手动</Badge>
                        )}
                        {record.collaborators && record.collaborators.length > 1 && (
                          <Badge className="bg-violet-100 text-violet-700 text-sm">分业绩</Badge>
                        )}
                        {isDup && (
                          <button
                            type="button"
                            className="inline-flex"
                            title="查看全部确定重复记录"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (filterDuplicate !== "duplicate") {
                                setFilterDuplicate("duplicate");
                                setPage(1);
                              }
                            }}
                          >
                            <Badge className="bg-orange-100 text-orange-700 text-sm cursor-pointer hover:bg-orange-200">
                              确定重复
                            </Badge>
                          </button>
                        )}
                        {isSimilar && (
                          <button
                            type="button"
                            className="inline-flex"
                            title="查看疑似相似记录"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (filterDuplicate !== "similar") {
                                setFilterDuplicate("similar");
                                setPage(1);
                              }
                            }}
                          >
                            <Badge className="bg-amber-100 text-amber-700 text-sm cursor-pointer hover:bg-amber-200">
                              疑似相似
                            </Badge>
                          </button>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="px-3 py-3 text-sm text-muted-foreground whitespace-nowrap">
                      {(() => {
                        const ca = resolveSalesRecordCreatedAt(record);
                        return ca ? formatDateTime(ca) : "—";
                      })()}
                    </TableCell>
                    <TableCell className={`px-3 py-4 text-right ${SALE_STICKY_OPS} ${rowTone}`}>
                      {canEditSales && !isReadOnly ? (
                        <div className="flex justify-end gap-2 flex-wrap">
                          {isSimilar && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-10 px-3 text-base border-amber-300 text-amber-800 hover:bg-amber-50"
                              title="确认这组不是重复订单，之后不再提示疑似相似"
                              onClick={() => handleConfirmNotSimilar(record)}
                            >
                              <CheckCircle2 className="mr-1 h-4 w-4" />
                              确认不重复
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-10 min-w-[4.75rem] px-3 text-base"
                            title={record.synced ? "编辑同步单（可改销售单位）" : "编辑"}
                            onClick={() => openEdit(record)}
                          >
                            <Pencil className="mr-1 h-4 w-4" />
                            编辑
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-10 min-w-[4.75rem] px-3 text-base text-destructive hover:text-destructive"
                            title={record.synced ? "删除同步订单" : "删除"}
                            onClick={() => setDeleteId(record.id)}
                          >
                            <Trash2 className="mr-1 h-4 w-4" />
                            删除
                          </Button>
                        </div>
                      ) : (
                        <span className="text-base text-muted-foreground">仅查看</span>
                      )}
                    </TableCell>
                  </TableRow>
                  );
                })}
                {filteredRecords.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={14} className="text-center py-12 text-muted-foreground">
                      暂无数据
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          {filteredRecords.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
              <p className="text-sm text-muted-foreground">
                第 {(safePage - 1) * pageSize + 1}
                –
                {Math.min(safePage * pageSize, filteredRecords.length)}
                {" "}条 / 共 {filteredRecords.length} 条（按当前筛选）
              </p>
              <div className="flex items-center gap-2">
                <Select
                  value={String(pageSize)}
                  onValueChange={(v) => setPageSize(Number(v))}
                >
                  <SelectTrigger className="h-10 w-[110px] text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="20">20 条/页</SelectItem>
                    <SelectItem value="50">50 条/页</SelectItem>
                    <SelectItem value="100">100 条/页</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 px-4"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-4 w-4" />
                  上一页
                </Button>
                <span className="text-base tabular-nums min-w-[4.5rem] text-center">
                  {safePage} / {totalPages}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 px-4"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  下一页
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      </div>

      {/* Add/Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingRecord
                ? (isEditingSynced ? "编辑生态圈订单" : "编辑销售记录")
                : "新增销售记录"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {isEditingSynced && (
              <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-700">
                生态圈订单：金额/产品/日期等由同步维护；可改销售单位、主责人、订单分业绩与参加活动。
                手工改过的销售单位、参加活动在刷新同步时不会被冲回。
              </p>
            )}
            <div className="space-y-2">
              <Label>客户姓名</Label>
              <Input
                value={form.customerName}
                onChange={(e) => setForm({ ...form, customerName: e.target.value })}
                placeholder="客户名称"
                disabled={isEditingSynced}
              />
            </div>
            {!isSplitPerformance && (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>销售单位 *</Label>
                  <Select
                    value={form.salesUnitId}
                    onValueChange={handleUnitChange}
                  >
                    <SelectTrigger><SelectValue placeholder="选择单位" /></SelectTrigger>
                    <SelectContent>
                      {salesUnits.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>主责销售 *</Label>
                  <Select
                    value={form.personnelId}
                    onValueChange={(v) => {
                      const person = personnel.find((p) => p.id === v);
                      const unitId = person
                        ? resolveUnitIdAt(person, form.saleDate) || form.salesUnitId
                        : form.salesUnitId;
                      setForm({ ...form, personnelId: v, salesUnitId: unitId });
                    }}
                  >
                    <SelectTrigger><SelectValue placeholder="选择人员" /></SelectTrigger>
                    <SelectContent>
                      {renderPersonnelSelectItems(formPersonnel, {
                        withPosition: true,
                        asOfDate: form.saleDate,
                      })}
                    </SelectContent>
                  </Select>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                    <Checkbox
                      checked={showResignedPersonnel}
                      onCheckedChange={(v) => setShowResignedPersonnel(v === true)}
                    />
                    显示离职人员（按成交日梳理）
                  </label>
                </div>
              </div>
            )}

            <div className="rounded-lg border p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-violet-600" />
                  <div>
                    <Label className="mb-0">订单分业绩</Label>
                    <p className="text-[11px] text-muted-foreground">
                      {isSplitPerformance
                        ? "主责固定为录单人，仅改比例/金额；其他人可选本单位或跨单位"
                        : "开启后主责默认为录单人，再添加其他人分摊"}
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant={isSplitPerformance ? "default" : "outline"}
                  size="sm"
                  onClick={() => {
                    if (isSplitPerformance) {
                      const first = collaborators[0];
                      if (first?.personnelId) {
                        setForm((prev) => ({
                          ...prev,
                          personnelId: first.personnelId,
                          salesUnitId:
                            first.salesUnitId || getShareUnitId(first) || prev.salesUnitId,
                        }));
                      }
                      setIsSplitPerformance(false);
                      return;
                    }
                    const primary = ensureRecorderOnForm();
                    if (!primary.personnelId) {
                      alert("未匹配到当前登录人对应的销售人员，请先在人员管理中维护同名人员");
                      return;
                    }
                    setIsSplitPerformance(true);
                    setCollaborators(
                      buildDefaultShares(
                        primary.personnelId,
                        shareMode,
                        form.quantity * form.unitPrice,
                        "",
                        primary.salesUnitId,
                        primary.salesUnitId,
                      ),
                    );
                  }}
                >
                  {isSplitPerformance ? "取消分业绩" : "开启分业绩"}
                </Button>
              </div>
              {isSplitPerformance && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">分摊方式</span>
                    <Button
                      type="button"
                      size="sm"
                      variant={shareMode === "percent" ? "default" : "outline"}
                      onClick={() => handleChangeShareMode("percent")}
                    >
                      按比例
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={shareMode === "amount" ? "default" : "outline"}
                      onClick={() => handleChangeShareMode("amount")}
                    >
                      固定金额
                    </Button>
                  </div>
                  {collaborators.map((c, idx) => {
                    const rowUnitId = getShareUnitId(c);
                    const peopleInUnit = getPersonnelForShareUnit(rowUnitId, c.personnelId);
                    if (idx === 0) {
                      return (
                        <div
                          key={idx}
                          className="grid grid-cols-[1fr_110px_auto] gap-2 items-center"
                        >
                          <div className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm">
                            <span className="truncate">{getPrimaryShareLabel(c)}</span>
                            <span className="ml-2 shrink-0 text-[11px] text-muted-foreground">
                              （录单主责，无需再选）
                            </span>
                          </div>
                          <div className="relative">
                            {shareMode === "percent" ? (
                              <>
                                <Input
                                  type="number"
                                  min={0}
                                  max={100}
                                  step={1}
                                  value={c.sharePercent ?? ""}
                                  onChange={(e) => {
                                    const val = Number(e.target.value);
                                    setCollaborators((prev) => {
                                      const next = [...prev];
                                      next[0] = { ...next[0], sharePercent: val };
                                      return next;
                                    });
                                  }}
                                />
                                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                  %
                                </span>
                              </>
                            ) : (
                              <>
                                <Input
                                  type="number"
                                  min={0}
                                  step={0.01}
                                  value={c.shareAmount ?? ""}
                                  onChange={(e) => {
                                    const val = Number(e.target.value);
                                    setCollaborators((prev) => {
                                      const next = [...prev];
                                      next[0] = { ...next[0], shareAmount: val };
                                      return next;
                                    });
                                  }}
                                />
                                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                  元
                                </span>
                              </>
                            )}
                          </div>
                          <span className="text-xs text-muted-foreground text-center">主责</span>
                        </div>
                      );
                    }
                    return (
                      <div
                        key={idx}
                        className="grid grid-cols-[1fr_1fr_110px_auto] gap-2 items-center"
                      >
                        <Select
                          value={rowUnitId || undefined}
                          onValueChange={(unitId) => {
                            setCollaborators((prev) => {
                              const next = [...prev];
                              const prevPersonOk = next[idx].personnelId
                                && getPersonnelForShareUnit(unitId, next[idx].personnelId)
                                  .some((p) => p.id === next[idx].personnelId);
                              next[idx] = {
                                ...next[idx],
                                salesUnitId: unitId,
                                personnelId: prevPersonOk ? next[idx].personnelId : "",
                              };
                              return next;
                            });
                          }}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="销售单位" />
                          </SelectTrigger>
                          <SelectContent>
                            {salesUnits.map((u) => (
                              <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Select
                          value={c.personnelId || undefined}
                          onValueChange={(v) => {
                            setCollaborators((prev) => {
                              const next = [...prev];
                              next[idx] = {
                                ...next[idx],
                                personnelId: v,
                                salesUnitId: rowUnitId || next[idx].salesUnitId,
                              };
                              return next;
                            });
                          }}
                          disabled={!rowUnitId}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="选择人员" />
                          </SelectTrigger>
                          <SelectContent>
                            {renderPersonnelSelectItems(peopleInUnit, {
                              asOfDate: form.saleDate,
                            })}
                          </SelectContent>
                        </Select>
                        <div className="relative">
                          {shareMode === "percent" ? (
                            <>
                              <Input
                                type="number"
                                min={0}
                                max={100}
                                step={1}
                                value={c.sharePercent ?? ""}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setCollaborators((prev) => {
                                    const next = [...prev];
                                    next[idx] = { ...next[idx], sharePercent: val };
                                    return next;
                                  });
                                }}
                              />
                              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                %
                              </span>
                            </>
                          ) : (
                            <>
                              <Input
                                type="number"
                                min={0}
                                step={0.01}
                                value={c.shareAmount ?? ""}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setCollaborators((prev) => {
                                    const next = [...prev];
                                    next[idx] = { ...next[idx], shareAmount: val };
                                    return next;
                                  });
                                }}
                              />
                              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                元
                              </span>
                            </>
                          )}
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() =>
                            setCollaborators((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      </div>
                    );
                  })}
                  <div className="flex items-center justify-between">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setCollaborators((prev) => [
                          ...prev,
                          shareMode === "amount"
                            ? {
                              personnelId: "",
                              salesUnitId: form.salesUnitId || "",
                              shareAmount: 0,
                            }
                            : {
                              personnelId: "",
                              salesUnitId: form.salesUnitId || "",
                              sharePercent: 0,
                            },
                        ])
                      }
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" />
                      添加人员
                    </Button>
                    {shareMode === "percent" ? (
                      <span
                        className={
                          `text-xs ${
                            Math.abs(getCollaboratorsShareSum(collaborators) - 100) < 0.01
                              ? "text-emerald-600"
                              : "text-amber-600"
                          }`
                        }
                      >
                        合计 {getCollaboratorsShareSum(collaborators).toFixed(1)}%
                      </span>
                    ) : (
                      <span
                        className={
                          `text-xs ${
                            Math.abs(
                              getCollaboratorsAmountSum(collaborators) - totalAmount,
                            ) < 0.05
                              ? "text-emerald-600"
                              : "text-amber-600"
                          }`
                        }
                      >
                        合计 {formatCurrency(getCollaboratorsAmountSum(collaborators))}
                        {" / "}
                        {formatCurrency(totalAmount)}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label>销售产品 *</Label>
              <Select
                value={form.productId}
                onValueChange={handleProductChange}
                disabled={isEditingSynced}
              >
                <SelectTrigger><SelectValue placeholder="选择产品" /></SelectTrigger>
                <SelectContent>
                  {products.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name} - {formatCurrency(p.unitPrice)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label>数量</Label>
                <Input
                  type="number"
                  min="1"
                  value={form.quantity}
                  onChange={(e) => setForm({ ...form, quantity: Number(e.target.value) })}
                  disabled={isEditingSynced}
                />
              </div>
              <div className="space-y-2">
                <Label>单价 (¥)</Label>
                <Input
                  type="number"
                  value={form.unitPrice}
                  onChange={(e) => setForm({ ...form, unitPrice: Number(e.target.value) })}
                  disabled={isEditingSynced}
                />
              </div>
              <div className="space-y-2">
                <Label>销售日期</Label>
                <Input
                  type="date"
                  value={form.saleDate}
                  onChange={(e) => {
                    const saleDate = e.target.value;
                    const person = personnel.find((p) => p.id === form.personnelId);
                    const salesUnitId = person
                      ? resolveUnitIdAt(person, saleDate) || form.salesUnitId
                      : form.salesUnitId;
                    setForm({ ...form, saleDate, salesUnitId });
                  }}
                  disabled={isEditingSynced}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>订单类型</Label>
                <Select
                  value={form.orderType}
                  onValueChange={(v) => setForm({ ...form, orderType: v })}
                  disabled={isEditingSynced}
                >
                  <SelectTrigger><SelectValue placeholder="选择类型" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="新购">新购</SelectItem>
                    <SelectItem value="续费">续费</SelectItem>
                    <SelectItem value="升级">升级</SelectItem>
                    <SelectItem value="增购">增购</SelectItem>
                    <SelectItem value="退款">退款</SelectItem>
                    <SelectItem value="其他">其他</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>参加活动</Label>
                <Select
                  value={(form.activityName || "").trim() || "无活动"}
                  onValueChange={(v) => setForm({ ...form, activityName: v })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择活动" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="无活动">无活动</SelectItem>
                    {activityOptions.map((name) => (
                      <SelectItem key={name} value={name}>
                        {name}
                      </SelectItem>
                    ))}
                    {!!(form.activityName || "").trim()
                      && form.activityName !== "无活动"
                      && !activityOptions.includes(form.activityName.trim()) && (
                      <SelectItem value={form.activityName.trim()}>
                        {form.activityName.trim()}（当前）
                      </SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label>订单金额 (¥)</Label>
                <Input
                  type="number"
                  value={form.orderAmount}
                  onChange={(e) => setForm({ ...form, orderAmount: Number(e.target.value) })}
                  placeholder="原价"
                  disabled={isEditingSynced}
                />
              </div>
              <div className="rounded-lg bg-primary/5 p-3 flex flex-col justify-center">
                <span className="text-sm text-muted-foreground">实收金额</span>
                <span className="text-lg font-bold text-primary">{formatCurrency(totalAmount)}</span>
              </div>
              {(() => {
                const ppc = findProductPersonCommission(
                  ppcList,
                  form.productId,
                  form.salesUnitId,
                  form.personnelId,
                );
                const previewQty =
                  ppc?.personalCommissionType === "fixed"
                  && formCostResolved.netAmount <= 0
                    ? 0
                    : form.quantity;
                const commission = calcSalePersonCommissionPreview(
                  {
                    productId: form.productId,
                    salesUnitId: form.salesUnitId,
                    personnelId: form.personnelId,
                    quantity: previewQty,
                    totalAmount: formCostResolved.netAmount,
                    saleDate: form.saleDate,
                  },
                  ppcList,
                );
                const primaryShareAmt = isSplitPerformance
                  ? getPersonShareAmount(
                    {
                      personnelId: form.personnelId,
                      collaborators,
                      shareMode,
                      totalAmount,
                    },
                    form.personnelId,
                  )
                  : totalAmount;
                const primaryShare = totalAmount > 0 ? primaryShareAmt / totalAmount : 1;
                const shown = commission * primaryShare;
                return (
                  <div className="rounded-lg bg-violet-50 p-3 flex flex-col justify-center">
                    <span className="text-sm text-violet-700">
                      {isSplitPerformance ? "主责提成预估(扣成本后)" : "提成预估(扣成本后)"}
                    </span>
                    <span className="text-lg font-bold text-violet-700">{formatCurrency(shown)}</span>
                    <span className="text-[10px] text-muted-foreground mt-0.5">按成本管理配置</span>
                  </div>
                );
              })()}
            </div>
            <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <Label className="text-amber-950">成本扣除（结算 / 计佣共用）</Label>
                  <p className="text-[11px] text-amber-900/80">
                    默认按产品成本；「活动成本」页可为活动配置有效期内默认扣除（新建/新同步时固化）。
                    过期或不适用时可改本单手工。扣后净额同时用于结算与工资业绩提成。
                  </p>
                </div>
                <Select
                  value={form.costDeductionMode}
                  onValueChange={(v: "auto" | "manual") => {
                    if (v === "manual") {
                      setForm({
                        ...form,
                        costDeductionMode: "manual",
                        costDeductionManual: formCostResolved.systemCost,
                      });
                    } else {
                      setForm({ ...form, costDeductionMode: "auto" });
                    }
                  }}
                >
                  <SelectTrigger className="w-[140px] bg-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">按产品自动</SelectItem>
                    <SelectItem value="manual">本单手工</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">成本扣除 (¥)</Label>
                  {form.costDeductionMode === "manual" ? (
                    <Input
                      type="number"
                      min={0}
                      className="bg-white"
                      value={form.costDeductionManual}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          costDeductionManual: Number(e.target.value) || 0,
                        })
                      }
                    />
                  ) : (
                    <div className="flex h-9 items-center rounded-md border bg-white px-3 text-sm tabular-nums">
                      {formatCurrency(formCostResolved.cost)}
                    </div>
                  )}
                  <p className="text-[10px] text-muted-foreground">
                    系统自动 {formatCurrency(formCostResolved.systemCost)}
                  </p>
                </div>
                <div className="rounded-md border bg-white p-2">
                  <div className="text-[11px] text-muted-foreground">计佣 / 结算基数</div>
                  <div className="text-base font-semibold text-sky-800 tabular-nums">
                    {formatCurrency(formCostResolved.netAmount)}
                  </div>
                </div>
                <div className="rounded-md border bg-white p-2">
                  <div className="text-[11px] text-muted-foreground">实收 − 成本</div>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {formatCurrency(totalAmount)} − {formatCurrency(formCostResolved.cost)}
                  </div>
                </div>
              </div>
            </div>
            <div className="space-y-2">
              <Label>备注</Label>
              <Textarea value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} placeholder="备注信息" rows={2} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>取消</Button>
            <Button onClick={handleSubmit}>{editingRecord ? "保存" : "新增"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 批量导入 Dialog：接近全屏，中间表格可滚，底部确认始终可见 */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent
          className="!flex !h-[96vh] !max-h-[96vh] !w-[98vw] !max-w-[98vw] flex-col gap-2 overflow-hidden p-4 sm:!max-w-[98vw]"
          style={{ width: '98vw', maxWidth: '98vw', height: '96vh', maxHeight: '96vh' }}
        >
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle className="flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-emerald-600" />
              批量导入销售记录
            </DialogTitle>
          </DialogHeader>

          {importStep === "input" && (
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto py-1 pr-1">
              {/* 说明区 */}
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4 space-y-2">
                <p className="text-sm font-medium text-emerald-800">导入说明</p>
                <ul className="text-xs text-emerald-700 space-y-1 list-disc list-inside">
                  <li>支持从 Excel 直接粘贴（复制单元格后粘贴到文本框），或上传 .xls / .xlsx / .csv 文件</li>
                  <li>表头需包含以下10列（与你的表格一致，系统会自动识别）：</li>
                </ul>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {["客户姓名", "产品类别", "购买产品", "订单金额", "实收金额", "订单类型", "销售单位", "销售人员", "成交日期", "参加活动"].map((col) => (
                    <Badge key={col} className="bg-emerald-100 text-emerald-700 text-xs">{col}</Badge>
                  ))}
                </div>
                <p className="text-xs text-emerald-700 mt-2">
                  产品类别仅用于导入识别，列表中不展示。
                  系统会自动按名称匹配已有的销售单位、人员和产品。
                  <strong className="text-foreground">未匹配到的产品会自动建档；单位已匹配且填写了销售人员时，会自动创建销售人员并归属该单位</strong>，
                  随后可在「产品结算设置」配置结算规则，在「成本管理」配置销售提成。
                </p>
                <Button variant="link" size="sm" onClick={handleDownloadTemplate} className="p-0 h-auto text-emerald-700">
                  下载导入模板
                </Button>
              </div>

              {/* 输入区 */}
              <Tabs defaultValue="paste">
                <TabsList>
                  <TabsTrigger value="paste">粘贴数据</TabsTrigger>
                  <TabsTrigger value="upload">上传Excel/CSV文件</TabsTrigger>
                </TabsList>
                <TabsContent value="paste" className="space-y-2">
                  <Textarea
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    placeholder={"客户姓名\t产品类别\t购买产品\t订单金额\t实收金额\t订单类型\t销售单位\t销售人员\t成交日期\t参加活动\n杭州科技有限公司\t智能硬件\t智能终端Pro\t50000\t48000\t新购\t华东销售部\t张三\t2026-08-03\t无活动"}
                    className="min-h-[200px] font-mono text-sm"
                  />
                  <p className="text-xs text-muted-foreground">提示：在 Excel 中选中数据区域，Ctrl+C 复制后直接粘贴到上方文本框</p>
                </TabsContent>
                <TabsContent value="upload" className="space-y-2">
                  <div
                    className="border-2 border-dashed border-muted-foreground/25 rounded-lg p-8 text-center cursor-pointer hover:border-emerald-400 transition-colors"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload className="h-10 w-10 text-muted-foreground mx-auto mb-3" />
                    <p className="text-sm font-medium">点击选择 Excel 或 CSV 文件</p>
                    <p className="text-xs text-muted-foreground mt-1">支持 .xls / .xlsx / .csv 格式</p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".xls,.xlsx,.csv,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                      className="hidden"
                      onChange={handleFileUpload}
                    />
                  </div>
                  {importText && (
                    <div className="rounded-lg bg-muted p-3 text-sm">
                      <p className="text-muted-foreground mb-1">文件已加载，预览前3行：</p>
                      <pre className="text-xs overflow-x-auto whitespace-pre-wrap">{importText.split("\n").slice(0, 3).join("\n")}</pre>
                    </div>
                  )}
                </TabsContent>
              </Tabs>
            </div>
          )}

          {importStep === "preview" && (
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
              {/* 预览统计 */}
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <Badge variant="secondary">共 {importStats.total} 行</Badge>
                <Badge className="bg-emerald-100 text-emerald-700">已选 {importStats.selected} 行</Badge>
                {importStats.duplicates > 0 && (
                  <Badge className="bg-orange-100 text-orange-700">
                    重复 {importStats.duplicates}（可正常导入）
                  </Badge>
                )}
                <Select
                  value={importDupFilter}
                  onValueChange={(v) => setImportDupFilter(v as "all" | "duplicate" | "unique")}
                >
                  <SelectTrigger className="w-36 h-8"><SelectValue placeholder="重复筛选" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部预览</SelectItem>
                    <SelectItem value="duplicate">仅重复</SelectItem>
                    <SelectItem value="unique">仅非重复</SelectItem>
                  </SelectContent>
                </Select>
                <Badge className="bg-green-100 text-green-700">全部匹配 {importStats.allMatched}</Badge>
                {importStats.partialMatched > 0 && (
                  <Badge className="bg-amber-100 text-amber-700">部分匹配 {importStats.partialMatched}</Badge>
                )}
                {importStats.noMatch > 0 && (
                  <Badge className="bg-red-100 text-red-700">未匹配 {importStats.noMatch}</Badge>
                )}
                <Badge className="bg-blue-100 text-blue-700">合计金额 {formatCurrency(importStats.totalAmount)}</Badge>
                <div className="flex-1" />
                <Button variant="outline" size="sm" onClick={() => toggleAllSelection(true)}>全选</Button>
                <Button variant="outline" size="sm" onClick={() => toggleAllSelection(false)}>全不选</Button>
                <Button variant="outline" size="sm" onClick={() => setImportStep("input")}>返回修改</Button>
              </div>

              {/* 单一滚动容器：横滑条贴在可视区底部，无需先滚到表格最底 */}
              <div className="h-0 min-h-0 flex-1 overflow-auto rounded-lg border">
                <table className="w-full min-w-[72rem] caption-bottom text-sm">
                  <TableHeader className="sticky top-0 z-10 bg-background">
                    <TableRow>
                      <TableHead className="w-10 text-center">选</TableHead>
                      <TableHead className="w-10 text-center">行</TableHead>
                      <TableHead>客户姓名</TableHead>
                      <TableHead>购买产品</TableHead>
                      <TableHead className="text-right">订单金额</TableHead>
                      <TableHead className="text-right">实收金额</TableHead>
                      <TableHead>订单类型</TableHead>
                      <TableHead>销售单位</TableHead>
                      <TableHead>销售人员</TableHead>
                      <TableHead>成交日期</TableHead>
                      <TableHead title="参加活动">活动</TableHead>
                      <TableHead>匹配状态</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {previewImportRows.map((row) => {
                      const allMatched = row.unitMatched && row.personMatched && row.productMatched;
                      const anyMatched = row.unitMatched || row.personMatched || row.productMatched;
                      return (
                        <TableRow
                          key={row.rowIndex}
                          className={
                            row.isDuplicate
                              ? "bg-orange-50/60"
                              : row.selected
                                ? ""
                                : "opacity-40"
                          }
                        >
                          <TableCell className="text-center">
                            <input
                              type="checkbox"
                              checked={row.selected}
                              onChange={() => toggleRowSelection(row.rowIndex)}
                              className="h-4 w-4 cursor-pointer"
                            />
                          </TableCell>
                          <TableCell className="text-center text-xs text-muted-foreground">{row.rowIndex}</TableCell>
                          <TableCell className="max-w-[9.5rem]">
                            <ExpandableCellText
                              text={row.customerName}
                              label="客户姓名"
                            />
                          </TableCell>
                          <TableCell className="text-sm">
                            {row.productName}
                            {row.productMatched ? (
                              <CheckCircle2 className="inline ml-1 h-3.5 w-3.5 text-green-500" />
                            ) : row.productName ? (
                              <Badge className="ml-1 bg-sky-100 text-sky-700 text-[10px]">将自动创建</Badge>
                            ) : (
                              <AlertCircle className="inline ml-1 h-3.5 w-3.5 text-red-400" />
                            )}
                          </TableCell>
                          <TableCell className="text-right text-sm text-muted-foreground">{row.orderAmount > 0 ? formatCurrency(row.orderAmount) : "-"}</TableCell>
                          <TableCell className="text-right text-sm font-medium text-blue-600">{formatCurrency(row.totalAmount)}</TableCell>
                          <TableCell className="text-sm">{row.orderType ? <Badge variant="outline" className="text-xs">{row.orderType}</Badge> : "-"}</TableCell>
                          <TableCell className="text-sm">
                            {row.salesUnitName}
                            {row.unitMatched ? (
                              <CheckCircle2 className="inline ml-1 h-3.5 w-3.5 text-green-500" />
                            ) : (
                              <AlertCircle className="inline ml-1 h-3.5 w-3.5 text-red-400" />
                            )}
                          </TableCell>
                          <TableCell className="text-sm">
                            <div className="flex flex-col gap-0.5">
                              <span>
                                {row.salesPersonName || "-"}
                                {row.personMatched ? (
                                  <CheckCircle2 className="inline ml-1 h-3.5 w-3.5 text-green-500" />
                                ) : row.salesPersonName && row.unitMatched ? (
                                  <CheckCircle2 className="inline ml-1 h-3.5 w-3.5 text-amber-500" />
                                ) : row.salesPersonName ? (
                                  <AlertCircle className="inline ml-1 h-3.5 w-3.5 text-red-400" />
                                ) : null}
                              </span>
                              {!row.personMatched && row.salesPersonName && row.unitMatched && (
                                <span className="text-[10px] text-amber-600">导入时自动创建</span>
                              )}
                              {!row.personMatched && row.salesPersonName && !row.unitMatched && (
                                <span className="text-[10px] text-red-500">需先匹配销售单位</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-sm">{row.saleDate}</TableCell>
                          <TableCell className="text-sm text-muted-foreground">{row.activityName || "-"}</TableCell>
                          <TableCell>
                            <div className="flex flex-col gap-1">
                              {row.isDuplicate && (
                                <Badge className="bg-orange-100 text-orange-700 text-xs w-fit">
                                  {row.duplicateReason || "完全相同"}
                                </Badge>
                              )}
                              {allMatched ? (
                                <Badge className="bg-green-100 text-green-700 text-xs w-fit">全部匹配</Badge>
                              ) : anyMatched ? (
                                <Badge className="bg-amber-100 text-amber-700 text-xs w-fit">部分匹配</Badge>
                              ) : (
                                <Badge className="bg-red-100 text-red-700 text-xs w-fit">未匹配</Badge>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </table>
              </div>

              {/* 提示压缩为一行，避免挤占表格高度 */}
              {(importStats.duplicates > 0 || importStats.noMatch > 0 || importStats.partialMatched > 0) && (
                <div className="shrink-0 space-y-1 text-xs">
                  {importStats.duplicates > 0 && (
                    <p className="rounded border border-orange-200 bg-orange-50/50 px-2 py-1.5 text-orange-800">
                      重复 {importStats.duplicates} 行默认仍勾选，确认后会作为新记录导入；可用上方筛选只看重复/非重复。
                    </p>
                  )}
                  {(importStats.noMatch > 0 || importStats.partialMatched > 0) && (
                    <p className="rounded border border-amber-200 bg-amber-50/50 px-2 py-1.5 text-amber-700">
                      未完全匹配的产品将自动建档；单位匹配后销售人员会自动匹配或创建。导入后请配置结算规则与提成。
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <DialogFooter className="mt-0 shrink-0 border-t pt-3">
            {importStep === "input" ? (
              <>
                <Button variant="outline" onClick={() => setImportOpen(false)}>取消</Button>
                <Button onClick={handleParsePreview} disabled={!importText.trim()}>
                  <FileSpreadsheet className="mr-2 h-4 w-4" />解析预览
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" onClick={() => setImportStep("input")}>返回修改</Button>
                <Button onClick={handleConfirmImport} disabled={importing || importStats.selected === 0}>
                  {importing ? (
                    <>导入中...</>
                  ) : (
                    <><CheckCircle2 className="mr-2 h-4 w-4" />确认导入 {importStats.selected} 条</>
                  )}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除</AlertDialogTitle>
            <AlertDialogDescription>确定要删除该销售记录吗？此操作不可撤销。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 批量删除确认 */}
      <AlertDialog open={batchDeleteOpen} onOpenChange={(open) => !open && setBatchDeleteOpen(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认批量删除</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除选中的 {selectedIds.size} 条销售记录吗？此操作不可撤销。
              {filterDuplicate === "duplicate"
                ? "每组完全相同的记录会自动保留 1 笔。"
                : "包含生态圈同步订单时也将一并删除。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={handleBatchDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">确认删除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SyncOrderFailuresDialog
        open={syncFailuresOpen}
        onOpenChange={(open) => {
          setSyncFailuresOpen(open);
          if (!open) refreshSyncFailureCount();
        }}
        canRetry={canEditSales && !isReadOnly}
        onRetried={() => {
          refreshSyncFailureCount();
          void refreshAll();
        }}
      />
    </div>
  );
}
