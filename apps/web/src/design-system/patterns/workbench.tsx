import { useContext, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Link } from "react-router-dom"
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  Inbox,
  LoaderCircle
} from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { ShellHeaderContext } from "./shell-header"

/**
 * The one page header. In the app it fills the top bar; on its own (hosted demo,
 * UI preview) it renders in place. Put the primary action last, and everything
 * secondary in a menu.
 */
export function PageHeader({
  title,
  back,
  meta,
  actions
}: {
  title: string
  /** Detail pages: where the back arrow goes. */
  back?: { label: string; to?: string; onClick?: () => void }
  /** A short status beside the title. Not a description. */
  meta?: ReactNode
  actions?: ReactNode
}) {
  const slots = useContext(ShellHeaderContext)
  const heading = (
    <div className="workbench-heading">
      {back &&
        (back.to ? (
          <Link
            to={back.to}
            className={buttonVariants({ variant: "ghost", size: "icon" })}
            aria-label={back.label}
            title={back.label}
          >
            <ArrowLeft aria-hidden="true" />
          </Link>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            onClick={back.onClick}
            aria-label={back.label}
            title={back.label}
          >
            <ArrowLeft aria-hidden="true" />
          </Button>
        ))}
      <h1 tabIndex={-1} data-page-title title={title}>
        {title}
      </h1>
      {meta && <div className="workbench-heading-meta">{meta}</div>}
    </div>
  )
  const buttons = actions && (
    <div className="workbench-header-actions">{actions}</div>
  )
  if (slots) {
    return (
      <>
        {slots.title && createPortal(heading, slots.title)}
        {slots.actions && buttons && createPortal(buttons, slots.actions)}
      </>
    )
  }
  return (
    <div className="workbench-page-header">
      {heading}
      {buttons}
    </div>
  )
}

/** Page body: one inset, one reading width. "full" is for tables and canvases. */
export function PageContent({
  width = "reading",
  className = "",
  children
}: {
  width?: "reading" | "wide" | "full"
  className?: string
  children: ReactNode
}) {
  return (
    <div className={`workbench-content ${className}`} data-width={width}>
      {children}
    </div>
  )
}

/** A flat row of figures. Each one may link to the list behind it. */
export function Stats({
  items
}: {
  items: { label: string; value: ReactNode; note?: ReactNode; to?: string }[]
}) {
  return (
    <div className="workbench-stats">
      {items.map((item) => {
        const body = (
          <>
            <span className="workbench-stat-label">{item.label}</span>
            <span className="workbench-stat-value">
              {item.value}
              {item.note && <small>{item.note}</small>}
            </span>
          </>
        )
        return item.to ? (
          <Link key={item.label} to={item.to} className="workbench-stat">
            {body}
          </Link>
        ) : (
          <div key={item.label} className="workbench-stat">
            {body}
          </div>
        )
      })}
    </div>
  )
}

/** Flat list. Rows separate by space and hover tone, not by cards or lines. */
export function List({
  label,
  children
}: {
  label?: string
  children: ReactNode
}) {
  return (
    <ul className="workbench-list" aria-label={label}>
      {children}
    </ul>
  )
}

/**
 * One list row: name, an optional second line, and quiet details on the right.
 * Pass `to` or `onClick` to make the name open the item across the whole row;
 * `trailing` controls stay separately clickable.
 */
export function ListRow({
  icon,
  title,
  detail,
  meta,
  trailing,
  to,
  onClick
}: {
  icon?: ReactNode
  title: ReactNode
  detail?: ReactNode
  meta?: ReactNode
  trailing?: ReactNode
  to?: string
  onClick?: () => void
}) {
  return (
    <li className="workbench-row">
      {icon && (
        <span className="workbench-row-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="workbench-row-body">
        {to ? (
          <Link to={to} className="workbench-row-title" data-nav-item>
            {title}
          </Link>
        ) : onClick ? (
          <button
            type="button"
            className="workbench-row-title"
            onClick={onClick}
            data-nav-item
          >
            {title}
          </button>
        ) : (
          <span className="workbench-row-title">{title}</span>
        )}
        {detail && <div className="workbench-row-detail">{detail}</div>}
      </div>
      {meta && <div className="workbench-row-meta">{meta}</div>}
      {trailing && <div className="workbench-row-trailing">{trailing}</div>}
    </li>
  )
}

export function ViewState({
  title,
  description,
  kind = "empty",
  action
}: {
  title: string
  description?: ReactNode
  kind?: "empty" | "error" | "loading" | "success"
  action?: ReactNode
}) {
  const Icon =
    kind === "error"
      ? AlertCircle
      : kind === "loading"
        ? LoaderCircle
        : kind === "success"
          ? CheckCircle2
          : Inbox
  return (
    <div
      className={`workbench-state workbench-state-${kind}`}
      role={
        kind === "error" ? "alert" : kind === "loading" ? "status" : undefined
      }
    >
      <span className="workbench-state-icon">
        <Icon
          className={kind === "loading" ? "animate-spin" : ""}
          aria-hidden="true"
        />
      </span>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {action && <div className="workbench-state-action">{action}</div>}
    </div>
  )
}
export function ErrorState({
  title = "This view is temporarily unavailable",
  error,
  retry
}: {
  title?: string
  error?: unknown
  retry: () => void
}) {
  return (
    <ViewState
      kind="error"
      title={title}
      description={
        error instanceof Error
          ? error.message
          : "Your data is still here. Try loading this view again."
      }
      action={
        <Button variant="outline" onClick={retry}>
          Try again
        </Button>
      }
    />
  )
}
export function StatusBadge({
  children,
  tone = "neutral",
  dot = false
}: {
  children: ReactNode
  tone?: "neutral" | "positive" | "warning" | "danger" | "accent"
  dot?: boolean
}) {
  return (
    <span className="workbench-badge" data-tone={tone}>
      {dot && <span className="workbench-status-dot" aria-hidden="true" />}
      {children}
    </span>
  )
}
export function SectionHeading({
  title,
  description,
  action
}: {
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="workbench-section-heading">
      <div>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  )
}
export function TextAction({
  children,
  onClick
}: {
  children: ReactNode
  onClick: () => void
}) {
  return (
    <button type="button" className="workbench-text-action" onClick={onClick}>
      {children}
      <ArrowUpRight aria-hidden="true" />
    </button>
  )
}
