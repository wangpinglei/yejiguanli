/** 业务域父子归属：仅存界面勾选关系，不改产品 category。
 * 规范：业务域 → 产品线；第三层是销售订单「产品」（category = 产品线名）。
 */

export type BusinessDomainHierarchy = Record<string, string[]>

const STORAGE_KEY = 'pm_business_domain_hierarchy'

/** 只保留一层：业务域 → 产品线；去掉产品线下再挂目录的旧数据 */
function pruneToTwoLevels(raw: BusinessDomainHierarchy): BusinessDomainHierarchy {
  const childToParent = new Map<string, string>()
  for (const [parent, children] of Object.entries(raw)) {
    for (const child of children) childToParent.set(child, parent)
  }
  const out: BusinessDomainHierarchy = {}
  for (const [parent, children] of Object.entries(raw)) {
    // 产品线（已有父）不应再挂下级
    if (childToParent.has(parent)) continue
    const list = children.filter((c) => c && c !== parent)
    if (list.length > 0) out[parent] = Array.from(new Set(list))
  }
  return out
}

function normalizeHierarchy(raw: unknown): BusinessDomainHierarchy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: BusinessDomainHierarchy = {}
  for (const [parent, children] of Object.entries(raw as Record<string, unknown>)) {
    const p = String(parent || '').trim()
    if (!p) continue
    if (!Array.isArray(children)) continue
    const list = children
      .map((c) => String(c || '').trim())
      .filter((c) => c && c !== p)
    if (list.length > 0) out[p] = Array.from(new Set(list))
  }
  return pruneToTwoLevels(out)
}

export function loadBusinessDomainHierarchy(): BusinessDomainHierarchy {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const next = normalizeHierarchy(JSON.parse(raw))
    // 写回剪枝结果，清掉旧三级
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    return next
  } catch {
    return {}
  }
}

export function saveBusinessDomainHierarchy(hierarchy: BusinessDomainHierarchy) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeHierarchy(hierarchy)))
}

/** 产品线只能挂在一个业务域下；勾选保存时从其它业务域移除 */
export function setParentChildren(
  parent: string,
  children: string[],
  prev: BusinessDomainHierarchy,
): BusinessDomainHierarchy {
  const p = parent.trim()
  if (!p) return { ...prev }
  const childSet = new Set(
    children.map((c) => c.trim()).filter((c) => c && c !== p),
  )
  const next: BusinessDomainHierarchy = {}
  for (const [oldParent, list] of Object.entries(prev)) {
    const kept = list.filter((c) => !childSet.has(c))
    if (kept.length > 0) next[oldParent] = kept
  }
  if (childSet.size > 0) {
    next[p] = Array.from(childSet)
  } else if (next[p]) {
    delete next[p]
  }
  // 产品线不再挂下级
  for (const line of childSet) {
    delete next[line]
  }
  return pruneToTwoLevels(next)
}

export function buildChildToParent(
  hierarchy: BusinessDomainHierarchy,
): Map<string, string> {
  const map = new Map<string, string>()
  for (const [parent, children] of Object.entries(hierarchy)) {
    for (const child of children) {
      map.set(child, parent)
    }
  }
  return map
}

export function getDescendants(
  key: string,
  hierarchy: BusinessDomainHierarchy,
): string[] {
  return [...(hierarchy[key] || [])]
}

/** 勾选业务域时，筛选包含其下全部产品线 */
export function expandDomainSelection(
  keys: string[],
  hierarchy: BusinessDomainHierarchy,
): string[] {
  const set = new Set(keys)
  keys.forEach((key) => {
    getDescendants(key, hierarchy).forEach((c) => set.add(c))
  })
  return Array.from(set)
}

export function renameDomainInHierarchy(
  hierarchy: BusinessDomainHierarchy,
  from: string,
  to: string,
): BusinessDomainHierarchy {
  if (from === to) return normalizeHierarchy(hierarchy)
  const next = normalizeHierarchy(hierarchy)
  const out: BusinessDomainHierarchy = {}
  for (const [parent, children] of Object.entries(next)) {
    const newParent = parent === from ? to : parent
    const newChildren = children.map((c) => (c === from ? to : c))
    out[newParent] = Array.from(new Set(newChildren))
  }
  return normalizeHierarchy(out)
}

export function removeDomainFromHierarchy(
  hierarchy: BusinessDomainHierarchy,
  name: string,
): BusinessDomainHierarchy {
  const next = { ...hierarchy }
  delete next[name]
  for (const [parent, list] of Object.entries(next)) {
    const filtered = list.filter((c) => c !== name)
    if (filtered.length === 0) delete next[parent]
    else next[parent] = filtered
  }
  return next
}

export function clearBusinessDomainHierarchy(): BusinessDomainHierarchy {
  return {}
}

export type MainDomainSection<T> = {
  key: string
  name: string
  items: T[]
}

export type MainDomainGroup<T> = {
  key: string
  name: string
  hasChildren: boolean
  sections: MainDomainSection<T>[]
}

/**
 * 产品按 业务域 → 产品线 归组。
 * 产品 category = 产品线名（或业务域名）时挂入对应分组。
 * 若 category 曾是旧三级名且不在 hierarchy 中，则单独成组（当作无归属产品线）。
 */
export function groupByMainDomain<T>(
  items: T[],
  getKey: (item: T) => string,
  getLabel: (key: string) => string,
  hierarchy: BusinessDomainHierarchy,
): MainDomainGroup<T>[] {
  const childToParent = buildChildToParent(hierarchy)
  const mains = new Map<string, MainDomainGroup<T>>()
  const sectionMaps = new Map<string, Map<string, MainDomainSection<T>>>()

  function ensureMain(mainKey: string): MainDomainGroup<T> {
    let main = mains.get(mainKey)
    if (!main) {
      main = {
        key: mainKey,
        name: getLabel(mainKey),
        hasChildren: false,
        sections: [],
      }
      mains.set(mainKey, main)
      sectionMaps.set(mainKey, new Map())
    }
    return main
  }

  function ensureSection(
    mainKey: string,
    sectionKey: string,
    sectionName: string,
  ): MainDomainSection<T> {
    const sections = sectionMaps.get(mainKey)!
    let section = sections.get(sectionKey)
    if (!section) {
      section = { key: sectionKey, name: sectionName, items: [] }
      sections.set(sectionKey, section)
    }
    return section
  }

  for (const item of items) {
    const leafKey = getKey(item)
    const parent = childToParent.get(leafKey)
    if (parent) {
      // category 是产品线
      const main = ensureMain(parent)
      main.hasChildren = true
      ensureSection(parent, leafKey, getLabel(leafKey)).items.push(item)
      continue
    }

    const lines = hierarchy[leafKey]
    if (lines && lines.length > 0) {
      // category 恰好是业务域：算业务域直属
      ensureMain(leafKey)
      ensureSection(leafKey, '__direct__', '').items.push(item)
      continue
    }

    // 无层级：自身作为独立「业务域」块展示
    ensureMain(leafKey)
    ensureSection(leafKey, '__direct__', '').items.push(item)
  }

  // 保证业务域下已配置的产品线即使暂无产品也占位？不需要，按有产品的 sections 即可

  const groups = Array.from(mains.values())
  for (const group of groups) {
    const sections = Array.from(sectionMaps.get(group.key)!.values())
    group.sections = sections.sort((a, b) => {
      if (!a.name) return -1
      if (!b.name) return 1
      return a.name.localeCompare(b.name, 'zh-CN')
    })
    group.hasChildren = group.sections.some((s) => Boolean(s.name))
  }
  return groups.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}
