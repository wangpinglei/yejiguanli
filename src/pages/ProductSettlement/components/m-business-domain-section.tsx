import { useMemo, useState } from 'react'
import type { Product, SalesRecord, UnitProductSettlement } from '@/types'
import { formatCurrency } from '@/lib/format'
import { calcSaleSettlementIncome } from '@/lib/settlement'
import {
  Tags, Plus, X, Eraser, Pencil, Filter, Check, CornerDownRight, ChevronDown, ChevronRight,
} from 'lucide-react'
import {
  buildChildToParent,
  getDescendants,
  removeDomainFromHierarchy,
  setParentChildren,
  type BusinessDomainHierarchy,
} from '@/lib/businessDomainHierarchy'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableFooter,
} from '@/components/ui/table'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'

const UNCATEGORIZED = '__uncategorized__'
const UNCATEGORIZED_LABEL = '未分类'

type DomainSummary = {
  key: string
  name: string
  productCount: number
  salesAmount: number
  settlementIncome: number
}

type ProductMetric = {
  productId: string
  salesAmount: number
  settlementIncome: number
}

type Props = {
  products: Product[]
  monthlySales: SalesRecord[]
  upsList: UnitProductSettlement[]
  selectedMonth: string
  canEdit: boolean
  domainOptions: string[]
  selectedDomainKeys?: string[]
  onSelectedDomainKeysChange?: (keys: string[]) => void
  onAddDomain?: (name: string) => void
  onRemoveDomain?: (name: string) => Promise<void> | void
  onRenameDomain?: (oldName: string, newName: string) => Promise<void> | void
  onClearAllDomains?: () => Promise<void> | void
  onUpdateCategory: (productId: string, category: string) => Promise<void>
  /** 业务域 → 产品线（不改产品 category） */
  domainHierarchy?: BusinessDomainHierarchy
  onDomainHierarchyChange?: (next: BusinessDomainHierarchy) => void
  /** 含业务域展开后的产品线勾选（用于产品筛选） */
  expandedDomainKeys?: string[]
}

function getProductDomainKey(product: Product): string {
  return (product.category || '').trim() || UNCATEGORIZED
}

function getProductDomainName(product: Product): string {
  return (product.category || '').trim() || UNCATEGORIZED_LABEL
}

function emptySummary(): Omit<DomainSummary, 'key' | 'name'> {
  return { productCount: 0, salesAmount: 0, settlementIncome: 0 }
}

function sumRows(rows: DomainSummary[]): Omit<DomainSummary, 'key' | 'name'> {
  return rows.reduce(
    (acc, row) => ({
      productCount: acc.productCount + row.productCount,
      salesAmount: acc.salesAmount + row.salesAmount,
      settlementIncome: acc.settlementIncome + row.settlementIncome,
    }),
    emptySummary(),
  )
}

