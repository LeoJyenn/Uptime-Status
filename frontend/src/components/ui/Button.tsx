import clsx from 'clsx';
import { Loader2 } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonSize = 'sm' | 'md' | 'lg';
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'subtle' | 'danger';

const ICON_SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 w-8 min-w-8',
  md: 'h-9 w-9 min-w-9',
  lg: 'h-11 w-11 min-w-11',
};

const TEXT_SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-2.5 text-[12.5px]',
  md: 'h-9 px-3 text-[13px]',
  lg: 'h-11 px-4 text-[14px]',
};

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-[var(--polaris-ink)] text-[var(--polaris-canvas)] hover:opacity-85',
  secondary: 'border border-[var(--polaris-line-strong)] bg-[var(--polaris-card)] text-[var(--polaris-ink-2)] hover:border-[var(--polaris-line-strong)] hover:bg-[var(--polaris-hover)] hover:text-[var(--polaris-ink)]',
  ghost: 'text-[var(--polaris-ink-3)] hover:bg-[var(--polaris-hover)] hover:text-[var(--polaris-ink)]',
  subtle: 'bg-[var(--polaris-active)] text-[var(--polaris-ink-2)] hover:bg-[var(--polaris-hover)] hover:text-[var(--polaris-ink)]',
  danger: 'bg-danger text-white hover:opacity-85',
};

const BASE = 'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50';

/** Shared class names for places that must render a link or a custom button element. */
export function buttonClassName(options: { variant?: ButtonVariant; size?: ButtonSize; icon?: boolean; className?: string } = {}) {
  const { variant = 'secondary', size = 'md', icon = false, className } = options;
  return clsx(BASE, VARIANTS[variant], icon ? ICON_SIZES[size] : TEXT_SIZES[size], className);
}

export const iconButtonClass = (options: { size?: ButtonSize; variant?: ButtonVariant; className?: string } = {}) =>
  buttonClassName({ ...options, icon: true });

function Spinner({ size }: { size: ButtonSize }) {
  return <Loader2 size={size === 'sm' ? 14 : 15} className="animate-spin" aria-hidden="true" />;
}

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  startContent?: ReactNode;
  endContent?: ReactNode;
  children?: ReactNode;
  type?: 'button' | 'submit' | 'reset';
};

/** Shared text/action button with consistent sizing, disabled and loading behaviour. */
export function Button({ variant, size = 'md', loading = false, disabled, className, startContent, endContent, children, type = 'button', ...props }: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || props['aria-busy'] || undefined}
      className={buttonClassName({ variant, size, className })}
    >
      {loading ? <Spinner size={size} /> : startContent}
      {children}
      {endContent}
    </button>
  );
}

type IconButtonProps = Omit<ButtonProps, 'children' | 'aria-label'> & {
  label: string;
  title?: string;
  children: ReactNode;
};

/** Icon-only button; a label is required so every icon control has an accessible name. */
export function IconButton({ label, title, variant = 'ghost', size = 'sm', loading = false, disabled, className, children, ...props }: IconButtonProps) {
  return (
    <button
      {...props}
      type={props.type ?? 'button'}
      aria-label={label}
      title={title ?? label}
      disabled={disabled || loading}
      aria-busy={loading || props['aria-busy'] || undefined}
      className={iconButtonClass({ variant, size, className })}
    >
      {loading ? <Spinner size={size} /> : children}
    </button>
  );
}
