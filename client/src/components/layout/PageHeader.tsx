import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * 页面头（全站唯一入口）
 *
 * 依据 docs/design/visual-spec.md：
 * - 图标区 + 文字区固定：图标 40×40，文字区严格两行（主标一行、副标一行），不许多出第三行。
 * - 一律左对齐，不居中；主标 24px/600，单行截断；副标 14px 灰色，单行截断。
 * - 两行高度写死（h-8 + h-5），无副标时留空占位，保证各页标题基线绝对一致。
 */
export interface PageHeaderProps {
  icon: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  /** @deprecated 标题区只允许两行，面包屑不再渲染，保留参数仅为兼容旧调用 */
  breadcrumb?: ReactNode;
  actions?: ReactNode;
  /** 标题下方的附属行（标签页、筛选等），与标题区保持 12px 间距 */
  children?: ReactNode;
  className?: string;
}

export function PageHeader(props: PageHeaderProps) {
  const Icon = props.icon;

  return (
    <header className={cn("border-b border-border/60 pb-4", props.className)}>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border/80 bg-muted/35 text-foreground">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="h-8 truncate text-2xl font-semibold leading-8 tracking-tight text-foreground">
              {props.title}
            </h1>
            <p className="mt-1 h-5 max-w-3xl truncate text-sm leading-5 text-muted-foreground">
              {props.description ?? "\u00A0"}
            </p>
          </div>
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
