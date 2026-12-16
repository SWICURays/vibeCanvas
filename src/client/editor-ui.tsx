import type { ReactNode } from "react";

export const ICON_SIZE = 15;

export function ToolButton({
  label,
  children,
  active,
  disabled,
  tone,
  onClick,
}: {
  label: string;
  children: ReactNode;
  active?: boolean;
  disabled?: boolean;
  tone?: "danger";
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={disabled}
      className={`tool-button ${active ? "active" : ""} ${tone ?? ""}`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function PanelHeader({
  title,
  detail,
}: {
  title: string;
  detail: string;
}) {
  return (
    <div className="panel-header">
      <strong>{title}</strong>
      <span>{detail}</span>
    </div>
  );
}
