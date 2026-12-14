import { DatabaseSync } from "node:sqlite";
import bcrypt from "bcryptjs";
import path from "path";
import type { SystemUser, UserRole } from "./types";
import { createFullPermissions, normalizePermissions } from "./permissions";
import { parsePerformanceSplitText } from "./lib/parsePerformanceSplit";
import { normalizeSaleDate } from "./lib/saleDate";

const DB_PATH = process.env.PM_DB_PATH
  ? path.resolve(process.env.PM_DB_PATH)
  : path.join(__dirname, "..", "data", "database.db");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any;
/** 打开库文件是否成功；失败时进程仍监听端口，避免 pm2 崩溃重启拖垮整机 */
let dbOpenFailed = false;
let dbOpenError = "";
/** 非关键清洗/回填失败只记日志，不退出进程 */
const schemaStepWarnings: string[] = [];

export function getDbOpenError(): string {
  return dbOpenError;
}

export function getSchemaStepWarnings(): string[] {
  return [...schemaStepWarnings];
}

function logSchemaStepError(step: string, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  const line = `${step}: ${msg}`;
  schemaStepWarnings.push(line);
  console.error(`[DB] 启动步骤失败（已跳过，不退出进程） ${line}`);
}

function runSchemaStep(step: string, fn: () => void) {
  try {
    fn();
  } catch (err) {
    logSchemaStepError(step, err);
  }
}

export function getDb(): any {
  if (dbOpenFailed) {
    throw new Error(dbOpenError || "数据库未能打开");
  }
  if (!db) {
    try {
      // 超大 INTEGER（身份证/银行卡误存）默认读成 Number 会直接抛错；改为 BigInt 再在接口层转字符串
      db = new DatabaseSync(DB_PATH, { readBigInts: true });
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA foreign_keys = ON");
    } catch (err) {
      db = undefined;
      dbOpenFailed = true;
      dbOpenError = err instanceof Error ? err.message : String(err);
      console.error("[DB] 打开数据库失败（进程继续运行）", dbOpenError);
      throw new Error(dbOpenError);
    }
    // 建表失败也不杀进程：HTTP 仍监听，健康检查可报 degraded
    runSchemaStep("initSchema", () => initSchema());
    runSchemaStep("seedDefaultAdmin", () => seedDefaultAdmin());
  }
  return db;
}

