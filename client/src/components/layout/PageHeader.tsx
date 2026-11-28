import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * 页面头（全站唯一入口）
 *
 * 依据 docs/design/visual-spec.md：
 * - 一律左对齐，不居中；页面级不放图标。
 * - 标题固定 text-2xl / 600 / tracking-tight（24px，无衬线）。
 * - 副标题固定 text-sm / muted，最多两行。
 * - 面包屑可选，text-xs，位于标题上方。
 * - 操作区靠右，与标题基线区分离。
 */
export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  breadcrumb?: ReactNode;
  actions?: ReactNode;
  /** 标题下方的附属行（标签页、筛选等），与标题区保持 12px 间距 */
  children?: ReactNode;
  className?: string;
}

export function PageHeader(props: PageHeaderProps) {
  return (
    <header className={cn("border-b border-border/60 pb-4", props.className)}>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          {props.breadcrumb ? (
            <p className="mb-1 text-xs text-muted-foreground">{props.breadcrumb}</p>
          ) : null}
          <h1 className="truncate text-2xl font-semibold leading-tight tracking-tight text-foreground">
            {props.title}
          </h1>
          {props.description ? (
            <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
              {props.description}
            </p>
          ) : null}
        </div>
        {props.actions ? (
          <div className="mobile-full-actions flex shrink-0 flex-wrap items-center gap-2 lg:justify-end">
            {props.actions}
          </div>
        ) : null}
      </div>
      {props.children ? <div className="mt-3">{props.children}</div> : null}
    </header>
  );
}

export default PageHeader;

/** 页面内分节标题（H2）：16px / 600，用于标题块之间的层级区分 */
export function SectionHeading(props: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-end justify-between gap-2", props.className)}>
      <div className="min-w-0">
        <h2 className="text-base font-semibold leading-snug text-foreground">{props.title}</h2>
        {props.description ? (
          <p className="mt-1 text-sm text-muted-foreground">{props.description}</p>
        ) : null}
      </div>
      {props.actions ? <div className="flex shrink-0 items-center gap-2">{props.actions}</div> : null}
    </div>
  );
}
