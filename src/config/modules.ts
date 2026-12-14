// 与左侧导航对应的功能模块（权限分配用）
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

/** 敏感模块：旧角色默认不开放，须在权限分配中单独勾选 */
const CONFIDENTIAL_MODULE_KEYS = new Set<ModuleKey>([
  "hr_management",
  "payroll",
  "product_settlement",
  "warzone_complaints",
]);

/** 仅手工勾选可见（含超管也不默认开放） */
const MANUAL_ONLY_MODULE_KEYS = new Set<ModuleKey>(["warzone_complaints"]);

export interface ModulePermission {
  view: boolean;
  edit: boolean;
}

export type UserPermissions = Record<ModuleKey, ModulePermission>;

export interface ModuleDef {
  key: ModuleKey;
  label: string;
  path: string;
  /** 该模块是否支持编辑（看板等只读模块仅有查看） */
  canEdit: boolean;
}

export const MODULE_DEFS: ModuleDef[] = [
  { key: "dashboard", label: "数据看板", path: "/", canEdit: false },
  { key: "sales_units", label: "销售单位", path: "/sales-units", canEdit: true },
  { key: "sales_records", label: "销售记录", path: "/sales-records", canEdit: true },
  { key: "activity_cost", label: "活动成本", path: "/activity-cost", canEdit: true },
  { key: "sales_battle_report", label: "单位战报", path: "/sales-battle-report", canEdit: true },
  { key: "warzone_complaints", label: "战区投诉", path: "/warzone-complaints", canEdit: true },
  { key: "personnel", label: "人员管理", path: "/personnel", canEdit: true },
  { key: "hr_management", label: "人事档案", path: "/hr-management", canEdit: true },
  { key: "payroll", label: "工资核算", path: "/payroll", canEdit: true },
  { key: "business_analysis", label: "经营分析", path: "/business-analysis", canEdit: false },
  { key: "cost_management", label: "成本与收入录入", path: "/cost-management", canEdit: true },
  { key: "profit_analysis", label: "盈亏分析", path: "/profit-analysis", canEdit: true },
  { key: "finance_notice", label: "财务通知", path: "/finance-notice", canEdit: true },
  { key: "product_settlement", label: "业务域结算", path: "/product-settlement", canEdit: true },
  { key: "users", label: "权限分配", path: "/users", canEdit: true },
];

export const MODULE_KEYS = MODULE_DEFS.map((m) => m.key);

/** 与左侧导航分组一致，权限分配按此展示，避免勾错板块 */
export interface ModulePermissionGroup {
  id: string;
  label: string;
  /** 分组说明，便于开通权限时核对 */
  hint?: string;
  moduleKeys: ModuleKey[];
}

export const MODULE_PERMISSION_GROUPS: ModulePermissionGroup[] = [
  {
    id: "dashboard",
    label: "数据看板",
    moduleKeys: ["dashboard"],
  },
  {
    id: "warehouse",
    label: "分仓管理",
    hint: "销售单位 · 销售记录 · 活动成本 · 单位战报",
    moduleKeys: ["sales_units", "sales_records", "activity_cost", "sales_battle_report"],
  },
  {
    id: "warzone",
    label: "战区管理",
    hint: "战区投诉（须单独勾选，默认全员含超管均不可见）",
    moduleKeys: ["warzone_complaints"],
  },
  {
    id: "hr",
    label: "人事管理",
    hint: "人员管理 · 人事档案 · 工资核算（后两项为机密，默认不开放）",
    moduleKeys: ["personnel", "hr_management", "payroll"],
  },
  {
    id: "unit-profit",
    label: "单位盈亏管理",
    hint: "经营分析 · 成本与收入录入 · 盈亏分析",
    moduleKeys: ["business_analysis", "cost_management", "profit_analysis"],
  },
  {
    id: "finance-notice",
    label: "财务通知",
    moduleKeys: ["finance_notice"],
  },
  {
    id: "product-settlement",
    label: "业务域结算",
    hint: "产品结算金额设定 · 产品结算（须单独勾选，且受单位范围限制）",
    moduleKeys: ["product_settlement"],
  },
  {
    id: "users",
    label: "权限分配",
    hint: "谨慎勾选：可开通/修改其他账号权限",
    moduleKeys: ["users"],
  },
];

export function isConfidentialModule(key: ModuleKey): boolean {
  return CONFIDENTIAL_MODULE_KEYS.has(key);
}

