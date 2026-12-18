import { useMemo, useState, type ReactNode } from "react";
import {
  ChevronDown,
  Download,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { UNCATEGORIZED, UNCATEGORIZED_LABEL } from "@/pages/ProductSettlement/components/m-business-domain-section";

export type SalesImportBatchChip = {
  hourKey: string;
  label: string;
  count: number;
  from: string;
  to: string;
};

export type SalesFilterChip = {
  key: string;
  label: string;
  onRemove: () => void;
};

type DuplicateFilter = "all" | "duplicate" | "similar" | "unique";
type ActivityFilter = "all" | "with" | "without";

type SalesRecordsFilterBarProps = {
  filteredCount: number;
  revenuePrefix: string;
  revenueLabel: string;
  revenueTitle: string;
  commissionLabel: string;
  onExport: () => void;
  filterHintWeak: boolean;

  search: string;
  onSearchChange: (value: string) => void;
  filterUnit: string;
  onFilterUnitChange: (value: string) => void;
  salesUnits: Array<{ id: string; name: string }>;
  filterPerson: string;
  onFilterPersonChange: (value: string) => void;
  personnelSelectItems: ReactNode;

  dateFrom: string;
  dateTo: string;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;

  showResignedPersonnel: boolean;
  onShowResignedChange: (value: boolean) => void;
  filterSync: string;
  onFilterSyncChange: (value: string) => void;
  filterDomain: string;
  onFilterDomainChange: (value: string) => void;
  domainOptions: string[];
  filterProduct: string;
  onFilterProductChange: (value: string) => void;
  productTypeOptions: Array<{ value: string; label: string }>;
  filterDuplicate: DuplicateFilter;
  onFilterDuplicateChange: (value: DuplicateFilter) => void;
  createdFrom: string;
  createdTo: string;
  onCreatedFromChange: (value: string) => void;
  onCreatedToChange: (value: string) => void;
  filterActivity: ActivityFilter;
  onFilterActivityChange: (value: ActivityFilter) => void;

  duplicateCountInFilters: number;
  similarCountInFilters: number;
  onToggleDuplicate: () => void;
  onToggleSimilar: () => void;

  syncFailureTotal: number;
  onOpenSyncFailures: () => void;

  recentImportBatches: SalesImportBatchChip[];
  createdHourFrom: string;
  createdHourTo: string;
  onApplyImportBatch: (batch: SalesImportBatchChip) => void;
  onClearCreatedFilters: () => void;
  onViewBatchOnly: () => void;

  canEdit: boolean;
  selectedCount: number;
  onSelectAllBatch: () => void;
  onBatchDelete: () => void;

  chips: SalesFilterChip[];
  onClearAllFilters: () => void;
};

function DateRangeFields({
  label,
  from,
  to,
  onFrom,
  onTo,
  accent = "sky",
  title,
}: {
  label: string;
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  accent?: "sky" | "violet";
  title?: string;
}) {
  const border = accent === "violet" ? "border-violet-200" : "border-sky-200";
  const text = accent === "violet" ? "text-violet-900" : "text-sky-900";
  return (
    <div className={`flex h-10 items-center gap-1.5 rounded-md border bg-white px-2 ${border}`}>
      <span className={`text-sm font-medium whitespace-nowrap ${text}`} title={title}>
        {label}
      </span>
      <Input
        type="date"
        value={from}
        max={to || undefined}
        onChange={(e) => onFrom(e.target.value)}
        className="h-8 w-[132px] border-0 px-1 text-sm shadow-none"
      />
      <span className="text-sm text-muted-foreground">至</span>
      <Input
        type="date"
        value={to}
        min={from || undefined}
        onChange={(e) => onTo(e.target.value)}
        className="h-8 w-[132px] border-0 px-1 text-sm shadow-none"
      />
    </div>
  );
}

export function SalesRecordsFilterBar(props: SalesRecordsFilterBarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);

  const selectedBatch = useMemo(
    () =>
      props.recentImportBatches.find(
        (batch) =>
          props.createdHourFrom === batch.from && props.createdHourTo === batch.to,
      ),
    [props.recentImportBatches, props.createdHourFrom, props.createdHourTo],
  );

  const moreCount = [
    props.filterSync !== "all",
    props.filterDomain !== "all",
    props.filterProduct !== "all",
    props.filterDuplicate !== "all",
    props.filterActivity !== "all",
    Boolean(props.createdFrom || props.createdTo),
    props.showResignedPersonnel,
  ].filter(Boolean).length;

  const batchBlocked =
    Boolean(selectedBatch) &&
    props.filteredCount === 0 &&
    (selectedBatch?.count || 0) > 0;

  return (
    <div className="mb-4 space-y-2.5 rounded-xl border border-sky-200 bg-sky-50/40 p-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium text-sky-900">
          订单核对筛选
          <span className="ml-2 font-normal text-sky-800/80">
            先选单位/人员/成交日期，再导出与销售对账
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge className="h-8 border border-sky-200 bg-white px-3 text-sm text-sky-900">
            已筛选 {props.filteredCount} 笔
          </Badge>
          <Badge
            className="h-8 border border-blue-200 bg-blue-100 px-3 text-sm text-blue-800"
            title={props.revenueTitle}
          >
            {props.revenuePrefix}
            {props.revenueLabel}
          </Badge>
          <Badge
            className="h-8 border border-violet-200 bg-violet-100 px-3 text-sm text-violet-800"
            title="按人员管理「人×产品」个人提成+特殊奖励预估（比例不含月门槛）"
          >
            提成预估 {props.commissionLabel}
          </Badge>
          <Button
            type="button"
            className="h-9 bg-sky-600 hover:bg-sky-700"
            onClick={props.onExport}
            disabled={props.filteredCount === 0}
          >
            <Download className="mr-1.5 h-4 w-4" />
            导出订单核对
          </Button>
        </div>
      </div>

      {props.filterHintWeak && (
        <p className="text-xs text-amber-800">
          尚未选择单位或成交日期，导出范围可能过大；建议先筛再对账。
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[15rem] flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="搜索人员/产品/客户/订单号..."
            value={props.search}
            onChange={(e) => props.onSearchChange(e.target.value)}
            className="h-10 border-sky-200 bg-white pl-10 text-base"
          />
        </div>
        <Select value={props.filterUnit} onValueChange={props.onFilterUnitChange}>
          <SelectTrigger className="h-10 w-40 border-sky-200 bg-white text-base font-medium">
            <SelectValue placeholder="筛选单位" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部单位</SelectItem>
            {props.salesUnits.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                {u.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={props.filterPerson} onValueChange={props.onFilterPersonChange}>
          <SelectTrigger className="h-10 w-40 border-sky-200 bg-white text-base font-medium">
            <SelectValue placeholder="筛选人员" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部人员</SelectItem>
            {props.personnelSelectItems}
          </SelectContent>
        </Select>
        <DateRangeFields
          label="成交日期"
          from={props.dateFrom}
          to={props.dateTo}
          onFrom={props.onDateFromChange}
          onTo={props.onDateToChange}
        />
        <Button
          type="button"
          variant="outline"
          className="h-10 border-sky-200 bg-white text-sky-900 hover:bg-sky-50"
          onClick={() => setMoreOpen((open) => !open)}
        >
          <SlidersHorizontal className="mr-1.5 h-4 w-4" />
          更多筛选
          {moreCount > 0 && (
            <span className="ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-sky-600 px-1.5 text-xs text-white">
              {moreCount}
            </span>
          )}
          <ChevronDown
            className={`ml-1 h-4 w-4 transition-transform ${moreOpen ? "rotate-180" : ""}`}
          />
        </Button>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {props.recentImportBatches.length > 0 && (
            <Popover open={batchOpen} onOpenChange={setBatchOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 border-violet-200 bg-white text-violet-900 hover:bg-violet-50"
                >
                  导入批次
                  <span className="ml-1.5 text-violet-700">
                    {selectedBatch
                      ? `${selectedBatch.label} · ${selectedBatch.count}笔`
                      : `${props.recentImportBatches.length} 个`}
                  </span>
                  <ChevronDown className="ml-1 h-4 w-4" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 p-2">
                <p className="px-2 pb-2 text-xs text-muted-foreground">
                  按录入小时汇总（≥20 笔）。点选后可全选再批量删除。
                </p>
                <div className="max-h-64 space-y-1 overflow-auto">
                  {props.recentImportBatches.map((batch) => {
                    const active =
                      props.createdHourFrom === batch.from &&
                      props.createdHourTo === batch.to;
                    return (
                      <button
                        key={batch.hourKey}
                        type="button"
                        className={
                          active
                            ? "flex w-full items-center justify-between rounded-md bg-violet-600 px-3 py-2 text-left text-sm text-white"
                            : "flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm text-violet-950 hover:bg-violet-50"
                        }
                        onClick={() => {
                          if (active) props.onClearCreatedFilters();
                          else props.onApplyImportBatch(batch);
                          setBatchOpen(false);
                        }}
                      >
                        <span>{batch.label}</span>
                        <span className={active ? "text-white/90" : "text-violet-700"}>
                          {batch.count} 笔
                        </span>
                      </button>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>
          )}
          <Button
            type="button"
            variant="outline"
            className="h-10 border-rose-200 bg-white text-rose-900 hover:bg-rose-50"
            onClick={props.onOpenSyncFailures}
            title={
              props.syncFailureTotal > 0
                ? `共 ${props.syncFailureTotal} 条推送失败记录`
                : "暂无推送失败记录"
            }
          >
            <span
              className={
                props.syncFailureTotal > 0
                  ? "mr-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1.5 text-xs font-semibold tabular-nums text-white"
                  : "mr-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-100 px-1.5 text-xs font-semibold tabular-nums text-rose-500"
              }
            >
              {props.syncFailureTotal}
            </span>
            推送失败记录
          </Button>
        </div>
      </div>

      {moreOpen && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-100 bg-white/70 p-2">
          <Select value={props.filterSync} onValueChange={props.onFilterSyncChange}>
            <SelectTrigger className="h-10 w-36 border-sky-200 bg-white text-sm">
              <SelectValue placeholder="数据来源" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部来源</SelectItem>
              <SelectItem value="synced">仅同步</SelectItem>
              <SelectItem value="manual">仅手动</SelectItem>
            </SelectContent>
          </Select>
          <Select value={props.filterDomain} onValueChange={props.onFilterDomainChange}>
            <SelectTrigger className="h-10 w-40 border-sky-200 bg-white text-sm">
              <SelectValue placeholder="业务域" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部业务域</SelectItem>
              {props.domainOptions.map((d) => (
                <SelectItem key={d} value={d}>
                  {d === UNCATEGORIZED ? UNCATEGORIZED_LABEL : d}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={props.filterProduct} onValueChange={props.onFilterProductChange}>
            <SelectTrigger className="h-10 min-w-[11rem] max-w-[14rem] border-sky-200 bg-white text-sm">
              <SelectValue placeholder="产品类型" />
            </SelectTrigger>
            <SelectContent className="max-h-[min(24rem,70vh)]">
              <SelectItem value="all">全部产品类型</SelectItem>
              {props.productTypeOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={props.filterDuplicate}
            onValueChange={(v) => props.onFilterDuplicateChange(v as DuplicateFilter)}
          >
            <SelectTrigger className="h-10 w-40 border-sky-200 bg-white text-sm">
              <SelectValue placeholder="重复信息" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部记录</SelectItem>
              <SelectItem value="duplicate">仅确定重复</SelectItem>
              <SelectItem value="similar">仅疑似相似</SelectItem>
              <SelectItem value="unique">仅非重复</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={props.filterActivity}
            onValueChange={(v: ActivityFilter) => props.onFilterActivityChange(v)}
          >
            <SelectTrigger className="h-10 w-40 border-sky-200 bg-white text-sm">
              <SelectValue placeholder="是否参加活动" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部活动状态</SelectItem>
              <SelectItem value="with">已参加活动</SelectItem>
              <SelectItem value="without">未参加活动</SelectItem>
            </SelectContent>
          </Select>
          <DateRangeFields
            label="录入时间"
            from={props.createdFrom}
            to={props.createdTo}
            onFrom={props.onCreatedFromChange}
            onTo={props.onCreatedToChange}
            accent="violet"
            title="手动录入或批量导入写入系统的时间"
          />
          <label className="flex h-10 cursor-pointer items-center gap-2 whitespace-nowrap px-1 text-sm text-muted-foreground">
            <Checkbox
              checked={props.showResignedPersonnel}
              onCheckedChange={(v) => props.onShowResignedChange(v === true)}
            />
            显示离职
          </label>
        </div>
      )}

      {(props.chips.length > 0 ||
        props.duplicateCountInFilters > 0 ||
        props.similarCountInFilters > 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {props.chips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              className="inline-flex h-8 items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 text-sm text-slate-700 hover:bg-slate-50"
              onClick={chip.onRemove}
              title={`清除：${chip.label}`}
            >
              {chip.label}
              <X className="h-3.5 w-3.5 text-slate-400" />
            </button>
          ))}
          {props.chips.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-sm text-slate-600"
              onClick={props.onClearAllFilters}
            >
              清空全部
            </Button>
          )}
          {props.duplicateCountInFilters > 0 && (
            <Button
              type="button"
              variant={props.filterDuplicate === "duplicate" ? "default" : "outline"}
              size="sm"
              className={
                props.filterDuplicate === "duplicate"
                  ? "h-8 rounded-full bg-orange-500 text-white hover:bg-orange-600"
                  : "h-8 rounded-full border-orange-300 bg-orange-100 text-orange-800 hover:bg-orange-200"
              }
              onClick={props.onToggleDuplicate}
            >
              确定重复 {props.duplicateCountInFilters} 笔
            </Button>
          )}
          {props.similarCountInFilters > 0 && (
            <Button
              type="button"
              variant={props.filterDuplicate === "similar" ? "default" : "outline"}
              size="sm"
              className={
                props.filterDuplicate === "similar"
                  ? "h-8 rounded-full bg-amber-500 text-white hover:bg-amber-600"
                  : "h-8 rounded-full border-amber-300 bg-amber-100 text-amber-800 hover:bg-amber-200"
              }
              onClick={props.onToggleSimilar}
            >
              疑似相似 {props.similarCountInFilters} 笔
            </Button>
          )}
        </div>
      )}

      {selectedBatch && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-violet-200 bg-violet-50/70 px-3 py-2 text-sm text-violet-950">
          <Badge className="bg-violet-100 text-violet-800">导入批次筛选中</Badge>
          <span>
            {selectedBatch.label} · 列表 {props.filteredCount} 笔 / 批次共 {selectedBatch.count} 笔
          </span>
          {batchBlocked && (
            <>
              <span className="text-violet-800">
                当前单位、人员或成交日期等条件挡住了该批次记录
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 border-violet-300"
                onClick={props.onViewBatchOnly}
              >
                只看该批次
              </Button>
            </>
          )}
          {props.canEdit && props.filteredCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 border-violet-300"
              onClick={props.onSelectAllBatch}
            >
              全选这批 ({props.filteredCount})
            </Button>
          )}
          {props.canEdit && props.selectedCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="h-8"
              onClick={props.onBatchDelete}
            >
              <Trash2 className="mr-1 h-3.5 w-3.5" />
              批量删除 ({props.selectedCount})
            </Button>
          )}
        </div>
      )}

      {!selectedBatch && (props.createdFrom || props.createdTo) && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-violet-200 bg-violet-50/70 px-3 py-2 text-sm text-violet-950">
          <Badge className="bg-violet-100 text-violet-800">录入时间筛选中</Badge>
          <span>
            当前 {props.filteredCount} 笔（{props.createdFrom || "…"} 至 {props.createdTo || "…"}）
          </span>
          {props.canEdit && props.filteredCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 border-violet-300"
              onClick={props.onSelectAllBatch}
            >
              全选这批 ({props.filteredCount})
            </Button>
          )}
          {props.canEdit && props.selectedCount > 0 && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="h-8"
              onClick={props.onBatchDelete}
            >
              <Trash2 className="mr-1 h-3.5 w-3.5" />
              批量删除 ({props.selectedCount})
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
