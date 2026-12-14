export const API_BASE = import.meta.env.VITE_API_BASE || (import.meta.env.BASE_URL + "api");

const TOKEN_KEY = "pm_token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function removeToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

async function apiRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const raw = await res.text();
  let data: any = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    throw new Error(raw?.slice(0, 200) || `请求失败 (${res.status})`);
  }

  if (res.status === 401) {
    const isLoginRequest = path.includes("/auth/login");
    if (!isLoginRequest) {
      removeToken();
      const loginPath = import.meta.env.BASE_URL + "login";
      if (window.location.pathname !== loginPath) {
        window.location.href = loginPath;
      }
      throw new Error("登录已过期，请重新登录");
    }
    throw new Error(data?.error || data?.message || "用户名或密码错误");
  }

  if (!res.ok) throw new Error(data?.error || data?.message || `请求失败 (${res.status})`);
  return data as T;
}

export const api = {
  get: <T>(path: string) => apiRequest<T>("GET", path),
  post: <T>(path: string, body?: unknown) => apiRequest<T>("POST", path, body),
  put: <T>(path: string, body?: unknown) => apiRequest<T>("PUT", path, body),
  delete: <T>(path: string) => apiRequest<T>("DELETE", path),
};

export interface AuthUser {
  id: string;
  username: string;
  name: string;
  role: string;
  managedUnitIds: string[];
  permissions?: import("@/config/modules").UserPermissions;
}

export interface LoginResponse {
  token: string;
  user: AuthUser;
}

export const authApi = {
  login: (username: string, password: string) =>
    api.post<LoginResponse>("/auth/login", { username, password }),
  me: () => api.get<AuthUser>("/auth/me"),
  changePassword: (oldPassword: string, newPassword: string) =>
    api.put("/auth/password", { oldPassword, newPassword }),
};

export interface UserItem {
  id: string;
  username: string;
  name: string;
  role: string;
  managedUnitIds: string[];
  permissions?: import("@/config/modules").UserPermissions;
  createdAt: string;
}

export const usersApi = {
  list: () => api.get<UserItem[]>("/users"),
  create: (data: {
    username: string;
    password: string;
    name: string;
    role: string;
    managedUnitIds: string[];
    permissions: import("@/config/modules").UserPermissions;
  }) => api.post<UserItem>("/users", data),
  update: (
    id: string,
    data: Partial<{
      username: string;
      password: string;
      name: string;
      role: string;
      managedUnitIds: string[];
      permissions: import("@/config/modules").UserPermissions;
    }>
  ) => api.put(`/users/${id}`, data),
  delete: (id: string) => api.delete(`/users/${id}`),
};

export const salesUnitsApi = {
  list: () => api.get<any[]>("/sales-units"),
  create: (data: any) => api.post<any>("/sales-units", data),
  update: (id: string, data: any) => api.put<any>(`/sales-units/${id}`, data),
  delete: (id: string) => api.delete(`/sales-units/${id}`),
};

