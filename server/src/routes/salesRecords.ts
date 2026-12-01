import { Router } from "express";
import { getDb, rowToSalesRecord, generateId } from "../db";
import { authMiddleware } from "../auth";
import { resolveCostOverrideForNewSale } from "../lib/activityCost";
import { normalizeSaleDate } from "../lib/saleDate";
import {
  getVisibleUnitIds,
  isSalesRowVisible,
  requireModuleEdit,
} from "../middleware";

const router = Router();
router.use(authMiddleware);

const INSERT_SQL = `
  INSERT INTO sales_records (
    id, sales_unit_id, personnel_id, product_id, quantity, unit_price, total_amount, sale_date, remark,
    synced, external_order_id, customer_name, sales_unit_name, sales_person_name, product_name, synced_at,
    order_number, product_module, order_amount, order_type, activity_name, collaborators,
    unit_override, activity_override, cost_deduction_override, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const UPDATE_SQL = `
  UPDATE sales_records SET
    sales_unit_id=?, personnel_id=?, product_id=?, quantity=?, unit_price=?, total_amount=?, sale_date=?, remark=?,
    synced=?, external_order_id=?, customer_name=?, sales_unit_name=?, sales_person_name=?, product_name=?, synced_at=?,
    order_number=?, product_module=?, order_amount=?, order_type=?, activity_name=?, collaborators=?,
    unit_override=?, activity_override=?, cost_deduction_override=?
  WHERE id=?