/** node:sqlite 无 better-sqlite3 的 db.transaction，用 BEGIN/COMMIT 模拟 */
export function runInTransaction<T>(fn: () => T): T {
  const database = getDb();
  database.exec("BEGIN");
  try {
    const result = fn();
    database.exec("COMMIT");
    return result;
  } catch (err) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

function ensureColumns(table: string, cols: Array<{ name: string; ddl: string }>) {
  const existing = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  const names = new Set(existing.map((c) => c.name));
  for (const col of cols) {
    if (!names.has(col.name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col.ddl}`);
    }
  }
}

/** 人事操作人字段：表重建后可能丢失，对外暴露以便路由侧再次兜底补齐 */
export function ensureHrProfileOperatorColumns() {
  ensureColumns("hr_profiles", [
    { name: "last_operator", ddl: "last_operator TEXT DEFAULT ''" },
    { name: "last_operator_id", ddl: "last_operator_id TEXT DEFAULT ''" },
    { name: "last_operated_at", ddl: "last_operated_at TEXT DEFAULT ''" },
  ]);
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      managed_unit_ids TEXT DEFAULT '[]',
      permissions TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sales_units (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'company',
      address TEXT DEFAULT '',
      contact TEXT DEFAULT '',
      contact_phone TEXT DEFAULT '',
      description TEXT DEFAULT '',
      group_admin_id TEXT,
      military_cadre_id TEXT,
      org_dept_id TEXT,
      unit_leader_id TEXT,
      group_admin_name TEXT DEFAULT '',
      military_cadre_name TEXT DEFAULT '',
      org_dept_name TEXT DEFAULT '',
      unit_leader_name TEXT DEFAULT '',
      status TEXT DEFAULT 'active',
      opened_at TEXT DEFAULT '',
      closed_at TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS personnel (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sales_unit_id TEXT NOT NULL,
      position TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      salary TEXT NOT NULL DEFAULT '{}',
      social_insurance REAL DEFAULT 0,
      housing_fund REAL DEFAULT 0,
      hire_date TEXT DEFAULT '',
      resign_date TEXT,
      status TEXT DEFAULT 'active',
      FOREIGN KEY (sales_unit_id) REFERENCES sales_units(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS hr_profiles (
      id TEXT PRIMARY KEY,
      personnel_id TEXT UNIQUE,
      name TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      position TEXT DEFAULT '',
      hire_date TEXT DEFAULT '',
      resign_date TEXT DEFAULT '',
      status TEXT DEFAULT 'active',
      gender TEXT DEFAULT '',
      contract_start_date TEXT DEFAULT '',
      contract_end_date TEXT DEFAULT '',
      id_number TEXT DEFAULT '',
      birth_date TEXT DEFAULT '',
      age INTEGER,
      ethnicity TEXT DEFAULT '',
      political_status TEXT DEFAULT '',
      education TEXT DEFAULT '',
      school TEXT DEFAULT '',
      major TEXT DEFAULT '',
      bank_account TEXT DEFAULT '',
      bank_name TEXT DEFAULT '',
      address TEXT DEFAULT '',
      emergency_contact TEXT DEFAULT '',
      emergency_phone TEXT DEFAULT '',
      labor_company_id TEXT DEFAULT '',
      sales_company_id TEXT DEFAULT '',
      company_tenure TEXT DEFAULT '',
      regularization_date TEXT DEFAULT '',
      employment_type TEXT DEFAULT '',
      marital_status TEXT DEFAULT '',
      native_place TEXT DEFAULT '',
      household_register TEXT DEFAULT '',
      id_address TEXT DEFAULT '',
      graduation_date TEXT DEFAULT '',
      emergency_relation TEXT DEFAULT '',
      internship_start_date TEXT DEFAULT '',
      internship_end_date TEXT DEFAULT '',
      contract1_start_date TEXT DEFAULT '',
      contract1_end_date TEXT DEFAULT '',
      contract2_start_date TEXT DEFAULT '',
      contract2_end_date TEXT DEFAULT '',
      contract3_start_date TEXT DEFAULT '',
      contract3_end_date TEXT DEFAULT '',
      is_indefinite_contract INTEGER DEFAULT 0,
      bank_belong TEXT DEFAULT '',
      company_email TEXT DEFAULT '',
      signed_documents TEXT DEFAULT '[]',
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (personnel_id) REFERENCES personnel(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS labor_companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      remark TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT DEFAULT '',
      sales_unit_id TEXT,
      unit_price REAL DEFAULT 0,
      cost_type TEXT DEFAULT 'fixed',
      unit_cost REAL DEFAULT 0,
      cost_rate REAL DEFAULT 0,
      description TEXT DEFAULT '',
      commission_type TEXT DEFAULT 'percentage',
      commission_rate REAL DEFAULT 0,
      commission_amount REAL DEFAULT 0,
      commission_note TEXT DEFAULT '',
      settlement_type TEXT DEFAULT 'percentage',
      settlement_rate REAL DEFAULT 100,
      settlement_amount REAL DEFAULT 0,
      settlement_note TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS product_aliases (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL,
      alias_name TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      operator TEXT DEFAULT '',
      operator_id TEXT DEFAULT '',
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sales_records (
      id TEXT PRIMARY KEY,
      sales_unit_id TEXT NOT NULL DEFAULT '',
      personnel_id TEXT NOT NULL DEFAULT '',
      product_id TEXT NOT NULL DEFAULT '',
      quantity INTEGER DEFAULT 1,
      unit_price REAL DEFAULT 0,
      total_amount REAL DEFAULT 0,
      sale_date TEXT NOT NULL,
      remark TEXT DEFAULT '',
      synced INTEGER DEFAULT 0,
      external_order_id TEXT DEFAULT '',
      customer_name TEXT DEFAULT '',
      sales_unit_name TEXT DEFAULT '',
      sales_person_name TEXT DEFAULT '',
      product_name TEXT DEFAULT '',
      synced_at TEXT,
      order_number TEXT DEFAULT '',
      product_module TEXT DEFAULT '',
      order_amount REAL DEFAULT 0,
      order_type TEXT DEFAULT '',
      activity_name TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS cost_records (
      id TEXT PRIMARY KEY,
      sales_unit_id TEXT NOT NULL,
      date TEXT NOT NULL,
      items TEXT DEFAULT '[]',
      total_cost REAL DEFAULT 0,
      remark TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      created_by TEXT,
      change_reason TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS income_records (
      id TEXT PRIMARY KEY,
      sales_unit_id TEXT NOT NULL,
      date TEXT NOT NULL,
      items TEXT DEFAULT '[]',
      total_amount REAL DEFAULT 0,
      remark TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      created_by TEXT,
      change_reason TEXT DEFAULT '',
      is_recurring INTEGER DEFAULT 0,
      recurring_months TEXT DEFAULT '[1,2,3,4,5,6,7,8,9,10,11,12]',
      recurring_start_date TEXT DEFAULT '',
      recurring_end_date TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS revenue_settlements (
      id TEXT PRIMARY KEY,
      sales_unit_id TEXT NOT NULL,
      year_month TEXT NOT NULL,
      estimated_amount REAL DEFAULT 0,
      actual_amount REAL,
      is_adjusted INTEGER DEFAULT 0,
      remark TEXT DEFAULT '',
      adjusted_by TEXT,
      adjusted_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(sales_unit_id, year_month)
    );

    CREATE TABLE IF NOT EXISTS cost_settlements (
      id TEXT PRIMARY KEY,
      sales_unit_id TEXT NOT NULL,
      year_month TEXT NOT NULL,
      estimated_amount REAL DEFAULT 0,
      actual_amount REAL,
      is_adjusted INTEGER DEFAULT 0,
      remark TEXT DEFAULT '',
      adjusted_by TEXT,
      adjusted_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(sales_unit_id, year_month)
    );

    CREATE TABLE IF NOT EXISTS unit_product_settlements (
      id TEXT PRIMARY KEY,
      sales_unit_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      settlement_type TEXT DEFAULT 'percentage',
      settlement_rate REAL DEFAULT 100,
      settlement_amount REAL DEFAULT 0,
      note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT,
      UNIQUE(sales_unit_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS product_person_commissions (
      id TEXT PRIMARY KEY,
      sales_unit_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      personnel_id TEXT NOT NULL,
      management_commission_rate REAL DEFAULT 0,
      management_commission_threshold REAL DEFAULT 0,
      management_commission_condition TEXT DEFAULT '',
      personal_commission_rate REAL DEFAULT 0,
      personal_commission_threshold REAL DEFAULT 0,
      personal_commission_tiers TEXT DEFAULT '',
      personal_commission_condition TEXT DEFAULT '',
      personal_commission_type TEXT DEFAULT 'percentage',
      personal_commission_amount REAL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT,
      UNIQUE(sales_unit_id, product_id, personnel_id)
    );

    CREATE TABLE IF NOT EXISTS cost_change_logs (
      id TEXT PRIMARY KEY,
      cost_record_id TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT DEFAULT '',
      operator TEXT DEFAULT '',
      operator_id TEXT DEFAULT '',
      timestamp TEXT DEFAULT (datetime('now')),
      summary TEXT DEFAULT '',
      cost_record_remark TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS hr_profile_logs (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL DEFAULT '',
      profile_name TEXT DEFAULT '',
      action TEXT NOT NULL,
      operator TEXT DEFAULT '',
      operator_id TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      detail TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      type TEXT DEFAULT 'cost_change',
      title TEXT DEFAULT '',
      message TEXT DEFAULT '',
      timestamp TEXT DEFAULT (datetime('now')),
      read INTEGER DEFAULT 0,
      user_id TEXT
    );

    CREATE TABLE IF NOT EXISTS monthly_adjustments (
      id TEXT PRIMARY KEY,
      personnel_id TEXT NOT NULL,
      year_month TEXT NOT NULL,
      leave_days REAL DEFAULT 0,
      other_bonus REAL DEFAULT 0,
      other_deduction REAL DEFAULT 0,
      note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      created_by TEXT,
      UNIQUE(personnel_id, year_month)
    );

    CREATE TABLE IF NOT EXISTS performance_targets (
      id TEXT PRIMARY KEY,
      sales_unit_id TEXT NOT NULL,
      year_month TEXT NOT NULL,
      personnel_id TEXT,
      target_amount REAL DEFAULT 0,
      note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      created_by TEXT
    );

    CREATE TABLE IF NOT EXISTS position_group_labels (
      id TEXT PRIMARY KEY,
      keyword TEXT NOT NULL,
      label TEXT NOT NULL,
      color TEXT DEFAULT 'gray',
      description TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS team_mgmt_commission_rules (
      id TEXT PRIMARY KEY,
      sales_unit_id TEXT NOT NULL UNIQUE,
      managers_json TEXT DEFAULT '[]',
      tiers_json TEXT DEFAULT '[]',
      note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS personnel_unit_assignments (
      id TEXT PRIMARY KEY,
      personnel_id TEXT NOT NULL,
      sales_unit_id TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT,
      remark TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (personnel_id) REFERENCES personnel(id) ON DELETE CASCADE,
      FOREIGN KEY (sales_unit_id) REFERENCES sales_units(id)
    );

    CREATE INDEX IF NOT EXISTS idx_personnel_unit ON personnel(sales_unit_id);
    CREATE INDEX IF NOT EXISTS idx_hr_profiles_personnel ON hr_profiles(personnel_id);
    CREATE INDEX IF NOT EXISTS idx_hr_profiles_contract_end ON hr_profiles(contract_end_date);
    CREATE INDEX IF NOT EXISTS idx_hr_profile_logs_profile ON hr_profile_logs(profile_id);
    CREATE INDEX IF NOT EXISTS idx_hr_profile_logs_created ON hr_profile_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_labor_companies_name ON labor_companies(name);
    CREATE INDEX IF NOT EXISTS idx_sales_unit ON sales_records(sales_unit_id);
    CREATE INDEX IF NOT EXISTS idx_sales_personnel ON sales_records(personnel_id);
    CREATE INDEX IF NOT EXISTS idx_cost_unit ON cost_records(sales_unit_id);
    CREATE INDEX IF NOT EXISTS idx_income_unit ON income_records(sales_unit_id);
    CREATE INDEX IF NOT EXISTS idx_pua_personnel ON personnel_unit_assignments(personnel_id);
    CREATE INDEX IF NOT EXISTS idx_pua_unit ON personnel_unit_assignments(sales_unit_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_product_alias_name
      ON product_aliases(alias_name COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_product_alias_product ON product_aliases(product_id);

    CREATE TABLE IF NOT EXISTS personnel_pay_plans (
      id TEXT PRIMARY KEY,
      personnel_id TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT,
      salary TEXT NOT NULL DEFAULT '{}',
      social_insurance REAL DEFAULT 0,
      housing_fund REAL DEFAULT 0,
      social_insurance_personal REAL DEFAULT 0,
      housing_fund_personal REAL DEFAULT 0,
      remark TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      operator TEXT DEFAULT '',
      operator_id TEXT DEFAULT '',
      FOREIGN KEY (personnel_id) REFERENCES personnel(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_ppp_personnel ON personnel_pay_plans(personnel_id);

    CREATE TABLE IF NOT EXISTS finance_notice_config (
      id TEXT PRIMARY KEY DEFAULT 'default',
      notice_text TEXT DEFAULT '',
      esign_title TEXT DEFAULT '',
      esign_intro TEXT DEFAULT '',
      followups_json TEXT DEFAULT '[]',
      esign_closing TEXT DEFAULT '',
      deadline_text TEXT DEFAULT '',
      duty_roster_json TEXT DEFAULT '[]',
      scheduled_at TEXT,
      push_status TEXT DEFAULT 'none',
      pushed_at TEXT,
      push_error TEXT DEFAULT '',
      updated_by TEXT DEFAULT '',
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS finance_notice_push_logs (
      id TEXT PRIMARY KEY,
      snapshot_json TEXT NOT NULL,
      scheduled_at TEXT,
      pushed_at TEXT DEFAULT (datetime('now')),
      operator TEXT DEFAULT '',
      status TEXT DEFAULT 'sent',
      error TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS deleted_synced_orders (
      external_order_id TEXT PRIMARY KEY,
      deleted_at TEXT NOT NULL,
      deleted_by TEXT DEFAULT '',
      customer_name TEXT DEFAULT '',
      sale_date TEXT DEFAULT '',
      total_amount REAL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sync_order_failures (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      source TEXT NOT NULL DEFAULT 'push',
      failure_code TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      external_order_id TEXT DEFAULT '',
      customer_name TEXT DEFAULT '',
      product_name TEXT DEFAULT '',
      sales_unit_name TEXT DEFAULT '',
      sales_person_name TEXT DEFAULT '',
      sale_date TEXT DEFAULT '',
      payload_json TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_sync_order_failures_created
      ON sync_order_failures(created_at DESC);

    CREATE TABLE IF NOT EXISTS sales_similarity_dismissals (
      fingerprint TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      created_by TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS payroll_month_entries (
      id TEXT PRIMARY KEY,
      year_month TEXT NOT NULL,
      personnel_id TEXT NOT NULL,
      entry_json TEXT NOT NULL DEFAULT '{}',
      updated_by TEXT DEFAULT '',
      updated_by_id TEXT DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      uploaded_at TEXT DEFAULT (datetime('now')),
      UNIQUE(year_month, personnel_id)
    );

    CREATE TABLE IF NOT EXISTS payroll_month_scopes (
      year_month TEXT PRIMARY KEY,
      unit_ids_json TEXT NOT NULL DEFAULT '[]',
      updated_by TEXT DEFAULT '',
      updated_by_id TEXT DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      uploaded_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS commission_order_adj_scopes (
      id TEXT PRIMARY KEY,
      year_month TEXT NOT NULL,
      personnel_id TEXT NOT NULL,
      unit_id TEXT NOT NULL,
      adj_json TEXT NOT NULL DEFAULT '{}',
      updated_by TEXT DEFAULT '',
      updated_by_id TEXT DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      uploaded_at TEXT DEFAULT (datetime('now')),
      UNIQUE(year_month, personnel_id, unit_id)
    );

    CREATE TABLE IF NOT EXISTS payroll_unit_score_rules (
      unit_id TEXT PRIMARY KEY,
      items_json TEXT NOT NULL DEFAULT '[]',
      updated_by TEXT DEFAULT '',
      updated_by_id TEXT DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now')),
      uploaded_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS activity_cost_rules (
      activity_name TEXT PRIMARY KEY,
      cost_type TEXT NOT NULL DEFAULT 'fixed',
      cost_value REAL NOT NULL DEFAULT 0,
      start_date TEXT DEFAULT '',
      end_date TEXT DEFAULT '',
      updated_by TEXT DEFAULT '',
      updated_by_id TEXT DEFAULT '',
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS warzone_complaints (
      id TEXT PRIMARY KEY,
      target_type INTEGER NOT NULL DEFAULT 1,
      target_dept_id TEXT,
      target_dept_name TEXT DEFAULT '',
      target_user_id TEXT,
      target_user_name TEXT DEFAULT '',
      content TEXT NOT NULL,
      images TEXT,
      complainant TEXT NOT NULL DEFAULT '',
      status INTEGER NOT NULL DEFAULT 0,
      create_time TEXT NOT NULL DEFAULT (datetime('now')),
      update_time TEXT NOT NULL DEFAULT (datetime('now')),
      source_id TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_warzone_complaints_create
      ON warzone_complaints(create_time DESC);
    CREATE INDEX IF NOT EXISTS idx_warzone_complaints_status
      ON warzone_complaints(status);

  `);

  ensureColumns("activity_cost_rules", [
    { name: "start_date", ddl: "start_date TEXT DEFAULT ''" },
    { name: "end_date", ddl: "end_date TEXT DEFAULT ''" },
  ]);

  ensureColumns("sales_units", [
    { name: "group_admin_name", ddl: "group_admin_name TEXT DEFAULT ''" },
    { name: "military_cadre_name", ddl: "military_cadre_name TEXT DEFAULT ''" },
    { name: "org_dept_name", ddl: "org_dept_name TEXT DEFAULT ''" },
    { name: "unit_leader_name", ddl: "unit_leader_name TEXT DEFAULT ''" },
    { name: "status", ddl: "status TEXT DEFAULT 'active'" },
    { name: "opened_at", ddl: "opened_at TEXT DEFAULT ''" },
    { name: "closed_at", ddl: "closed_at TEXT DEFAULT ''" },
    // east/south/west/central/north/other；历史数据默认 other
    { name: "theater", ddl: "theater TEXT DEFAULT 'other'" },
  ]);

  ensureColumns("users", [
    { name: "permissions", ddl: "permissions TEXT DEFAULT '{}'" },
  ]);

  {
    const personnelCols = db.prepare("PRAGMA table_info(personnel)").all() as Array<{ name: string }>;
    const hadInternal = personnelCols.some((c) => c.name === "is_internal_employee");
    ensureColumns("personnel", [
      { name: "high_commission_from", ddl: "high_commission_from TEXT DEFAULT ''" },
      { name: "regular_compensation", ddl: "regular_compensation TEXT DEFAULT ''" },
      { name: "is_internal_employee", ddl: "is_internal_employee INTEGER DEFAULT 1" },
      // 个税扣除档案：专项附加 + 社保/公积金个人代扣默认（JSON）
      { name: "tax_profile_json", ddl: "tax_profile_json TEXT DEFAULT ''" },
      // 固定成本跨单位比例分摊（默认 + 月度覆盖 JSON）
      { name: "cost_allocation_json", ddl: "cost_allocation_json TEXT DEFAULT ''" },
    ]);
    // 首次加列：岗位含「分销」的默认标为非内部员工（仅提成）
    if (!hadInternal) {
      db.exec(`
        UPDATE personnel
        SET is_internal_employee = 0
        WHERE instr(COALESCE(position, ''), '分销') > 0
      `);
    }
  }

  ensureColumns("personnel_unit_assignments", [
    { name: "operator", ddl: "operator TEXT DEFAULT ''" },
    { name: "operator_id", ddl: "operator_id TEXT DEFAULT ''" },
  ]);

  ensureColumns("personnel_pay_plans", [
    { name: "social_insurance_personal", ddl: "social_insurance_personal REAL DEFAULT 0" },
    { name: "housing_fund_personal", ddl: "housing_fund_personal REAL DEFAULT 0" },
    { name: "operator", ddl: "operator TEXT DEFAULT ''" },
    { name: "operator_id", ddl: "operator_id TEXT DEFAULT ''" },
  ]);

  ensureColumns("products", [
    { name: "sales_unit_id", ddl: "sales_unit_id TEXT" },
    { name: "cost_type", ddl: "cost_type TEXT DEFAULT 'fixed'" },
    { name: "cost_rate", ddl: "cost_rate REAL DEFAULT 0" },
    { name: "commission_type", ddl: "commission_type TEXT DEFAULT 'percentage'" },
    { name: "commission_rate", ddl: "commission_rate REAL DEFAULT 0" },
    { name: "commission_amount", ddl: "commission_amount REAL DEFAULT 0" },
    { name: "commission_note", ddl: "commission_note TEXT DEFAULT ''" },
    { name: "settlement_type", ddl: "settlement_type TEXT DEFAULT 'percentage'" },
    { name: "settlement_rate", ddl: "settlement_rate REAL DEFAULT 100" },
    { name: "settlement_amount", ddl: "settlement_amount REAL DEFAULT 0" },
    { name: "settlement_note", ddl: "settlement_note TEXT DEFAULT ''" },
  ]);

  ensureColumns("product_person_commissions", [
    { name: "personal_commission_type", ddl: "personal_commission_type TEXT DEFAULT 'percentage'" },
    { name: "personal_commission_amount", ddl: "personal_commission_amount REAL DEFAULT 0" },
    { name: "personal_commission_tiers", ddl: "personal_commission_tiers TEXT DEFAULT ''" },
    { name: "reward_amount", ddl: "reward_amount REAL DEFAULT 0" },
    { name: "reward_from", ddl: "reward_from TEXT DEFAULT ''" },
    { name: "reward_to", ddl: "reward_to TEXT DEFAULT ''" },
    { name: "internal_sales_commission_type", ddl: "internal_sales_commission_type TEXT DEFAULT 'percentage'" },
    { name: "internal_sales_commission_rate", ddl: "internal_sales_commission_rate REAL DEFAULT 0" },
    { name: "internal_sales_commission_amount", ddl: "internal_sales_commission_amount REAL DEFAULT 0" },
    { name: "internal_sales_commission_threshold", ddl: "internal_sales_commission_threshold REAL DEFAULT 0" },
    { name: "internal_sales_commission_condition", ddl: "internal_sales_commission_condition TEXT DEFAULT ''" },
    { name: "internal_sales_commission_recipient_id", ddl: "internal_sales_commission_recipient_id TEXT DEFAULT ''" },
  ]);

  ensureColumns("unit_product_settlements", [
    { name: "effective_from", ddl: "effective_from TEXT DEFAULT ''" },
    { name: "effective_to", ddl: "effective_to TEXT DEFAULT ''" },
    { name: "reward_amount", ddl: "reward_amount REAL DEFAULT 0" },
    { name: "reward_from", ddl: "reward_from TEXT DEFAULT ''" },
    { name: "reward_to", ddl: "reward_to TEXT DEFAULT ''" },
    { name: "exclude_from_team_mgmt", ddl: "exclude_from_team_mgmt INTEGER DEFAULT 0" },
    { name: "exclude_from_performance", ddl: "exclude_from_performance INTEGER DEFAULT 0" },
  ]);

  ensureColumns("sales_records", [
    { name: "synced", ddl: "synced INTEGER DEFAULT 0" },
    { name: "external_order_id", ddl: "external_order_id TEXT DEFAULT ''" },
    { name: "customer_name", ddl: "customer_name TEXT DEFAULT ''" },
    { name: "sales_unit_name", ddl: "sales_unit_name TEXT DEFAULT ''" },
    { name: "sales_person_name", ddl: "sales_person_name TEXT DEFAULT ''" },
    { name: "product_name", ddl: "product_name TEXT DEFAULT ''" },
    { name: "synced_at", ddl: "synced_at TEXT" },
    { name: "order_number", ddl: "order_number TEXT DEFAULT ''" },
    { name: "product_module", ddl: "product_module TEXT DEFAULT ''" },
    { name: "order_amount", ddl: "order_amount REAL DEFAULT 0" },
    { name: "order_type", ddl: "order_type TEXT DEFAULT ''" },
    { name: "activity_name", ddl: "activity_name TEXT DEFAULT ''" },
    { name: "collaborators", ddl: "collaborators TEXT DEFAULT ''" },
    { name: "unit_override", ddl: "unit_override INTEGER DEFAULT 0" },
    { name: "activity_override", ddl: "activity_override INTEGER DEFAULT 0" },
    // NULL = 按产品自动扣成本；有值（含 0）= 手工覆盖本单成本扣除
    { name: "cost_deduction_override", ddl: "cost_deduction_override REAL" },
    // 录入/导入时间；空串避免 ALTER 时把旧行全填成「迁移瞬间」
    { name: "created_at", ddl: "created_at TEXT DEFAULT ''" },
  ]);

  // 旧数据：从 id 中的时间戳回填录入时间（generateId = prefix_Date.now()_rand）
  // 注意：node:sqlite 无 db.transaction，须用 BEGIN/COMMIT（勿在此调 runInTransaction）
  runSchemaStep("backfillSalesCreatedAt", () => {
    const missing = db
      .prepare(
        `SELECT id FROM sales_records WHERE created_at IS NULL OR TRIM(created_at) = ''`,
      )
      .all() as Array<{ id: string }>;
    if (missing.length === 0) return;
    const upd = db.prepare(`UPDATE sales_records SET created_at = ? WHERE id = ?`);
    db.exec("BEGIN");
    try {
      for (const row of missing) {
        const ca = createdAtFromSalesRecordId(row.id);
        if (ca) upd.run(ca, row.id);
      }
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }
  });

  ensureColumns("cost_records", [
    { name: "change_reason", ddl: "change_reason TEXT DEFAULT ''" },
    { name: "is_recurring", ddl: "is_recurring INTEGER DEFAULT 0" },
    {
      name: "recurring_months",
      ddl: "recurring_months TEXT DEFAULT '[1,2,3,4,5,6,7,8,9,10,11,12]'",
    },
    { name: "recurring_start_date", ddl: "recurring_start_date TEXT DEFAULT ''" },
    { name: "recurring_end_date", ddl: "recurring_end_date TEXT DEFAULT ''" },
  ]);

  ensureColumns("hr_profiles", [
    { name: "labor_company_id", ddl: "labor_company_id TEXT DEFAULT ''" },
    { name: "sales_company_id", ddl: "sales_company_id TEXT DEFAULT ''" },
    { name: "company_tenure", ddl: "company_tenure TEXT DEFAULT ''" },
    { name: "regularization_date", ddl: "regularization_date TEXT DEFAULT ''" },
    { name: "employment_type", ddl: "employment_type TEXT DEFAULT ''" },
    { name: "marital_status", ddl: "marital_status TEXT DEFAULT ''" },
    { name: "native_place", ddl: "native_place TEXT DEFAULT ''" },
    { name: "household_register", ddl: "household_register TEXT DEFAULT ''" },
    { name: "id_address", ddl: "id_address TEXT DEFAULT ''" },
    { name: "graduation_date", ddl: "graduation_date TEXT DEFAULT ''" },
    { name: "emergency_relation", ddl: "emergency_relation TEXT DEFAULT ''" },
    { name: "internship_start_date", ddl: "internship_start_date TEXT DEFAULT ''" },
    { name: "internship_end_date", ddl: "internship_end_date TEXT DEFAULT ''" },
    { name: "contract1_start_date", ddl: "contract1_start_date TEXT DEFAULT ''" },
    { name: "contract1_end_date", ddl: "contract1_end_date TEXT DEFAULT ''" },
    { name: "contract2_start_date", ddl: "contract2_start_date TEXT DEFAULT ''" },
    { name: "contract2_end_date", ddl: "contract2_end_date TEXT DEFAULT ''" },
    { name: "contract3_start_date", ddl: "contract3_start_date TEXT DEFAULT ''" },
    { name: "contract3_end_date", ddl: "contract3_end_date TEXT DEFAULT ''" },
    {
      name: "is_indefinite_contract",
      ddl: "is_indefinite_contract INTEGER DEFAULT 0",
    },
    { name: "bank_belong", ddl: "bank_belong TEXT DEFAULT ''" },
    { name: "company_email", ddl: "company_email TEXT DEFAULT ''" },
    { name: "signed_documents", ddl: "signed_documents TEXT DEFAULT '[]'" },
    { name: "name", ddl: "name TEXT DEFAULT ''" },
    { name: "phone", ddl: "phone TEXT DEFAULT ''" },
    { name: "position", ddl: "position TEXT DEFAULT ''" },
    { name: "hire_date", ddl: "hire_date TEXT DEFAULT ''" },
    { name: "resign_date", ddl: "resign_date TEXT DEFAULT ''" },
    { name: "status", ddl: "status TEXT DEFAULT 'active'" },
    { name: "last_operator", ddl: "last_operator TEXT DEFAULT ''" },
    { name: "last_operator_id", ddl: "last_operator_id TEXT DEFAULT ''" },
    { name: "last_operated_at", ddl: "last_operated_at TEXT DEFAULT ''" },
  ]);

  // 以下为存量清洗/回填：单步失败只记日志，不阻断启动（避免 pm2 崩溃重启）
  runSchemaStep("dropObsoleteRevenueProductSettlements", () => {
    db.exec("DROP TABLE IF EXISTS revenue_product_settlements");
  });
  runSchemaStep("normalizeHrLongNumberColumnsAsText", () => {
    normalizeHrLongNumberColumnsAsText();
  });
  runSchemaStep("migrateHrProfilesNullablePersonnel", () => {
    migrateHrProfilesNullablePersonnel();
  });
  runSchemaStep("ensureHrProfileOperatorColumns", () => {
    ensureHrProfileOperatorColumns();
  });
  runSchemaStep("ensurePersonnelUnitAssignments", () => {
    ensurePersonnelUnitAssignments();
  });
  runSchemaStep("runUnitDataReconcile", () => {
    runUnitDataReconcile();
  });
  runSchemaStep("runSalesDataReconcile", () => {
    runSalesDataReconcile();
  });
  runSchemaStep("mergeJinanWarehouses", () => {
    mergeJinanWarehouses();
  });
  runSchemaStep("deleteEmptyPersonnelPerformanceTargets", () => {
    db.prepare(
      "DELETE FROM performance_targets WHERE personnel_id IS NULL OR TRIM(personnel_id) = ''",
    ).run();
  });
  runSchemaStep("migrateLaborCompanyIdsFromSalesUnits", () => {
    migrateLaborCompanyIdsFromSalesUnits();
  });
  runSchemaStep("clearSalesUnitNamedLaborCompanies", () => {
    clearSalesUnitNamedLaborCompanies();
  });
  runSchemaStep("cleanupInvalidLaborCompanyNames", () => {
    cleanupInvalidLaborCompanyNames();
  });
  runSchemaStep("cleanupHrAffiliateAutoCreated", () => {
    cleanupHrAffiliateAutoCreated();
  });
  runSchemaStep("ensureFinanceNoticeDefault", () => {
    ensureFinanceNoticeDefault();
  });
}

function ensureFinanceNoticeDefault() {
  const row = db.prepare("SELECT id FROM finance_notice_config WHERE id='default'").get();
  if (row) return;
  const defaultNotice = `【本周电子签温馨提醒】🤪🤪🤪

主动向客户传递公司背景，能有效增强信任——建议您在发起或跟进电子签时，顺带说明：「我们使用的是国家认可的电子签平台，合同合法有效，流程规范透明。」客户了解得越清楚，签约越放心！💪

在此基础上，也请及时跟进签约进度：
- 已发起未签：客户可能只是暂时忙忘了，一次善意的提醒往往就能推动完成。
- 未发起签约：机会不等人，现在就发起，让客户第一时间收到邀请。
- 已过期未签：请主动了解原因，反馈至财务登记。
- 遇到问题：随时联系财务部小伙伴协助 🤝

感谢大家的配合！！！👏👏👏

8月生态圈录单截止时间为「9月2日24:00前」，请所有成交人员在规定时间内录好各自订单（包括电子合同的签署、收款/备注的填写规范！！）`;
  const defaultDuty = JSON.stringify([
    { date: "2026/8/22", name: "张苓", phone: "15315376012" },
    { date: "2026/8/23", name: "胡欣欣", phone: "18200132086" },
  ]);
  db.prepare(`
    INSERT INTO finance_notice_config (
      id, notice_text, duty_roster_json, push_status, updated_at
    ) VALUES (?, ?, ?, 'none', datetime('now'))
  `).run("default", defaultNotice, defaultDuty);
}

/**
 * 将人事/人员表中误存为 INTEGER/REAL 的长数字字段改回 TEXT，
 * 避免 node:sqlite 读取超大整数时抛出
 * “Value is too large to be represented as a JavaScript number”。
 */
function normalizeHrLongNumberColumnsAsText() {
  const hrCols = [
    "id_number",
    "bank_account",
    "phone",
    "emergency_phone",
  ] as const;
  for (const col of hrCols) {
    // '' || col 强制转为 TEXT，避免 node:sqlite 读取超大 INTEGER 崩溃
    db.prepare(`
      UPDATE hr_profiles
      SET ${col} = '' || ${col}
      WHERE ${col} IS NOT NULL AND typeof(${col}) != 'text'
    `).run();
  }
  db.prepare(`
    UPDATE personnel
    SET phone = '' || phone
    WHERE phone IS NOT NULL AND typeof(phone) != 'text'
  `).run();
}

/** 明显不是劳动合同签署公司的脏名字（多为用工性质/状态误写入） */
const INVALID_LABOR_COMPANY_NAMES = [
  "保洁",
  "停薪留职",
  "外聘",
  "全职",
  "兼职",
  "实习",
  "在职",
  "离职",
  "试用",
] as const;

/** 是否像日期/年月（导入时误把合同日期写进签署公司） */
function looksLikeDateLaborCompanyName(name: string): boolean {
  const n = name.trim();
  if (!n) return true;
  if (/^\d{4}[\/\-年.]\d{1,2}([\/\-月.]\d{1,2})?日?$/.test(n)) return true;
  if (/^\d{4}-\d{2}-\d{2}/.test(n)) return true;
  if (/^\d{8}$/.test(n)) return true;
  return false;
}

export function isInvalidLaborCompanyName(name: string): boolean {
  const n = name.trim();
  if (!n) return true;
  if (looksLikeDateLaborCompanyName(n)) return true;
  return INVALID_LABOR_COMPANY_NAMES.some(
    (bad) => bad.toLowerCase() === n.toLowerCase(),
  );
}

/**
 * 清除误导入到「劳动合同签署公司」字典的非公司名。
 * 若档案用工性质为空，则把该脏名回填到用工性质（日期类脏名不回填）。
 */
export function cleanupInvalidLaborCompanyNames() {
  const companies = db
    .prepare("SELECT id, name FROM labor_companies")
    .all() as Array<{ id: string; name: string }>;
  const junk = companies.filter((c) => isInvalidLaborCompanyName(c.name));
  if (junk.length === 0) return;

  const profilesByLabor = db.prepare(`
    SELECT id, employment_type FROM hr_profiles WHERE labor_company_id = ?
  `);
  const clearOnly = db.prepare(`
    UPDATE hr_profiles SET
      labor_company_id = '',
      updated_at = datetime('now')
    WHERE id = ?
  `);
  const fixProfile = db.prepare(`
    UPDATE hr_profiles SET
      labor_company_id = '',
      employment_type = CASE
        WHEN IFNULL(TRIM(employment_type), '') = '' THEN ?
        ELSE employment_type
      END,
      updated_at = datetime('now')
    WHERE id = ?
  `);
  const deleteLabor = db.prepare("DELETE FROM labor_companies WHERE id = ?");

  for (const company of junk) {
    const isDate = looksLikeDateLaborCompanyName(company.name);
    const profiles = profilesByLabor.all(company.id) as Array<{
      id: string;
      employment_type: string;
    }>;
    for (const p of profiles) {
      if (isDate) clearOnly.run(p.id);
      else fixProfile.run(company.name, p.id);
    }
    deleteLabor.run(company.id);
  }
}

/**
 * 为尚无归属时间轴的人员补一段：start=入职日（或 1970-01-01），当前 sales_unit_id，end 为空
 */
function ensurePersonnelUnitAssignments() {
  const people = db.prepare("SELECT id, sales_unit_id, hire_date FROM personnel").all() as Array<{
    id: string;
    sales_unit_id: string;
    hire_date: string;
  }>;
  if (people.length === 0) return;

  const hasAny = db
    .prepare("SELECT 1 FROM personnel_unit_assignments LIMIT 1")
    .get();
  const countByPerson = db.prepare(`
    SELECT personnel_id, COUNT(*) AS c FROM personnel_unit_assignments GROUP BY personnel_id
  `).all() as Array<{ personnel_id: string; c: number }>;
  const hasMap = new Set(countByPerson.map((r) => r.personnel_id));

  const insert = db.prepare(`
    INSERT INTO personnel_unit_assignments (
      id, personnel_id, sales_unit_id, start_date, end_date, remark, created_at
    ) VALUES (?, ?, ?, ?, NULL, '', datetime('now'))
  `);

  for (const p of people) {
    if (hasMap.has(p.id)) continue;
    const start =
      (p.hire_date || "").trim().slice(0, 10) || "1970-01-01";
    insert.run(
      `pua_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
      p.id,
      p.sales_unit_id,
      start,
    );
  }

  // 表刚创建时上面循环已覆盖；hasAny 仅用于避免无意义日志
  void hasAny;
}

/**
 * 人员管理 sales_unit_id 与单位时间轴不一致时，按人员管理当前单位纠正。
 * 典型场景：云同步/导入只改了 personnel，未同步 personnel_unit_assignments。
 */
function reconcilePersonnelUnitAssignmentsWithSalesUnit(): number {
  const people = db
    .prepare(
      "SELECT id, sales_unit_id, hire_date FROM personnel WHERE TRIM(sales_unit_id) != ''",
    )
    .all() as Array<{ id: string; sales_unit_id: string; hire_date: string }>;
  if (people.length === 0) return 0;

  const today = new Date().toISOString().slice(0, 10);
  const selectAll = db.prepare(`
    SELECT id, sales_unit_id, start_date, end_date
    FROM personnel_unit_assignments
    WHERE personnel_id = ?
    ORDER BY start_date ASC, created_at ASC
  `);
  const updateEnd = db.prepare(
    "UPDATE personnel_unit_assignments SET end_date = ? WHERE id = ?",
  );
  const deleteAssign = db.prepare(
    "DELETE FROM personnel_unit_assignments WHERE id = ?",
  );
  const insert = db.prepare(`
    INSERT INTO personnel_unit_assignments (
      id, personnel_id, sales_unit_id, start_date, end_date, remark, created_at,
      operator, operator_id
    ) VALUES (?, ?, ?, ?, NULL, '数据校正', datetime('now'), '系统', '')
  `);

  let fixed = 0;
  for (const p of people) {
    const target = String(p.sales_unit_id || "").trim();
    if (!target) continue;

    const rows = selectAll.all(p.id) as Array<{
      id: string;
      sales_unit_id: string;
      start_date: string;
      end_date: string | null;
    }>;
    if (rows.length === 0) continue;

    const openRows = rows.filter((r) => !String(r.end_date || "").trim());

    if (openRows.length > 1) {
      const latestStart =
        String(openRows[openRows.length - 1].start_date || "").slice(0, 10) || today;
      for (let i = 0; i < openRows.length - 1; i++) {
        updateEnd.run(latestStart, openRows[i].id);
        fixed += 1;
      }
    }

    const open = openRows.length > 0 ? openRows[openRows.length - 1] : null;

    if (open && String(open.sales_unit_id) !== target) {
      deleteAssign.run(open.id);
      fixed += 1;
    } else if (!open) {
      const last = rows[rows.length - 1];
      if (String(last.sales_unit_id) === target) {
        db.prepare(
          "UPDATE personnel_unit_assignments SET end_date = NULL WHERE id = ?",
        ).run(last.id);
        fixed += 1;
      } else {
        const lastEnd = String(last.end_date || "").slice(0, 10);
        const start = lastEnd && lastEnd <= today ? lastEnd : today;
        insert.run(generateId("pua"), p.id, target, start);
        fixed += 1;
      }
    } else if (rows.length === 1 && String(rows[0].sales_unit_id) !== target) {
      deleteAssign.run(rows[0].id);
      const start =
        (p.hire_date || "").trim().slice(0, 10) || "1970-01-01";
      insert.run(generateId("pua"), p.id, target, start);
      fixed += 1;
    }
  }

  if (fixed > 0) {
    console.info(`[db] reconcilePersonnelUnitAssignments: fixed ${fixed} row(s)`);
  }
  return fixed;
}

/**
 * 前一段 end_date 为空或晚于后一段 start 时，将前一段截断到后一段 start。
 * 典型：海南段 end=年底 + 云拆单段从 8 月起，导致整月仍算海南。
 */
function reconcileOverlappingUnitAssignments(): number {
  const people = db.prepare("SELECT id FROM personnel").all() as Array<{ id: string }>;
  const selectAll = db.prepare(`
    SELECT id, start_date, end_date
    FROM personnel_unit_assignments
    WHERE personnel_id = ?
    ORDER BY start_date ASC, created_at ASC
  `);
  const updateEnd = db.prepare(
    "UPDATE personnel_unit_assignments SET end_date = ? WHERE id = ?",
  );

  let fixed = 0;
  for (const p of people) {
    const rows = selectAll.all(p.id) as Array<{
      id: string;
      start_date: string;
      end_date: string | null;
    }>;
    for (let i = 0; i < rows.length - 1; i++) {
      const cur = rows[i];
      const next = rows[i + 1];
      const nextStart = String(next.start_date || "").slice(0, 10);
      if (!nextStart) continue;
      const curEnd = String(cur.end_date || "").trim();
      if (!curEnd || curEnd > nextStart) {
        updateEnd.run(nextStart, cur.id);
        cur.end_date = nextStart;
        fixed += 1;
      }
    }
  }
  if (fixed > 0) {
    console.info(`[db] reconcileOverlappingUnitAssignments: fixed ${fixed} row(s)`);
  }
  return fixed;
}

/** 仅截断某人的重叠归属段（手动删/改后调用，不批量补录） */
function fixAssignmentOverlapsForPerson(personnelId: string): number {
  const selectAll = db.prepare(`
    SELECT id, start_date, end_date
    FROM personnel_unit_assignments
    WHERE personnel_id = ?
    ORDER BY start_date ASC, created_at ASC
  `);
  const updateEnd = db.prepare(
    "UPDATE personnel_unit_assignments SET end_date = ? WHERE id = ?",
  );
  const rows = selectAll.all(personnelId) as Array<{
    id: string;
    start_date: string;
    end_date: string | null;
  }>;
  let fixed = 0;
  for (let i = 0; i < rows.length - 1; i++) {
    const cur = rows[i];
    const next = rows[i + 1];
    const nextStart = String(next.start_date || "").slice(0, 10);
    if (!nextStart) continue;
    const curEnd = String(cur.end_date || "").trim();
    if (!curEnd || curEnd > nextStart) {
      updateEnd.run(nextStart, cur.id);
      cur.end_date = nextStart;
      fixed += 1;
    }
  }
  return fixed;
}

/**
 * 手动删除/编辑调岗记录后的收尾：只整理该人时间轴，不跑全库清洗、避免删了又补回来。
 */
export function afterManualAssignmentChange(personnelId: string): void {
  const person = db
    .prepare("SELECT sales_unit_id, hire_date FROM personnel WHERE id = ?")
    .get(personnelId) as { sales_unit_id: string; hire_date: string } | undefined;
  if (!person) return;

  const target = String(person.sales_unit_id || "").trim();
  fixAssignmentOverlapsForPerson(personnelId);

  const selectAll = db.prepare(`
    SELECT id, sales_unit_id, start_date, end_date
    FROM personnel_unit_assignments
    WHERE personnel_id = ?
    ORDER BY start_date ASC, created_at ASC
  `);
  const insert = db.prepare(`
    INSERT INTO personnel_unit_assignments (
      id, personnel_id, sales_unit_id, start_date, end_date, remark, created_at,
      operator, operator_id
    ) VALUES (?, ?, ?, ?, NULL, '手动调整后补全', datetime('now'), '系统', '')
  `);
  const clearEnd = db.prepare(
    "UPDATE personnel_unit_assignments SET end_date = NULL WHERE id = ?",
  );

  let rows = selectAll.all(personnelId) as Array<{
    id: string;
    sales_unit_id: string;
    start_date: string;
    end_date: string | null;
  }>;

  if (rows.length === 0 && target) {
    const start =
      String(person.hire_date || "").trim().slice(0, 10) || "1970-01-01";
    insert.run(generateId("pua"), personnelId, target, start);
    return;
  }

  const openRows = rows.filter((r) => !String(r.end_date || "").trim());
  if (openRows.length > 1 && target) {
    const keep =
      openRows.find((r) => String(r.sales_unit_id) === target)
      || openRows[openRows.length - 1];
    const updateEnd = db.prepare(
      "UPDATE personnel_unit_assignments SET end_date = ? WHERE id = ?",
    );
    const today = new Date().toISOString().slice(0, 10);
    const endDate =
      String(keep.start_date || "").slice(0, 10) || today;
    for (const r of openRows) {
      if (r.id !== keep.id) {
        updateEnd.run(endDate, r.id);
      }
    }
    rows = selectAll.all(personnelId) as typeof rows;
  }

  const openAfter = rows.filter((r) => !String(r.end_date || "").trim());
  if (openAfter.length === 0 && target && rows.length > 0) {
    const last = rows[rows.length - 1];
    if (String(last.sales_unit_id) === target) {
      clearEnd.run(last.id);
    } else {
      const today = new Date().toISOString().slice(0, 10);
      const lastEnd = String(last.end_date || "").slice(0, 10);
      const start = lastEnd && lastEnd <= today ? lastEnd : today;
      insert.run(generateId("pua"), personnelId, target, start);
    }
  }
}

function isAssignmentContainedIn(
  inner: { start_date: string; end_date: string | null },
  outer: { start_date: string; end_date: string | null },
): boolean {
  const iStart = String(inner.start_date || "").slice(0, 10);
  const iEnd = String(inner.end_date || "").trim().slice(0, 10) || "9999-12-31";
  const oStart = String(outer.start_date || "").slice(0, 10);
  const oEnd = String(outer.end_date || "").trim().slice(0, 10) || "9999-12-31";
  return iStart >= oStart && iEnd <= oEnd;
}

/**
 * 删除错误或残留的调岗/归属记录（不改销售记录）：
 * - 未结束且单位与人事不一致的段
 * - 多段「至今」时除保留段外的重复 open
 * - 被另一段完全包含的重复段
 */
function deleteStaleWrongUnitAssignments(): number {
  const people = db
    .prepare(
      "SELECT id, sales_unit_id FROM personnel WHERE TRIM(sales_unit_id) != ''",
    )
    .all() as Array<{ id: string; sales_unit_id: string }>;
  const selectAll = db.prepare(`
    SELECT id, sales_unit_id, start_date, end_date
    FROM personnel_unit_assignments
    WHERE personnel_id = ?
    ORDER BY start_date ASC, created_at ASC
  `);
  const deleteRow = db.prepare(
    "DELETE FROM personnel_unit_assignments WHERE id = ?",
  );

  let deleted = 0;
  for (const p of people) {
    const target = String(p.sales_unit_id || "").trim();
    if (!target) continue;

    let rows = selectAll.all(p.id) as Array<{
      id: string;
      sales_unit_id: string;
      start_date: string;
      end_date: string | null;
    }>;
    const toDelete = new Set<string>();

    for (const r of rows) {
      if (
        !String(r.end_date || "").trim()
        && String(r.sales_unit_id) !== target
      ) {
        toDelete.add(r.id);
      }
    }

    rows = rows.filter((r) => !toDelete.has(r.id));

    const openRows = rows.filter((r) => !String(r.end_date || "").trim());
    if (openRows.length > 1) {
      const keep =
        openRows.find((r) => String(r.sales_unit_id) === target)
        || openRows[openRows.length - 1];
      for (const r of openRows) {
        if (r.id !== keep.id) toDelete.add(r.id);
      }
    }

    rows = rows.filter((r) => !toDelete.has(r.id));

    for (let i = 0; i < rows.length; i++) {
      for (let j = 0; j < rows.length; j++) {
        if (i === j || toDelete.has(rows[i].id)) continue;
        const inner = rows[i];
        const outer = rows[j];
        if (
          inner.id !== outer.id
          && isAssignmentContainedIn(inner, outer)
          && inner.sales_unit_id !== target
        ) {
          toDelete.add(inner.id);
        }
      }
    }

    for (const id of toDelete) {
      deleteRow.run(id);
      deleted += 1;
    }
  }

  if (deleted > 0) {
    console.info(`[db] deleteStaleWrongUnitAssignments: deleted ${deleted} row(s)`);
  }
  return deleted;
}

function detectRemainingUnitAssignmentIssues(): string[] {
  const issues: string[] = [];
  const people = db
    .prepare(
      "SELECT id, name, sales_unit_id FROM personnel WHERE TRIM(sales_unit_id) != ''",
    )
    .all() as Array<{ id: string; name: string; sales_unit_id: string }>;
  const selectAll = db.prepare(`
    SELECT id, sales_unit_id, start_date, end_date
    FROM personnel_unit_assignments
    WHERE personnel_id = ?
    ORDER BY start_date ASC, created_at ASC
  `);
  const unitNames = new Map(
    (
      db.prepare("SELECT id, name FROM sales_units").all() as Array<{
        id: string;
        name: string;
      }>
    ).map((u) => [u.id, u.name]),
  );

  for (const p of people) {
    const rows = selectAll.all(p.id) as Array<{
      sales_unit_id: string;
      start_date: string;
      end_date: string | null;
    }>;
    if (rows.length === 0) continue;

    const openCount = rows.filter((r) => !String(r.end_date || "").trim()).length;
    if (openCount > 1) {
      issues.push(`「${p.name}」仍有 ${openCount} 段未结束的归属，请检查转岗记录`);
    }

    for (let i = 0; i < rows.length - 1; i++) {
      const cur = rows[i];
      const next = rows[i + 1];
      const nextStart = String(next.start_date || "").slice(0, 10);
      const curEnd = String(cur.end_date || "").trim();
      if (nextStart && (!curEnd || curEnd > nextStart)) {
        const a = unitNames.get(cur.sales_unit_id) || cur.sales_unit_id;
        const b = unitNames.get(next.sales_unit_id) || next.sales_unit_id;
        issues.push(`「${p.name}」${a} 与 ${b} 归属时间段重叠`);
        break;
      }
    }

    const open = rows.filter((r) => !String(r.end_date || "").trim()).pop();
    if (open && String(open.sales_unit_id) !== String(p.sales_unit_id)) {
      const curName = unitNames.get(open.sales_unit_id) || open.sales_unit_id;
      const targetName = unitNames.get(p.sales_unit_id) || p.sales_unit_id;
      issues.push(
        `「${p.name}」当前段在「${curName}」，人员管理为「${targetName}」`,
      );
    }
  }
  return issues.slice(0, 30);
}

/**
 * sales_unit_name 能匹配销售单位时，纠正 sales_unit_id。
 * 典型场景：订单同步单位名「云拆单」但 id 仍为空或挂在旧单位。
 */
function reconcileSalesRecordUnitIds(): number {
  const units = db.prepare("SELECT id, name FROM sales_units").all() as Array<{
    id: string;
    name: string;
  }>;
  const nameToId = new Map<string, string>();
  for (const u of units) {
    const key = u.name.trim().toLowerCase();
    if (key) nameToId.set(key, u.id);
  }
  if (nameToId.size === 0) return 0;

  const rows = db
    .prepare(
      "SELECT id, sales_unit_id, sales_unit_name FROM sales_records WHERE TRIM(sales_unit_name) != ''",
    )
    .all() as Array<{ id: string; sales_unit_id: string; sales_unit_name: string }>;

  const update = db.prepare("UPDATE sales_records SET sales_unit_id = ? WHERE id = ?");
  let fixed = 0;
  for (const r of rows) {
    const matched = nameToId.get(r.sales_unit_name.trim().toLowerCase());
    if (!matched) continue;
    if (String(r.sales_unit_id || "") !== matched) {
      update.run(matched, r.id);
      fixed += 1;
    }
  }
  if (fixed > 0) {
    console.info(`[db] reconcileSalesRecordUnitIds: fixed ${fixed} row(s)`);
  }
  return fixed;
}

/**
 * 无分业绩的销售记录：人员当前单位与记录 sales_unit_id 不一致时，按人员单位纠正。
 * 避免成本管理把固定薪/提成挂到错误单位（如人事已不在海南仍出现在海南成本里）。
 */
function reconcileMisplacedPersonnelSalesRecords(): number {
  const rows = db.prepare(`
    SELECT sr.id, sr.sales_unit_id, sr.sales_unit_name, p.sales_unit_id AS person_unit_id
    FROM sales_records sr
    INNER JOIN personnel p ON p.id = sr.personnel_id
    WHERE TRIM(sr.personnel_id) != ''
      AND TRIM(p.sales_unit_id) != ''
      AND (sr.collaborators IS NULL OR TRIM(sr.collaborators) = '')
      AND sr.sales_unit_id != p.sales_unit_id
  `).all() as Array<{
    id: string;
    sales_unit_id: string;
    sales_unit_name: string;
    person_unit_id: string;
  }>;

  const update = db.prepare("UPDATE sales_records SET sales_unit_id = ? WHERE id = ?");
  let fixed = 0;
  for (const r of rows) {
    update.run(r.person_unit_id, r.id);
    fixed += 1;
  }
  if (fixed > 0) {
    console.info(`[db] reconcileMisplacedPersonnelSalesRecords: fixed ${fixed} row(s)`);
  }
  return fixed;
}

/**
 * 销售人员字段已是「单位·姓名 50% / …」但 collaborators 为空时，补写分业绩 JSON
 */
function reconcileSalesCollaboratorsFromPersonText(): number {
  const findUnitId = (name: string): string => {
    if (!name) return "";
    const row = db
      .prepare("SELECT id FROM sales_units WHERE name = ? COLLATE NOCASE LIMIT 1")
      .get(name) as { id: string } | undefined;
    return row?.id || "";
  };
  const findPersonnelId = (name: string, unitId: string): string => {
    if (!name) return "";
    if (unitId) {
      const inUnit = db
        .prepare(
          "SELECT id FROM personnel WHERE name = ? COLLATE NOCASE AND sales_unit_id = ? LIMIT 1",
        )
        .get(name, unitId) as { id: string } | undefined;
      if (inUnit?.id) return inUnit.id;
    }
    const row = db
      .prepare("SELECT id FROM personnel WHERE name = ? COLLATE NOCASE LIMIT 1")
      .get(name) as { id: string } | undefined;
    return row?.id || "";
  };

  const rows = db
    .prepare(
      "SELECT id, sales_person_name FROM sales_records WHERE TRIM(sales_person_name) != '' AND (collaborators IS NULL OR TRIM(collaborators) = '')",
    )
    .all() as Array<{ id: string; sales_person_name: string }>;

  const update = db.prepare("UPDATE sales_records SET collaborators = ? WHERE id = ?");
  let fixed = 0;
  for (const r of rows) {
    const json = parsePerformanceSplitText(r.sales_person_name, findUnitId, findPersonnelId);
    if (!json) continue;
    update.run(json, r.id);
    fixed += 1;
  }
  if (fixed > 0) {
    console.info(`[db] reconcileSalesCollaboratorsFromPersonText: fixed ${fixed} row(s)`);
  }
  return fixed;
}

const JINAN_MERGE_NOTICE_ID = "ntf_jinan_warehouse_merge";
const JINAN_TARGET_NAME = "济南分仓";
const JINAN_SOURCE_NAMES = ["济南分仓1", "济南分仓2"];

type JinanUnitSnap = {
  id: string;
  name: string;
  address: string;
  contact: string;
  contact_phone: string;
  description: string;
  group_admin_id: string;
  group_admin_name: string;
  military_cadre_id: string;
  military_cadre_name: string;
  org_dept_id: string;
  org_dept_name: string;
  unit_leader_id: string;
  unit_leader_name: string;
  theater: string;
  opened_at: string;
};

/**
 * 把「济南分仓1」「济南分仓2」并成一个「济南分仓」。
 * 销售、人员、成本、收入都改挂到保留的单位上，不删这些业务数据。
 * 同一产品的结算/提成规则不一致时整次停下，避免自行覆盖。
 * 单位名称消失后下次启动自然跳过。
 */
function mergeJinanWarehouses() {
  const targetRows = db
    .prepare(
      `SELECT id, name, address, contact, contact_phone, description,
              group_admin_id, group_admin_name, military_cadre_id, military_cadre_name,
              org_dept_id, org_dept_name, unit_leader_id, unit_leader_name,
              theater, opened_at
       FROM sales_units
       WHERE TRIM(name) IN (?, ?, ?)`,
    )
    .all(JINAN_TARGET_NAME, JINAN_SOURCE_NAMES[0], JINAN_SOURCE_NAMES[1]) as JinanUnitSnap[];

  if (!targetRows.length) return;
  const keeper =
    targetRows.find((u) => u.name.trim() === JINAN_TARGET_NAME)
    || targetRows.find((u) => u.name.trim() === JINAN_SOURCE_NAMES[0])
    || targetRows[0];
  const sources = targetRows.filter((u) => u.id !== keeper.id);
  if (!sources.length && keeper.name.trim() === JINAN_TARGET_NAME) return;

  const sourceIds = sources.map((u) => u.id);
  const conflicts = collectJinanMergeConflicts(keeper.id, sources);
  if (conflicts.length) {
    const msg = formatJinanMergeConflicts(conflicts);
    rememberJinanMergeNotice(msg);
    throw new Error(msg);
  }

  db.exec("BEGIN");
  try {
    if (keeper.name.trim() !== JINAN_TARGET_NAME) {
      db.prepare("UPDATE sales_units SET name = ? WHERE id = ?").run(JINAN_TARGET_NAME, keeper.id);
      keeper.name = JINAN_TARGET_NAME;
    }
    for (const source of sources) {
      absorbJinanUnitProfile(keeper, source);
      mergeJinanMoneyRows(keeper.id, source.id);
      retargetJinanSimpleRows(keeper.id, source.id);
    }
    rewriteJinanTextReferences(keeper.id, sourceIds);
    for (const source of sources) {
      const peopleLeft = db
        .prepare("SELECT COUNT(*) AS c FROM personnel WHERE sales_unit_id = ?")
        .get(source.id) as { c: number };
      const assignLeft = db
        .prepare("SELECT COUNT(*) AS c FROM personnel_unit_assignments WHERE sales_unit_id = ?")
        .get(source.id) as { c: number };
      if ((Number(peopleLeft?.c) || 0) > 0 || (Number(assignLeft?.c) || 0) > 0) {
        throw new Error(`旧单位仍有人员或归属记录，已回滚（${source.name.trim()}）`);
      }
      db.prepare("DELETE FROM sales_units WHERE id = ?").run(source.id);
    }
    db.prepare("DELETE FROM notifications WHERE id = ?").run(JINAN_MERGE_NOTICE_ID);
    db.exec("COMMIT");
    console.info(
      `[db] mergeJinanWarehouses: kept ${keeper.id} as ${JINAN_TARGET_NAME}, removed ${sourceIds.length} unit shell(s)`,
    );
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback errors
    }
    const msg = err instanceof Error ? err.message : String(err);
    rememberJinanMergeNotice(`济南分仓合并未执行：${msg}`);
    throw err;
  }
}

function rememberJinanMergeNotice(message: string) {
  const text = message.slice(0, 2000);
  db.prepare(
    `INSERT INTO notifications (id, type, title, message, timestamp, read)
     VALUES (?, 'system', '济南分仓合并未执行', ?, datetime('now'), 0)
     ON CONFLICT(id) DO UPDATE SET
       message = excluded.message,
       title = excluded.title,
       read = 0,
       timestamp = datetime('now')`,
  ).run(JINAN_MERGE_NOTICE_ID, text);
}

function formatJinanMergeConflicts(conflicts: string[]): string {
  const head = conflicts.slice(0, 8).join("；");
  const more = conflicts.length > 8 ? `；另有 ${conflicts.length - 8} 条` : "";
  return `济南分仓合并已停下：${head}${more}。两边数据都未改。`;
}

function collectJinanMergeConflicts(keeperId: string, sources: JinanUnitSnap[]): string[] {
  const conflicts: string[] = [];
  for (const source of sources) {
    conflicts.push(
      ...conflictRows({
        table: "unit_product_settlements",
        label: "产品结算规则",
        keeperId,
        source,
        matchSql: "product_id = ?",
        matchArgs: (row) => [row.product_id],
        describe: (row) => `产品「${lookupName("products", String(row.product_id || "")) || row.product_id}」`,
        ignore: ["id", "sales_unit_id", "product_id", "created_at", "updated_at"],
      }),
    );
    conflicts.push(
      ...conflictRows({
        table: "product_person_commissions",
        label: "个人提成规则",
        keeperId,
        source,
        matchSql: "product_id = ? AND personnel_id = ?",
        matchArgs: (row) => [row.product_id, row.personnel_id],
        describe: (row) =>
          `产品「${lookupName("products", String(row.product_id || "")) || row.product_id}」人员「${lookupName("personnel", String(row.personnel_id || "")) || row.personnel_id}」`,
        ignore: ["id", "sales_unit_id", "product_id", "personnel_id", "created_at", "updated_at"],
      }),
    );
    conflicts.push(
      ...conflictSingleRow({
        table: "team_mgmt_commission_rules",
        label: "团队管理提成",
        keeperId,
        source,
        idColumn: "sales_unit_id",
        ignore: ["id", "sales_unit_id", "created_at", "updated_at"],
        blank: (row) => isBlankJson(row.managers_json) && isBlankJson(row.tiers_json) && !String(row.note || "").trim(),
      }),
    );
    conflicts.push(
      ...conflictSingleRow({
        table: "payroll_unit_score_rules",
        label: "绩效评分项",
        keeperId,
        source,
        idColumn: "unit_id",
        ignore: ["unit_id", "updated_by", "updated_by_id", "updated_at", "uploaded_at"],
        blank: (row) => isBlankJson(row.items_json),
      }),
    );
    conflicts.push(...conflictCommissionAdj(keeperId, source));
  }
  return conflicts;
}

function lookupName(table: "products" | "personnel", id: string): string {
  if (!id) return "";
  const row = db.prepare(`SELECT name FROM ${table} WHERE id = ?`).get(id) as { name?: string } | undefined;
  return String(row?.name || "").trim();
}

function ruleSignature(row: Record<string, unknown>, ignore: string[]): string {
  const skip = new Set(ignore);
  const obj: Record<string, string | number> = {};
  for (const key of Object.keys(row).sort()) {
    if (skip.has(key)) continue;
    const value = row[key];
    if (typeof value === "number") obj[key] = Math.round(value * 1e6) / 1e6;
    else if (typeof value === "bigint") obj[key] = Number(value);
    else obj[key] = value == null ? "" : String(value).trim();
  }
  return JSON.stringify(obj);
}

function isBlankJson(value: unknown): boolean {
  const text = String(value ?? "").trim();
  if (!text || text === "[]" || text === "null") return true;
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) && parsed.length === 0;
  } catch {
    return false;
  }
}

function conflictRows(options: {
  table: string;
  label: string;
  keeperId: string;
  source: JinanUnitSnap;
  matchSql: string;
  matchArgs: (row: Record<string, unknown>) => unknown[];
  describe: (row: Record<string, unknown>) => string;
  ignore: string[];
}): string[] {
  const rows = db
    .prepare(`SELECT * FROM ${options.table} WHERE sales_unit_id = ?`)
    .all(options.source.id) as Record<string, unknown>[];
  const conflicts: string[] = [];
  for (const row of rows) {
    const keeperRow = db
      .prepare(`SELECT * FROM ${options.table} WHERE sales_unit_id = ? AND ${options.matchSql}`)
      .get(options.keeperId, ...options.matchArgs(row)) as Record<string, unknown> | undefined;
    if (!keeperRow) continue;
    if (ruleSignature(keeperRow, options.ignore) === ruleSignature(row, options.ignore)) continue;
    conflicts.push(
      `${options.source.name.trim()}与${JINAN_TARGET_NAME}的${options.label}不一致（${options.describe(row)}）`,
    );
  }
  return conflicts;
}

function conflictSingleRow(options: {
  table: string;
  label: string;
  keeperId: string;
  source: JinanUnitSnap;
  idColumn: string;
  ignore: string[];
  blank: (row: Record<string, unknown>) => boolean;
}): string[] {
  const sourceRow = db
    .prepare(`SELECT * FROM ${options.table} WHERE ${options.idColumn} = ?`)
    .get(options.source.id) as Record<string, unknown> | undefined;
  const keeperRow = db
    .prepare(`SELECT * FROM ${options.table} WHERE ${options.idColumn} = ?`)
    .get(options.keeperId) as Record<string, unknown> | undefined;
  if (!sourceRow || !keeperRow) return [];
  if (options.blank(sourceRow) || options.blank(keeperRow)) return [];
  if (ruleSignature(keeperRow, options.ignore) === ruleSignature(sourceRow, options.ignore)) return [];
  return [`${options.source.name.trim()}与${JINAN_TARGET_NAME}的${options.label}不一致`];
}

function conflictCommissionAdj(keeperId: string, source: JinanUnitSnap): string[] {
  const rows = db
    .prepare("SELECT * FROM commission_order_adj_scopes WHERE unit_id = ?")
    .all(source.id) as Record<string, unknown>[];
  const conflicts: string[] = [];
  for (const row of rows) {
    const keeperRow = db
      .prepare(
        `SELECT * FROM commission_order_adj_scopes
         WHERE unit_id = ? AND year_month = ? AND personnel_id = ?`,
      )
      .get(keeperId, row.year_month, row.personnel_id) as Record<string, unknown> | undefined;
    if (!keeperRow) continue;
    if (isBlankJson(row.adj_json) || isBlankJson(keeperRow.adj_json)) continue;
    if (ruleSignature(keeperRow, ["id", "year_month", "personnel_id", "unit_id", "updated_by", "updated_by_id", "updated_at", "uploaded_at"])
      === ruleSignature(row, ["id", "year_month", "personnel_id", "unit_id", "updated_by", "updated_by_id", "updated_at", "uploaded_at"])) {
      continue;
    }
    const person = lookupName("personnel", String(row.personnel_id || ""));
    conflicts.push(
      `${source.name.trim()}与${JINAN_TARGET_NAME}的提成订单调整不一致（${row.year_month} ${person || row.personnel_id}）`,
    );
  }
  return conflicts;
}

function absorbJinanUnitProfile(keeper: JinanUnitSnap, source: JinanUnitSnap) {
  const fill: Array<[keyof JinanUnitSnap, string]> = [
    ["address", "address"],
    ["contact", "contact"],
    ["contact_phone", "contact_phone"],
    ["group_admin_id", "group_admin_id"],
    ["group_admin_name", "group_admin_name"],
    ["military_cadre_id", "military_cadre_id"],
    ["military_cadre_name", "military_cadre_name"],
    ["org_dept_id", "org_dept_id"],
    ["org_dept_name", "org_dept_name"],
    ["unit_leader_id", "unit_leader_id"],
    ["unit_leader_name", "unit_leader_name"],
    ["theater", "theater"],
  ];
  for (const [field] of fill) {
    if (String(keeper[field] || "").trim() || !String(source[field] || "").trim()) continue;
    db.prepare(`UPDATE sales_units SET ${field} = ? WHERE id = ?`).run(source[field], keeper.id);
    keeper[field] = source[field];
  }
  const sourceOpened = String(source.opened_at || "").trim();
  const keeperOpened = String(keeper.opened_at || "").trim();
  if (sourceOpened && (!keeperOpened || sourceOpened < keeperOpened)) {
    db.prepare("UPDATE sales_units SET opened_at = ? WHERE id = ?").run(sourceOpened, keeper.id);
    keeper.opened_at = sourceOpened;
  }
  const bits = [
    ["地址", source.address],
    ["联系人", source.contact],
    ["电话", source.contact_phone],
    ["战区", source.theater],
    ["团长", source.group_admin_name],
    ["军干", source.military_cadre_name],
    ["组织部", source.org_dept_name],
    ["负责人", source.unit_leader_name],
    ["说明", source.description],
  ].flatMap(([label, value]) => {
    const text = String(value || "").trim();
    return text ? [`${label}:${text}`] : [];
  });
  if (!bits.length) return;
  const line = `[并入${source.name.trim()}] ${bits.join("；")}`;
  const prev = String(keeper.description || "");
  if (prev.includes(line)) return;
  const next = prev.trim() ? `${prev.trim()}\n${line}` : line;
  db.prepare("UPDATE sales_units SET description = ? WHERE id = ?").run(next, keeper.id);
  keeper.description = next;
}

function sumNullable(a: unknown, b: unknown): number | null {
  const aNil = a == null || a === "";
  const bNil = b == null || b === "";
  if (aNil && bNil) return null;
  return (aNil ? 0 : Number(a) || 0) + (bNil ? 0 : Number(b) || 0);
}

function joinRemark(a: unknown, b: unknown): string {
  const left = String(a || "").trim();
  const right = String(b || "").trim();
  if (!left) return right;
  if (!right || left === right) return left;
  return `${left}；${right}`;
}

function mergeJinanMoneyRows(keeperId: string, sourceId: string) {
  mergeMonthlyAmounts("revenue_settlements", keeperId, sourceId);
  mergeMonthlyAmounts("cost_settlements", keeperId, sourceId);
  const targets = db
    .prepare("SELECT * FROM performance_targets WHERE sales_unit_id = ?")
    .all(sourceId) as Record<string, unknown>[];
  for (const row of targets) {
    const personnelId = String(row.personnel_id || "");
    const existing = db
      .prepare(
        `SELECT * FROM performance_targets
         WHERE sales_unit_id = ? AND year_month = ? AND IFNULL(personnel_id, '') = ?`,
      )
      .get(keeperId, row.year_month, personnelId) as Record<string, unknown> | undefined;
    if (!existing) {
      db.prepare("UPDATE performance_targets SET sales_unit_id = ? WHERE id = ?").run(keeperId, row.id);
      continue;
    }
    db.prepare(
      "UPDATE performance_targets SET target_amount = ?, note = ? WHERE id = ?",
    ).run(
      (Number(existing.target_amount) || 0) + (Number(row.target_amount) || 0),
      joinRemark(existing.note, row.note),
      existing.id,
    );
    db.prepare("DELETE FROM performance_targets WHERE id = ?").run(row.id);
  }
  foldOrMoveRules("unit_product_settlements", keeperId, sourceId, "product_id = ?", (row) => [row.product_id], [
    "id", "sales_unit_id", "product_id", "created_at", "updated_at",
  ]);
  foldOrMoveRules(
    "product_person_commissions",
    keeperId,
    sourceId,
    "product_id = ? AND personnel_id = ?",
    (row) => [row.product_id, row.personnel_id],
    ["id", "sales_unit_id", "product_id", "personnel_id", "created_at", "updated_at"],
  );
  foldSingleRule(
    "team_mgmt_commission_rules",
    "sales_unit_id",
    keeperId,
    sourceId,
    ["id", "sales_unit_id", "created_at", "updated_at"],
    (row) => isBlankJson(row.managers_json) && isBlankJson(row.tiers_json) && !String(row.note || "").trim(),
  );
  foldSingleRule(
    "payroll_unit_score_rules",
    "unit_id",
    keeperId,
    sourceId,
    ["unit_id", "updated_by", "updated_by_id", "updated_at", "uploaded_at"],
    (row) => isBlankJson(row.items_json),
  );
  const adjustments = db
    .prepare("SELECT * FROM commission_order_adj_scopes WHERE unit_id = ?")
    .all(sourceId) as Record<string, unknown>[];
  for (const row of adjustments) {
    const existing = db
      .prepare(
        `SELECT * FROM commission_order_adj_scopes
         WHERE unit_id = ? AND year_month = ? AND personnel_id = ?`,
      )
      .get(keeperId, row.year_month, row.personnel_id) as Record<string, unknown> | undefined;
    if (!existing) {
      db.prepare("UPDATE commission_order_adj_scopes SET unit_id = ? WHERE id = ?").run(keeperId, row.id);
      continue;
    }
    const ignore = ["id", "year_month", "personnel_id", "unit_id", "updated_by", "updated_by_id", "updated_at", "uploaded_at"];
    const same = ruleSignature(existing, ignore) === ruleSignature(row, ignore);
    if (!same && !isBlankJson(row.adj_json) && !isBlankJson(existing.adj_json)) {
      throw new Error("提成订单调整在写入时发现不一致，已回滚");
    }
    if (!same && isBlankJson(existing.adj_json) && !isBlankJson(row.adj_json)) {
      db.prepare("UPDATE commission_order_adj_scopes SET adj_json = ? WHERE id = ?").run(row.adj_json, existing.id);
    }
    db.prepare("DELETE FROM commission_order_adj_scopes WHERE id = ?").run(row.id);
  }
}

function mergeMonthlyAmounts(table: "revenue_settlements" | "cost_settlements", keeperId: string, sourceId: string) {
  const rows = db
    .prepare(`SELECT * FROM ${table} WHERE sales_unit_id = ?`)
    .all(sourceId) as Record<string, unknown>[];
  for (const row of rows) {
    const existing = db
      .prepare(`SELECT * FROM ${table} WHERE sales_unit_id = ? AND year_month = ?`)
      .get(keeperId, row.year_month) as Record<string, unknown> | undefined;
    if (!existing) {
      db.prepare(`UPDATE ${table} SET sales_unit_id = ? WHERE id = ?`).run(keeperId, row.id);
      continue;
    }
    db.prepare(
      `UPDATE ${table}
       SET estimated_amount = ?, actual_amount = ?, is_adjusted = ?, remark = ?
       WHERE id = ?`,
    ).run(
      (Number(existing.estimated_amount) || 0) + (Number(row.estimated_amount) || 0),
      sumNullable(existing.actual_amount, row.actual_amount),
      Number(existing.is_adjusted) || Number(row.is_adjusted) ? 1 : 0,
      joinRemark(existing.remark, row.remark),
      existing.id,
    );
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(row.id);
  }
}

function foldOrMoveRules(
  table: string,
  keeperId: string,
  sourceId: string,
  matchSql: string,
  matchArgs: (row: Record<string, unknown>) => unknown[],
  ignore: string[],
) {
  const rows = db
    .prepare(`SELECT * FROM ${table} WHERE sales_unit_id = ?`)
    .all(sourceId) as Record<string, unknown>[];
  for (const row of rows) {
    const existing = db
      .prepare(`SELECT * FROM ${table} WHERE sales_unit_id = ? AND ${matchSql}`)
      .get(keeperId, ...matchArgs(row)) as Record<string, unknown> | undefined;
    if (!existing) {
      db.prepare(`UPDATE ${table} SET sales_unit_id = ? WHERE id = ?`).run(keeperId, row.id);
      continue;
    }
    if (ruleSignature(existing, ignore) !== ruleSignature(row, ignore)) {
      throw new Error(`${table} 在写入时发现不一致，已回滚`);
    }
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(row.id);
  }
}

function foldSingleRule(
  table: string,
  idColumn: string,
  keeperId: string,
  sourceId: string,
  ignore: string[],
  blank: (row: Record<string, unknown>) => boolean,
) {
  const sourceRow = db
    .prepare(`SELECT * FROM ${table} WHERE ${idColumn} = ?`)
    .get(sourceId) as Record<string, unknown> | undefined;
  if (!sourceRow) return;
  const keeperRow = db
    .prepare(`SELECT * FROM ${table} WHERE ${idColumn} = ?`)
    .get(keeperId) as Record<string, unknown> | undefined;
  if (!keeperRow) {
    db.prepare(`UPDATE ${table} SET ${idColumn} = ? WHERE ${idColumn} = ?`).run(keeperId, sourceId);
    return;
  }
  const same = ruleSignature(keeperRow, ignore) === ruleSignature(sourceRow, ignore);
  if (!same && !blank(keeperRow) && !blank(sourceRow)) {
    throw new Error(`${table} 在写入时发现不一致，已回滚`);
  }
  if (!same && blank(keeperRow) && !blank(sourceRow)) {
    if (table === "team_mgmt_commission_rules") {
      db.prepare(
        `UPDATE team_mgmt_commission_rules
         SET managers_json = ?, tiers_json = ?, note = ? WHERE sales_unit_id = ?`,
      ).run(sourceRow.managers_json, sourceRow.tiers_json, sourceRow.note || "", keeperId);
    } else if (table === "payroll_unit_score_rules") {
      db.prepare(
        "UPDATE payroll_unit_score_rules SET items_json = ? WHERE unit_id = ?",
      ).run(sourceRow.items_json, keeperId);
    }
  }
  db.prepare(`DELETE FROM ${table} WHERE ${idColumn} = ?`).run(sourceId);
}

function retargetJinanSimpleRows(keeperId: string, sourceId: string) {
  const tables = [
    "personnel",
    "personnel_unit_assignments",
    "sales_records",
    "cost_records",
    "income_records",
    "products",
  ];
  for (const table of tables) {
    db.prepare(`UPDATE ${table} SET sales_unit_id = ? WHERE sales_unit_id = ?`).run(keeperId, sourceId);
  }
}

function replaceQuotedIds(text: string, sourceIds: string[], keeperId: string): string {
  let next = text;
  for (const sourceId of sourceIds) {
    if (!sourceId || !next.includes(sourceId)) continue;
    next = next.split(`"${sourceId}"`).join(`"${keeperId}"`);
  }
  return next;
}

function replaceOldUnitLabels(text: string): string {
  return text.replace(/济南分仓[12](?!\d)/g, JINAN_TARGET_NAME);
}

function rewriteJinanTextReferences(keeperId: string, sourceIds: string[]) {
  db.prepare(
    `UPDATE sales_records SET sales_unit_name = ?
     WHERE TRIM(sales_unit_name) IN (?, ?)`,
  ).run(JINAN_TARGET_NAME, JINAN_SOURCE_NAMES[0], JINAN_SOURCE_NAMES[1]);
  db.prepare(
    `UPDATE sync_order_failures SET sales_unit_name = ?
     WHERE TRIM(sales_unit_name) IN (?, ?)`,
  ).run(JINAN_TARGET_NAME, JINAN_SOURCE_NAMES[0], JINAN_SOURCE_NAMES[1]);

  const sales = db
    .prepare(
      `SELECT id, sales_person_name, remark, collaborators
       FROM sales_records
       WHERE sales_person_name LIKE '%济南分仓1%'
          OR sales_person_name LIKE '%济南分仓2%'
          OR remark LIKE '%济南分仓1%'
          OR remark LIKE '%济南分仓2%'
          OR collaborators LIKE '%济南分仓1%'
          OR collaborators LIKE '%济南分仓2%'
          ${sourceIds.map(() => "OR collaborators LIKE ?").join(" ")}`,
    )
    .all(...sourceIds.map((id) => `%${id}%`)) as Array<{
      id: string;
      sales_person_name: string;
      remark: string;
      collaborators: string;
    }>;
  const updateSale = db.prepare(
    "UPDATE sales_records SET sales_person_name = ?, remark = ?, collaborators = ? WHERE id = ?",
  );
  for (const row of sales) {
    const collaborators = replaceOldUnitLabels(replaceQuotedIds(String(row.collaborators || ""), sourceIds, keeperId));
    const person = replaceOldUnitLabels(String(row.sales_person_name || ""));
    const remark = replaceOldUnitLabels(String(row.remark || ""));
    if (collaborators === (row.collaborators || "") && person === (row.sales_person_name || "") && remark === (row.remark || "")) {
      continue;
    }
    updateSale.run(person, remark, collaborators, row.id);
  }

  const people = db
    .prepare(
      `SELECT id, cost_allocation_json FROM personnel
       WHERE cost_allocation_json LIKE '%济南分仓1%'
          OR cost_allocation_json LIKE '%济南分仓2%'
          ${sourceIds.map(() => "OR cost_allocation_json LIKE ?").join(" ")}`,
    )
    .all(...sourceIds.map((id) => `%${id}%`)) as Array<{ id: string; cost_allocation_json: string }>;
  const updatePerson = db.prepare("UPDATE personnel SET cost_allocation_json = ? WHERE id = ?");
  for (const row of people) {
    const next = remapCostAllocationJson(String(row.cost_allocation_json || ""), sourceIds, keeperId);
    if (next !== row.cost_allocation_json) updatePerson.run(next, row.id);
  }

  rewriteJsonIdColumn("users", "id", "managed_unit_ids", sourceIds, keeperId);
  rewriteJsonIdColumn("payroll_month_scopes", "year_month", "unit_ids_json", sourceIds, keeperId);

  const failures = db
    .prepare(
      `SELECT id, payload_json FROM sync_order_failures
       WHERE payload_json LIKE '%济南分仓1%'
          OR payload_json LIKE '%济南分仓2%'
          ${sourceIds.map(() => "OR payload_json LIKE ?").join(" ")}`,
    )
    .all(...sourceIds.map((id) => `%${id}%`)) as Array<{ id: string; payload_json: string }>;
  const updateFailure = db.prepare("UPDATE sync_order_failures SET payload_json = ? WHERE id = ?");
  for (const row of failures) {
    const next = replaceOldUnitLabels(replaceQuotedIds(String(row.payload_json || ""), sourceIds, keeperId));
    if (next !== (row.payload_json || "")) updateFailure.run(next, row.id);
  }
}

function rewriteJsonIdColumn(
  table: string,
  keyColumn: string,
  jsonColumn: string,
  sourceIds: string[],
  keeperId: string,
) {
  const from = new Set(sourceIds);
  const rows = db.prepare(`SELECT ${keyColumn} AS key, ${jsonColumn} AS json FROM ${table}`).all() as Array<{
    key: string;
    json: string;
  }>;
  const update = db.prepare(`UPDATE ${table} SET ${jsonColumn} = ? WHERE ${keyColumn} = ?`);
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.json || "[]");
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    let changed = false;
    const seen = new Set<string>();
    const next: string[] = [];
    for (const item of parsed) {
      let id = String(item || "");
      if (from.has(id)) {
        id = keeperId;
        changed = true;
      }
      if (!id || seen.has(id)) {
        if (id && seen.has(id)) changed = true;
        continue;
      }
      seen.add(id);
      next.push(id);
    }
    if (changed) update.run(JSON.stringify(next), row.key);
  }
}

function remapCostAllocationJson(raw: string, sourceIds: string[], keeperId: string): string {
  if (!raw.trim()) return raw;
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(replaceQuotedIds(raw, sourceIds, keeperId)) as Record<string, unknown>;
  } catch {
    return replaceOldUnitLabels(replaceQuotedIds(raw, sourceIds, keeperId));
  }
  if (Array.isArray(data.shares)) data.shares = collapseAllocationShares(data.shares);
  if (Array.isArray(data.monthOverrides)) {
    data.monthOverrides = data.monthOverrides.map((item) => {
      if (!item || typeof item !== "object") return item;
      const row = item as Record<string, unknown>;
      if (Array.isArray(row.shares)) row.shares = collapseAllocationShares(row.shares);
      return row;
    });
  }
  return JSON.stringify(data);
}

function collapseAllocationShares(shares: unknown[]): unknown[] {
  const order: string[] = [];
  const map = new Map<string, { salesUnitId: string; ratio: number; amount: number; hadRatio: boolean; hadAmount: boolean }>();
  for (const item of shares) {
    if (!item || typeof item !== "object") continue;
    const row = item as { salesUnitId?: string; ratio?: number; amount?: number };
    const uid = String(row.salesUnitId || "");
    if (!map.has(uid)) {
      map.set(uid, { salesUnitId: uid, ratio: 0, amount: 0, hadRatio: false, hadAmount: false });
      order.push(uid);
    }
    const acc = map.get(uid)!;
    if (row.ratio != null && String(row.ratio) !== "") {
      acc.ratio += Number(row.ratio) || 0;
      acc.hadRatio = true;
    }
    if (row.amount != null && String(row.amount) !== "") {
      acc.amount += Number(row.amount) || 0;
      acc.hadAmount = true;
    }
  }
  return order.map((uid) => {
    const acc = map.get(uid)!;
    const out: { salesUnitId: string; ratio?: number; amount?: number } = { salesUnitId: uid };
    if (acc.hadRatio) out.ratio = acc.ratio;
    if (acc.hadAmount) out.amount = acc.amount;
    return out;
  });
}

export type UnitDataReconcileReport = {
  overlapFixed: number;
  assignmentsDeleted: number;
  assignmentFixed: number;
  totalFixed: number;
  remainingIssues: string[];
};

/** 清洗调岗/归属时间轴（仅 personnel_unit_assignments，不动销售记录） */
export function runUnitDataReconcile(): UnitDataReconcileReport {
  const overlapFixed = reconcileOverlappingUnitAssignments();
  const assignmentsDeleted = deleteStaleWrongUnitAssignments();
  const assignmentFixed = reconcilePersonnelUnitAssignmentsWithSalesUnit();
  const totalFixed = overlapFixed + assignmentsDeleted + assignmentFixed;
  const remainingIssues = detectRemainingUnitAssignmentIssues();
  return {
    overlapFixed,
    assignmentsDeleted,
    assignmentFixed,
    totalFixed,
    remainingIssues,
  };
}

/** 销售记录侧补全（启动/同步时后台执行，与调岗清洗分离） */
export function runSalesDataReconcile(): number {
  const salesUnitIdFixed = reconcileSalesRecordUnitIds();
  const collaboratorsFixed = reconcileSalesCollaboratorsFromPersonText();
  return salesUnitIdFixed + collaboratorsFixed;
}

export type PersonUnitDiagnosisItem = {
  personnelId: string;
  name: string;
  hrUnitId: string;
  hrUnitName: string;
  assignments: Array<{
    unitId: string;
    unitName: string;
    startDate: string;
    endDate: string | null;
    isOpen: boolean;
  }>;
  issues: string[];
  belongsUnitsInMonth: string[];
  salesSummaryInMonth: Array<{
    unitName: string;
    wholeOrder: number;
    splitShare: number;
  }>;
};

function eachDateInMonthForDiagnosis(yearMonth: string): string[] {
  const [y, m] = yearMonth.split("-").map(Number);
  if (!y || !m) return [];
  const last = new Date(y, m, 0).getDate();
  const out: string[] = [];
  for (let day = 1; day <= last; day += 1) {
    out.push(`${yearMonth}-${String(day).padStart(2, "0")}`);
  }
  return out;
}

function isAssignmentActiveOnDate(
  startDate: string,
  endDate: string | null | undefined,
  day: string,
): boolean {
  const d = String(day).slice(0, 10);
  const start = String(startDate || "").slice(0, 10);
  if (!start || d < start) return false;
  const end = String(endDate || "").trim().slice(0, 10);
  if (end && d >= end) return false;
  return true;
}

function resolveUnitIdAtForDiagnosis(
  hrUnitId: string,
  assignments: Array<{
    sales_unit_id: string;
    start_date: string;
    end_date: string | null;
  }>,
  asOfDate: string,
): string {
  const d = String(asOfDate).slice(0, 10);
  if (assignments.length > 0) {
    const active = assignments.filter((a) =>
      isAssignmentActiveOnDate(a.start_date, a.end_date, d),
    );
    if (active.length > 0) {
      active.sort((a, b) =>
        String(a.start_date || "").localeCompare(String(b.start_date || "")),
      );
      const hit = active[active.length - 1];
      if (hit?.sales_unit_id) return hit.sales_unit_id;
    }
  }
  return hrUnitId || "";
}

function collectPersonAssignmentIssues(
  name: string,
  hrUnitId: string,
  rows: Array<{
    sales_unit_id: string;
    start_date: string;
    end_date: string | null;
  }>,
  unitNames: Map<string, string>,
): string[] {
  const issues: string[] = [];
  if (rows.length === 0) return issues;

  const openCount = rows.filter((r) => !String(r.end_date || "").trim()).length;
  if (openCount > 1) {
    issues.push(`仍有 ${openCount} 段未结束的归属`);
  }

  for (let i = 0; i < rows.length - 1; i++) {
    const cur = rows[i];
    const next = rows[i + 1];
    const nextStart = String(next.start_date || "").slice(0, 10);
    const curEnd = String(cur.end_date || "").trim();
    if (nextStart && (!curEnd || curEnd > nextStart)) {
      const a = unitNames.get(cur.sales_unit_id) || cur.sales_unit_id;
      const b = unitNames.get(next.sales_unit_id) || next.sales_unit_id;
      issues.push(`${a} 与 ${b} 时间段重叠`);
      break;
    }
  }

  const open = rows.filter((r) => !String(r.end_date || "").trim()).pop();
  if (open && String(open.sales_unit_id) !== String(hrUnitId)) {
    const curName = unitNames.get(open.sales_unit_id) || open.sales_unit_id;
    const targetName = unitNames.get(hrUnitId) || hrUnitId;
    issues.push(`当前 open 段在「${curName}」，人事显示「${targetName}」`);
  }

  return issues;
}

/** 查看人员单位归属与销售挂账（成本错挂排查） */
export function getPersonnelUnitDiagnosis(options?: {
  name?: string;
  yearMonth?: string;
  onlyIssues?: boolean;
}): { yearMonth: string; items: PersonUnitDiagnosisItem[] } {
  const yearMonth =
    String(options?.yearMonth || new Date().toISOString().slice(0, 7)).slice(0, 7);
  const nameFilter = String(options?.name || "").trim();
  const onlyIssues = options?.onlyIssues !== false;

  const unitNames = new Map(
    (
      db.prepare("SELECT id, name FROM sales_units").all() as Array<{
        id: string;
        name: string;
      }>
    ).map((u) => [u.id, u.name]),
  );

  let people = db
    .prepare(
      "SELECT id, name, sales_unit_id FROM personnel ORDER BY name",
    )
    .all() as Array<{ id: string; name: string; sales_unit_id: string }>;

  if (nameFilter) {
    const key = nameFilter.toLowerCase();
    people = people.filter((p) => p.name.toLowerCase().includes(key));
  }

  const selectAssign = db.prepare(`
    SELECT sales_unit_id, start_date, end_date
    FROM personnel_unit_assignments
    WHERE personnel_id = ?
    ORDER BY start_date ASC, created_at ASC
  `);
  const selectSales = db.prepare(`
    SELECT id, sales_unit_id, sales_unit_name, collaborators, personnel_id
    FROM sales_records
    WHERE strftime('%Y-%m', sale_date) = ?
      AND (
        personnel_id = ?
        OR (collaborators IS NOT NULL AND TRIM(collaborators) != '' AND collaborators LIKE ?)
      )
  `);

  const days = eachDateInMonthForDiagnosis(yearMonth);
  const items: PersonUnitDiagnosisItem[] = [];

  for (const p of people) {
    const assignRows = selectAssign.all(p.id) as Array<{
      sales_unit_id: string;
      start_date: string;
      end_date: string | null;
    }>;
    const issues = collectPersonAssignmentIssues(
      p.name,
      p.sales_unit_id,
      assignRows,
      unitNames,
    );

    const belongsSet = new Set<string>();
    if (assignRows.length === 0) {
      const n = unitNames.get(p.sales_unit_id);
      if (n) belongsSet.add(n);
    } else {
      for (const d of days) {
        const uid = resolveUnitIdAtForDiagnosis(
          p.sales_unit_id,
          assignRows,
          d,
        );
        const n = unitNames.get(uid);
        if (n) belongsSet.add(n);
      }
    }

    const salesRows = selectSales.all(
      yearMonth,
      p.id,
      `%"personnelId":"${p.id}"%`,
    ) as Array<{
      id: string;
      sales_unit_id: string;
      sales_unit_name: string;
      collaborators: string | null;
      personnel_id: string;
    }>;

    const salesMap = new Map<string, { wholeOrder: number; splitShare: number }>();
    for (const sr of salesRows) {
      let splitHandled = false;
      if (sr.collaborators && String(sr.collaborators).trim()) {
        try {
          const parsed = JSON.parse(sr.collaborators) as Array<{
            personnelId?: string;
            salesUnitId?: string;
          }>;
          for (const c of parsed) {
            if (String(c.personnelId || "") !== p.id) continue;
            splitHandled = true;
            const uid = String(c.salesUnitId || sr.sales_unit_id || "");
            const un = unitNames.get(uid) || sr.sales_unit_name || uid || "未知单位";
            const cur = salesMap.get(un) || { wholeOrder: 0, splitShare: 0 };
            cur.splitShare += 1;
            salesMap.set(un, cur);
          }
        } catch {
          // ignore bad json
        }
      }
      if (!splitHandled && String(sr.personnel_id || "") === p.id) {
        const uid = String(sr.sales_unit_id || "");
        const un = unitNames.get(uid) || sr.sales_unit_name || uid || "未知单位";
        const cur = salesMap.get(un) || { wholeOrder: 0, splitShare: 0 };
        cur.wholeOrder += 1;
        salesMap.set(un, cur);
      }
    }

    const belongsUnitsInMonth = [...belongsSet];
    const salesSummaryInMonth = [...salesMap.entries()].map(([unitName, v]) => ({
      unitName,
      wholeOrder: v.wholeOrder,
      splitShare: v.splitShare,
    }));

    if (belongsUnitsInMonth.includes("海南运营中心")
      || salesSummaryInMonth.some((s) => s.unitName.includes("海南"))) {
      if (!issues.some((i) => i.includes("海南"))) {
        issues.push("当月仍与海南运营中心有关联（归属或成交）");
      }
    }

    if (onlyIssues && issues.length === 0 && salesSummaryInMonth.length === 0) {
      continue;
    }
    if (onlyIssues && issues.length === 0) {
      const hrName = unitNames.get(p.sales_unit_id) || "";
      const onlyHrBelongs = belongsUnitsInMonth.length === 1
        && belongsUnitsInMonth[0] === hrName;
      if (onlyHrBelongs) continue;
    }

    items.push({
      personnelId: p.id,
      name: p.name,
      hrUnitId: p.sales_unit_id,
      hrUnitName: unitNames.get(p.sales_unit_id) || p.sales_unit_id || "—",
      assignments: assignRows.map((r) => ({
        unitId: r.sales_unit_id,
        unitName: unitNames.get(r.sales_unit_id) || r.sales_unit_id,
        startDate: String(r.start_date || "").slice(0, 10),
        endDate: r.end_date ? String(r.end_date).slice(0, 10) : null,
        isOpen: !String(r.end_date || "").trim(),
      })),
      issues,
      belongsUnitsInMonth,
      salesSummaryInMonth,
    });
  }

  return { yearMonth, items };
}

/**
 * 将 hr_profiles.personnel_id 改为可空，并补齐档案侧姓名等镜像字段，
 * 以便导入时匹配不到人员管理仍可只建人事档。
 */
function migrateHrProfilesNullablePersonnel() {
  const cols = db.prepare("PRAGMA table_info(hr_profiles)").all() as Array<{
    name: string;
    notnull: number;
  }>;
  if (cols.length === 0) return;
  const pid = cols.find((c) => c.name === "personnel_id");
  if (pid && pid.notnull === 0) return;

  db.exec(`
    CREATE TABLE hr_profiles_nullable (
      id TEXT PRIMARY KEY,
      personnel_id TEXT UNIQUE,
      name TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      position TEXT DEFAULT '',
      hire_date TEXT DEFAULT '',
      resign_date TEXT DEFAULT '',
      status TEXT DEFAULT 'active',
      gender TEXT DEFAULT '',
      contract_start_date TEXT DEFAULT '',
      contract_end_date TEXT DEFAULT '',
      id_number TEXT DEFAULT '',
      birth_date TEXT DEFAULT '',
      age INTEGER,
      ethnicity TEXT DEFAULT '',
      political_status TEXT DEFAULT '',
      education TEXT DEFAULT '',
      school TEXT DEFAULT '',
      major TEXT DEFAULT '',
      bank_account TEXT DEFAULT '',
      bank_name TEXT DEFAULT '',
      address TEXT DEFAULT '',
      emergency_contact TEXT DEFAULT '',
      emergency_phone TEXT DEFAULT '',
      labor_company_id TEXT DEFAULT '',
      sales_company_id TEXT DEFAULT '',
      company_tenure TEXT DEFAULT '',
      regularization_date TEXT DEFAULT '',
      employment_type TEXT DEFAULT '',
      marital_status TEXT DEFAULT '',
      native_place TEXT DEFAULT '',
      household_register TEXT DEFAULT '',
      id_address TEXT DEFAULT '',
      graduation_date TEXT DEFAULT '',
      emergency_relation TEXT DEFAULT '',
      internship_start_date TEXT DEFAULT '',
      internship_end_date TEXT DEFAULT '',
      contract1_start_date TEXT DEFAULT '',
      contract1_end_date TEXT DEFAULT '',
      contract2_start_date TEXT DEFAULT '',
      contract2_end_date TEXT DEFAULT '',
      contract3_start_date TEXT DEFAULT '',
      contract3_end_date TEXT DEFAULT '',
      is_indefinite_contract INTEGER DEFAULT 0,
      bank_belong TEXT DEFAULT '',
      company_email TEXT DEFAULT '',
      signed_documents TEXT DEFAULT '[]',
      updated_at TEXT DEFAULT (datetime('now')),
      last_operator TEXT DEFAULT '',
      last_operator_id TEXT DEFAULT '',
      last_operated_at TEXT DEFAULT '',
      FOREIGN KEY (personnel_id) REFERENCES personnel(id) ON DELETE CASCADE
    );
  `);

  const oldCols = new Set(cols.map((c) => c.name));
  const insertCols = [
    "id",
    "personnel_id",
    "name",
    "phone",
    "position",
    "hire_date",
    "resign_date",
    "status",
    "gender",
    "contract_start_date",
    "contract_end_date",
    "id_number",
    "birth_date",
    "age",
    "ethnicity",
    "political_status",
    "education",
    "school",
    "major",
    "bank_account",
    "bank_name",
    "address",
    "emergency_contact",
    "emergency_phone",
    "labor_company_id",
    "sales_company_id",
    "company_tenure",
    "regularization_date",
    "employment_type",
    "marital_status",
    "native_place",
    "household_register",
    "id_address",
    "graduation_date",
    "emergency_relation",
    "internship_start_date",
    "internship_end_date",
    "contract1_start_date",
    "contract1_end_date",
    "contract2_start_date",
    "contract2_end_date",
    "contract3_start_date",
    "contract3_end_date",
    "is_indefinite_contract",
    "bank_belong",
    "company_email",
    "signed_documents",
    "updated_at",
    "last_operator",
    "last_operator_id",
    "last_operated_at",
  ];
  const selectExprs = insertCols.map((c) => {
    if (c === "personnel_id") {
      return "NULLIF(personnel_id, '')";
    }
    if (!oldCols.has(c)) {
      if (c === "status") return "'active'";
      if (c === "signed_documents") return "'[]'";
      if (c === "updated_at") return "datetime('now')";
      if (c === "is_indefinite_contract") return "0";
      return "''";
    }
    return c;
  });

  db.exec(`
    INSERT INTO hr_profiles_nullable (${insertCols.join(", ")})
    SELECT ${selectExprs.join(", ")} FROM hr_profiles
  `);
  // 用人员管理姓名回填档案镜像（仅已关联）
  db.exec(`
    UPDATE hr_profiles_nullable
    SET
      name = COALESCE((SELECT name FROM personnel WHERE personnel.id = hr_profiles_nullable.personnel_id), name),
      phone = COALESCE((SELECT phone FROM personnel WHERE personnel.id = hr_profiles_nullable.personnel_id), phone),
      position = COALESCE((SELECT position FROM personnel WHERE personnel.id = hr_profiles_nullable.personnel_id), position),
      hire_date = COALESCE((SELECT hire_date FROM personnel WHERE personnel.id = hr_profiles_nullable.personnel_id), hire_date),
      resign_date = COALESCE((SELECT resign_date FROM personnel WHERE personnel.id = hr_profiles_nullable.personnel_id), resign_date),
      status = COALESCE((SELECT status FROM personnel WHERE personnel.id = hr_profiles_nullable.personnel_id), status)
    WHERE personnel_id IS NOT NULL
  `);
  db.exec("DROP TABLE hr_profiles");
  db.exec("ALTER TABLE hr_profiles_nullable RENAME TO hr_profiles");
  db.exec("CREATE INDEX IF NOT EXISTS idx_hr_profiles_personnel ON hr_profiles(personnel_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_hr_profiles_contract_end ON hr_profiles(contract_end_date)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_hr_profiles_name ON hr_profiles(name)");
}

/**
 * 清理「人事挂靠」自动建人残留：
 * - 删除该单位下的人员（人事档案随 personnel_id 一并删）
 * - 不碰其他销售单位下手动录入的人员管理数据
 * - 最后删除空的「人事挂靠」销售单位
 */
function cleanupHrAffiliateAutoCreated() {
  const AFFILIATE_NAME = "人事挂靠";
  const unit = db
    .prepare("SELECT id FROM sales_units WHERE name = ? COLLATE NOCASE")
    .get(AFFILIATE_NAME) as { id: string } | undefined;
  if (!unit) return;

  const people = db
    .prepare("SELECT id FROM personnel WHERE sales_unit_id = ?")
    .all(unit.id) as Array<{ id: string }>;

  const delHr = db.prepare("DELETE FROM hr_profiles WHERE personnel_id = ?");
  const delPpc = db.prepare("DELETE FROM product_person_commissions WHERE personnel_id = ?");
  const delAdj = db.prepare("DELETE FROM monthly_adjustments WHERE personnel_id = ?");
  const delPerson = db.prepare("DELETE FROM personnel WHERE id = ?");

  for (const p of people) {
    delHr.run(p.id);
    try {
      delPpc.run(p.id);
    } catch {
      /* 表可能不存在于极旧库 */
    }
    try {
      delAdj.run(p.id);
    } catch {
      /* ignore */
    }
    // 销售记录保留金额，仅断开人员关联，避免误删业绩
    try {
      db.prepare(
        "UPDATE sales_records SET personnel_id = '' WHERE personnel_id = ?",
      ).run(p.id);
    } catch {
      /* ignore */
    }
    delPerson.run(p.id);
  }

  const remain = db
    .prepare("SELECT COUNT(*) AS c FROM personnel WHERE sales_unit_id = ?")
    .get(unit.id) as { c: number };
  if (!remain?.c) {
    db.prepare("DELETE FROM sales_units WHERE id = ?").run(unit.id);
  }
}

/**
 * 清除「由销售单位名称迁移」出来的签署公司，并断开档案关联。
 * 劳动合同签署公司 ≠ 销售单位，二者名称不应混用展示。
 */
function clearSalesUnitNamedLaborCompanies() {
  const migrated = db
    .prepare(
      "SELECT id FROM labor_companies WHERE remark = ? OR remark LIKE ?",
    )
    .all("由原销售单位名称迁移", "%销售单位%迁移%") as Array<{ id: string }>;

  // 仍指向 sales_units.id 的脏数据一并清空
  const dangling = db
    .prepare(`
      SELECT h.id AS profile_id, h.labor_company_id
      FROM hr_profiles h
      WHERE h.labor_company_id != ''
        AND NOT EXISTS (SELECT 1 FROM labor_companies lc WHERE lc.id = h.labor_company_id)
        AND EXISTS (SELECT 1 FROM sales_units su WHERE su.id = h.labor_company_id)
    `)
    .all() as Array<{ profile_id: string; labor_company_id: string }>;

  const clearProfile = db.prepare(
    "UPDATE hr_profiles SET labor_company_id = '' WHERE labor_company_id = ?",
  );
  const deleteLabor = db.prepare("DELETE FROM labor_companies WHERE id = ?");

  for (const row of migrated) {
    clearProfile.run(row.id);
    deleteLabor.run(row.id);
  }
  for (const row of dangling) {
    db.prepare("UPDATE hr_profiles SET labor_company_id = '' WHERE id = ?").run(
      row.profile_id,
    );
  }

  // 名称与销售单位完全一致、且无自定义备注的签署公司：视为误迁残留，清空关联并删除
  const sameName = db
    .prepare(`
      SELECT lc.id
      FROM labor_companies lc
      INNER JOIN sales_units su ON su.name = lc.name COLLATE NOCASE
      WHERE IFNULL(lc.remark, '') = '' OR lc.remark LIKE '%销售单位%'
    `)
    .all() as Array<{ id: string }>;
  for (const row of sameName) {
    clearProfile.run(row.id);
    deleteLabor.run(row.id);
  }
}

/**
 * 旧数据曾把 labor_company_id 填成销售单位 id。
 * 劳动合同签署公司 ≠ 销售单位：直接清空错误关联，不再按销售单位名生成签署公司。
 */
function migrateLaborCompanyIdsFromSalesUnits() {
  const profiles = db
    .prepare(
      "SELECT id, labor_company_id FROM hr_profiles WHERE labor_company_id IS NOT NULL AND labor_company_id != ''",
    )
    .all() as Array<{ id: string; labor_company_id: string }>;
  if (profiles.length === 0) return;

  const findUnit = db.prepare("SELECT id FROM sales_units WHERE id = ?");
  const findLaborById = db.prepare("SELECT id FROM labor_companies WHERE id = ?");
  const clearProfile = db.prepare(
    "UPDATE hr_profiles SET labor_company_id = '' WHERE id = ?",
  );

  for (const p of profiles) {
    if (findLaborById.get(p.labor_company_id)) continue;
    if (findUnit.get(p.labor_company_id)) {
      clearProfile.run(p.id);
    }
  }
}

function seedDefaultAdmin() {
  const count = db.prepare("SELECT COUNT(*) as c FROM users").get() as { c: number | bigint };
  // readBigInts: true 时 COUNT 为 0n，不能用 === 0 判断
  if (Number(count.c) === 0) {
    const hashedPassword = bcrypt.hashSync("0720", 10);
    const perms = JSON.stringify(createFullPermissions());
    db.prepare(`
      INSERT INTO users (id, username, password, name, role, managed_unit_ids, permissions)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run("admin", "18115335268", hashedPassword, "管理员", "superadmin", "[]", perms);
    console.log("[DB] 默认管理员账号已创建: 18115335268 / 0720");
  }
}

export function rowToUser(row: any): SystemUser {
  let rawPerms: any = {};
  try {
    rawPerms = JSON.parse(row.permissions || "{}");
  } catch {
    rawPerms = {};
  }
  return {
    id: row.id,
    username: row.username,
    password: row.password,
    name: row.name,
    role: row.role as UserRole,
    managedUnitIds: JSON.parse(row.managed_unit_ids || "[]"),
    permissions: normalizePermissions(rawPerms, row.role),
    createdAt: row.created_at,
  };
}

function normalizeSalesUnitTheater(value: unknown): string {
  const v = String(value || "").trim().toLowerCase();
  if (
    v === "east"
    || v === "south"
    || v === "west"
    || v === "central"
    || v === "north"
    || v === "other"
  ) {
    return v;
  }
  return "other";
}

export function rowToSalesUnit(row: any) {
  const status = row.status === "inactive" ? "inactive" : "active";
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    address: row.address || "",
    contact: row.contact || "",
    contactPhone: row.contact_phone || "",
    description: row.description || "",
    createdAt: row.created_at,
    status,
    openedAt: row.opened_at || (row.created_at ? String(row.created_at).slice(0, 10) : ""),
    closedAt: row.closed_at || "",
    theater: normalizeSalesUnitTheater(row.theater),
    groupAdminId: row.group_admin_id || undefined,
    militaryCadreId: row.military_cadre_id || undefined,
    orgDeptId: row.org_dept_id || undefined,
    unitLeaderId: row.unit_leader_id || undefined,
    groupAdminName: row.group_admin_name || "",
    militaryCadreName: row.military_cadre_name || "",
    orgDeptName: row.org_dept_name || "",
    unitLeaderName: row.unit_leader_name || "",
  };
}

export function rowToPersonnelUnitAssignment(row: any) {
  return {
    id: row.id,
    personnelId: row.personnel_id,
    salesUnitId: row.sales_unit_id,
    startDate: row.start_date || "",
    endDate: row.end_date || undefined,
    remark: row.remark || "",
    createdAt: row.created_at || "",
    operator: row.operator || undefined,
    operatorId: row.operator_id || undefined,
  };
}

export function rowToPersonnelPayPlan(row: any) {
  return {
    id: row.id,
    personnelId: row.personnel_id,
    startDate: row.start_date || "",
    endDate: row.end_date || undefined,
    salary: parseJsonField(row.salary, {}),
    socialInsurance: row.social_insurance || 0,
    housingFund: row.housing_fund || 0,
    socialInsurancePersonal: row.social_insurance_personal || 0,
    housingFundPersonal: row.housing_fund_personal || 0,
    remark: row.remark || "",
    createdAt: row.created_at || "",
    operator: row.operator || undefined,
    operatorId: row.operator_id || undefined,
  };
}

export function loadPayPlansByPersonnelIds(
  db: ReturnType<typeof getDb>,
  ids: string[],
): Map<string, any[]> {
  const map = new Map<string, any[]>();
  if (ids.length === 0) return map;
  const placeholders = ids.map(() => "?").join(",");
  const rows = db
    .prepare(`
      SELECT * FROM personnel_pay_plans
      WHERE personnel_id IN (${placeholders})
      ORDER BY start_date ASC, created_at ASC
    `)
    .all(...ids) as any[];
  for (const row of rows) {
    const list = map.get(row.personnel_id) || [];
    list.push(row);
    map.set(row.personnel_id, list);
  }
  return map;
}

export function rowToPersonnel(row: any, assignments?: any[], payPlans?: any[]) {
  let regularCompensation: any = undefined;
  const rawMeta = row.regular_compensation;
  if (rawMeta) {
    try {
      regularCompensation =
        typeof rawMeta === "string" ? JSON.parse(rawMeta || "null") : rawMeta;
    } catch {
      regularCompensation = undefined;
    }
  }
  let taxProfile: any = undefined;
  const rawTax = row.tax_profile_json;
  if (rawTax) {
    try {
      taxProfile =
        typeof rawTax === "string" ? JSON.parse(rawTax || "null") : rawTax;
    } catch {
      taxProfile = undefined;
    }
  }
  let costAllocation: any = undefined;
  const rawAlloc = row.cost_allocation_json;
  if (rawAlloc) {
    try {
      costAllocation =
        typeof rawAlloc === "string" ? JSON.parse(rawAlloc || "null") : rawAlloc;
    } catch {
      costAllocation = undefined;
    }
  }
  return {
    id: row.id,
    name: row.name,
    salesUnitId: row.sales_unit_id,
    position: row.position || "",
    phone: row.phone || "",
    email: row.email || "",
    salary: JSON.parse(row.salary || "{}"),
    socialInsurance: row.social_insurance || 0,
    housingFund: row.housing_fund || 0,
    hireDate: row.hire_date || "",
    resignDate: row.resign_date || undefined,
    status: row.status || "active",
    isInternalEmployee: row.is_internal_employee === undefined || row.is_internal_employee === null
      ? !String(row.position || "").includes("分销")
      : Number(row.is_internal_employee) !== 0,
    highCommissionFrom: row.high_commission_from || undefined,
    regularCompensation: regularCompensation || undefined,
    taxProfile: taxProfile || undefined,
    costAllocation: costAllocation || undefined,
    unitAssignments: Array.isArray(assignments)
      ? assignments.map(rowToPersonnelUnitAssignment)
      : undefined,
    payPlans: Array.isArray(payPlans)
      ? payPlans.map(rowToPersonnelPayPlan)
      : undefined,
  };
}

export type ContractAlert = "expired" | "due30" | "due60" | "ok" | "empty";

export interface SignedDocument {
  id: string;
  fileName: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

export function parseSignedDocuments(raw: unknown): SignedDocument[] {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === "object" && item.id && item.fileName)
      .map((item) => ({
        id: String(item.id),
        fileName: String(item.fileName),
        storedName: String(item.storedName || item.fileName),
        mimeType: String(item.mimeType || "application/octet-stream"),
        size: Number(item.size) || 0,
        uploadedAt: String(item.uploadedAt || ""),
      }));
  } catch {
    return [];
  }
}

export function getContractAlert(endDate: string | null | undefined, today = new Date()): {
  contractAlert: ContractAlert;
  contractDaysLeft: number | null;
} {
  const raw = (endDate || "").trim();
  if (!raw) return { contractAlert: "empty", contractDaysLeft: null };
  const end = new Date(`${raw.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(end.getTime())) return { contractAlert: "empty", contractDaysLeft: null };
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const daysLeft = Math.round((end.getTime() - start.getTime()) / 86400000);
  if (daysLeft < 0) return { contractAlert: "expired", contractDaysLeft: daysLeft };
  if (daysLeft <= 30) return { contractAlert: "due30", contractDaysLeft: daysLeft };
  if (daysLeft <= 60) return { contractAlert: "due60", contractDaysLeft: daysLeft };
  return { contractAlert: "ok", contractDaysLeft: daysLeft };
}

export function calcAgeFromIdOrBirth(idNumber?: string, birthDate?: string): number | null {
  let ymd = (birthDate || "").trim().slice(0, 10);
  const id = (idNumber || "").trim();
  if (!ymd && /^\d{17}[\dXx]$/.test(id)) {
    ymd = `${id.slice(6, 10)}-${id.slice(10, 12)}-${id.slice(12, 14)}`;
  }
  if (!ymd || ymd.length < 10) return null;
  const birth = new Date(`${ymd}T00:00:00`);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const m = now.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age -= 1;
  return age >= 0 && age < 150 ? age : null;
}

export function rowToHrProfile(row: any) {
  const asText = (v: unknown): string => {
    if (v === undefined || v === null) return "";
    if (typeof v === "bigint") return v.toString();
    return String(v);
  };
  const idNumber = asText(row.id_number);
  const age =
    row.age != null && row.age !== ""
      ? Number(row.age)
      : calcAgeFromIdOrBirth(idNumber, row.birth_date);
  const linked = Boolean(row.personnel_id);
  const status = (row.status || "active") as "active" | "inactive";
  const isIndefiniteContract = Boolean(row.is_indefinite_contract);
  // 无固定期限 / 离职：不算合同到期提醒
  const alert =
    isIndefiniteContract || status === "inactive"
      ? { contractAlert: "ok" as ContractAlert, contractDaysLeft: null }
      : getContractAlert(row.contract_end_date);
  return {
    id: row.id,
    personnelId: row.personnel_id || "",
    gender: row.gender || "",
    contractStartDate: row.contract_start_date || "",
    contractEndDate: row.contract_end_date || "",
    idNumber,
    birthDate: row.birth_date || "",
    age: age == null || Number.isNaN(age) ? null : age,
    ethnicity: row.ethnicity || "",
    politicalStatus: row.political_status || "",
    education: row.education || "",
    school: row.school || "",
    major: row.major || "",
    bankAccount: asText(row.bank_account),
    bankName: row.bank_name || "",
    address: row.address || "",
    emergencyContact: row.emergency_contact || "",
    emergencyPhone: asText(row.emergency_phone),
    laborCompanyId: row.labor_company_id || "",
    laborCompanyName: row.labor_company_name || "",
    salesCompanyId: linked ? (row.sales_company_id || row.sales_unit_id || "") : "",
    companyTenure: row.company_tenure || "",
    regularizationDate: row.regularization_date || "",
    employmentType: row.employment_type || "",
    maritalStatus: row.marital_status || "",
    nativePlace: row.native_place || "",
    householdRegister: row.household_register || "",
    idAddress: row.id_address || "",
    graduationDate: row.graduation_date || "",
    emergencyRelation: row.emergency_relation || "",
    internshipStartDate: row.internship_start_date || "",
    internshipEndDate: row.internship_end_date || "",
    contract1StartDate: row.contract1_start_date || "",
    contract1EndDate: row.contract1_end_date || "",
    contract2StartDate: row.contract2_start_date || "",
    contract2EndDate: row.contract2_end_date || "",
    contract3StartDate: row.contract3_start_date || "",
    contract3EndDate: row.contract3_end_date || "",
    isIndefiniteContract,
    bankBelong: row.bank_belong || "",
    companyEmail: row.company_email || "",
    signedDocuments: parseSignedDocuments(row.signed_documents),
    updatedAt: row.updated_at || "",
    lastOperator: row.last_operator || "",
    lastOperatorId: row.last_operator_id || "",
    lastOperatedAt: row.last_operated_at || "",
    // 联动人员管理：未关联时用档案镜像；业绩归属单位仅在关联人员时显示
    name: row.name || "",
    salesUnitId: linked ? (row.sales_unit_id || "") : "",
    position: row.position || "",
    phone: asText(row.phone),
    hireDate: row.hire_date || "",
    resignDate: row.resign_date || undefined,
    status,
    salary: typeof row.salary === "string" ? JSON.parse(row.salary || "{}") : (row.salary || {}),
    socialInsurance: row.social_insurance || 0,
    housingFund: row.housing_fund || 0,
    ...alert,
  };
}

export function rowToProduct(row: any, aliases?: string[]) {
  return {
    id: row.id,
    name: row.name,
    category: row.category || "",
    salesUnitId: row.sales_unit_id || undefined,
    unitPrice: row.unit_price || 0,
    costType: (row.cost_type || "fixed") as "percentage" | "fixed",
    unitCost: row.unit_cost || 0,
    costRate: row.cost_rate || 0,
    description: row.description || "",
    commissionType: (row.commission_type || "percentage") as "percentage" | "fixed",
    commissionRate: row.commission_rate || 0,
    commissionAmount: row.commission_amount || 0,
    commissionNote: row.commission_note || "",
    settlementType: (row.settlement_type || "percentage") as "percentage" | "fixed",
    settlementRate: row.settlement_rate ?? 100,
    settlementAmount: row.settlement_amount || 0,
    settlementNote: row.settlement_note || "",
    aliases: Array.isArray(aliases) ? aliases : [],
  };
}

export function loadAliasesByProductIds(
  db: ReturnType<typeof getDb>,
  ids: string[],
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (ids.length === 0) return map;
  const placeholders = ids.map(() => "?").join(",");
  const rows = db
    .prepare(`
      SELECT product_id, alias_name FROM product_aliases
      WHERE product_id IN (${placeholders})
      ORDER BY alias_name ASC
    `)
    .all(...ids) as Array<{ product_id: string; alias_name: string }>;
  for (const row of rows) {
    const list = map.get(row.product_id) || [];
    list.push(row.alias_name);
    map.set(row.product_id, list);
  }
  return map;
}

export function findProductRowByNameOrAlias(
  db: ReturnType<typeof getDb>,
  name: string,
) {
  const n = String(name || "").trim();
  if (!n) return null;
  const byName = db
    .prepare("SELECT * FROM products WHERE name = ? COLLATE NOCASE LIMIT 1")
    .get(n);
  if (byName) return byName;
  const byAlias = db
    .prepare(`
      SELECT p.* FROM products p
      INNER JOIN product_aliases a ON a.product_id = p.id
      WHERE a.alias_name = ? COLLATE NOCASE
      LIMIT 1
    `)
    .get(n);
  return byAlias || null;
}

export function upsertProductAlias(
  db: ReturnType<typeof getDb>,
  productId: string,
  aliasName: string,
  operator?: { name: string; id: string },
) {
  const name = String(aliasName || "").trim();
  if (!name || !productId) return;
  const product = db
    .prepare("SELECT id, name FROM products WHERE id = ?")
    .get(productId) as { id: string; name: string } | undefined;
  if (!product) return;
  if (String(product.name || "").trim().toLowerCase() === name.toLowerCase()) return;

  const existing = db
    .prepare(`
      SELECT id, product_id FROM product_aliases
      WHERE alias_name = ? COLLATE NOCASE LIMIT 1
    `)
    .get(name) as { id: string; product_id: string } | undefined;
  if (existing) {
    if (existing.product_id !== productId) {
      db.prepare("UPDATE product_aliases SET product_id = ? WHERE id = ?")
        .run(productId, existing.id);
    }
    return;
  }
  db.prepare(`
    INSERT INTO product_aliases (
      id, product_id, alias_name, created_at, operator, operator_id
    ) VALUES (?, ?, ?, datetime('now'), ?, ?)
  `).run(
    generateId("pal"),
    productId,
    name,
    operator?.name || "",
    operator?.id || "",
  );
}

function parseSalesCollaborators(row: any) {
  const raw = row.collaborators;
  if (raw == null || raw === "") {
    return { collaborators: undefined as any, shareMode: undefined as any };
  }
  let data: any = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return { collaborators: undefined, shareMode: undefined };
    }
  }
  let mode: "percent" | "amount" = "percent";
  let arr: any = data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    if (data.mode === "amount" || data.mode === "percent") mode = data.mode;
    arr = data.shares;
  }
  if (!Array.isArray(arr) || arr.length === 0) {
    return { collaborators: undefined, shareMode: undefined };
  }
  const collaborators = arr
    .map((item: any) => ({
      personnelId: String(item?.personnelId || "").trim(),
      salesUnitId: String(item?.salesUnitId || "").trim() || undefined,
      sharePercent: item?.sharePercent != null ? Number(item.sharePercent) : undefined,
      shareAmount: item?.shareAmount != null ? Number(item.shareAmount) : undefined,
    }))
    .filter((c: { personnelId: string }) => c.personnelId);
  return {
    collaborators: collaborators.length > 0 ? collaborators : undefined,
    shareMode: collaborators.length > 0 ? mode : undefined,
  };
}

/** 从销售记录 id（sr_<ms>_<rand>）还原录入时间 */
export function createdAtFromSalesRecordId(id: string): string {
  const m = /^sr_(\d{13})_/i.exec(String(id || ""));
  if (!m) return "";
  const ts = Number(m[1]);
  if (!Number.isFinite(ts) || ts < 1e12) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString();
}

export function rowToSalesRecord(row: any) {
  const { collaborators, shareMode } = parseSalesCollaborators(row);
  const createdAt =
    (row.created_at && String(row.created_at).trim())
    || createdAtFromSalesRecordId(row.id)
    || undefined;
  return {
    id: row.id,
    salesUnitId: row.sales_unit_id || "",
    personnelId: row.personnel_id || "",
    productId: row.product_id || "",
    quantity: row.quantity || 1,
    unitPrice: row.unit_price || 0,
    totalAmount: row.total_amount || 0,
    saleDate: normalizeSaleDate(row.sale_date),
    remark: row.remark || "",
    collaborators,
    shareMode,
    synced: Boolean(row.synced),
    externalOrderId: row.external_order_id || undefined,
    customerName: row.customer_name || undefined,
    salesUnitName: row.sales_unit_name || undefined,
    salesPersonName: row.sales_person_name || undefined,
    productName: row.product_name || undefined,
    syncedAt: row.synced_at || undefined,
    createdAt,
    orderNumber: row.order_number || undefined,
    productModule: row.product_module || undefined,
    orderAmount: row.order_amount || undefined,
    orderType: row.order_type || undefined,
    activityName: row.activity_name || undefined,
    unitOverride: Boolean(row.unit_override),
    activityOverride: Boolean(row.activity_override),
    costDeductionOverride:
      row.cost_deduction_override === null || row.cost_deduction_override === undefined
        ? null
        : Number(row.cost_deduction_override),
  };
}

export function rowToCostRecord(row: any) {
  return {
    id: row.id,
    salesUnitId: row.sales_unit_id,
    date: row.date,
    items: JSON.parse(row.items || "[]"),
    totalCost: row.total_cost || 0,
    remark: row.remark || "",
    createdAt: row.created_at,
    createdBy: row.created_by || undefined,
    changeReason: row.change_reason || undefined,
    isRecurring: Boolean(row.is_recurring),
    recurringMonths: JSON.parse(row.recurring_months || "[1,2,3,4,5,6,7,8,9,10,11,12]"),
    recurringStartDate: row.recurring_start_date || undefined,
    recurringEndDate: row.recurring_end_date || undefined,
  };
}

export function rowToIncomeRecord(row: any) {
  return {
    id: row.id,
    salesUnitId: row.sales_unit_id,
    date: row.date,
    items: JSON.parse(row.items || "[]"),
    totalAmount: row.total_amount || 0,
    remark: row.remark || "",
    createdAt: row.created_at,
    createdBy: row.created_by || undefined,
    changeReason: row.change_reason || undefined,
    isRecurring: Boolean(row.is_recurring),
    recurringMonths: JSON.parse(row.recurring_months || "[1,2,3,4,5,6,7,8,9,10,11,12]"),
    recurringStartDate: row.recurring_start_date || undefined,
    recurringEndDate: row.recurring_end_date || undefined,
  };
}

export function rowToRevenueSettlement(row: any) {
  return {
    id: row.id,
    salesUnitId: row.sales_unit_id,
    yearMonth: row.year_month,
    estimatedAmount: row.estimated_amount || 0,
    actualAmount: row.actual_amount ?? undefined,
    isAdjusted: Boolean(row.is_adjusted),
    remark: row.remark || undefined,
    adjustedBy: row.adjusted_by || undefined,
    adjustedAt: row.adjusted_at || undefined,
    createdAt: row.created_at,
  };
}

export function rowToCostSettlement(row: any) {
  return {
    id: row.id,
    salesUnitId: row.sales_unit_id,
    yearMonth: row.year_month,
    estimatedAmount: row.estimated_amount || 0,
    actualAmount: row.actual_amount ?? undefined,
    isAdjusted: Boolean(row.is_adjusted),
    remark: row.remark || undefined,
    adjustedBy: row.adjusted_by || undefined,
    adjustedAt: row.adjusted_at || undefined,
    createdAt: row.created_at,
  };
}

export function rowToUnitProductSettlement(row: any) {
  return {
    id: row.id,
    salesUnitId: row.sales_unit_id,
    productId: row.product_id,
    settlementType: (row.settlement_type || "percentage") as "percentage" | "fixed",
    settlementRate: row.settlement_rate ?? 100,
    settlementAmount: row.settlement_amount || 0,
    effectiveFrom: row.effective_from || "",
    effectiveTo: row.effective_to || "",
    rewardAmount: row.reward_amount || 0,
    rewardFrom: row.reward_from || "",
    rewardTo: row.reward_to || "",
    excludeFromTeamMgmt: Boolean(row.exclude_from_team_mgmt),
    excludeFromPerformance: Boolean(row.exclude_from_performance),
    note: row.note || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at || undefined,
  };
}

function parseJsonArray(raw: any, fallback: any[] = []) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function rowToTeamMgmtCommissionRule(row: any) {
  const managers = parseJsonArray(row.managers_json).map((m: any) => ({
    personnelId: String(m.personnelId || m.personnel_id || ""),
    weight: Number(m.weight) || 0,
  })).filter((m: any) => m.personnelId);
  const tiers = parseJsonArray(row.tiers_json).map((t: any) => ({
    minCompletionPercent: Number(t.minCompletionPercent ?? t.min_completion_percent) || 0,
    commissionRatePercent: Number(t.commissionRatePercent ?? t.commission_rate_percent) || 0,
  }));
  return {
    id: row.id,
    salesUnitId: row.sales_unit_id,
    managers,
    tiers,
    note: row.note || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at || undefined,
  };
}

/** 个人提成可选梯度 JSON 列 */
export function serializePersonalCommissionTiersJson(tiers: unknown): string {
  if (!Array.isArray(tiers) || tiers.length === 0) return "";
  const list = tiers
    .map((t: any) => ({
      minSalesAmount: Math.max(0, Number(t?.minSalesAmount) || 0),
      ratePercent: Math.max(0, Number(t?.ratePercent) || 0),
    }))
    .sort((a, b) => a.minSalesAmount - b.minSalesAmount);
  return list.length > 0 ? JSON.stringify(list) : "";
}

function parsePersonalCommissionTiersJson(raw: unknown) {
  const arr = Array.isArray(raw)
    ? raw
    : parseJsonArray(typeof raw === "string" ? raw : "");
  return arr
    .map((t: any) => ({
      minSalesAmount: Math.max(0, Number(t?.minSalesAmount) || 0),
      ratePercent: Math.max(0, Number(t?.ratePercent) || 0),
    }))
    .sort((a: any, b: any) => a.minSalesAmount - b.minSalesAmount);
}

export function rowToProductPersonCommission(row: any) {
  return {
    id: row.id,
    salesUnitId: row.sales_unit_id,
    productId: row.product_id,
    personnelId: row.personnel_id,
    managementCommissionRate: row.management_commission_rate || 0,
    managementCommissionThreshold: row.management_commission_threshold || 0,
    managementCommissionCondition: row.management_commission_condition || "",
    personalCommissionType: (row.personal_commission_type === "fixed" ? "fixed" : "percentage") as
      | "percentage"
      | "fixed",
    personalCommissionRate: row.personal_commission_rate || 0,
    personalCommissionAmount: row.personal_commission_amount || 0,
    personalCommissionThreshold: row.personal_commission_threshold || 0,
    personalCommissionTiers: parsePersonalCommissionTiersJson(row.personal_commission_tiers),
    personalCommissionCondition: row.personal_commission_condition || "",
    internalSalesCommissionType: (row.internal_sales_commission_type === "fixed" ? "fixed" : "percentage") as
      | "percentage"
      | "fixed",
    internalSalesCommissionRate: row.internal_sales_commission_rate || 0,
    internalSalesCommissionAmount: row.internal_sales_commission_amount || 0,
    internalSalesCommissionThreshold: row.internal_sales_commission_threshold || 0,
    internalSalesCommissionCondition: row.internal_sales_commission_condition || "",
    internalSalesCommissionRecipientId: row.internal_sales_commission_recipient_id || "",
    rewardAmount: row.reward_amount || 0,
    rewardFrom: row.reward_from || "",
    rewardTo: row.reward_to || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at || undefined,
  };
}

export function rowToCostChangeLog(row: any) {
  return {
    id: row.id,
    costRecordId: row.cost_record_id,
    action: row.action,
    reason: row.reason || "",
    operator: row.operator || "",
    operatorId: row.operator_id || "",
    timestamp: row.timestamp,
    summary: row.summary || "",
    costRecordRemark: row.cost_record_remark || undefined,
  };
}

export function rowToNotification(row: any) {
  return {
    id: row.id,
    type: row.type || "cost_change",
    title: row.title || "",
    message: row.message || "",
    timestamp: row.timestamp,
    read: Boolean(row.read),
  };
}

export function rowToMonthlyAdjustment(row: any) {
  return {
    id: row.id,
    personnelId: row.personnel_id,
    yearMonth: row.year_month,
    leaveDays: row.leave_days || 0,
    otherBonus: row.other_bonus || 0,
    otherDeduction: row.other_deduction || 0,
    note: row.note || "",
    createdAt: row.created_at,
    createdBy: row.created_by || undefined,
  };
}

export function rowToPayrollMonthEntry(row: any) {
  return {
    id: row.id,
    yearMonth: row.year_month,
    personnelId: row.personnel_id,
    entry: parseJsonField(row.entry_json, {}),
    updatedBy: row.updated_by || "",
    updatedById: row.updated_by_id || "",
    updatedAt: row.updated_at || "",
    uploadedAt: row.uploaded_at || "",
  };
}

export function rowToPayrollMonthScope(row: any) {
  return {
    yearMonth: row.year_month,
    unitIds: parseJsonField(row.unit_ids_json, []),
    updatedBy: row.updated_by || "",
    updatedById: row.updated_by_id || "",
    updatedAt: row.updated_at || "",
    uploadedAt: row.uploaded_at || "",
  };
}

export function rowToCommissionOrderAdjScope(row: any) {
  return {
    id: row.id,
    yearMonth: row.year_month,
    personnelId: row.personnel_id,
    unitId: row.unit_id,
    adjustments: parseJsonField(row.adj_json, {}),
    updatedBy: row.updated_by || "",
    updatedById: row.updated_by_id || "",
    updatedAt: row.updated_at || "",
    uploadedAt: row.uploaded_at || "",
  };
}

export function rowToPayrollUnitScoreRule(row: any) {
  return {
    unitId: row.unit_id,
    items: parseJsonField(row.items_json, []),
    updatedBy: row.updated_by || "",
    updatedById: row.updated_by_id || "",
    updatedAt: row.updated_at || "",
    uploadedAt: row.uploaded_at || "",
  };
}

export function rowToActivityCostRule(row: any) {
  return {
    activityName: row.activity_name || "",
    costType: row.cost_type === "percentage" ? "percentage" : "fixed",
    costValue: Number(row.cost_value) || 0,
    startDate: String(row.start_date || "").trim().slice(0, 10),
    endDate: String(row.end_date || "").trim().slice(0, 10),
    updatedBy: row.updated_by || "",
    updatedById: row.updated_by_id || "",
    updatedAt: row.updated_at || "",
  };
}

export function rowToPerformanceTarget(row: any) {
  return {
    id: row.id,
    salesUnitId: row.sales_unit_id,
    yearMonth: row.year_month,
    personnelId: row.personnel_id || "",
    targetAmount: row.target_amount || 0,
    note: row.note || "",
    createdAt: row.created_at,
    createdBy: row.created_by || undefined,
  };
}

export function rowToPositionGroupLabel(row: any) {
  return {
    id: row.id,
    keyword: row.keyword,
    label: row.label,
    color: row.color || "gray",
    description: row.description || undefined,
    createdAt: row.created_at,
  };
}

export function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
}

export function parseJsonField(value: any, fallback: any) {
  if (value == null || value === "") return fallback;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