export default function MBusinessDomainSection({
  products,
  monthlySales,
  upsList,
  selectedMonth,
  canEdit,
  domainOptions,
  selectedDomainKeys: selectedDomainKeysProp,
  onSelectedDomainKeysChange,
  onAddDomain,
  onRemoveDomain,
  onRenameDomain,
  onClearAllDomains,
  onUpdateCategory,
  domainHierarchy = {},
  onDomainHierarchyChange,
  expandedDomainKeys,
}: Props) {
  const [newDomain, setNewDomain] = useState('')
  const [isDomainEditMode, setIsDomainEditMode] = useState(false)
  const [editingDomain, setEditingDomain] = useState<string | null>(null)
  const [editingDomainValue, setEditingDomainValue] = useState('')
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchDomain, setBatchDomain] = useState('')
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([])
  const [batchOnlyUncategorized, setBatchOnlyUncategorized] = useState(false)
  const [saving, setSaving] = useState(false)
  const [selectedDomainKeysInner, setSelectedDomainKeysInner] = useState<string[]>([])
  const [productPickOpen, setProductPickOpen] = useState(false)
  const [pickedProductIds, setPickedProductIds] = useState<string[]>([])
  const [createMainOpen, setCreateMainOpen] = useState(false)
  const [expandedDomainNodes, setExpandedDomainNodes] = useState<Set<string>>(new Set())
  const [expandedProductLineKeys, setExpandedProductLineKeys] = useState<Set<string>>(new Set())
  const [mainDomain, setMainDomain] = useState('')
  const [mainDomainOrigin, setMainDomainOrigin] = useState('')
  const [secondaryDraft, setSecondaryDraft] = useState<string[]>([])
  const [newProductLine, setNewProductLine] = useState('')
  const [activeProductLine, setActiveProductLine] = useState('')
  const [lineProductDraft, setLineProductDraft] = useState<Record<string, string[]>>({})

  function toggleProductLineProducts(key: string) {
    setExpandedProductLineKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function productsOfDomain(key: string) {
    return products.filter((p) => getProductDomainKey(p) === key)
  }

  const isDomainSelectionControlled = selectedDomainKeysProp !== undefined
  const selectedDomainKeys = isDomainSelectionControlled
    ? selectedDomainKeysProp
    : selectedDomainKeysInner

  function setSelectedDomainKeys(keys: string[] | ((prev: string[]) => string[])) {
    const next = typeof keys === 'function' ? keys(selectedDomainKeys) : keys
    if (!isDomainSelectionControlled) {
      setSelectedDomainKeysInner(next)
    }
    onSelectedDomainKeysChange?.(next)
  }

  const uncategorizedProducts = useMemo(
    () => products.filter((p) => getProductDomainKey(p) === UNCATEGORIZED),
    [products],
  )

  const batchProductList = useMemo(
    () => (batchOnlyUncategorized ? uncategorizedProducts : products),
    [batchOnlyUncategorized, uncategorizedProducts, products],
  )

  const productMetricMap = useMemo(() => {
    const map = new Map<string, ProductMetric>()
    monthlySales.forEach((s) => {
      if (!s.productId) return
      let row = map.get(s.productId)
      if (!row) {
        row = { productId: s.productId, salesAmount: 0, settlementIncome: 0 }
        map.set(s.productId, row)
      }
      row.salesAmount += s.totalAmount || 0
      row.settlementIncome += calcSaleSettlementIncome(s, upsList, products)
    })
    return map
  }, [monthlySales, upsList])

  const summaries = useMemo((): DomainSummary[] => {
    const map = new Map<string, DomainSummary>()
    function ensure(key: string, name: string) {
      let row = map.get(key)
      if (!row) {
        row = {
          key,
          name,
          productCount: 0,
          salesAmount: 0,
          settlementIncome: 0,
        }
        map.set(key, row)
      }
      return row
    }

    products.forEach((p) => {
      ensure(getProductDomainKey(p), getProductDomainName(p)).productCount += 1
    })

    monthlySales.forEach((s) => {
      const product = products.find((p) => p.id === s.productId)
      if (!product) return
      const row = ensure(getProductDomainKey(product), getProductDomainName(product))
      row.salesAmount += s.totalAmount || 0
      row.settlementIncome += calcSaleSettlementIncome(s, upsList, products)
    })

    return Array.from(map.values()).sort((a, b) => {
      if (a.key === UNCATEGORIZED) return 1
      if (b.key === UNCATEGORIZED) return -1
      return b.settlementIncome - a.settlementIncome
    })
  }, [products, monthlySales, upsList])

  const totalSummary = useMemo(() => sumRows(summaries), [summaries])

  const selectedDomainSummaries = useMemo(
    () => summaries.filter((row) => selectedDomainKeys.includes(row.key)),
    [summaries, selectedDomainKeys],
  )

  const selectedDomainTotal = useMemo(
    () => sumRows(selectedDomainSummaries),
    [selectedDomainSummaries],
  )

  const domainKeysForProducts = expandedDomainKeys ?? selectedDomainKeys

  const childToParent = useMemo(
    () => buildChildToParent(domainHierarchy),
    [domainHierarchy],
  )

  const tableRows = useMemo(() => {
    const used = new Set<string>()
    const rows: Array<{ summary: DomainSummary; depth: number }> = []
    const byKey = new Map(summaries.map((s) => [s.key, s]))

    function pushKey(key: string, depth: number) {
      if (used.has(key) || !key) return
      used.add(key)
      const s = byKey.get(key) || {
        key,
        name: key,
        ...emptySummary(),
      }
      rows.push({ summary: s, depth })
    }

    const roots = new Set<string>()
    for (const parent of Object.keys(domainHierarchy)) {
      if (!childToParent.has(parent)) roots.add(parent)
    }
    for (const s of summaries) {
      if (!childToParent.has(s.key)) roots.add(s.key)
    }
    Array.from(roots)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'))
      .forEach((key) => {
        pushKey(key, 0)
        for (const line of domainHierarchy[key] || []) {
          pushKey(line, 1)
        }
      })

    return rows
  }, [summaries, domainHierarchy, childToParent])

  const summaryByKey = useMemo(
    () => new Map(summaries.map((row) => [row.key, row])),
    [summaries],
  )

  function rolledSummary(row: DomainSummary): DomainSummary {
    const descendants = getDescendants(row.name, domainHierarchy)
    if (descendants.length === 0) return row
    const parts = [
      row,
      ...descendants.map((key) => summaryByKey.get(key)).filter(Boolean),
    ] as DomainSummary[]
    return { ...row, ...sumRows(parts) }
  }

  const visibleTableRows = tableRows.filter(({ summary, depth }) => {
    if (depth === 0) return true
    const parent = childToParent.get(summary.name)
    return Boolean(parent && expandedDomainNodes.has(parent))
  })

  const productsInSelectedDomains = useMemo(() => {
    if (domainKeysForProducts.length === 0) return []
    return products.filter((p) => domainKeysForProducts.includes(getProductDomainKey(p)))
  }, [products, domainKeysForProducts])

  const pickedProductTotal = useMemo(() => {
    const idSet = new Set(pickedProductIds)
    let productCount = 0
    let salesAmount = 0
    let settlementIncome = 0
    productsInSelectedDomains.forEach((p) => {
      if (!idSet.has(p.id)) return
      productCount += 1
      const metric = productMetricMap.get(p.id)
      salesAmount += metric?.salesAmount || 0
      settlementIncome += metric?.settlementIncome || 0
    })
    return { productCount, salesAmount, settlementIncome }
  }, [pickedProductIds, productsInSelectedDomains, productMetricMap])

  const batchSelectedTotal = useMemo(() => {
    const idSet = new Set(selectedProductIds)
    let productCount = 0
    let salesAmount = 0
    let settlementIncome = 0
    products.forEach((p) => {
      if (!idSet.has(p.id)) return
      productCount += 1
      const metric = productMetricMap.get(p.id)
      salesAmount += metric?.salesAmount || 0
      settlementIncome += metric?.settlementIncome || 0
    })
    return { productCount, salesAmount, settlementIncome }
  }, [selectedProductIds, products, productMetricMap])

  async function handleRemoveDomain(name: string) {
    if (!onRemoveDomain) return
    if (!confirm(`确定删除业务域「${name}」？相关产品将变为未分类。`)) return
    setSaving(true)
    try {
      await onRemoveDomain(name)
      setSelectedDomainKeys((prev) => prev.filter((k) => k !== name))
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : '未知错误'
      alert('删除失败: ' + msg)
    } finally {
      setSaving(false)
    }
  }

  async function handleClearAllDomains() {
    if (!onClearAllDomains) return
    if (!confirm('确定清空全部业务域？所有产品将变为未分类，可再自行添加。')) return
    setSaving(true)
    try {
      await onClearAllDomains()
      setSelectedDomainKeys([])
      setPickedProductIds([])
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : '未知错误'
      alert('清空失败: ' + msg)
    } finally {
      setSaving(false)
    }
  }

  function handleAddDomain() {
    const name = newDomain.trim()
    if (!name) return
    onAddDomain?.(name)
    setNewDomain('')
  }

  function startRenameDomain(name: string) {
    setEditingDomain(name)
    setEditingDomainValue(name)
  }

  function cancelRenameDomain() {
    setEditingDomain(null)
    setEditingDomainValue('')
  }

  async function handleRenameDomain() {
    if (!onRenameDomain || !editingDomain) return
    const next = editingDomainValue.trim()
    if (!next) {
      alert('业务域名称不能为空')
      return
    }
    if (next === editingDomain) {
      cancelRenameDomain()
      return
    }
    if (domainOptions.includes(next)) {
      const ok = confirm(
        `业务域「${next}」已存在，是否将「${editingDomain}」下的产品并入「${next}」？`,
      )
      if (!ok) return
    }
    setSaving(true)
    try {
      await onRenameDomain(editingDomain, next)
      setSelectedDomainKeys((prev) => {
        if (!prev.includes(editingDomain)) return prev
        const withoutOld = prev.filter((k) => k !== editingDomain)
        return withoutOld.includes(next) ? withoutOld : [...withoutOld, next]
      })
      cancelRenameDomain()
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : '未知错误'
      alert('改名失败: ' + msg)
    } finally {
      setSaving(false)
    }
  }

  function handleToggleDomainEditMode() {
    if (isDomainEditMode) {
      cancelRenameDomain()
    }
    setIsDomainEditMode((v) => !v)
  }

  function buildLineProductDraft(lines: string[]): Record<string, string[]> {
    const draft: Record<string, string[]> = {}
    for (const line of lines) {
      draft[line] = products
        .filter((p) => getProductDomainKey(p) === line)
        .map((p) => p.id)
    }
    return draft
  }

  function openCreateMain(existingName = '') {
    const name = existingName.trim()
    const lines = name ? [...(domainHierarchy[name] || [])] : []
    setMainDomainOrigin(name)
    setMainDomain(name)
    setSecondaryDraft(lines)
    setNewProductLine('')
    setLineProductDraft(buildLineProductDraft(lines))
    setActiveProductLine(lines[0] || '')
    setCreateMainOpen(true)
  }

  function openBatchAssign(onlyUncategorized = false) {
    setBatchDomain(domainOptions[0] || '')
    setBatchOnlyUncategorized(onlyUncategorized)
    const list = onlyUncategorized
      ? products.filter((p) => getProductDomainKey(p) === UNCATEGORIZED)
      : []
    setSelectedProductIds(list.map((p) => p.id))
    setBatchOpen(true)
  }

  function toggleProduct(id: string) {
    setSelectedProductIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }

  function toggleBatchSelectAll() {
    const ids = batchProductList.map((p) => p.id)
    const allSelected = ids.length > 0 && ids.every((id) => selectedProductIds.includes(id))
    setSelectedProductIds(allSelected ? [] : ids)
  }

  function toggleDomain(key: string) {
    const descendants = getDescendants(key, domainHierarchy)
    setSelectedDomainKeys((prev) => {
      const checked = prev.includes(key)
      if (descendants.length === 0) {
        return checked ? prev.filter((x) => x !== key) : [...prev, key]
      }
      if (checked) {
        const drop = new Set([key, ...descendants])
        return prev.filter((x) => !drop.has(x))
      }
      return Array.from(new Set([...prev, key, ...descendants]))
    })
  }

  function toggleSecondaryDraft(name: string) {
    setSecondaryDraft((prev) => {
      if (prev.includes(name)) {
        setLineProductDraft((draft) => {
          const next = { ...draft }
          delete next[name]
          return next
        })
        setActiveProductLine((cur) => (cur === name ? '' : cur))
        return prev.filter((x) => x !== name)
      }
      setLineProductDraft((draft) => ({
        ...draft,
        [name]: draft[name] || products
          .filter((p) => getProductDomainKey(p) === name)
          .map((p) => p.id),
      }))
      setActiveProductLine(name)
      return [...prev, name]
    })
  }

  function addProductLineToDraft() {
    const line = newProductLine.trim()
    if (!line) return
    if (line === mainDomain.trim()) {
      alert('产品线名称不能与业务域相同')
      return
    }
    if (secondaryDraft.includes(line)) {
      setActiveProductLine(line)
      setNewProductLine('')
      return
    }
    setSecondaryDraft((prev) => [...prev, line])
    setLineProductDraft((draft) => ({
      ...draft,
      [line]: products
        .filter((p) => getProductDomainKey(p) === line)
        .map((p) => p.id),
    }))
    setActiveProductLine(line)
    setNewProductLine('')
  }

  function toggleLineProduct(productId: string) {
    const line = activeProductLine.trim()
    if (!line) return
    setLineProductDraft((prev) => {
      const list = prev[line] || []
      const nextList = list.includes(productId)
        ? list.filter((id) => id !== productId)
        : [...list, productId]
      return { ...prev, [line]: nextList }
    })
  }

  function toggleAllLineProducts() {
    const line = activeProductLine.trim()
    if (!line) return
    const allIds = products.map((p) => p.id)
    const selected = lineProductDraft[line] || []
    const allSelected = allIds.length > 0 && allIds.every((id) => selected.includes(id))
    setLineProductDraft((prev) => ({
      ...prev,
      [line]: allSelected ? [] : allIds,
    }))
  }

  async function handleCreateMain() {
    const name = mainDomain.trim()
    if (!name) {
      alert('请填写业务域名称')
      return
    }
    if (secondaryDraft.includes(name)) {
      alert('业务域不能同时当作自己的产品线')
      return
    }
    if (secondaryDraft.length === 0) {
      alert('请至少添加一条产品线')
      return
    }
    setSaving(true)
    try {
      if (!domainOptions.includes(name)) onAddDomain?.(name)
      for (const line of secondaryDraft) {
        if (!domainOptions.includes(line) && line !== name) onAddDomain?.(line)
      }
      const base = mainDomainOrigin && mainDomainOrigin !== name
        ? removeDomainFromHierarchy(domainHierarchy, mainDomainOrigin)
        : domainHierarchy
      const next = setParentChildren(name, secondaryDraft, base)
      onDomainHierarchyChange?.(next)

      // 把勾选的产品直接归入对应产品线
      for (const line of secondaryDraft) {
        const ids = lineProductDraft[line] || []
        for (const id of ids) {
          const product = products.find((p) => p.id === id)
          if (!product) continue
          if (getProductDomainKey(product) === line) continue
          await onUpdateCategory(id, line)
        }
      }
      setCreateMainOpen(false)
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : '未知错误'
      alert('保存失败: ' + msg)
    } finally {
      setSaving(false)
    }
  }

  function toggleAllDomains() {
    if (selectedDomainKeys.length === summaries.length) {
      setSelectedDomainKeys([])
      return
    }
    setSelectedDomainKeys(summaries.map((row) => row.key))
  }

  function openProductPick() {
    if (selectedDomainKeys.length === 0) {
      alert('请先勾选要组合查看的业务域')
      return
    }
    setPickedProductIds(productsInSelectedDomains.map((p) => p.id))
    setProductPickOpen(true)
  }

  function togglePickedProduct(id: string) {
    setPickedProductIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }

  async function handleBatchSave() {
    const domain = batchDomain.trim()
    if (!domain) {
      alert('请先选择或输入产品线')
      return
    }
    if (selectedProductIds.length === 0) {
      alert('请勾选要归入该产品线的产品')
      return
    }
    setSaving(true)
    try {
      for (const id of selectedProductIds) {
        await onUpdateCategory(id, domain)
      }
      if (!domainOptions.includes(domain)) {
        onAddDomain?.(domain)
      }
      setBatchOpen(false)
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : '未知错误'
      alert('批量设置失败: ' + msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mb-8 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold flex items-center gap-2">
            <Tags className="h-4 w-4 text-teal-700" />
            业务域分类与汇总
          </h3>
          <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
            编辑业务域：选产品线，再勾选产品归入该产品线。点开业务域看产品线，再点产品线看产品。
          </p>
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {onDomainHierarchyChange && (
              <Button
                type="button"
                size="sm"
                onClick={() => openCreateMain()}
                disabled={saving}
              >
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                创建业务域
              </Button>
            )}
            <Button
              type="button"
              variant={isDomainEditMode ? 'default' : 'outline'}
              size="sm"
              onClick={handleToggleDomainEditMode}
              disabled={saving}
            >
              <Pencil className="mr-1.5 h-3.5 w-3.5" />
              {isDomainEditMode ? '完成管理' : '管理业务域'}
            </Button>
          </div>
        )}
      </div>

      {Object.keys(domainHierarchy).some((name) => !childToParent.has(name)) && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">业务域</span>
          {Object.keys(domainHierarchy)
            .filter((name) => !childToParent.has(name))
            .map((name) => (
            <Button
              key={name}
              type="button"
              variant="outline"
              size="sm"
              className="h-7"
              disabled={!canEdit}
              onClick={() => openCreateMain(name)}
            >
              {name}
              <span className="ml-1 text-muted-foreground">
                {domainHierarchy[name]?.length || 0}
              </span>
            </Button>
          ))}
        </div>
      )}

      {canEdit && isDomainEditMode && (
        <Card className="border-dashed bg-muted/15">
          <CardContent className="space-y-4 p-4">
            <p className="text-sm font-medium text-foreground">业务域管理</p>
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-2 rounded-md border bg-background p-3">
                <p className="text-xs font-medium text-muted-foreground">1 · 名称</p>
                <div className="flex gap-2">
                  <Input
                    className="h-8 text-sm"
                    value={newDomain}
                    onChange={(e) => setNewDomain(e.target.value)}
                    placeholder="新业务域名称（您确认后添加）"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleAddDomain()
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="shrink-0"
                    onClick={handleAddDomain}
                    disabled={saving}
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" />
                    添加
                  </Button>
                </div>
                {domainOptions.length > 0 && onClearAllDomains && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs text-destructive border-destructive/30"
                    onClick={handleClearAllDomains}
                    disabled={saving}
                  >
                    <Eraser className="mr-1 h-3 w-3" />
                    清空全部域名
                  </Button>
                )}
              </div>
              <div className="space-y-2 rounded-md border bg-background p-3">
                <p className="text-xs font-medium text-muted-foreground">2 · 产品归类</p>
                <p className="text-[11px] text-muted-foreground leading-snug">
                  把销售订单产品归到某一「产品线」（写入产品档案分类）。
                </p>
                <div className="flex flex-wrap gap-2">
                  {products.length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8"
                      onClick={() => openBatchAssign(false)}
                    >
                      勾选产品并归入…
                    </Button>
                  )}
                  {uncategorizedProducts.length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 border-amber-300 text-amber-900"
                      onClick={() => openBatchAssign(true)}
                    >
                      未分类产品（{uncategorizedProducts.length}）
                    </Button>
                  )}
                </div>
              </div>
            </div>
            {domainOptions.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs text-muted-foreground">已登记业务域（点名称改名，× 删除）</p>
                <div className="flex flex-wrap gap-1.5">
              {domainOptions.map((d) => (
                isDomainEditMode && editingDomain === d ? (
                  <div
                    key={d}
                    className="flex items-center gap-1 rounded-md border bg-white px-1 py-0.5"
                  >
                    <Input
                      className="h-7 w-[200px] text-xs"
                      value={editingDomainValue}
                      autoFocus
                      disabled={saving}
                      onChange={(e) => setEditingDomainValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void handleRenameDomain()
                        }
                        if (e.key === 'Escape') cancelRenameDomain()
                      }}
                    />
                    <button
                      type="button"
                      className="rounded-sm p-0.5 hover:bg-teal-100 disabled:opacity-50"
                      title="保存名称"
                      disabled={saving}
                      onClick={() => void handleRenameDomain()}
                    >
                      <Check className="h-3.5 w-3.5 text-teal-700" />
                    </button>
                    <button
                      type="button"
                      className="rounded-sm p-0.5 hover:bg-muted disabled:opacity-50"
                      title="取消"
                      disabled={saving}
                      onClick={cancelRenameDomain}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <Badge
                    key={d}
                    variant="secondary"
                    className={`bg-teal-50 text-teal-800 gap-1 ${
                      isDomainEditMode ? 'pr-1' : ''
                    }`}
                  >
                    {isDomainEditMode && onRenameDomain ? (
                      <button
                        type="button"
                        className="max-w-[220px] truncate text-left hover:underline"
                        title={`改名「${d}」`}
                        disabled={saving}
                        onClick={() => startRenameDomain(d)}
                      >
                        {d}
                      </button>
                    ) : (
                      d
                    )}
                    {isDomainEditMode && onRenameDomain && (
                      <button
                        type="button"
                        className="rounded-sm p-0.5 hover:bg-teal-200/80 disabled:opacity-50"
                        title={`改名「${d}」`}
                        disabled={saving}
                        onClick={() => startRenameDomain(d)}
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    )}
                    {isDomainEditMode && onRemoveDomain && (
                      <button
                        type="button"
                        className="ml-0.5 rounded-sm p-0.5 hover:bg-teal-200/80 disabled:opacity-50"
                        title={`删除「${d}」`}
                        disabled={saving}
                        onClick={() => handleRemoveDomain(d)}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </Badge>
                )
              ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {selectedDomainKeys.length > 0 && (
        <div className="rounded-lg border border-teal-200 bg-teal-50/40 p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-teal-900">
              已选 {selectedDomainKeys.length} 个业务域
              {domainKeysForProducts.length > selectedDomainKeys.length && (
                <span className="text-muted-foreground">
                  （含产品线共 {domainKeysForProducts.length} 个）
                </span>
              )}
              ，用于下方结算配置
            </p>
            {summaries.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-xs text-teal-800"
                onClick={openProductPick}
              >
                按产品细选汇总
              </Button>
            )}
          </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div>
            <p className="text-xs text-muted-foreground">勾选项</p>
            <p className="text-lg font-semibold text-teal-800">
              {selectedDomainKeys.length} 个
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">产品数汇总</p>
            <p className="text-lg font-semibold">{selectedDomainTotal.productCount}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{selectedMonth} 实收汇总</p>
            <p className="text-lg font-semibold text-blue-700">
              {formatCurrency(selectedDomainTotal.salesAmount)}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{selectedMonth} 结算收入汇总</p>
            <p className="text-lg font-semibold text-cyan-700">
              {formatCurrency(selectedDomainTotal.settlementIncome)}
            </p>
          </div>
        </div>
        </div>
      )}

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/40">
                <TableHead className="w-10 text-center">
                  {summaries.length > 0 && (
                    <Checkbox
                      checked={
                        selectedDomainKeys.length > 0
                        && selectedDomainKeys.length === summaries.length
                      }
                      onCheckedChange={toggleAllDomains}
                      aria-label="全选业务域"
                    />
                  )}
                </TableHead>
                <TableHead>业务域</TableHead>
                <TableHead className="text-right">产品数</TableHead>
                <TableHead className="text-right">{selectedMonth} 实收</TableHead>
                <TableHead className="text-right">{selectedMonth} 结算收入</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleTableRows.flatMap(({ summary, depth }) => {
                const nodeOpen = expandedDomainNodes.has(summary.name)
                const children = domainHierarchy[summary.name] || []
                const hasKids = children.length > 0
                const shown = hasKids && !nodeOpen ? rolledSummary(summary) : summary
                const row = shown
                const checked = selectedDomainKeys.includes(summary.key)
                const parentName = childToParent.get(summary.name)
                const levelLabel = depth === 0 ? '业务域' : '产品线'
                const lineProducts = depth === 1 ? productsOfDomain(summary.key) : []
                const productsOpen = expandedProductLineKeys.has(summary.key)
                const canOpenProducts = depth === 1 && lineProducts.length > 0
                const out = [
                  <TableRow
                    key={row.key}
                    className={checked ? 'bg-teal-50/50' : undefined}
                  >
                    <TableCell className="text-center">
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggleDomain(row.key)}
                        aria-label={`选择${levelLabel} ${row.name}`}
                      />
                    </TableCell>
                    <TableCell className="font-medium">
                      <div
                        className="flex flex-wrap items-center gap-2"
                        style={{ paddingLeft: depth > 0 ? `${depth * 1.25}rem` : undefined }}
                      >
                        {hasKids ? (
                          <button
                            type="button"
                            className="rounded p-0.5 hover:bg-muted"
                            aria-label={nodeOpen ? '收起产品线' : '展开产品线'}
                            onClick={() => setExpandedDomainNodes((prev) => {
                              const next = new Set(prev)
                              if (next.has(summary.name)) next.delete(summary.name)
                              else next.add(summary.name)
                              return next
                            })}
                          >
                            {nodeOpen
                              ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                              : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                          </button>
                        ) : canOpenProducts ? (
                          <button
                            type="button"
                            className="rounded p-0.5 hover:bg-muted"
                            aria-label={productsOpen ? '收起产品' : '展开产品'}
                            onClick={() => toggleProductLineProducts(summary.key)}
                          >
                            {productsOpen
                              ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                              : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                          </button>
                        ) : depth > 0 ? (
                          <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        ) : null}
                        {row.key === UNCATEGORIZED ? (
                          <span className="text-muted-foreground">{row.name}</span>
                        ) : canOpenProducts ? (
                          <button
                            type="button"
                            className="rounded"
                            onClick={() => toggleProductLineProducts(summary.key)}
                          >
                            <Badge
                              variant="secondary"
                              className="bg-slate-100 text-slate-800 hover:bg-slate-200"
                            >
                              {row.name}
                            </Badge>
                          </button>
                        ) : (
                          <Badge
                            variant="secondary"
                            className={
                              depth === 1
                                ? 'bg-slate-100 text-slate-800'
                                : 'bg-teal-100 text-teal-800'
                            }
                          >
                            {row.name}
                          </Badge>
                        )}
                        {depth === 1 && parentName && (
                          <span className="text-[11px] text-muted-foreground">
                            产品线 · {parentName}
                          </span>
                        )}
                        {depth === 0 && hasKids && (
                          <span className="text-[11px] text-teal-700">
                            含 {children.length} 条产品线
                          </span>
                        )}
                        {canOpenProducts && (
                          <span className="text-[11px] text-muted-foreground">
                            {productsOpen ? '点击收起产品' : '点击查看产品'}
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      {canOpenProducts ? (
                        <button
                          type="button"
                          className="font-medium text-teal-700 underline-offset-2 hover:underline"
                          onClick={() => toggleProductLineProducts(summary.key)}
                        >
                          {row.productCount}
                        </button>
                      ) : (
                        row.productCount
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {row.salesAmount > 0 ? formatCurrency(row.salesAmount) : '-'}
                    </TableCell>
                    <TableCell className="text-right text-cyan-700 font-medium">
                      {row.settlementIncome > 0
                        ? formatCurrency(row.settlementIncome)
                        : '-'}
                    </TableCell>
                  </TableRow>,
                ]
                if (canOpenProducts && productsOpen) {
                  for (const product of lineProducts) {
                    const metric = productMetricMap.get(product.id)
                    out.push(
                      <TableRow key={`${summary.key}::${product.id}`} className="bg-slate-50/70">
                        <TableCell />
                        <TableCell>
                          <div
                            className="flex items-center gap-2 text-sm font-normal text-foreground"
                            style={{ paddingLeft: '2.5rem' }}
                          >
                            <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <span>{product.name}</span>
                            <span className="text-[11px] text-muted-foreground">产品</span>
                          </div>
                        </TableCell>
                        <TableCell className="text-right text-muted-foreground">1</TableCell>
                        <TableCell className="text-right">
                          {(metric?.salesAmount || 0) > 0
                            ? formatCurrency(metric!.salesAmount)
                            : '-'}
                        </TableCell>
                        <TableCell className="text-right text-cyan-700">
                          {(metric?.settlementIncome || 0) > 0
                            ? formatCurrency(metric!.settlementIncome)
                            : '-'}
                        </TableCell>
                      </TableRow>,
                    )
                  }
                }
                return out
              })}
              {summaries.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={5}
                    className="text-center py-8 text-muted-foreground text-sm"
                  >
                    暂无产品，导入销售记录后可在此分类并查看汇总
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
            {summaries.length > 0 && (
              <TableFooter>
                <TableRow className="bg-muted/60 font-semibold">
                  <TableCell />
                  <TableCell>合计</TableCell>
                  <TableCell className="text-right">{totalSummary.productCount}</TableCell>
                  <TableCell className="text-right">
                    {totalSummary.salesAmount > 0
                      ? formatCurrency(totalSummary.salesAmount)
                      : '-'}
                  </TableCell>
                  <TableCell className="text-right text-cyan-800">
                    {totalSummary.settlementIncome > 0
                      ? formatCurrency(totalSummary.settlementIncome)
                      : '-'}
                  </TableCell>
                </TableRow>
              </TableFooter>
            )}
          </Table>
        </CardContent>
      </Card>

      <Dialog open={createMainOpen} onOpenChange={(open) => !saving && setCreateMainOpen(open)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{mainDomainOrigin ? '编辑业务域' : '创建业务域'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label className="text-xs">1. 业务域</Label>
              <Input
                value={mainDomain}
                onChange={(e) => setMainDomain(e.target.value)}
                placeholder="例如：测量"
                disabled={saving}
              />
            </div>

            <div className="space-y-2">
              <Label className="text-xs">2. 选择产品线</Label>
              <div className="flex gap-2">
                <Input
                  value={newProductLine}
                  onChange={(e) => setNewProductLine(e.target.value)}
                  placeholder="输入产品线，如：测量大师"
                  disabled={saving}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      addProductLineToDraft()
                    }
                  }}
                />
                <Button type="button" variant="outline" onClick={addProductLineToDraft} disabled={saving}>
                  添加
                </Button>
              </div>
              <div className="flex flex-wrap gap-1.5 rounded-md border bg-muted/20 p-2 min-h-10">
                {secondaryDraft.map((line) => {
                  const count = (lineProductDraft[line] || []).length
                  const active = activeProductLine === line
                  return (
                    <button
                      key={line}
                      type="button"
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-sm ${
                        active
                          ? 'border-teal-500 bg-teal-100 text-teal-900'
                          : 'border-transparent bg-slate-100 text-slate-800 hover:bg-slate-200'
                      }`}
                      onClick={() => setActiveProductLine(line)}
                      disabled={saving}
                    >
                      {line}
                      <span className="text-[11px] text-muted-foreground">{count}</span>
                      <span
                        role="button"
                        tabIndex={0}
                        className="rounded-full p-0.5 hover:bg-muted"
                        aria-label={`移除产品线 ${line}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleSecondaryDraft(line)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            e.stopPropagation()
                            toggleSecondaryDraft(line)
                          }
                        }}
                      >
                        <X className="h-3 w-3" />
                      </span>
                    </button>
                  )
                })}
                {secondaryDraft.length === 0 && (
                  <span className="text-xs text-muted-foreground py-1">先添加或勾选产品线</span>
                )}
              </div>
              {domainOptions.filter((d) => d !== mainDomain.trim() && !secondaryDraft.includes(d)).length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] text-muted-foreground">或勾选已有名称作为产品线</p>
                  <div className="grid max-h-28 gap-1 overflow-y-auto sm:grid-cols-2">
                    {domainOptions
                      .filter((d) => d !== mainDomain.trim() && !secondaryDraft.includes(d))
                      .map((d) => (
                        <label
                          key={d}
                          className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-muted/50"
                        >
                          <Checkbox
                            checked={false}
                            disabled={saving}
                            onCheckedChange={() => toggleSecondaryDraft(d)}
                          />
                          <span className="text-sm">{d}</span>
                        </label>
                      ))}
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs">
                  3. 选择产品
                  {activeProductLine ? `（归入「${activeProductLine}」）` : ''}
                </Label>
                {activeProductLine && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    disabled={saving || products.length === 0}
                    onClick={toggleAllLineProducts}
                  >
                    {(lineProductDraft[activeProductLine] || []).length === products.length
                      ? '取消全选'
                      : '全选'}
                  </Button>
                )}
              </div>
              {!activeProductLine ? (
                <p className="text-sm text-muted-foreground rounded-md border border-dashed py-8 text-center">
                  请先点选上方一条产品线，再勾选要归入的产品
                </p>
              ) : (
                <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2">
                  {products.map((p) => {
                    const checked = (lineProductDraft[activeProductLine] || []).includes(p.id)
                    return (
                      <label
                        key={p.id}
                        className="flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 hover:bg-muted/50"
                      >
                        <Checkbox
                          checked={checked}
                          disabled={saving}
                          onCheckedChange={() => toggleLineProduct(p.id)}
                          className="mt-0.5"
                        />
                        <span className="text-sm leading-snug min-w-0">
                          <span className="font-medium">{p.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            当前：{getProductDomainName(p)}
                          </span>
                        </span>
                      </label>
                    )
                  })}
                  {products.length === 0 && (
                    <p className="text-sm text-muted-foreground text-center py-6">暂无产品</p>
                  )}
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => setCreateMainOpen(false)}
            >
              取消
            </Button>
            <Button type="button" onClick={() => void handleCreateMain()} disabled={saving}>
              {saving ? '保存中…' : (mainDomainOrigin ? '保存' : '创建')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={productPickOpen} onOpenChange={setProductPickOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>按产品细选 · 查看汇总</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-xs text-muted-foreground">
              已选业务域：
              {selectedDomainSummaries.map((d) => d.name).join('、') || '-'}
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 rounded-lg border bg-muted/30 p-3">
              <div>
                <p className="text-xs text-muted-foreground">产品数汇总</p>
                <p className="text-base font-semibold">{pickedProductTotal.productCount}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{selectedMonth} 实收汇总</p>
                <p className="text-base font-semibold text-blue-700">
                  {formatCurrency(pickedProductTotal.salesAmount)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{selectedMonth} 结算收入汇总</p>
                <p className="text-base font-semibold text-cyan-700">
                  {formatCurrency(pickedProductTotal.settlementIncome)}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <Label>勾选产品（可跨业务域组合）</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={() =>
                  setPickedProductIds(
                    pickedProductIds.length === productsInSelectedDomains.length
                      ? []
                      : productsInSelectedDomains.map((p) => p.id),
                  )
                }
              >
                {pickedProductIds.length === productsInSelectedDomains.length
                  ? '取消全选'
                  : '全选'}
              </Button>
            </div>
            <div className="max-h-72 overflow-y-auto space-y-1 rounded-lg border p-2">
              {productsInSelectedDomains.map((p) => {
                const checked = pickedProductIds.includes(p.id)
                const metric = productMetricMap.get(p.id)
                return (
                  <label
                    key={p.id}
                    className="flex items-start gap-2 rounded px-2 py-1.5 hover:bg-muted/50 cursor-pointer"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() => togglePickedProduct(p.id)}
                      className="mt-0.5"
                    />
                    <span className="text-sm leading-snug flex-1 min-w-0">
                      <span className="font-medium">{p.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {getProductDomainName(p)}
                        {' · '}
                        实收 {formatCurrency(metric?.salesAmount || 0)}
                        {' · '}
                        结算 {formatCurrency(metric?.settlementIncome || 0)}
                      </span>
                    </span>
                  </label>
                )
              })}
              {productsInSelectedDomains.length === 0 && (
                <p className="text-sm text-muted-foreground text-center py-6">
                  所选业务域暂无产品
                </p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setProductPickOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={batchOpen} onOpenChange={(open) => !saving && setBatchOpen(open)}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>勾选产品归入产品线</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>目标产品线</Label>
              <Select
                value={batchDomain || undefined}
                onValueChange={setBatchDomain}
              >
                <SelectTrigger>
                  <SelectValue placeholder="选择已有产品线" />
                </SelectTrigger>
                <SelectContent>
                  {domainOptions.map((d) => (
                    <SelectItem key={d} value={d}>{d}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                value={batchDomain}
                onChange={(e) => setBatchDomain(e.target.value)}
                placeholder="或直接输入新产品线名称"
              />
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>勾选产品</Label>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant={batchOnlyUncategorized ? 'default' : 'ghost'}
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => {
                      const next = !batchOnlyUncategorized
                      setBatchOnlyUncategorized(next)
                      if (next) {
                        setSelectedProductIds(
                          products
                            .filter((p) => getProductDomainKey(p) === UNCATEGORIZED)
                            .map((p) => p.id),
                        )
                      }
                    }}
                  >
                    <Filter className="mr-1 h-3 w-3" />
                    仅未分类
                    {uncategorizedProducts.length > 0
                      ? `（${uncategorizedProducts.length}）`
                      : ''}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={toggleBatchSelectAll}
                  >
                    {batchProductList.length > 0
                    && batchProductList.every((p) => selectedProductIds.includes(p.id))
                      ? '取消全选'
                      : '全选'}
                  </Button>
                </div>
              </div>
              <div className="max-h-64 overflow-y-auto space-y-1 rounded-lg border p-2">
                {batchProductList.map((p) => {
                  const checked = selectedProductIds.includes(p.id)
                  return (
                    <label
                      key={p.id}
                      className="flex items-start gap-2 rounded px-2 py-1.5 hover:bg-muted/50 cursor-pointer"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggleProduct(p.id)}
                        className="mt-0.5"
                      />
                      <span className="text-sm leading-snug flex-1 min-w-0">
                        <span className="font-medium">{p.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          当前：{getProductDomainName(p)}
                        </span>
                      </span>
                    </label>
                  )
                })}
                {batchProductList.length === 0 && (
                  <p className="text-sm text-muted-foreground text-center py-6">
                    {batchOnlyUncategorized ? '暂无未分类产品' : '暂无产品'}
                  </p>
                )}
              </div>
              {selectedProductIds.length > 0 && (
                <div className="rounded-lg border bg-muted/20 p-2 text-xs space-y-1">
                  <p>已选产品数：{batchSelectedTotal.productCount}</p>
                  <p>
                    {selectedMonth} 实收汇总：
                    <span className="font-medium text-blue-700">
                      {formatCurrency(batchSelectedTotal.salesAmount)}
                    </span>
                  </p>
                  <p>
                    {selectedMonth} 结算收入汇总：
                    <span className="font-medium text-cyan-700">
                      {formatCurrency(batchSelectedTotal.settlementIncome)}
                    </span>
                  </p>
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setBatchOpen(false)}>
              取消
            </Button>
            <Button disabled={saving} onClick={handleBatchSave}>
              {saving ? '保存中…' : '确认归入'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export { UNCATEGORIZED, UNCATEGORIZED_LABEL, getProductDomainKey }

/** 产品行上的产品线选择器 */
export function MProductDomainSelect({
  product,
  domainOptions,
  canEdit,
  onChange,
}: {
  product: Product
  domainOptions: string[]
  canEdit: boolean
  onChange: (category: string) => void
}) {
  const value = (product.category || '').trim() || UNCATEGORIZED
  if (!canEdit) {
    return (
      <span className="text-xs text-muted-foreground">
        {value === UNCATEGORIZED ? UNCATEGORIZED_LABEL : product.category}
      </span>
    )
  }
  return (
    <Select
      value={value}
      onValueChange={(v) => onChange(v === UNCATEGORIZED ? '' : v)}
    >
      <SelectTrigger
        className="h-8 w-[140px]"
        onClick={(e) => e.stopPropagation()}
      >
        <SelectValue placeholder="产品线" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={UNCATEGORIZED}>{UNCATEGORIZED_LABEL}</SelectItem>
        {domainOptions.map((d) => (
          <SelectItem key={d} value={d}>{d}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
