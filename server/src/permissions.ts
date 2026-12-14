// 与前端 src/config/modules.ts 保持一致的模块权限定义

export type ModuleKey =
  | "dashboard"
  | "business_analysis"
  | "sales_units"
  | "personnel"
  | "hr_management"
  | "sales_records"
  | "activity_cost"
  | "cost_management"
  | "finance_notice"
  | "payroll"
  | "profit_analysis"
  | "sales_battle_report"
  | "warzone_complaints"
  | "product_settlement"
  | "users";

export interface ModulePermission {
  view: boolean;
  edit: boolean;
}

export type UserPermissions = Record<ModuleKey, ModulePermission>;

/** 顺序与前端导航/权限分组保持一致 */
const MODULE_KEYS: ModuleKey[] = [
  "dashboard",
  "sales_units",
  "sales_records",
  "activity_cost",
  "sales_battle_report",
  "warzone_complaints",
  "personnel",
  "hr_management",
  "payroll",
  "business_analysis",
  "cost_management",
  "profit_analysis",
  "finance_notice",
  "product_settlement",
  "users",
];

/** 敏感模块：旧角色默认关闭，须在权限分配中单独勾选 */
const CONFIDENTIAL = new Set<ModuleKey>([
  "hr_management",
  "payroll",
  "product_settlement",
  "warzone_complaints",
]);

/** 仅手工勾选可见（含超管也不默认开放） */
const MANUAL_ONLY = new Set<ModuleKey>(["warzone_complaints"]);

const EDITABLE = new Set<ModuleKey>([
  "sales_units",
  "personnel",
  "hr_management",
  "sales_records",
  "activity_cost",
  "cost_management",
  "finance_notice",
  "payroll",
  "profit_analysis",
  "sales_battle_report",
  "warzone_complaints",
  "product_settlement",
  "users",
]);

export function isManualOnlyModule(key: ModuleKey): boolean {
  return MANUAL_ONLY.has(key);
}

export function createEmptyPermissions(): UserPermissions {
  return MODULE_KEYS.reduce((acc, key) => {
    acc[key] = { view: false, edit: false };
    return acc;
  }, {} as UserPermissions);
}

export function createFullPermissions(): UserPermissions {
  return MODULE_KEYS.reduce((acc, key) => {
    if (MANUAL_ONLY.has(key)) {
      acc[key] = { view: false, edit: false };
    } else {
      acc[key] = { view: true, edit: EDITABLE.has(key) };
    }
    return acc;
  }, {} as UserPermissions);
}

export function permissionsFromLegacyRole(role: string): UserPermissions {
  const empty = createEmptyPermissions();
  const viewAll = () => {
    MODULE_KEYS.forEach((key) => {
      if (key === "users" || CONFIDENTIAL.has(key) || MANUAL_ONLY.has(key)) {
        empty[key] = { view: false, edit: false };
      } else {
        empty[key] = { view: true, edit: false };
      }
    });
  };

  switch (role) {
    case "superadmin":
      return createFullPermissions();
    case "group_admin":
      MODULE_KEYS.forEach((key) => {
        empty[key] = (key === "users" || CONFIDENTIAL.has(key) || MANUAL_ONLY.has(key))
          ? { view: false, edit: false }
          : { view: true, edit: EDITABLE.has(key) };
      });
      return empty;
    case "military_cadre":
      viewAll();
      return empty;
    case "org_department":
      viewAll();
      empty.personnel = { view: true, edit: true };
      empty.cost_management = { view: true, edit: true };
      empty.finance_notice = { view: true, edit: true };
      return empty;
    case "unit_leader":
    case "unit_manager":
      MODULE_KEYS.forEach((key) => {
        if (key === "users" || CONFIDENTIAL.has(key) || MANUAL_ONLY.has(key)) {
          empty[key] = { view: false, edit: false };
        } else {
          empty[key] = { view: true, edit: EDITABLE.has(key) };
        }
      });
      return empty;
    default:
      viewAll();
      return empty;
  }
}

export function normalizePermissions(
  raw: (Partial<UserPermissions> & { products?: ModulePermission }) | null | undefined,
  role?: string
): UserPermissions {
  if (role === "superadmin") {
    const full = createFullPermissions();
    if (raw && typeof raw === "object") {
      for (const key of MANUAL_ONLY) {
        const item = raw[key];
        if (item) {
          const edit = EDITABLE.has(key) ? Boolean(item.edit) : false;
          const view = Boolean(item.view || edit);
          full[key] = { view, edit };
        }
      }
    }
    return full;
  }
  const base = permissionsFromLegacyRole(role || "user");
  if (!raw || typeof raw !== "object") return base;
  const result = createEmptyPermissions();
  for (const key of MODULE_KEYS) {
    const item = raw[key];
    if (item) {
      const edit = EDITABLE.has(key) ? Boolean(item.edit) : false;
      const view = Boolean(item.view || edit);
      result[key] = { view, edit };
    } else if (CONFIDENTIAL.has(key) || MANUAL_ONLY.has(key)) {
      result[key] = { view: false, edit: false };
    } else {
      result[key] = base[key];
    }
  }
  // 兼容旧「产品管理」权限 → 合并进产品结算设置
  const legacyProducts = raw.products;
  if (legacyProducts) {
    result.product_settlement = {
      view: Boolean(
        result.product_settlement.view || legacyProducts.view || legacyProducts.edit
      ),
      edit: Boolean(result.product_settlement.edit || legacyProducts.edit),
    };
  }
  return result;
}

export function hasModuleEdit(
  perms: UserPermissions | undefined,
  key: ModuleKey,
  role?: string
): boolean {
  if (MANUAL_ONLY.has(key)) {
    return Boolean(perms?.[key]?.edit);
  }
  if (role === "superadmin") return true;
  return Boolean(perms?.[key]?.edit);
}

export function hasModuleView(
  perms: UserPermissions | undefined,
  key: ModuleKey,
  role?: string
): boolean {
  if (MANUAL_ONLY.has(key)) {
    return Boolean(perms?.[key]?.view || perms?.[key]?.edit);
  }
  if (role === "superadmin") return true;
  return Boolean(perms?.[key]?.view || perms?.[key]?.edit);
}

/** 是否拥有任意模块的编辑权限 */
export function hasAnyEdit(perms: UserPermissions | undefined, role?: string): boolean {
  if (role === "superadmin") return true;
  if (!perms) return false;
  return MODULE_KEYS.some((key) => perms[key]?.edit);
}
