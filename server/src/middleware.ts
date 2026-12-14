import type { Request, Response, NextFunction } from "express";
import type { JwtPayload, UserRole } from "./types";
import { getDb, rowToSalesRecord } from "./db";
import { hasAnyEdit, hasModuleEdit, hasModuleView, isManualOnlyModule } from "./permissions";

// ===================== 角色权限中间件 =====================

export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: "未登录" });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: "权限不足" });
    }
    next();
  };
}

/** 可管理账号与模块权限（超管或拥有「权限分配」编辑权） */
export function requireUsersManage(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ error: "未登录" });
  }
  if (
    req.user.role === "superadmin" ||
    hasModuleEdit(req.user.permissions, "users", req.user.role)
  ) {
    return next();
  }
  return res.status(403).json({ error: "权限不足" });
}

// ===================== 数据可见性辅助 =====================

export function getVisibleUnitIds(user: JwtPayload): string[] | null {
  if (user.role === "superadmin") {
    return null;
  }

  // 以数据库为准：不信 JWT 快照，管理员改完立刻对下次请求生效
  const db = getDb();
  const row = db.prepare("SELECT managed_unit_ids FROM users WHERE id = ?").get(user.id) as
    | { managed_unit_ids?: string }
    | undefined;
  let managedIds: string[] = [];
  try {
    managedIds = JSON.parse(row?.managed_unit_ids || "[]");
  } catch {
    managedIds = [];
  }
  if (!Array.isArray(managedIds)) managedIds = [];

  const existing = new Set(
    (db.prepare("SELECT id FROM sales_units").all() as Array<{ id: string }>).map((u) => u.id)
  );
  // 只认权限分配勾选的单位；忽略销售单位上的管理人员挂靠
  return managedIds.filter((id) => existing.has(id));
}

/** 非超管是否可访问该销售单位（未勾选单位一律拒绝） */
export function canAccessUnitId(user: JwtPayload, unitId: string | null | undefined): boolean {
  const visibleIds = getVisibleUnitIds(user);
  if (visibleIds === null) return true;
  const id = String(unitId || "").trim();
  if (!id) return false;
  return visibleIds.includes(id);
}

/** 写入前校验单位；失败时直接写响应并返回 false */
export function assertUnitAccess(
  req: Request,
  res: Response,
  unitId: string | null | undefined,
): boolean {
  if (!req.user) {
    res.status(401).json({ error: "未登录" });
    return false;
  }
  if (canAccessUnitId(req.user, unitId)) return true;
  res.status(403).json({ error: "无权操作该销售单位的数据" });
  return false;
}

/** 销售记录是否落在当前账号可见单位（主责单位或分业绩单位） */
export function isSalesRowVisible(
  visibleIds: string[] | null,
  row: {
    sales_unit_id?: string;
    salesUnitId?: string;
    collaborators?: unknown;
  },
): boolean {
  if (visibleIds === null) return true;
  const idSet = new Set(visibleIds);
  const unitId = String(row.sales_unit_id || row.salesUnitId || "").trim();
  if (unitId && idSet.has(unitId)) return true;
  const mapped = rowToSalesRecord(row);
  return (mapped.collaborators || []).some(
    (c: { salesUnitId?: string }) => Boolean(c.salesUnitId && idSet.has(c.salesUnitId)),
  );
}

export function isReadOnly(user: JwtPayload): boolean {
  if (user.role === "superadmin") return false;
  // 军工干部默认只读；若权限分配已勾选任意模块「编辑」，则尊重手工授权
  if (user.role === "military_cadre" && !hasAnyEdit(user.permissions, user.role)) {
    return true;
  }
  return !hasAnyEdit(user.permissions, user.role);
}

export function canEditUnit(user: JwtPayload, unitId: string): boolean {
  if (user.role === "superadmin") return true;
  if (isReadOnly(user)) return false;
  if (!hasModuleEdit(user.permissions, "sales_units", user.role) &&
      !hasModuleEdit(user.permissions, "personnel", user.role) &&
      !hasModuleEdit(user.permissions, "sales_records", user.role) &&
      !hasModuleEdit(user.permissions, "cost_management", user.role)) {
    // 兼容旧角色编辑权
    if (user.role === "military_cadre") return false;
  }

  const visibleIds = getVisibleUnitIds(user);
  if (visibleIds === null) return true;
  return visibleIds.includes(unitId);
}

export function isOrgDept(role: UserRole): boolean {
  return role === "org_department";
}

export function requireEditPermission(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ error: "未登录" });
  }
  if (isReadOnly(req.user)) {
    return res.status(403).json({ error: "当前账号为只读权限，无法编辑" });
  }
  next();
}

/** 要求指定模块之一具备查看权限（manualOnly 模块超管也不放行） */
export function requireModuleView(...keys: Array<import("./permissions").ModuleKey>) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: "未登录" });
    }
    const ok = keys.some((key) =>
      hasModuleView(req.user!.permissions, key, req.user!.role),
    );
    if (!ok) {
      return res.status(403).json({ error: "权限不足：需要对应模块的查看权限" });
    }
    next();
  };
}

/** 要求指定模块之一具备编辑权限（manualOnly 模块超管也不放行） */
export function requireModuleEdit(...keys: Array<import("./permissions").ModuleKey>) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: "未登录" });
    }
    const allManual = keys.every((key) => isManualOnlyModule(key));
    if (!allManual && req.user.role === "superadmin") {
      return next();
    }
    if (isReadOnly(req.user) && !allManual) {
      return res.status(403).json({ error: "当前账号为只读权限，无法编辑" });
    }
    const ok = keys.some((key) =>
      hasModuleEdit(req.user!.permissions, key, req.user!.role),
    );
    if (!ok) {
      return res.status(403).json({ error: "权限不足：需要对应模块的编辑权限" });
    }
    next();
  };
}
