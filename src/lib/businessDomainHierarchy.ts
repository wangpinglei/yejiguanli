/** 业务域父子归属：仅存界面勾选关系，不改产品 category；名称均为已存在的业务域 */

export type BusinessDomainHierarchy = Record<string, string[]>

const STORAGE_KEY = 'pm_business_domain_hierarchy'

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
  return out
}

export function loadBusinessDomainHierarchy(): BusinessDomainHierarchy {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    return normalizeHierarchy(JSON.parse(raw))
  } catch {
    return {}
  }
}

export function saveBusinessDomainHierarchy(hierarchy: BusinessDomainHierarchy) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeHierarchy(hierarchy)))
}

/** 子域只能挂在一个父域下；勾选保存时从其它父域移除 */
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
  return next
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

/** 勾选父域时，结算/筛选包含其已确认的子属域 */
export function expandDomainSelection(
  keys: string[],
  hierarchy: BusinessDomainHierarchy,
): string[] {
  const set = new Set(keys)
  keys.forEach((key) => {
    const children = hierarchy[key]
    if (children) children.forEach((c) => set.add(c))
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