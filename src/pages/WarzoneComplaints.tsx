import { useCallback, useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { usePermissions } from "@/hooks/usePermissions";
import { warzoneComplaintsApi, type WarzoneComplaintItem } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

export default function WarzoneComplaints() {
  const { canView, canEdit } = usePermissions();
  const canViewPage = canView("warzone_complaints");
  const canEditPage = canEdit("warzone_complaints");

  const [list, setList] = useState<WarzoneComplaintItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<string>("all");
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async (p = page, st = status, kw = q) => {
    setLoading(true);
    setError("");
    try {
      const data = await warzoneComplaintsApi.list({
        page: p,
        pageSize: 20,
        status: st === "all" ? "" : st,
        q: kw,
      });
      setList(data.list || []);
      setTotal(data.total || 0);
      setPage(data.page || p);
    } catch (e: any) {
      setError(e.message || "加载失败");
      setList([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [page, status, q]);

  useEffect(() => {
    if (!canViewPage) return;
    void load(1, status, q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canViewPage]);

  if (!canViewPage) {
    return <Navigate to="/" replace />;
  }

  async function markStatus(id: string, next: number) {
    if (!canEditPage) return;
    try {
      await warzoneComplaintsApi.setStatus(id, next);
      await load(page, status, q);
    } catch (e: any) {
      setError(e.message || "操作失败");
    }
  }

  return (
    <div className="space-y-4 p-4 lg:p-6">
      <PageHeader
        title="战区投诉"
        description="仅权限分配中勾选「战区投诉」的账号可见 · 默认全员（含超管）不可见"
      />

      <div className="flex flex-wrap gap-2">
        <Select
          value={status}
          onValueChange={(v) => {
            setStatus(v);
            void load(1, v, q);
          }}
        >
          <SelectTrigger className="w-36 bg-white">
            <SelectValue placeholder="全部状态" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="0">待查阅</SelectItem>
            <SelectItem value="1">已查阅</SelectItem>
          </SelectContent>
        </Select>
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void load(1, status, q);
          }}
          placeholder="搜索内容/投诉人/对象"
          className="w-56 bg-white"
        />
        <Button type="button" onClick={() => void load(1, status, q)}>
          搜索
        </Button>
        <span className="self-center text-xs text-muted-foreground">共 {total} 条</span>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">
          {error}
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="p-8 text-center text-sm text-muted-foreground">加载中...</div>
          ) : list.length === 0 ? (
            <div className="p-8 text-center text-sm text-muted-foreground">暂无投诉</div>
          ) : (
            <ul className="divide-y">
              {list.map((row) => (
                <li key={row.id} className="p-4 lg:p-5">
                  <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                    <div className="text-sm">
                      <span className="font-medium text-foreground">#{row.id}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {formatDateTime(row.createTime)}
                      </span>
                      <span
                        className={`ml-2 inline-block rounded px-2 py-0.5 text-xs ${
                          row.status === 1
                            ? "bg-green-100 text-green-700"
                            : "bg-amber-100 text-amber-700"
                        }`}
                      >
                        {row.status === 1 ? "已查阅" : "待查阅"}
                      </span>
                    </div>
                    {canEditPage && (
                      <button
                        type="button"
                        onClick={() => void markStatus(row.id, row.status === 1 ? 0 : 1)}
                        className="text-xs text-primary hover:underline"
                      >
                        {row.status === 1 ? "标为待查阅" : "标为已查阅"}
                      </button>
                    )}
                  </div>
                  <p className="mb-1 text-sm text-muted-foreground">
                    <span className="text-muted-foreground/80">对象：</span>
                    {row.targetType === 1
                      ? `分仓 · ${row.targetDeptName || "-"}`
                      : `个人 · ${row.targetUserName || "-"}${
                          row.targetDeptName ? `（${row.targetDeptName}）` : ""
                        }`}
                  </p>
                  <p className="mb-2 text-sm text-muted-foreground">
                    <span className="text-muted-foreground/80">投诉人：</span>
                    {row.complainant}
                  </p>
                  <p className="whitespace-pre-wrap text-sm text-foreground">{row.content}</p>
                  {row.images?.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {row.images.map((url) => (
                        <a key={url} href={url} target="_blank" rel="noreferrer">
                          <img
                            src={url}
                            alt=""
                            className="h-20 w-20 rounded-lg border object-cover"
                          />
                        </a>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {total > 20 && (
        <div className="flex justify-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={page <= 1}
            onClick={() => void load(page - 1)}
          >
            上一页
          </Button>
          <span className="self-center text-sm text-muted-foreground">第 {page} 页</span>
          <Button
            type="button"
            variant="outline"
            disabled={page * 20 >= total}
            onClick={() => void load(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </div>
  );
}