export const personnelApi = {
  list: () => api.get<any[]>("/personnel"),
  create: (data: any) => api.post<any>("/personnel", data),
  update: (id: string, data: any) => api.put<any>(`/personnel/${id}`, data),
  delete: (id: string) => api.delete(`/personnel/${id}`),
  merge: (data: { keepId: string; removeId: string }) =>
    api.post<{
      personnel: import("@/types").Personnel
      productPersonCommissions: import("@/types").ProductPersonCommission[]
      message: string
      stats: {
        sales: number
        commissionsMoved: number
        commissionsDropped: number
        adjustmentsMoved: number
        adjustmentsDropped: number
        targetsMoved: number
        targetsDropped: number
        hrRelinked: number
        hrDropped: number
        fieldsFilled: string[]
        teamRulesUpdated: number
      }
    }>("/personnel/merge", data),
  enableDistribution: (
    id: string,
    data: {
      highCommissionFrom: string
      resignDate?: string | null
      distributionPersonalRate?: number | null
      distributionInternalSalesRate?: number | null
    },
  ) =>
    api.post<{
      personnel: import("@/types").Personnel
      productPersonCommissions: import("@/types").ProductPersonCommission[]
    }>(`/personnel/${id}/enable-distribution`, data),
  transfer: (
    id: string,
    data: { salesUnitId: string; effectiveDate: string; remark?: string },
  ) =>
    api.post<import("@/types").Personnel>(`/personnel/${id}/transfer`, data),
  adjustPay: (
    id: string,
    data: {
      effectiveDate: string
      salary?: Partial<import("@/types").SalaryStructure>
      socialInsurance?: number
      housingFund?: number
      socialInsurancePersonal?: number
      housingFundPersonal?: number
      remark?: string
    },
  ) =>
    api.post<import("@/types").Personnel>(`/personnel/${id}/adjust-pay`, data),
  deleteAssignment: (personnelId: string, assignmentId: string) =>
    api.delete<import("@/types").Personnel>(
      `/personnel/${personnelId}/assignments/${assignmentId}`,
    ),
  updateAssignment: (
    personnelId: string,
    assignmentId: string,
    data: {
      salesUnitId: string;
      startDate: string;
      endDate?: string | null;
      remark?: string;
    },
  ) =>
    api.put<import("@/types").Personnel>(
      `/personnel/${personnelId}/assignments/${assignmentId}`,
      data,
    ),
  reconcileUnitData: () =>
    api.post<{
      message: string;
      overlapFixed: number;
      assignmentsDeleted: number;
      assignmentFixed: number;
      totalFixed: number;
      remainingIssues: string[];
    }>("/personnel/reconcile-unit-data", {}),
  unitDiagnosis: (params?: {
    name?: string;
    yearMonth?: string;
    onlyIssues?: boolean;
  }) => {
    const q = new URLSearchParams();
    if (params?.name) q.set("name", params.name);
    if (params?.yearMonth) q.set("yearMonth", params.yearMonth);
    if (params?.onlyIssues === false) q.set("onlyIssues", "0");
    const suffix = q.toString() ? `?${q.toString()}` : "";
    return api.get<{
      yearMonth: string;
      items: Array<{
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
      }>;
    }>(`/personnel/unit-diagnosis${suffix}`);
  },
};

export const hrProfilesApi = {
  list: () => api.get<import("@/types").HrProfile[]>("/hr-profiles"),
  reminders: () => api.get<import("@/types").HrReminders>("/hr-profiles/reminders"),
  logs: (limit = 100) =>
    api.get<import("@/types").HrProfileLog[]>(`/hr-profiles/logs?limit=${limit}`),
  profileLogs: (id: string) =>
    api.get<import("@/types").HrProfileLog[]>(`/hr-profiles/${id}/logs`),
  create: (data: Partial<import("@/types").HrProfile> & { personnelId: string }) =>
    api.post<import("@/types").HrProfile>("/hr-profiles", data),
  update: (id: string, data: Partial<import("@/types").HrProfile>) =>
    api.put<import("@/types").HrProfile>(`/hr-profiles/${id}`, data),
  delete: (id: string) => api.delete(`/hr-profiles/${id}`),
  batchDelete: (ids: string[]) =>
    api.post<{ deleted: number }>("/hr-profiles/batch-delete", { ids }),
  importRows: (
    rows: Record<string, unknown>[],
    options?: {
      laborCompanyId?: string;
      laborCompanyName?: string;
      preferSelectedLaborCompany?: boolean;
      autoCreateLaborCompany?: boolean;
      forceStatus?: "active" | "inactive" | "";
    },
  ) =>
    api.post<{
      success: number;
      failed: number;
      errors: Array<{ row: number; name: string; reason: string }>;
    }>("/hr-profiles/import", { rows, options }),
  uploadDocument: (
    id: string,
    data: { fileName: string; contentBase64: string; mimeType?: string },
  ) => api.post<import("@/types").HrProfile>(`/hr-profiles/${id}/documents`, data),
  deleteDocument: (id: string, docId: string) =>
    api.delete<import("@/types").HrProfile>(`/hr-profiles/${id}/documents/${docId}`),
  downloadDocumentUrl: (id: string, docId: string) =>
    `${API_BASE}/hr-profiles/${id}/documents/${docId}`,
};

