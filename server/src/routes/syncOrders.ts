import { createHash } from 'crypto'
import { Router, Request, Response } from 'express'
import {
  getDb,
  generateId,
  runInTransaction,
  rowToSalesRecord,
  findProductRowByNameOrAlias,
} from '../db'
import { resolveCostOverrideForNewSale } from '../lib/activityCost'
import { parsePerformanceSplitText } from '../lib/parsePerformanceSplit'
import { normalizeSaleDate } from '../lib/saleDate'
import { authMiddleware } from '../auth'
import {
  logSyncOrderFailure,
  listSyncOrderFailures,
  listAllSyncOrderFailuresForRetry,
  deleteSyncOrderFailuresByIds,
  rawOrderFromFailureRow,
  SYNC_FAILURE_RETRY_MAX,
  type SyncFailureSource,
} from '../lib/syncOrderFailures'
import {
  getVisibleUnitIds,
  isSalesRowVisible,
  requireModuleEdit,
  requireModuleView,
} from '../middleware'

const router = Router()

const API_KEY =
  process.env.SYNC_API_KEY ||
  process.env.BATTLE_REPORT_API_KEY ||
  'eco-sync-2026-secret'

type PlainObj = Record<string, unknown>

interface SyncOrderInput {
  orderId?: string
  customerName: string
  productName: string
  orderAmount: number
  totalAmount: number
  orderType: string
  salesUnitName: string
  salesPersonName: string
  saleDate: string
  activityName: string
  quantity?: number
  unitPrice?: number
  remark?: string
}

function hasValidSyncApiKey(req: Request): boolean {
  const key =
    req.header('X-API-Key') ||
    (typeof req.query.apiKey === 'string' ? req.query.apiKey : '') ||
    ''
  return key === API_KEY
}

function validateApiKey(req: Request, res: Response): boolean {
  if (!hasValidSyncApiKey(req)) {
    res.status(401).json({ success: false, message: 'API Key 无效' })
    return false
  }
  return true
}

function asStr(v: unknown): string {
  if (v == null) return ''
  return String(v).trim()
}

