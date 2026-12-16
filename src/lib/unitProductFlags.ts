import type { UnitProductSettlement } from "@/types";

/** 产品是否计入团队管理提成基数（无配置视为参与） */
export function isProductInTeamMgmtBase(
  upsList: UnitProductSettlement[],
  productId: string,
  unitId: string,
): boolean {
  const ups = upsList.find(
    (x) => x.productId === productId && x.salesUnitId === unitId,
  );
  return !ups?.excludeFromTeamMgmt;
}

/** 产品是否计入战报业绩汇入（无配置视为参与） */
export function isProductInPerformance(
  upsList: UnitProductSettlement[],
  productId: string,
  unitId: string,
): boolean {
  if (!productId || !unitId) return true;
  const ups = upsList.find(
    (x) => x.productId === productId && x.salesUnitId === unitId,
  );
  return !ups?.excludeFromPerformance;
}
