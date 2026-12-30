import React, { useEffect } from "react";
import { ChevronDown, Loader2, X } from "lucide-react";
import { THEME_IDS, THEMES, type ThemeId } from "@typibook/design-tokens";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: React.ReactNode;
  loading?: boolean;
}

export const Button: React.FC<ButtonProps> = ({
  variant = "secondary",
  size = "md",
  icon,
  loading = false,
  disabled,
  className = "",
  children,
  type = "button",
  ...rest
}) => {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`tb-btn tb-btn-${variant} tb-btn-${size} ${className}`.trim()}
      {...rest}
    >
      {loading ? <Loader2 size={14} className="tb-spin" /> : icon}
      {children}
    </button>
  );
};

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger" | "gold";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  size?: "sm" | "md";
  icon?: React.ReactNode;
}

export const Badge: React.FC<BadgeProps> = ({
  tone = "neutral",
  size = "md",
  icon,
  className = "",
  children,
  ...rest
}) => {
  const sizeClass = size === "sm" ? "tb-badge-sm" : "";
  return (
    <span className={`tb-badge tb-badge-${tone} ${sizeClass} ${className}`.trim()} {...rest}>
      {icon}
      {children}
    </span>
  );
};

export interface StatusPillProps {
  tone?: "neutral" | "accent" | "success" | "warning" | "danger";
  label: string;
  detail?: string;
  pulse?: boolean;
  className?: string;
}

export const StatusPill: React.FC<StatusPillProps> = ({
  tone = "neutral",
  label,
  detail,
  pulse = false,
  className = "",
}) => {
  return (
    <span className={`tb-status-pill ${className}`.trim()}>
      <span
        className={`tb-status-dot tb-status-dot-${tone} ${pulse ? "tb-status-dot-pulse" : ""}`.trim()}
      />
      <span style={{ color: "var(--tb-ink-primary)", fontWeight: 500 }}>{label}</span>
      {detail ? <span style={{ color: "var(--tb-ink-muted)" }}>· {detail}</span> : null}
    </span>
  );
};

export interface TabOption<T extends string = string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  badge?: string | number;
}

export interface TabsProps<T extends string = string> {
  items: TabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

export function Tabs<T extends string = string>({
  items,
  value,
  onChange,
  className = "",
}: TabsProps<T>): React.ReactElement {
  return (
    <div className={`tb-tabs ${className}`.trim()} role="tablist">
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-active={active ? "true" : "false"}
            className="tb-tab"
            onClick={() => onChange(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge !== 0 ? (
              <Badge tone={active ? "accent" : "neutral"} size="sm">
                {item.badge}
              </Badge>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  title?: string;
}

export interface SegmentedControlProps<T extends string = string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
}

export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
}: SegmentedControlProps<T>): React.ReactElement {
  return (
    <div className={`tb-segmented ${className}`.trim()} role="group" aria-label={ariaLabel}>
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            title={opt.title}
            data-active={active ? "true" : "false"}
            className="tb-segmented-item"
            onClick={() => onChange(opt.value)}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface CardProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "title"> {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  tone?: "paper" | "elevated" | "subtle";
  compact?: boolean;
  noPadding?: boolean;
}

export const Card: React.FC<CardProps> = ({
  title,
  subtitle,
  actions,
  tone = "paper",
  compact = false,
  noPadding = false,
  className = "",
  children,
  ...rest
}) => {
  const toneClass =
    tone === "elevated" ? "tb-card-elevated" : tone === "subtle" ? "tb-card-subtle" : "";
  return (
    <div className={`tb-card ${toneClass} ${className}`.trim()} {...rest}>
      {title || subtitle || actions ? (
        <div className="tb-card-header">
          <div style={{ minWidth: 0 }}>
            {title ? <h3 className="tb-card-title">{title}</h3> : null}
            {subtitle ? <p className="tb-card-subtitle">{subtitle}</p> : null}
          </div>
          {actions ? <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>{actions}</div> : null}
        </div>
      ) : null}
      {noPadding ? (
        children
      ) : (
        <div className={compact ? "tb-card-body-compact" : "tb-card-body"}>{children}</div>
      )}
    </div>
  );
};

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export const Select: React.FC<SelectProps> = ({
  value,
  options,
  onChange,
  ariaLabel,
  disabled,
  className = "",
  style,
}) => {
  return (
    <span className={`tb-select-wrap ${className}`.trim()} style={style}>
      <select
        className="tb-select"
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: "100%" }}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value} disabled={opt.disabled}>
            {opt.label}
          </option>
        ))}
      </select>
      <ChevronDown size={14} className="tb-select-chevron" />
    </span>
  );
};

export interface EmptyStateProps {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  className = "",
}) => {
  return (
    <div className={`tb-empty ${className}`.trim()}>
      {icon ? <div className="tb-empty-icon">{icon}</div> : null}
      <h4 className="tb-empty-title">{title}</h4>
      {description ? <p className="tb-empty-desc">{description}</p> : null}
      {action ? <div style={{ marginTop: 8 }}>{action}</div> : null}
    </div>
  );
};

export interface ThemeSwitcherProps {
  value: ThemeId;
  onChange: (theme: ThemeId) => void;
  className?: string;
}

export const ThemeSwitcher: React.FC<ThemeSwitcherProps> = ({
  value,
  onChange,
  className = "",
}) => {
  return (
    <div className={`tb-theme-switcher ${className}`.trim()} role="group" aria-label="纸面主题切换">
      {THEME_IDS.map((id) => {
        const theme = THEMES[id];
        const active = id === value;
        return (
          <button
            key={id}
            type="button"
            title={`${theme.name} — ${theme.description}`}
            data-active={active ? "true" : "false"}
            className="tb-theme-btn"
            onClick={() => onChange(id)}
          >
            <span
              className="tb-theme-swatch"
              style={{ backgroundColor: theme.colors.bgPaper }}
            />
            <span>{theme.shortLabel}</span>
          </button>
        );
      })}
    </div>
  );
};

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidth?: number;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  maxWidth = 520,
}) => {
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="tb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="tb-modal" style={{ maxWidth }}>
        <div className="tb-modal-header">
          <div>
            <h3 className="tb-card-title" style={{ fontSize: 16 }}>
              {title}
            </h3>
            {subtitle ? <p className="tb-card-subtitle">{subtitle}</p> : null}
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="关闭弹窗">
            <X size={15} />
          </Button>
        </div>
        <div className="tb-modal-body">{children}</div>
        {footer ? <div className="tb-modal-footer">{footer}</div> : null}
      </div>
    </div>
  );
};