function asNum(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function pickField(raw: PlainObj, ...keys: string[]): unknown {
  for (const key of keys) {
    if (raw[key] != null && asStr(raw[key]) !== '') return raw[key]
  }
  // 也支持中文键
  return undefined
}

/**
 * 把外部订单归一化为内部结构
 * 支持英文字段 + 中文字段（客户姓名/购买产品/…）
 */
function normalizeOrder(raw: PlainObj): SyncOrderInput | null {
  const customerName = asStr(
    pickField(raw, 'customerName', 'customer_name', '客户姓名', '客户名称'),
  )
  const productName = asStr(
    pickField(raw, 'productName', 'product_name', '购买产品', '产品名称'),
  )
  const salesUnitName = asStr(
    pickField(raw, 'salesUnitName', 'sales_unit_name', '销售单位'),
  )
  const salesPersonName = asStr(
    pickField(raw, 'salesPersonName', 'sales_person_name', '销售人员', '销售员'),
  )
  const saleDate = normalizeSaleDate(
    asStr(pickField(raw, 'saleDate', 'sale_date', 'orderDate', 'order_date', '成交日期')),
  )
  const orderType = asStr(pickField(raw, 'orderType', 'order_type', '订单类型'))
  const activityName = asStr(
    pickField(raw, 'activityName', 'activity_name', '参加活动', '活动'),
  )
  const orderAmount = asNum(
    pickField(raw, 'orderAmount', 'order_amount', '订单金额'),
  )
  const totalAmount = asNum(
    pickField(raw, 'totalAmount', 'total_amount', '实收金额', '实收'),
  )
  const orderId = asStr(
    pickField(raw, 'orderId', 'order_id', 'externalOrderId', '订单号', '订单编号'),
  )

  if (!saleDate && !customerName && !productName) return null

  return {
    orderId: orderId || undefined,
    customerName,
    productName,
    orderAmount,
    totalAmount: totalAmount || orderAmount,
    orderType,
    salesUnitName,
    salesPersonName,
    saleDate: saleDate || new Date().toISOString().slice(0, 10),
    activityName,
    quantity: asNum(pickField(raw, 'quantity', '数量')) || 1,
    unitPrice: asNum(pickField(raw, 'unitPrice', 'unit_price', '单价')),
    remark: asStr(pickField(raw, 'remark', '备注')) || '外部同步',
  }
}

function buildExternalOrderId(order: SyncOrderInput): string {
  if (order.orderId) return order.orderId
  const fp = [
    order.customerName,
    order.productName,
    order.orderAmount.toFixed(2),
    order.totalAmount.toFixed(2),
    order.orderType,
    order.salesUnitName,
    order.salesPersonName,
    order.saleDate,
    order.activityName,
  ]
    .join('|')
    .toLowerCase()
  return 'auto_' + createHash('sha1').update(fp).digest('hex').slice(0, 16)
}

function findUnitId(db: ReturnType<typeof getDb>, name: string): string {
  if (!name) return ''
  const row = db
    .prepare('SELECT id FROM sales_units WHERE name = ? COLLATE NOCASE LIMIT 1')
    .get(name) as { id: string } | undefined
  return row?.id || ''
}

function findPersonnelId(
  db: ReturnType<typeof getDb>,
  name: string,
  unitId: string,
): string {
  const n = String(name || '').trim()
  if (!n) return ''
  if (unitId) {
    const inUnit = db
      .prepare(
        'SELECT id FROM personnel WHERE name = ? COLLATE NOCASE AND sales_unit_id = ? LIMIT 1',
      )
      .get(n, unitId) as { id: string } | undefined
    if (inUnit?.id) return inUnit.id
  }
  const row = db
    .prepare('SELECT id FROM personnel WHERE name = ? COLLATE NOCASE LIMIT 1')
    .get(n) as { id: string } | undefined
  return row?.id || ''
}

/**
 * 同步时销售人员不存在则自动建档（需已匹配到销售单位，否则无法满足 personnel.sales_unit_id 非空）。
 */
function findOrCreatePersonnelId(
  db: ReturnType<typeof getDb>,
  name: string,
  unitId: string,
  hireDate?: string,
): string {
  const n = String(name || '').trim()
  if (!n) return ''
  const existing = findPersonnelId(db, n, unitId)
  if (existing) return existing
  if (!unitId) return ''

  const unitOk = db
    .prepare('SELECT id FROM sales_units WHERE id = ? LIMIT 1')
    .get(unitId) as { id?: string } | undefined
  if (!unitOk?.id) return ''

  const id = generateId('per')
  const startDate =
    (hireDate && /^\d{4}-\d{2}-\d{2}/.test(hireDate) ? hireDate.slice(0, 10) : '')
    || new Date().toISOString().slice(0, 10)
  try {
    runInTransaction(() => {
      db.prepare(`
        INSERT INTO personnel (
          id, name, sales_unit_id, position, phone, email, salary,
          social_insurance, housing_fund, hire_date, resign_date, status
        ) VALUES (?, ?, ?, '', '', '', '{}', 0, 0, ?, NULL, 'active')
      `).run(id, n, unitId, startDate)
      db.prepare(`
        INSERT INTO personnel_unit_assignments (
          id, personnel_id, sales_unit_id, start_date, end_date, remark, created_at,
          operator, operator_id
        ) VALUES (?, ?, ?, ?, NULL, ?, datetime('now'), '', '')
      `).run(
        generateId('pua'),
        id,
        unitId,
        startDate,
        '生态圈同步自动建档',
      )
    })
    return id
  } catch {
    // 外键/唯一约束等失败时不阻断整单同步，回退为未匹配人员
    return findPersonnelId(db, n, unitId)
  }
}

function findOrCreateProductId(
  db: ReturnType<typeof getDb>,
  name: string,
  unitId: string,
): string {
  if (!name) return ''
  const existing = findProductRowByNameOrAlias(db, name) as { id: string } | null
  if (existing?.id) return existing.id

  const id = generateId('prod')
  const now = new Date().toISOString()
  db.prepare(`
    INSERT INTO products (
      id, name, category, sales_unit_id, unit_price,
      cost_type, unit_cost, cost_rate, description,
      commission_type, commission_rate, commission_amount, commission_note,
      settlement_type, settlement_rate, settlement_amount, settlement_note
    ) VALUES (?, ?, ?, ?, 0, 'percentage', 0, 0, ?, 'percentage', 0, 0, '', 'percentage', 0, 0, '')
  `).run(id, name, '', unitId || null, `同步自动建档 ${now}`)
  return id
}

function upsertSyncedOrder(order: SyncOrderInput): {
  action: 'added' | 'updated' | 'skipped'
  id: string
  skipReason?: string
  externalOrderId?: string
} {
  const db = getDb()
  const externalOrderId = buildExternalOrderId(order)

  const deleted = db
    .prepare(
      'SELECT external_order_id FROM deleted_synced_orders WHERE external_order_id = ? LIMIT 1',
    )
    .get(externalOrderId) as { external_order_id?: string } | undefined
  if (deleted?.external_order_id) {
    return {
      action: 'skipped',
      id: '',
      skipReason: '本系统已删除该同步单，拒绝再次写入（黑名单）',
      externalOrderId,
    }
  }

  const unitId = findUnitId(db, order.salesUnitName)
  const splitJson = parsePerformanceSplitText(
    order.salesPersonName,
    (name) => findUnitId(db, name),
    (name, uId) => findOrCreatePersonnelId(db, name, uId || unitId, order.saleDate),
  )
  let collaboratorsJson = ''
  let personnelId = ''
  let recordUnitId = unitId
  if (splitJson) {
    collaboratorsJson = splitJson
    try {
      const parsed = JSON.parse(splitJson) as {
        shares?: Array<{ personnelId?: string; salesUnitId?: string }>
      }
      const first = parsed.shares?.[0]
      if (first?.personnelId) personnelId = first.personnelId
      if (first?.salesUnitId) recordUnitId = first.salesUnitId
    } catch {
      // ignore
    }
  } else {
    // 单人：姓名建档；「单位·姓名」只取姓名，避免把整段建成人员名
    const rawPerson = String(order.salesPersonName || '').trim()
    if (rawPerson.includes('·')) {
      const maybeName = rawPerson.split('·').pop()?.trim() || ''
      if (maybeName) {
        personnelId = findOrCreatePersonnelId(db, maybeName, unitId, order.saleDate)
      }
      if (!personnelId) {
        personnelId = findPersonnelId(db, rawPerson, unitId)
      }
    } else {
      personnelId = findOrCreatePersonnelId(db, rawPerson, unitId, order.saleDate)
    }
  }
  const productId = findOrCreateProductId(db, order.productName, recordUnitId || unitId)
  const qty = order.quantity && order.quantity > 0 ? order.quantity : 1
  const unitPrice =
    order.unitPrice && order.unitPrice > 0
      ? order.unitPrice
      : qty > 0
        ? order.totalAmount / qty
        : order.totalAmount
  const syncedAt = new Date().toISOString()

  const existing = db
    .prepare(
      `SELECT id, collaborators, sales_unit_id, unit_override,
              activity_name, activity_override, cost_deduction_override
       FROM sales_records WHERE external_order_id = ? LIMIT 1`,
    )
    .get(externalOrderId) as {
      id: string
      collaborators?: string
      sales_unit_id?: string
      unit_override?: number
      activity_name?: string
      activity_override?: number
      cost_deduction_override?: number | null
    } | undefined

  // 同步未带分业绩时，保留库里已有的手工分业绩，避免整单被算回主责单位
  const collaboratorsToSave =
    collaboratorsJson
    || (existing?.collaborators ? String(existing.collaborators) : '')

  // 手工改过销售单位时保留，避免刷新同步冲回
  let unitIdToSave = recordUnitId || unitId
  let unitNameToSave = order.salesUnitName
  if (existing?.unit_override && existing.sales_unit_id) {
    unitIdToSave = existing.sales_unit_id
    const lockedUnit = db
      .prepare('SELECT name FROM sales_units WHERE id = ? LIMIT 1')
      .get(existing.sales_unit_id) as { name?: string } | undefined
    if (lockedUnit?.name) unitNameToSave = lockedUnit.name
  }

  // 手工改过参加活动时保留
  let activityToSave = order.activityName || ''
  if (existing?.activity_override) {
    activityToSave = String(existing.activity_name || '')
  }

  if (existing?.id) {
    const lockedCost =
      existing.cost_deduction_override != null
        ? Number(existing.cost_deduction_override)
        : null
    // 仅 >0 视为手工锁定；0 多为历史占位，同步时按当前活动规则重算
    const costDeductionOverride =
      lockedCost != null && lockedCost > 0
        ? lockedCost
        : resolveCostOverrideForNewSale({
          db,
          activityName: activityToSave,
          orderAmount: Number(order.totalAmount) || 0,
          saleDate: order.saleDate,
          explicitOverride: null,
        })
    db.prepare(`
      UPDATE sales_records SET
        sales_unit_id=?, personnel_id=?, product_id=?, quantity=?, unit_price=?,
        total_amount=?, sale_date=?, remark=?,
        synced=1, customer_name=?, sales_unit_name=?, sales_person_name=?,
        product_name=?, order_number=?, order_amount=?, order_type=?, activity_name=?,
        collaborators=?, cost_deduction_override=?
      WHERE id=?
    `).run(
      unitIdToSave,
      personnelId,
      productId,
      qty,
      unitPrice,
      order.totalAmount,
      order.saleDate,
      order.remark || '外部同步',
      order.customerName,
      unitNameToSave,
      order.salesPersonName,
      order.productName,
      externalOrderId,
      order.orderAmount,
      order.orderType,
      activityToSave,
      collaboratorsToSave,
      costDeductionOverride,
      existing.id,
    )
    return { action: 'updated', id: existing.id }
  }

  const id = generateId('sr')
  const costDeductionOverride = resolveCostOverrideForNewSale({
    db,
    activityName: order.activityName,
    orderAmount: Number(order.totalAmount) || 0,
    saleDate: order.saleDate,
    explicitOverride: null,
  })
  db.prepare(`
    INSERT INTO sales_records (
      id, sales_unit_id, personnel_id, product_id, quantity, unit_price, total_amount, sale_date, remark,
      synced, external_order_id, customer_name, sales_unit_name, sales_person_name, product_name, synced_at,
      order_number, product_module, order_amount, order_type, activity_name, collaborators,
      cost_deduction_override, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    recordUnitId || unitId,
    personnelId,
    productId,
    qty,
    unitPrice,
    order.totalAmount,
    order.saleDate,
    order.remark || '外部同步',
    externalOrderId,
    order.customerName,
    order.salesUnitName,
    order.salesPersonName,
    order.productName,
    syncedAt,
    externalOrderId,
    order.orderAmount,
    order.orderType,
    order.activityName,
    collaboratorsToSave,
    costDeductionOverride,
    new Date().toISOString(),
  )
  return { action: 'added', id }
}

function orderFailureFields(order: SyncOrderInput): {
  orderId?: string
  customerName?: string
  productName?: string
  salesUnitName?: string
  salesPersonName?: string
  saleDate?: string
} {
  return {
    orderId: order.orderId,
    customerName: order.customerName,
    productName: order.productName,
    salesUnitName: order.salesUnitName,
    salesPersonName: order.salesPersonName,
    saleDate: order.saleDate,
  }
}

function applySyncOrderBatch(
  list: PlainObj[],
  source: SyncFailureSource,
): { added: number; updated: number; skipped: number; errors: string[] } {
  let added = 0
  let updated = 0
  let skipped = 0
  const errors: string[] = []

  for (const raw of list) {
    try {
      const order = normalizeOrder(raw)
      if (!order) {
        skipped++
        const reason = '无法识别的订单字段（缺少客户/产品/成交日等有效信息）'
        errors.push(reason)
        logSyncOrderFailure({
          reason,
          code: 'invalid_fields',
          source,
          raw,
        })
        continue
      }
      if (!order.productName && !order.customerName) {
        skipped++
        const reason = '缺少客户姓名或购买产品'
        errors.push(reason)
        logSyncOrderFailure({
          reason,
          code: 'missing_required',
          source,
          raw,
          order: orderFailureFields(order),
        })
        continue
      }
      const result = upsertSyncedOrder(order)
      if (result.action === 'added') added++
      else if (result.action === 'updated') updated++
      else {
        skipped++
        if (result.skipReason) {
          errors.push(result.skipReason)
          logSyncOrderFailure({
            reason: result.skipReason,
            code: 'deleted_blocklist',
            source,
            raw,
            order: {
              ...orderFailureFields(order),
              orderId: result.externalOrderId || order.orderId,
            },
          })
        }
      }
    } catch (err) {
      skipped++
      const reason = err instanceof Error ? err.message : String(err)
      errors.push(reason)
      let orderFields: ReturnType<typeof orderFailureFields> | undefined
      try {
        const maybe = normalizeOrder(raw)
        if (maybe) orderFields = orderFailureFields(maybe)
      } catch {
        // ignore
      }
      logSyncOrderFailure({
        reason,
        code: 'db_error',
        source,
        raw,
        order: orderFields,
      })
    }
  }

  return { added, updated, skipped, errors }
}

function parseOrderList(body: unknown): PlainObj[] {
  if (Array.isArray(body)) return body as PlainObj[]
  if (body && typeof body === 'object') {
    const obj = body as PlainObj
    if (Array.isArray(obj.orders)) return obj.orders as PlainObj[]
    if (Array.isArray(obj.data)) return obj.data as PlainObj[]
    return [obj]
  }
  return []
}

/**
 * @description 外部项目推送/同步销售订单到业绩系统销售记录
 * @link POST /api/sync-orders  Header: X-API-Key
 *
 * 字段（中英均可）：
 * 客户姓名、购买产品、订单金额、实收金额、订单类型、销售单位、销售人员、成交日期、参加活动
 * 可选：orderId / 订单号（用于去重更新）
 */
router.post('/sync-orders', (req, res) => {
  if (!validateApiKey(req, res)) return

  const list = parseOrderList(req.body)
  if (!list.length) {
    res.status(400).json({ success: false, message: '订单数据为空' })
    return
  }

  const { added, updated, skipped, errors } = applySyncOrderBatch(list, 'push')

  res.json({
    success: true,
    message: `同步完成：新增 ${added} 笔，更新 ${updated} 笔，跳过 ${skipped} 笔`,
    added,
    updated,
    skipped,
    errors: errors.length ? errors : undefined,
  })
})

/**
 * @description 生态圈推送失败记录（本系统入库，供销售记录页查看）
 * @link GET /api/sync-orders/failures
 */
router.get(
  '/sync-orders/failures',
  authMiddleware,
  requireModuleView('sales_records'),
  (req, res) => {
    const limit = Number(req.query.limit)
    const offset = Number(req.query.offset)
    const { total, items } = listSyncOrderFailures({ limit, offset })
    res.json({ success: true, total, items })
  },
)

/**
 * @description 一键重试失败记录：用留档 payload/摘要再次 upsert，成功则删除失败行
 * @link POST /api/sync-orders/failures/retry
 */
router.post(
  '/sync-orders/failures/retry',
  authMiddleware,
  requireModuleEdit('sales_records'),
  (req, res) => {
    const rows = listAllSyncOrderFailuresForRetry(SYNC_FAILURE_RETRY_MAX)
    let attempted = 0
    let added = 0
    let updated = 0
    let stillFailed = 0
    let cleared = 0
    const successIds: string[] = []
    const errors: string[] = []

    for (const row of rows) {
      // 已删黑名单：重试无意义，保留记录
      if (row.failureCode === 'deleted_blocklist') {
        stillFailed++
        continue
      }
      const raw = rawOrderFromFailureRow(row)
      if (!raw) {
        stillFailed++
        errors.push(`${row.id}: 无可用订单数据可重试`)
        continue
      }
      attempted++
      try {
        const order = normalizeOrder(raw)
        if (!order || (!order.productName && !order.customerName)) {
          stillFailed++
          errors.push(`${row.externalOrderId || row.id}: 字段仍无法识别`)
          continue
        }
        const result = upsertSyncedOrder(order)
        if (result.action === 'added') {
          added++
          successIds.push(row.id)
        } else if (result.action === 'updated') {
          updated++
          successIds.push(row.id)
        } else {
          stillFailed++
          if (result.skipReason) {
            errors.push(
              `${result.externalOrderId || row.externalOrderId || row.id}: ${result.skipReason}`,
            )
          }
        }
      } catch (err) {
        stillFailed++
        const reason = err instanceof Error ? err.message : String(err)
        errors.push(`${row.externalOrderId || row.id}: ${reason}`)
      }
    }

    if (successIds.length) {
      cleared = deleteSyncOrderFailuresByIds(successIds)
    }

    const remaining = listSyncOrderFailures({ limit: 1, offset: 0 }).total
    res.json({
      success: true,
      message: `重试完成：成功入库 ${added + updated} 笔（新增 ${added}，更新 ${updated}），仍失败 ${stillFailed} 笔，已清除失败记录 ${cleared} 条`,
      attempted,
      added,
      updated,
      stillFailed,
      cleared,
      remaining,
      retryCap: SYNC_FAILURE_RETRY_MAX,
      scanned: rows.length,
      errors: errors.length ? errors.slice(0, 20) : undefined,
    })
  },
)

/**
 * @description 查询已同步的销售记录（synced=1）
 * @link GET /api/synced-orders
 */
router.get('/synced-orders', (req, res, next) => {
  if (hasValidSyncApiKey(req)) return next()
  return authMiddleware(req, res, next)
}, (req, res) => {
  const db = getDb()
  let rows = db
    .prepare(
      'SELECT * FROM sales_records WHERE synced = 1 ORDER BY sale_date DESC, id DESC',
    )
    .all()

  const yearMonth =
    typeof req.query.yearMonth === 'string' ? req.query.yearMonth : ''
  const salesUnitName =
    typeof req.query.salesUnitName === 'string' ? req.query.salesUnitName : ''

  if (yearMonth) {
    rows = rows.filter((r: { sale_date?: string }) =>
      (r.sale_date || '').startsWith(yearMonth),
    )
  }
  if (salesUnitName) {
    rows = rows.filter(
      (r: { sales_unit_name?: string }) => r.sales_unit_name === salesUnitName,
    )
  }

  // 登录用户按可见单位过滤；API Key 调用保持全量（供外部系统核对）
  if (!hasValidSyncApiKey(req) && req.user) {
    const visibleIds = getVisibleUnitIds(req.user)
    if (visibleIds !== null) {
      rows = rows.filter((r: unknown) => isSalesRowVisible(visibleIds, r as object))
    }
  }

  const orders = rows.map((row: unknown) => {
    const s = rowToSalesRecord(row)
    return {
      id: s.id,
      externalOrderId: s.externalOrderId || '',
      synced: true,
      salesUnitId: s.salesUnitId,
      salesUnitName: s.salesUnitName || '',
      personnelId: s.personnelId,
      salesPersonName: s.salesPersonName || '',
      productId: s.productId,
      productName: s.productName || '',
      quantity: s.quantity,
      unitPrice: s.unitPrice,
      totalAmount: s.totalAmount,
      orderAmount: s.orderAmount || 0,
      orderType: s.orderType || '',
      activityName: s.activityName || '',
      saleDate: s.saleDate,
      customerName: s.customerName || '',
      remark: s.remark,
      syncedAt: s.syncedAt || '',
    }
  })

  res.json({ success: true, count: orders.length, orders })
})

type PullSyncResult =
  | {
      ok: true
      added: number
      updated: number
      skipped: number
      sourceUrl: string
      errors?: string[]
      message: string
    }
  | { ok: false; status: number; message: string }

/**
 * 从生态圈/外部订单源拉取并写入销售记录。
 * UI 刷新仅允许环境变量中的源地址，避免前端任意 URL（SSRF）。
 */
async function runSyncOrdersPull(options: {
  sourceUrl?: string
  sourceApiKey?: string
  allowBodySource: boolean
}): Promise<PullSyncResult> {
  const envUrl = (process.env.SYNC_SOURCE_URL || '').trim()
  const bodyUrl = options.allowBodySource
    ? (options.sourceUrl || '').trim()
    : ''
  const sourceUrl = envUrl || bodyUrl
  if (!sourceUrl) {
    return {
      ok: false,
      status: 400,
      message:
        '未配置 SYNC_SOURCE_URL。请在服务器环境变量中配置生态圈订单列表地址后，再点「刷新同步」。',
    }
  }

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    }
    const sourceKey =
      (process.env.SYNC_SOURCE_API_KEY || '').trim()
      || (options.allowBodySource ? (options.sourceApiKey || '').trim() : '')
    if (sourceKey) headers['X-API-Key'] = sourceKey

    const upstream = await fetch(sourceUrl, { headers })
    if (!upstream.ok) {
      return {
        ok: false,
        status: 502,
        message: `上游返回 HTTP ${upstream.status}`,
      }
    }
    const data = (await upstream.json()) as unknown
    const list = parseOrderList(data)
    const { added, updated, skipped, errors } = applySyncOrderBatch(list, 'pull')
    return {
      ok: true,
      added,
      updated,
      skipped,
      sourceUrl,
      errors: errors.length ? errors : undefined,
      message: `拉取同步完成：新增 ${added} 笔，更新 ${updated} 笔，跳过 ${skipped} 笔`,
    }
  } catch (err) {
    return {
      ok: false,
      status: 500,
      message: err instanceof Error ? err.message : String(err),
    }
  }
}

function sendPullSyncResult(res: Response, result: PullSyncResult): void {
  if (!result.ok) {
    res.status(result.status).json({ success: false, message: result.message })
    return
  }
  res.json({
    success: true,
    message: result.message,
    added: result.added,
    updated: result.updated,
    skipped: result.skipped,
    sourceUrl: result.sourceUrl,
    errors: result.errors,
  })
}

/**
 * @description 登录用户主动从生态圈拉取（销售记录「刷新同步」）
 * @link POST /api/sync-orders/refresh  Bearer token + sales_records 编辑权
 * 仅使用服务器 SYNC_SOURCE_URL / SYNC_SOURCE_API_KEY，不接受前端传源地址。
 */
router.post(
  '/sync-orders/refresh',
  authMiddleware,
  requireModuleEdit('sales_records'),
  async (_req, res) => {
    const result = await runSyncOrdersPull({ allowBodySource: false })
    sendPullSyncResult(res, result)
  },
)

/**
 * @description 从外部系统主动拉取并同步到销售记录
 * @link POST /api/sync-orders/pull  Header: X-API-Key
 * 环境变量：SYNC_SOURCE_URL（完整拉取地址）、SYNC_SOURCE_API_KEY（可选）
 */
router.post('/sync-orders/pull', async (req, res) => {
  if (!validateApiKey(req, res)) return

  const result = await runSyncOrdersPull({
    allowBodySource: true,
    sourceUrl:
      typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl : undefined,
    sourceApiKey:
      typeof req.body?.sourceApiKey === 'string'
        ? req.body.sourceApiKey
        : undefined,
  })
  sendPullSyncResult(res, result)
})

export default router