export const laborCompaniesApi = {
  list: () => api.get<import("@/types").LaborCompany[]>("/labor-companies"),
  create: (data: { name: string; remark?: string }) =>
    api.post<import("@/types").LaborCompany>("/labor-companies", data),
  update: (id: string, data: { name?: string; remark?: string }) =>
    api.put<import("@/types").LaborCompany>(`/labor-companies/${id}`, data),
  delete: (id: string) => api.delete(`/labor-companies/${id}`),
};

export const productsApi = {
  list: () => api.get<any[]>("/products"),
  create: (data: any) => api.post<any>("/products", data),
  ensure: (data: any) => api.post<any>("/products/ensure", data),
  update: (id: string, data: any) => api.put<any>(`/products/${id}`, data),
  delete: (id: string) => api.delete(`/products/${id}`),
  merge: (data: { keepId: string; removeIds: string[] }) =>
    api.post<{
      product: import("@/types").Product
      message: string
      stats: import("@/lib/productMerge").ProductMergeStats
    }>("/products/merge", data),
};

export type ActivityCostRulePayload = {
  activityName: string
  costType: 'fixed' | 'percentage'
  costValue: number
  startDate?: string
  endDate?: string
  audit?: {
    updatedBy: string
    updatedById: string
    updatedAt: string
  } | null
}

export type WarzoneComplaintItem = {
  id: string;
  targetType: number;
  targetDeptId: string | null;
  targetDeptName: string;
  targetUserId: string | null;
  targetUserName: string;
  content: string;
  images: string[];
  complainant: string;
  status: number;
  createTime: string;
  updateTime: string;
  sourceId?: string | null;
};

