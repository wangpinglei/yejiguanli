import { useCallback, useEffect, useState } from "react";
import { syncOrdersApi } from "@/lib/api";
import {
  downloadSyncOrderFailuresExcel,
  fetchSyncOrderFailuresForExport,
  SYNC_FAILURE_EXPORT_MAX,
} from "@/lib/syncOrderFailuresExport";
import type { SyncOrderFailure } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ChevronLeft, ChevronRight, Download, RefreshCw, RotateCcw } from "lucide-react";

const CODE_LABEL: Record<string, string> = {
  invalid_fields: "字段无法识别",
  missing_required: "缺少必填",
  deleted_blocklist: "已删黑名单",
  db_error: "写入异常",
  upstream_error: "上游异常",
};

const SOURCE_LABEL: Record<string, string> = {
  push: "生态圈推送",
  pull: "主动拉取",
};

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 重试入库成功后刷新销售列表等 */
  onRetried?: () => void;
  canRetry?: boolean;
};

export function SyncOrderFailuresDialog({
  open,
  onOpenChange,
  onRetried,
  canRetry = false,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [items, setItems] = useState<SyncOrderFailure[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [detail, setDetail] = useState<SyncOrderFailure | null>(null);

  const totalPages = Math.max(1, Math.ceil(total / pageSize) || 1);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await syncOrdersApi.listFailures({
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      setItems(res.items || []);
      setTotal(res.total ?? 0);
    } catch {
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [page, pageSize]);

  useEffect(() => {
    if (open) {
      void load();
      setDetail(null);
    }
  }, [open, load]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const handleOpenChange = (next: boolean) => {
    if (next) {
      setPage(1);
    }
    onOpenChange(next);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const { rows, truncated, total: exportTotal } =
        await fetchSyncOrderFailuresForExport();
      if (rows.length === 0) {
        alert("暂无失败记录可导出");
        return;
      }
      downloadSyncOrderFailuresExcel(rows);
      if (truncated) {
        alert(
          `共 ${exportTotal} 条，已导出前 ${rows.length} 条（上限 ${SYNC_FAILURE_EXPORT_MAX} 条）`,
        );
      }
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "导出失败");
    } finally {
      setExporting(false);
    }
  };

  const handleRetry = async () => {
    if (!canRetry) {
      alert("当前账号无销售记录编辑权，无法重试同步");
      return;
    }
    if (
      !window.confirm(
        "将用失败记录里保存的原始订单数据再次写入销售记录。\n成功入库的会从失败列表清除；黑名单/无完整 payload 的仍会保留。\n是否继续？",
      )
    ) {
      return;
    }
    setRetrying(true);
    try {
      const res = await syncOrdersApi.retryFailures();
      let msg = res.message || "重试完成";
      if (res.errors?.length) {
        msg += `\n部分仍失败：${res.errors.slice(0, 3).join("；")}${
          res.errors.length > 3 ? "…" : ""
        }`;
      }
      alert(msg);
      setPage(1);
      setLoading(true);
      try {
        const listRes = await syncOrdersApi.listFailures({
          limit: pageSize,
          offset: 0,
        });
        setItems(listRes.items || []);
        setTotal(listRes.total ?? 0);
      } catch {
        setItems([]);
        setTotal(0);
      } finally {
        setLoading(false);
      }
      onRetried?.();
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : "一键重试失败");
    } finally {
      setRetrying(false);
    }
  };

  return (
  <>
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-5xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>生态圈推送失败记录</DialogTitle>
          <DialogDescription>
            同步被跳过或写入失败时在本系统留档（不含单位/人员名称对不上但仍入库的「软失败」）。
            共 {total} 条。可用「一键重新同步」按留档数据再次入库；销售人员不存在且单位能匹配时会自动建档。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span>每页</span>
            <Select
              value={String(pageSize)}
              onValueChange={(v) => {
                setPageSize(Number(v));
                setPage(1);
              }}
            >
              <SelectTrigger className="h-8 w-[5.5rem]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAGE_SIZE_OPTIONS.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span>条</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="bg-cyan-600 text-white hover:bg-cyan-700"
              disabled={!canRetry || retrying || loading || total === 0}
              onClick={() => void handleRetry()}
              title={
                !canRetry
                  ? "需要销售记录编辑权限才能重新同步"
                  : total === 0
                    ? "暂无失败记录"
                    : "用失败记录中的原始订单再次写入销售记录"
              }
            >
              <RotateCcw className={`mr-1.5 h-4 w-4 ${retrying ? "animate-spin" : ""}`} />
              {retrying ? "同步中…" : "一键重新同步"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exporting || total === 0}
              onClick={() => void handleExport()}
            >
              <Download className={`mr-1.5 h-4 w-4 ${exporting ? "opacity-50" : ""}`} />
              {exporting ? "导出中…" : "导出 Excel"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading || retrying}
              onClick={() => void load()}
            >
              <RefreshCw className={`mr-1.5 h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              刷新
            </Button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="whitespace-nowrap">时间</TableHead>
                <TableHead>原因</TableHead>
                <TableHead>客户</TableHead>
                <TableHead>产品</TableHead>
                <TableHead>单位</TableHead>
                <TableHead>订单号</TableHead>
                <TableHead className="w-16" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-12 text-center text-muted-foreground">
                    {loading ? "加载中…" : "暂无失败记录（部署后新产生的跳过/失败会出现在这里）"}
                  </TableCell>
                </TableRow>
              ) : (
                items.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      {row.createdAt?.replace("T", " ").slice(0, 19) || "—"}
                    </TableCell>
                    <TableCell className="max-w-[14rem]">
                      <div className="flex flex-wrap gap-1 mb-0.5">
                        <Badge variant="outline" className="text-xs font-normal">
                          {CODE_LABEL[row.failureCode] || row.failureCode || "—"}
                        </Badge>
                        <Badge variant="secondary" className="text-xs font-normal">
                          {SOURCE_LABEL[row.source] || row.source}
                        </Badge>
                      </div>
                      <p className="text-sm line-clamp-2" title={row.reason}>
                        {row.reason}
                      </p>
                    </TableCell>
                    <TableCell className="text-sm">{row.customerName || "—"}</TableCell>
                    <TableCell className="text-sm">{row.productName || "—"}</TableCell>
                    <TableCell className="text-sm max-w-[8rem] truncate" title={row.salesUnitName}>
                      {row.salesUnitName || "—"}
                    </TableCell>
                    <TableCell className="text-xs font-mono">
                      {row.externalOrderId || "—"}
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-xs"
                        onClick={() => setDetail(row)}
                      >
                        详情
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-sm text-muted-foreground">
            第 {total === 0 ? 0 : page} / {totalPages} 页
            {total > 0 && (
              <span className="ml-2">
                显示 {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} / {total}
              </span>
            )}
          </p>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8"
              disabled={loading || page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="h-4 w-4" />
              上一页
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8"
              disabled={loading || page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              下一页
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    <Dialog open={detail != null} onOpenChange={(v) => !v && setDetail(null)}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>失败详情</DialogTitle>
        </DialogHeader>
        {detail && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">原因</dt>
            <dd>{detail.reason}</dd>
            <dt className="text-muted-foreground">成交日</dt>
            <dd>{detail.saleDate || "—"}</dd>
            <dt className="text-muted-foreground">销售人员</dt>
            <dd>{detail.salesPersonName || "—"}</dd>
            <dt className="text-muted-foreground">原始 payload</dt>
            <dd className="col-span-2">
              <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap break-all">
                {detail.payloadJson
                  ? (() => {
                    try {
                      return JSON.stringify(JSON.parse(detail.payloadJson), null, 2);
                    } catch {
                      return detail.payloadJson;
                    }
                  })()
                  : "（无）"}
              </pre>
            </dd>
          </dl>
        )}
      </DialogContent>
    </Dialog>
  </>
  );
}