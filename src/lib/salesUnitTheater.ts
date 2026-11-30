/** 销售单位所属战区 */

export type SalesUnitTheater =
  | "east"
  | "south"
  | "west"
  | "central"
  | "north"
  | "other";

export const SALES_UNIT_THEATER_OPTIONS: {
  value: SalesUnitTheater;
  label: string;
}[] = [
  { value: "east", label: "东部战区" },
  { value: "south", label: "南部战区" },
  { value: "west", label: "西部战区" },
  { value: "central", label: "中部战区" },
  { value: "north", label: "北部战区" },
  { value: "other", label: "其他" },
];

export function normalizeSalesUnitTheater(
  value: string | null | undefined,
): SalesUnitTheater {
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

export function getSalesUnitTheaterLabel(
  value: string | null | undefined,
): string {
  const key = normalizeSalesUnitTheater(value);
  return (
    SALES_UNIT_THEATER_OPTIONS.find((o) => o.value === key)?.label || "其他"
  );
}
