import { Router } from "express";
import { getDb, generateId } from "../db";
import { authMiddleware } from "../auth";
import { requireModuleEdit, requireModuleView } from "../middleware";

const router = Router();

const GG_TASK_BASE = "https://isales.santi.ren/gg-task-collaboration";

function rewriteImageUrl(url: string): string {
  const u = String(url || "").trim();
  if (!u) return u;
  if (u.startsWith("http://") || u.startsWith("https://")) return u;
  if (u.startsWith("/")) return `${GG_TASK_BASE}${u}`;
  return u;
}

function parseImages(raw: unknown): string[] {
  if (!raw) return [];
  try {
    const v = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(v)) return [];
    return v.filter((x) => typeof x === "string").map(rewriteImageUrl);
  } catch {
    return [];
  }
}

function rowToComplaint(row: any) {
  return {
    id: row.id,
    targetType: Number(row.target_type) || 1,
    targetDeptId: row.target_dept_id || null,
    targetDeptName: row.target_dept_name || "",
    targetUserId: row.target_user_id || null,
    targetUserName: row.target_user_name || "",
    content: row.content || "",
    images: parseImages(row.images),
    complainant: row.complainant || "",
    status: Number(row.status) || 0,
    createTime: row.create_time,
    updateTime: row.update_time,
    sourceId: row.source_id || null,
  };
}

/** 公开提交（无需登录）——协作系统填报页可直连 */
router.post("/public", (req, res) => {
  try {
    const body = req.body || {};
    const type = Number(body.targetType);
    if (type !== 1 && type !== 2) {
      return res.status(400).json({ error: "请选择投诉分仓或个人" });
    }
    const content = String(body.content || "").trim();
    if (!content) return res.status(400).json({ error: "请填写投诉说明" });
    if (content.length > 5000) return res.status(400).json({ error: "投诉说明过长" });
    const complainant = String(body.complainant || "").trim();
    if (!complainant) return res.status(400).json({ error: "请填写投诉人" });
    if (complainant.length > 50) return res.status(400).json({ error: "投诉人姓名过长" });

    const targetDeptId = body.targetDeptId != null ? String(body.targetDeptId) : "";
    const targetUserId = body.targetUserId != null ? String(body.targetUserId) : "";
    const targetDeptName = String(body.targetDeptName || "").trim();
    const targetUserName = String(body.targetUserName || "").trim();

    if (type === 1 && !targetDeptName && !targetDeptId) {
      return res.status(400).json({ error: "请选择投诉分仓" });
    }
    if (type === 2 && !targetUserName && !targetUserId) {
      return res.status(400).json({ error: "请选择被投诉人" });
    }

    const imageList = Array.isArray(body.images)
      ? body.images.filter((u: unknown) => typeof u === "string").slice(0, 9)
      : [];

    const id = generateId("wc");
    const now = new Date().toISOString();
    const db = getDb();
    db.prepare(`
      INSERT INTO warzone_complaints (
        id, target_type, target_dept_id, target_dept_name, target_user_id, target_user_name,
        content, images, complainant, status, create_time, update_time, source_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    `).run(
      id,
      type,
      targetDeptId || null,
      targetDeptName,
      targetUserId || null,
      targetUserName,
      content,
      imageList.length ? JSON.stringify(imageList) : null,
      complainant,
      now,
      now,
      body.sourceId ? String(body.sourceId) : null,
    );

    res.json({ success: true, id });
  } catch (err: any) {
    res.status(500).json({ error: err.message || "提交失败" });
  }
});

router.use(authMiddleware);

router.get("/", requireModuleView("warzone_complaints"), (req, res) => {
  const db = getDb();
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(50, Math.max(1, Number(req.query.pageSize || 20)));
  const status = String(req.query.status ?? "");
  const q = String(req.query.q || "").trim();

  const where: string[] = [];
  const params: any[] = [];
  if (status === "0" || status === "1") {
    where.push("status = ?");
    params.push(Number(status));
  }
  if (q) {
    where.push(
      "(content LIKE ? OR complainant LIKE ? OR target_dept_name LIKE ? OR target_user_name LIKE ?)",
    );
    const like = `%${q}%`;
    params.push(like, like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const totalRow = db.prepare(`SELECT COUNT(*) AS c FROM warzone_complaints ${whereSql}`).get(...params) as {
    c: number;
  };
  const total = Number(totalRow?.c || 0);
  const list = db
    .prepare(
      `SELECT * FROM warzone_complaints ${whereSql} ORDER BY create_time DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, (page - 1) * pageSize)
    .map(rowToComplaint);

  res.json({ success: true, total, page, pageSize, list });
});

router.post("/:id/status", requireModuleEdit("warzone_complaints"), (req, res) => {
  const id = String(req.params.id || "");
  const status = Number(req.body?.status);
  if (status !== 0 && status !== 1) {
    return res.status(400).json({ error: "无效状态" });
  }
  const db = getDb();
  const existing = db.prepare("SELECT id FROM warzone_complaints WHERE id = ?").get(id);
  if (!existing) return res.status(404).json({ error: "记录不存在" });
  const now = new Date().toISOString();
  db.prepare("UPDATE warzone_complaints SET status = ?, update_time = ? WHERE id = ?").run(
    status,
    now,
    id,
  );
  const row = db.prepare("SELECT * FROM warzone_complaints WHERE id = ?").get(id);
  res.json({ success: true, item: rowToComplaint(row) });
});

export default router;
