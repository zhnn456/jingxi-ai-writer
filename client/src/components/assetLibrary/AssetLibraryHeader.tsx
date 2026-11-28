import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/layout/PageHeader";

interface AssetLibraryHeaderProps {
  /** @deprecated 页面级图标已统一移除；保留参数以兼容既有调用方 */
  icon?: LucideIcon;
  title: string;
  description: string;
  context?: string;
  actions?: ReactNode;
  className?: string;
}

/**
 * 资产库页面头：统一委托 PageHeader，保证左对齐、无图标、24px 标题与全站一致。
 */
export default function AssetLibraryHeader(props: AssetLibraryHeaderProps) {
  return (
    <PageHeader
      breadcrumb={props.context}
      title={props.title}
      description={props.description}
      actions={props.actions}
      className={props.className}
    />
  );
}
