import express from "express";
import cors from "cors";
import path from "path";
import { getDb, getDbOpenError, getSchemaStepWarnings } from "./db";
import authRoutes from "./routes/auth";
import userRoutes from "./routes/users";
import salesUnitRoutes from "./routes/salesUnits";
import personnelRoutes from "./routes/personnel";
import productRoutes from "./routes/products";
import salesRecordRoutes from "./routes/salesRecords";
import costRecordRoutes from "./routes/costRecords";
import migrateRoutes from "./routes/migrate";
import battleReportRoutes from "./routes/battleReport";
import syncOrdersRoutes from "./routes/syncOrders";
import hrProfilesRoutes from "./routes/hrProfiles";
import laborCompaniesRoutes from "./routes/laborCompanies";
import extraRoutes from "./routes/extra";
import financeNoticeRoutes from "./routes/financeNotice";
import payrollEntriesRoutes from "./routes/payrollEntries";
import payrollUnitScoreRulesRoutes from "./routes/payrollUnitScoreRules";
import commissionOrderAdjRoutes from "./routes/commissionOrderAdj";
import activityCostRulesRoutes from "./routes/activityCostRules";
import warzoneComplaintsRoutes from "./routes/warzoneComplaints";
import { startFinanceNoticeScheduler, migrateFinanceNoticeTextColumn } from "./services/financeNotice";

const app = express();
const PORT = process.env.PORT || 3001;

/** JSON 输出时把 BigInt 转成字符串，避免序列化失败 */
function sanitizeBigInts(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map((item) => sanitizeBigInts(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeBigInts(v);
    }
    return out;
  }
  return value;
}

// ===================== 中间件 =====================
app.use(cors({
  origin: true, // 允许所有来源（生产环境应限制为前端域名）
  credentials: true,
}));
app.use(express.json({ limit: "50mb" }));

app.use((req, res, next) => {
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => originalJson(sanitizeBigInts(body))) as typeof res.json;
  next();
});

// 请求日志
app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// ===================== API 路由 =====================
app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/sales-units", salesUnitRoutes);
app.use("/api/personnel", personnelRoutes);
app.use("/api/hr-profiles", hrProfilesRoutes);
app.use("/api/labor-companies", laborCompaniesRoutes);
app.use("/api/products", productRoutes);
app.use("/api/sales-records", salesRecordRoutes);
app.use("/api/cost-records", costRecordRoutes);
app.use("/api/migrate", migrateRoutes);

// 健康检查与占位接口需在 /api 通配路由之前注册，避免被 extra 的鉴权中间件拦截
app.get("/api/health", (_req, res) => {
  const dbError = getDbOpenError();
  const warnings = getSchemaStepWarnings();
  if (dbError) {
    return res.status(503).json({
      status: "degraded",
      timestamp: new Date().toISOString(),
      bigintSafe: true,
      dbError,
      schemaWarnings: warnings,
    });
  }
  res.json({
    status: warnings.length ? "ok_with_warnings" : "ok",
    timestamp: new Date().toISOString(),
    bigintSafe: true,
    schemaWarnings: warnings,
  });
});

// 外部订单同步（X-API-Key，写入销售记录）
app.use("/api", syncOrdersRoutes);

// 单位战报（钉钉推送用，X-API-Key，无需登录）
app.use("/api", battleReportRoutes);

// 战区投诉（含公开提交；须在 financeNotice/payroll/extra 等 /api 通配鉴权之前）
app.use("/api/warzone-complaints", warzoneComplaintsRoutes);

app.use("/api", financeNoticeRoutes);

app.use("/api", payrollEntriesRoutes);

app.use("/api", payrollUnitScoreRulesRoutes);

app.use("/api", commissionOrderAdjRoutes);

app.use("/api", activityCostRulesRoutes);

app.use("/api", extraRoutes);

// ===================== 静态文件服务（生产环境） =====================
// 优先从 dist（vite 构建输出）提供静态文件
const publicDir = path.join(__dirname, "..", "..", "dist");
app.use(express.static(publicDir));

// SPA 回退：非 API 路由返回 index.html
app.get("*", (req, res, next) => {
  if (req.url.startsWith("/api/")) {
    return next();
  }
  res.sendFile(path.join(publicDir, "index.html"), (err) => {
    if (err) {
      // 开发环境下 dist 可能不存在，返回提示
      res.status(404).json({
        message: "前端构建产物未找到。请先运行 npm run build。",
        publicDir,
      });
    }
  });
});

// ===================== 错误处理 =====================
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("[ERROR]", err);
  res.status(err.status || 500).json({ error: err.message || "服务器内部错误" });
});

// ===================== 启动 =====================
// 先监听端口，再初始化数据库：迁移/清洗失败不得导致进程退出、pm2 无限重启。
const server = app.listen(Number(PORT), "0.0.0.0", () => {
  console.log(`\n========================================`);
  console.log(`  柜柜战区管理系统后端已启动`);
  console.log(`  API: http://localhost:${PORT}/api`);
  console.log(`  健康检查: http://localhost:${PORT}/api/health`);
  console.log(`  数据库: ${path.join(__dirname, "..", "data", "database.db")}`);
  console.log(`========================================\n`);
});

try {
  getDb();
} catch (err) {
  console.error("[boot] 数据库打开失败，HTTP 仍保持监听", err);
}

try {
  migrateFinanceNoticeTextColumn();
} catch (err) {
  console.error("[boot] 财务通知字段迁移失败（已跳过）", err);
}

try {
  startFinanceNoticeScheduler();
} catch (err) {
  console.error("[boot] 财务通知定时任务启动失败（已跳过）", err);
}

function logUncaught(kind: string, err: unknown) {
  console.error(`[${kind}] 已捕获，不退出进程`, err);
}

process.on("uncaughtException", (err) => logUncaught("uncaughtException", err));
process.on("unhandledRejection", (err) => logUncaught("unhandledRejection", err));

server.on("error", (err) => {
  console.error("[boot] HTTP 监听失败", err);
});
