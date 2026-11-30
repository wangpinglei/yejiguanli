import { memo, useState } from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

function lineClampClass(lineClamp: number): string {
  if (lineClamp >= 3) return "line-clamp-3";
  if (lineClamp === 2) return "line-clamp-2";
  if (lineClamp === 1) return "line-clamp-1";
  return "truncate";
}

type ExpandableCellTextProps = {
  text?: string;
  /** 弹层全文（可与列内 brief 不同） */
  detailText?: string;
  emptyText?: string;
  label?: string;
  maxLen?: number;
  /** 0 = 单行省略；2/3 = 多行折行 */
  lineClamp?: number;
  className?: string;
  textClassName?: string;
  align?: "left" | "center";
};

/** 长文本列内折行；仅在点击时才挂载 Popover，避免表格内成百上千个 Radix 根节点拖慢点击 */
function ExpandableCellTextInner({
  text,
  detailText,
  emptyText = "-",
  label = "完整内容",
  maxLen = 10,
  lineClamp = 2,
  className = "w-full min-w-0",
  textClassName = "text-base",
  align = "left",
}: ExpandableCellTextProps) {
  const [open, setOpen] = useState(false);
  const value = (text || "").trim();
  if (!value) {
    return <span className={`${textClassName} text-muted-foreground`}>{emptyText}</span>;
  }
  const full = (detailText || value).trim();
  const hasDetail = full.length > 0 && full !== value;
  const needPopover = hasDetail || value.length > maxLen;
  const wrap = `box-border max-w-full block break-words whitespace-normal overflow-hidden ${lineClampClass(lineClamp)}`;
  const alignCls = align === "center" ? "text-center" : "text-left";
  if (!needPopover) {
    return <span className={`${textClassName} ${wrap} ${alignCls} ${className}`}>{value}</span>;
  }

  const btnClass = `${textClassName} ${alignCls} text-primary hover:underline cursor-pointer ${wrap} ${className}`;

  // 关闭时不挂载 Popover：本页表格每行最多 6 个可展开格，50 行 ≈ 300 个常驻 Popover 会明显拖慢点击重绘
  if (!open) {
    return (
      <button
        type="button"
        className={btnClass}
        title="点击查看完整内容"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
      >
        {value}
      </button>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={btnClass}
          title="点击查看完整内容"
        >
          {value}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[min(24rem,92vw)] p-3">
        <p className="mb-1 text-sm text-muted-foreground">{label}</p>
        <p className="text-base break-words whitespace-pre-wrap">{full}</p>
      </PopoverContent>
    </Popover>
  );
}

export const ExpandableCellText = memo(ExpandableCellTextInner);
