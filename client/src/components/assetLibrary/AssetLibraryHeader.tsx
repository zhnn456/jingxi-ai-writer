import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/layout/PageHeader";

interface AssetLibraryHeaderProps {
  icon: LucideIcon;
  title: string;
  description: string;
  context?: string;
  actions?: ReactNode;
  className?: string;
}

/**
 * 资产库页面头：统一委托 PageHeader（图标 + 两行固定区域），与全站页面头一致。
 */
export default function AssetLibraryHeader(props: AssetLibraryHeaderProps) {
  return (
    <PageHeader
      icon={props.icon}
      breadcrumb={props.context}
      title={props.title}
      description={props.description}
      actions={props.actions}
      className={props.className}
    />
  );
}