`;

function normalizeCollaborators(raw: any, shareMode?: string): string {
  if (raw == null || raw === "") return "";
  let list = raw;
  let mode = shareMode === "amount" ? "amount" : "percent";
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return "";
    }
  }
  if (list && typeof list === "object" && !Array.isArray(list)) {
    if (list.mode === "amount" || list.mode === "percent") mode = list.mode;
    list = list.shares;
  }
  if (!Array.isArray(list) || list.length === 0) return "";
  const cleaned = list
    .map((item: any) => ({
      personnelId: String(item?.personnelId || "").trim(),
      salesUnitId: String(item?.salesUnitId || "").trim() || undefined,
      sharePercent: item?.sharePercent != null ? Number(item.sharePercent) : undefined,
      shareAmount: item?.shareAmount != null ? Number(item.shareAmount) : undefined,
    }))
    .filter((c: { personnelId: string }) => c.personnelId);
  if (cleaned.length === 0) return "";
  return JSON.stringify({ mode, shares: cleaned });
}

function pick(body: any, existing?: any) {
  const qty = body.quantity ?? existing?.quantity ?? 1;
  const price = body.unitPrice ?? existing?.unit_price ?? 0;
  const totalAmount = body.totalAmount != null
    ? body.totalAmount
    : (existing ? existing.total_amount : qty * price);
  const collaborators =
    body.collaborators !== undefined
      ? normalizeCollaborators(body.collaborators, body.shareMode)
      : (existing?.collaborators || "");
  const salesUnitId = body.salesUnitId ?? existing?.sales_unit_id ?? "";
  const synced = body.synced != null ? (body.synced ? 1 : 0) : (existing?.synced || 0);
  let unitOverride = existing?.unit_override ? 1 : 0;
  if (body.unitOverride != null) {
    unitOverride = body.unitOverride ? 1 : 0;
  } else if (
    synced
    && existing
    && body.salesUnitId != null
    && String(body.salesUnitId) !== String(existing.sales_unit_id || "")
  ) {
    unitOverride = 1;
  }
  const activityName = body.activityName ?? existing?.activity_name ?? "";
  let activityOverride = existing?.activity_override ? 1 : 0;
  if (body.activityOverride != null) {
    activityOverride = body.activityOverride ? 1 : 0;
  } else if (
    synced
    && existing
    && body.activityName != null
    && String(body.activityName) !== String(existing.activity_name || "")
  ) {
    activityOverride = 1;
  }
  let costDeductionOverride: number | null =
    existing && existing.cost_deduction_override != null
      ? Number(existing.cost_deduction_override)
      : null;
  if (Object.prototype.hasOwnProperty.call(body, "costDeductionOverride")) {
    if (body.costDeductionOverride === null || body.costDeductionOverride === "") {
      costDeductionOverride = null;
    } else {
      const n = Number(body.costDeductionOverride);
      costDeductionOverride = Number.isFinite(n) ? Math.max(0, n) : null;
    }
  }
  return {
    salesUnitId,
    personnelId: body.personnelId ?? existing?.personnel_id ?? "",
    productId: body.productId ?? existing?.product_id ?? "",
    quantity: qty,
    unitPrice: price,
    totalAmount,
    saleDate: normalizeSaleDate(body.saleDate ?? existing?.sale_date),
    remark: body.remark ?? existing?.remark ?? "",
    synced,
    externalOrderId: body.externalOrderId ?? existing?.external_order_id ?? "",
    customerName: body.customerName ?? existing?.customer_name ?? "",
    salesUnitName: body.salesUnitName ?? existing?.sales_unit_name ?? "",
    salesPersonName: body.salesPersonName ?? existing?.sales_person_name ?? "",
    productName: body.productName ?? existing?.product_name ?? "",
    syncedAt: body.syncedAt ?? existing?.synced_at ?? null,
    orderNumber: body.orderNumber ?? existing?.order_number ?? "",
    productModule: body.productModule ?? existing?.product_module ?? "",
    orderAmount: body.orderAmount ?? existing?.order_amount ?? 0,
    orderType: body.orderType ?? existing?.order_type ?? "",
    activityName,
    collaborators,
    unitOverride,
    activityOverride,
    costDeductionOverride,
  };
}

function bind(f: ReturnType<typeof pick>) {
  return [
    f.salesUnitId, f.personnelId, f.productId, f.quantity, f.unitPrice, f.totalAmount, f.saleDate, f.remark,
    f.synced, f.externalOrderId, f.customerName, f.salesUnitName, f.salesPersonName, f.productName, f.syncedAt,
    f.orderNumber, f.productModule, f.orderAmount, f.orderType, f.activityName, f.collaborators,
    f.unitOverride, f.activityOverride, f.costDeductionOverride,
  ];
}

router.get("/", (req, res) => {
  const db = getDb();
  // date() 统一比较，避免未补零的 2026-9-28 排到 2026-10 前面
  let rows = db.prepare(
    "SELECT * FROM sales_records ORDER BY date(sale_date) DESC, sale_date DESC, id DESC",
  ).all();
  const visibleIds = getVisibleUnitIds(req.user!);
  if (visibleIds !== null) {
    rows = rows.filter((r: any) => isSalesRowVisible(visibleIds, r));
  }
  const { salesUnitId, personnelId } = req.query;
  if (salesUnitId) {
    const uid = String(salesUnitId);
    rows = rows.filter((r: any) => {
      if (r.sales_unit_id === uid) return true;
      const mapped = rowToSalesRecord(r);
      return (mapped.collaborators || []).some(
        (c: { salesUnitId?: string }) => c.salesUnitId === uid,
      );
    });
  }
  if (personnelId) {
    const pid = String(personnelId);
    rows = rows.filter((r: any) => {
      if (r.personnel_id === pid) return true;
      const mapped = rowToSalesRecord(r);
      return (mapped.collaborators || []).some(
        (c: { personnelId: string }) => c.personnelId === pid,
      );
    });
  }
  res.json(rows.map(rowToSalesRecord));
});

router.post("/", requireModuleEdit("sales_records"), (req, res) => {
  const f = pick(req.body);
  if (!f.saleDate) return res.status(400).json({ error: "销售日期不能为空" });
  const visibleIds = getVisibleUnitIds(req.user!);
  if (!isSalesRowVisible(visibleIds, {
    sales_unit_id: f.salesUnitId,
    collaborators: f.collaborators,
  })) {
    return res.status(403).json({ error: "只能操作自己可见单位的销售记录" });
  }
  const id = generateId("sr");
  const db = getDb();
  // 新建：未本单手工时按活动规则固化扣除（只影响新单）
  const bodyHasManual =
    Object.prototype.hasOwnProperty.call(req.body || {}, "costDeductionOverride")
    && req.body.costDeductionOverride !== null
    && req.body.costDeductionOverride !== "";
  f.costDeductionOverride = resolveCostOverrideForNewSale({
    db,
    activityName: f.activityName,
    orderAmount: Number(f.totalAmount) || 0,
    saleDate: f.saleDate,
    explicitOverride: bodyHasManual ? f.costDeductionOverride : null,
  });
  db.prepare(INSERT_SQL).run(id, ...bind(f), new Date().toISOString());
  res.json(rowToSalesRecord(db.prepare("SELECT * FROM sales_records WHERE id = ?").get(id)));
});

/** 须在 /:id 之前注册，避免被参数路由吞掉 */
router.get("/similarity-dismissals", (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      "SELECT fingerprint FROM sales_similarity_dismissals ORDER BY created_at DESC",
    )
    .all() as Array<{ fingerprint: string }>;
  res.json(rows.map((r) => r.fingerprint));
});

router.post("/similarity-dismissals", requireModuleEdit("sales_records"), (req, res) => {
  const fingerprint = String(req.body?.fingerprint || "").trim();
  if (!fingerprint) {
    return res.status(400).json({ error: "fingerprint 不能为空" });
  }
  const db = getDb();
  db.prepare(`
    INSERT INTO sales_similarity_dismissals (fingerprint, created_at, created_by)
    VALUES (?, ?, ?)
    ON CONFLICT(fingerprint) DO UPDATE SET
      created_at=excluded.created_at,
      created_by=excluded.created_by
  `).run(
    fingerprint,
    new Date().toISOString(),
    req.user?.username || req.user?.id || "",
  );
  res.json({ fingerprint });
});

router.delete(
  "/similarity-dismissals/:fingerprint",
  requireModuleEdit("sales_records"),
  (req, res) => {
    const fingerprint = decodeURIComponent(String(req.params.fingerprint || "")).trim();
    if (!fingerprint) {
      return res.status(400).json({ error: "fingerprint 不能为空" });
    }
    const db = getDb();
    db.prepare("DELETE FROM sales_similarity_dismissals WHERE fingerprint = ?").run(
      fingerprint,
    );
    res.json({ message: "已撤销" });
  },
);

router.put("/:id", requireModuleEdit("sales_records"), (req, res) => {
  const { id } = req.params;
  const db = getDb();
  const existing = db.prepare("SELECT * FROM sales_records WHERE id = ?").get(id);
  if (!existing) return res.status(404).json({ error: "销售记录不存在" });
  const visibleIds = getVisibleUnitIds(req.user!);
  if (!isSalesRowVisible(visibleIds, existing as object)) {
    return res.status(403).json({ error: "只能操作自己可见单位的销售记录" });
  }
  const f = pick(req.body, existing);
  if (!isSalesRowVisible(visibleIds, {
    sales_unit_id: f.salesUnitId,
    collaborators: f.collaborators,
  })) {
    return res.status(403).json({ error: "不能把记录改到无权查看的单位" });
  }
  db.prepare(UPDATE_SQL).run(...bind(f), id);
  res.json(rowToSalesRecord(db.prepare("SELECT * FROM sales_records WHERE id = ?").get(id)));
});

router.delete("/:id", requireModuleEdit("sales_records"), (req, res) => {
  const db = getDb();
  const existing = db.prepare("SELECT * FROM sales_records WHERE id = ?").get(req.params.id) as
    | {
      id: string;
      synced?: number;
      external_order_id?: string;
      customer_name?: string;
      sale_date?: string;
      total_amount?: number;
    }
    | undefined;
  if (!existing) return res.status(404).json({ error: "销售记录不存在" });
  const visibleIds = getVisibleUnitIds(req.user!);
  if (!isSalesRowVisible(visibleIds, existing as object)) {
    return res.status(403).json({ error: "只能操作自己可见单位的销售记录" });
  }
  const externalId = String(existing.external_order_id || "").trim();
  if (existing.synced && externalId) {
    db.prepare(`
      INSERT INTO deleted_synced_orders (
        external_order_id, deleted_at, deleted_by, customer_name, sale_date, total_amount
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(external_order_id) DO UPDATE SET
        deleted_at=excluded.deleted_at,
        deleted_by=excluded.deleted_by,
        customer_name=excluded.customer_name,
        sale_date=excluded.sale_date,
        total_amount=excluded.total_amount
    `).run(
      externalId,
      new Date().toISOString(),
      req.user?.username || req.user?.id || "",
      existing.customer_name || "",
      existing.sale_date || "",
      Number(existing.total_amount) || 0,
    );
  }
  db.prepare("DELETE FROM sales_records WHERE id = ?").run(req.params.id);
  res.json({ message: "删除成功" });
});

export default router;