export function isManualOnlyModule(key: ModuleKey): boolean {
  return MANUAL_ONLY_MODULE_KEYS.has(key);
}

export function getModuleDef(key: ModuleKey): ModuleDef | undefined {
  return MODULE_DEFS.find((m) => m.key === key);
}

export function createEmptyPermissions(): UserPermissions {
  return MODULE_DEFS.reduce((acc, m) => {
    acc[m.key] = { view: false, edit: false };
    return acc;
  }, {} as UserPermissions);
}

export function createFullPermissions(): UserPermissions {
  return MODULE_DEFS.reduce((acc, m) => {
    if (MANUAL_ONLY_MODULE_KEYS.has(m.key)) {
      acc[m.key] = { view: false, edit: false };
    } else {
      acc[m.key] = { view: true, edit: m.canEdit };
    }
    return acc;
  }, {} as UserPermissions);
}

/** 旧角色 → 默认模块权限（兼容存量账号） */
export function permissionsFromLegacyRole(role: string): UserPermissions {
  const empty = createEmptyPermissions();
  const viewAll = () => {
    MODULE_DEFS.forEach((m) => {
      if (m.key === "users" || CONFIDENTIAL_MODULE_KEYS.has(m.key)) {
        empty[m.key] = { view: false, edit: false };
      } else {
        empty[m.key] = { view: true, edit: false };
      }
    });
  };

  switch (role) {
    case "superadmin":
      return createFullPermissions();
    case "group_admin":
      MODULE_DEFS.forEach((m) => {
        if (m.key === "users" || CONFIDENTIAL_MODULE_KEYS.has(m.key)) {
          empty[m.key] = { view: false, edit: false };
        } else {
          empty[m.key] = { view: true, edit: m.canEdit };
        }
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
      MODULE_DEFS.forEach((m) => {
        if (m.key === "users" || CONFIDENTIAL_MODULE_KEYS.has(m.key)) {
          empty[m.key] = { view: false, edit: false };
        } else {
          empty[m.key] = { view: true, edit: m.canEdit };
        }
      });
      return empty;
    default:
      viewAll();
      return empty;
  }
}

export function normalizePermissions(
  raw: Partial<UserPermissions> & { products?: ModulePermission } | null | undefined,
  role?: string
): UserPermissions {
  if (role === "superadmin") {
    const full = createFullPermissions();
    // 战区投诉等 manualOnly：超管也只认权限分配里的显式勾选
    if (raw && typeof raw === "object") {
      for (const key of MANUAL_ONLY_MODULE_KEYS) {
        const item = raw[key];
        if (item) {
          const edit = Boolean(item.edit);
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
  for (const def of MODULE_DEFS) {
    const item = raw[def.key];
    if (item) {
      const view = Boolean(item.view || item.edit);
      const edit = def.canEdit ? Boolean(item.edit) : false;
      result[def.key] = { view: view || edit, edit };
    } else if (CONFIDENTIAL_MODULE_KEYS.has(def.key) || MANUAL_ONLY_MODULE_KEYS.has(def.key)) {
      result[def.key] = { view: false, edit: false };
    } else {
      result[def.key] = base[def.key];
    }
  }
  // 兼容旧「产品管理」权限 → 合并进产品结算设置
  const legacyProducts = (raw as { products?: ModulePermission }).products;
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

export function hasModuleView(perms: UserPermissions, key: ModuleKey, isSuperadmin?: boolean): boolean {
  if (MANUAL_ONLY_MODULE_KEYS.has(key)) {
    return Boolean(perms[key]?.view || perms[key]?.edit);
  }
  if (isSuperadmin) return true;
  return Boolean(perms[key]?.view || perms[key]?.edit);
}

export function hasModuleEdit(perms: UserPermissions, key: ModuleKey, isSuperadmin?: boolean): boolean {
  if (MANUAL_ONLY_MODULE_KEYS.has(key)) {
    return Boolean(perms[key]?.edit);
  }
  if (isSuperadmin) return true;
  return Boolean(perms[key]?.edit);
}

export function pathToModuleKey(pathname: string): ModuleKey | null {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  if (normalized === "/products") return "product_settlement";
  if (normalized.startsWith("/product-settlement")) return "product_settlement";
  const found = MODULE_DEFS.find((m) => m.path === normalized);
  return found?.key ?? null;
}