export const warzoneComplaintsApi = {
  list: (params?: { page?: number; pageSize?: number; status?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set("page", String(params.page));
    if (params?.pageSize) qs.set("pageSize", String(params.pageSize));
    if (params?.status !== undefined && params.status !== "") qs.set("status", params.status);
    if (params?.q) qs.set("q", params.q);
    const suffix = qs.toString() ? `?${qs}` : "";
    return api.get<{
      success: boolean;
      total: number;
      page: number;
      pageSize: number;
      list: WarzoneComplaintItem[];
    }>(`/warzone-complaints${suffix}`);
  },
  setStatus: (id: string, status: number) =>
    api.post<{ success: boolean; item: WarzoneComplaintItem }>(
      `/warzone-complaints/${encodeURIComponent(id)}/status`,
      { status },
    ),
};

export const activityCostRulesApi = {
  list: () => api.get<{ rules: ActivityCostRulePayload[] }>('/activity-cost-rules'),
  save: (data: {
    activityName: string
    costType: 'fixed' | 'percentage'
    costValue: number
    startDate: string
    endDate: string
  }) => api.put<ActivityCostRulePayload>('/activity-cost-rules', data),
  remove: (activityName: string) =>
    api.delete<{ ok: boolean; activityName: string }>(
      `/activity-cost-rules/${encodeURIComponent(activityName)}`,
    ),
};

export type SyncOrdersRefreshResult = {
  success: boolean;
  message: string;
  added?: number;
  updated?: number;
  skipped?: number;
  sourceUrl?: string;
  errors?: string[];
};

export type SyncOrderFailuresRetryResult = {
  success: boolean;
  message: string;
  attempted?: number;
  added?: number;
  updated?: number;
  stillFailed?: number;
  cleared?: number;
  remaining?: number;
  scanned?: number;
  retryCap?: number;
  errors?: string[];
};

export const syncOrdersApi = {
  listFailures: (params?: { limit?: number; offset?: number }) => {
    const query = new URLSearchParams();
    if (params?.limit != null) query.set("limit", String(params.limit));
    if (params?.offset != null) query.set("offset", String(params.offset));
    const qs = query.toString();
    return api.get<{ success: boolean; total: number; items: import("@/types").SyncOrderFailure[] }>(
      `/sync-orders/failures${qs ? `?${qs}` : ""}`,
    );
  },
  /** 登录用户主动从生态圈拉取并写入（需销售记录编辑权；服务端读 SYNC_SOURCE_URL） */
  refreshFromSource: () =>
    api.post<SyncOrdersRefreshResult>("/sync-orders/refresh"),
  /** 一键重试失败记录（用留档 payload 再入库） */
  retryFailures: () =>
    api.post<SyncOrderFailuresRetryResult>("/sync-orders/failures/retry"),
};

export const salesRecordsApi = {
  list: (params?: { salesUnitId?: string; personnelId?: string }) => {
    const query = new URLSearchParams();
    if (params?.salesUnitId) query.set("salesUnitId", params.salesUnitId);
    if (params?.personnelId) query.set("personnelId", params.personnelId);
    const qs = query.toString();
    return api.get<any[]>(`/sales-records${qs ? `?${qs}` : ""}`);
  },
  create: (data: any) => api.post<any>("/sales-records", data),
  update: (id: string, data: any) => api.put<any>(`/sales-records/${id}`, data),
  delete: (id: string) => api.delete(`/sales-records/${id}`),
  listSimilarityDismissals: () =>
    api.get<string[]>("/sales-records/similarity-dismissals"),
  confirmNotSimilar: (fingerprint: string) =>
    api.post<{ fingerprint: string }>("/sales-records/similarity-dismissals", {
      fingerprint,
    }),
  revokeNotSimilar: (fingerprint: string) =>
    api.delete(
      `/sales-records/similarity-dismissals/${encodeURIComponent(fingerprint)}`,
    ),
};

export const costRecordsApi = {
  list: (params?: { salesUnitId?: string }) => {
    const query = new URLSearchParams();
    if (params?.salesUnitId) query.set("salesUnitId", params.salesUnitId);
    const qs = query.toString();
    return api.get<any[]>(`/cost-records${qs ? `?${qs}` : ""}`);
  },
  create: (data: any) => api.post<any>("/cost-records", data),
  update: (id: string, data: any) => api.put<any>(`/cost-records/${id}`, data),
  delete: (id: string) => api.delete(`/cost-records/${id}`),
};

export const incomeRecordsApi = {
  list: () => api.get<any[]>("/income-records"),
  create: (data: any) => api.post<any>("/income-records", data),
  update: (id: string, data: any) => api.put<any>(`/income-records/${id}`, data),
  delete: (id: string) => api.delete(`/income-records/${id}`),
};

export const revenueSettlementsApi = {
  list: () => api.get<any[]>("/revenue-settlements"),
  upsert: (data: any) => api.post<any>("/revenue-settlements/upsert", data),
  delete: (id: string) => api.delete(`/revenue-settlements/${id}`),
};

export const costSettlementsApi = {
  list: () => api.get<any[]>("/cost-settlements"),
  upsert: (data: any) => api.post<any>("/cost-settlements/upsert", data),
  delete: (id: string) => api.delete(`/cost-settlements/${id}`),
};

export const unitProductSettlementsApi = {
  list: () => api.get<any[]>("/unit-product-settlements"),
  upsert: (data: any) => api.post<any>("/unit-product-settlements/upsert", data),
  batch: (items: any[]) => api.post<any[]>("/unit-product-settlements/batch", items),
  delete: (id: string) => api.delete(`/unit-product-settlements/${id}`),
};

export const productPersonCommissionsApi = {
  list: () => api.get<any[]>("/product-person-commissions"),
  upsert: (data: any) => api.post<any>("/product-person-commissions/upsert", data),
  batch: (items: any[]) => api.post<any[]>("/product-person-commissions/batch", items),
  delete: (id: string) => api.delete(`/product-person-commissions/${id}`),
};

export const costChangeLogsApi = {
  list: () => api.get<any[]>("/cost-change-logs"),
  create: (data: any) => api.post<any>("/cost-change-logs", data),
};

export const notificationsApi = {
  list: () => api.get<any[]>("/notifications"),
  create: (data: any) => api.post<any>("/notifications", data),
  markRead: (id: string) => api.put<any>(`/notifications/${id}/read`),
  markAllRead: () => api.put<any>("/notifications/read-all"),
};

export const monthlyAdjustmentsApi = {
  list: () => api.get<any[]>("/monthly-adjustments"),
  upsert: (data: any) => api.post<any>("/monthly-adjustments/upsert", data),
  delete: (id: string) => api.delete(`/monthly-adjustments/${id}`),
};

export type PayrollEntryAudit = {
  updatedBy: string
  updatedById: string
  updatedAt: string
  uploadedAt: string
}

export type PayrollEntriesMonthPayload = {
  yearMonth: string
  scopeUnitIds: string[]
  entries: Record<string, any>
  audits: Record<string, PayrollEntryAudit>
  scopeAudit: PayrollEntryAudit | null
  summary: {
    entryCount: number
    updatedBy: string
    updatedAt: string
    uploadedAt: string
  }
}

export const payrollEntriesApi = {
  getMonth: (yearMonth: string) =>
    api.get<PayrollEntriesMonthPayload>(
      `/payroll-entries?yearMonth=${encodeURIComponent(yearMonth)}`,
    ),
  saveMonth: (data: {
    yearMonth: string
    entries: Record<string, unknown>
    scopeUnitIds?: string[]
  }) => api.put<PayrollEntriesMonthPayload>('/payroll-entries', data),
};

export type PayrollUnitScoreRuleAudit = {
  updatedBy: string
  updatedById: string
  updatedAt: string
  uploadedAt: string
}

export type PayrollUnitScoreRulePayload = {
  unitId: string
  items: Array<{ id: string; name: string; maxScore: number }>
  audit: PayrollUnitScoreRuleAudit | null
  rules: Array<{
    unitId: string
    items: Array<{ id: string; name: string; maxScore: number }>
    audit: PayrollUnitScoreRuleAudit | null
  }>
}

export const payrollUnitScoreRulesApi = {
  get: (unitId?: string) =>
    api.get<PayrollUnitScoreRulePayload>(
      unitId
        ? `/payroll-unit-score-rules?unitId=${encodeURIComponent(unitId)}`
        : '/payroll-unit-score-rules',
    ),
  save: (data: {
    unitId: string
    items: Array<{ id: string; name: string; maxScore: number }>
  }) => api.put<PayrollUnitScoreRulePayload>('/payroll-unit-score-rules', data),
};

export type CommissionOrderAdjAudit = {
  updatedBy: string
  updatedById: string
  updatedAt: string
  uploadedAt: string
}

export type CommissionOrderAdjScopePayload = {
  yearMonth: string
  personnelId: string
  unitId: string
  adjustments: Record<
    string,
    {
      salesAmountAdj: number
      rateAdjPct: number
      commissionAmountAdj: number
      note: string
    }
  >
  audit: CommissionOrderAdjAudit | null
}

export type CommissionOrderAdjPayload = CommissionOrderAdjScopePayload & {
  scopes: CommissionOrderAdjScopePayload[]
  summary: {
    scopeCount: number
    updatedBy: string
    updatedAt: string
    uploadedAt: string
  }
}

export const commissionOrderAdjApi = {
  getScope: (yearMonth: string, personnelId: string, unitId: string) =>
    api.get<CommissionOrderAdjPayload>(
      `/commission-order-adj?yearMonth=${encodeURIComponent(yearMonth)}`
        + `&personnelId=${encodeURIComponent(personnelId)}`
        + `&unitId=${encodeURIComponent(unitId)}`,
    ),
  getMonth: (yearMonth: string) =>
    api.get<CommissionOrderAdjPayload>(
      `/commission-order-adj?yearMonth=${encodeURIComponent(yearMonth)}`,
    ),
  saveScope: (data: {
    yearMonth: string
    personnelId: string
    unitId: string
    adjustments: Record<string, unknown>
  }) => api.put<CommissionOrderAdjPayload>('/commission-order-adj', data),
};

export const performanceTargetsApi = {
  list: () => api.get<any[]>("/performance-targets"),
  upsert: (data: any) => api.post<any>("/performance-targets/upsert", data),
  batch: (items: any[]) => api.post<any[]>("/performance-targets/batch", items),
  delete: (id: string) => api.delete(`/performance-targets/${id}`),
};

export const positionGroupLabelsApi = {
  list: () => api.get<any[]>("/position-group-labels"),
  create: (data: any) => api.post<any>("/position-group-labels", data),
  update: (id: string, data: any) => api.put<any>(`/position-group-labels/${id}`, data),
  delete: (id: string) => api.delete(`/position-group-labels/${id}`),
};

export const teamMgmtCommissionRulesApi = {
  list: () => api.get<any[]>("/team-mgmt-commission-rules"),
  upsert: (data: any) => api.post<any>("/team-mgmt-commission-rules/upsert", data),
  delete: (id: string) => api.delete(`/team-mgmt-commission-rules/${id}`),
};

export const financeNoticeApi = {
  get: () => api.get<import("@/types/financeNoticeTypes").FinanceNoticeResponse>("/finance-notice"),
  saveNotice: (noticeText: string) =>
    api.put<import("@/types/financeNoticeTypes").FinanceNoticeResponse>("/finance-notice", {
      section: "notice",
      noticeText,
    }),
  saveDuty: (dutyRoster: import("@/types/financeNoticeTypes").FinanceDutyRow[]) =>
    api.put<import("@/types/financeNoticeTypes").FinanceNoticeResponse>("/finance-notice", {
      section: "duty",
      dutyRoster,
    }),
  createPushTask: (
    data: import("@/types/financeNoticeTypes").CreateFinanceNoticePushTaskInput,
  ) =>
    api.post<
      import("@/types/financeNoticeTypes").FinanceNoticeResponse & {
        task: import("@/types/financeNoticeTypes").FinanceNoticePushTask;
      }
    >("/finance-notice/push-tasks", data),
  cancelPushTask: (taskId: string) =>
    api.delete<
      import("@/types/financeNoticeTypes").FinanceNoticeResponse & {
        task: import("@/types/financeNoticeTypes").FinanceNoticePushTask;
      }
    >(`/finance-notice/push-tasks/${taskId}`),
  schedule: (
    scheduledAt: string,
    options?: import("@/types/financeNoticeTypes").FinanceNoticePushOptions,
  ) =>
    api.post<import("@/types/financeNoticeTypes").FinanceNoticeResponse>(
      "/finance-notice/schedule",
      {
        scheduledAt,
        pushIncludeNotice: options?.pushIncludeNotice === true,
        pushIncludeDuty: options?.pushIncludeDuty === true,
      },
    ),
  cancelSchedule: () =>
    api.delete<import("@/types/financeNoticeTypes").FinanceNoticeResponse>(
      "/finance-notice/schedule",
    ),
  pushNow: (
    data?: import("@/types/financeNoticeTypes").FinanceNoticeContent &
      import("@/types/financeNoticeTypes").FinanceNoticePushOptions & {
        saveBeforePush?: boolean;
      },
  ) =>
    api.post<import("@/types/financeNoticeTypes").FinanceNoticeResponse>(
      "/finance-notice/push-now",
      data ?? {},
    ),
  getWebhookTargets: () =>
    api.get<import("@/types/financeNoticeTypes").FinanceNoticeWebhookMatchReport>(
      "/finance-notice/webhook-targets",
    ),
};

export const migrateApi = {
  migrate: (data: Record<string, any>) =>
    api.post<{ message: string; stats: any }>("/migrate", data),
};
