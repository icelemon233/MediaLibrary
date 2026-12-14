import type { ReactNode } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";

type MetricProps = {
  title: string;
  icon: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  chart?: ReactNode;
  tone?: "accent" | "warm" | "violet" | "mint";
  onClick: () => void;
  testId?: string;
};
export function HubLink({
  title,
  icon,
  value,
  unit,
  chart,
  tone = "accent",
  onClick,
  testId,
}: MetricProps) {
  return (
    <button
      type="button"
      className="cn-link"
      data-tone={tone}
      onClick={onClick}
      data-testid={testId}
    >
      <span className="cn-link-label">
        <span className="cn-symbol">{icon}</span>
        {title}
        <ChevronRight className="cn-go" aria-hidden="true" />
      </span>
      <span className="cn-link-content">
        <span className="cn-reading">
          {value}
          {unit && <small>{unit}</small>}
        </span>
        {chart}
      </span>
    </button>
  );
}
export function Hub({
  children,
  art,
  actions,
  label,
}: {
  children: ReactNode;
  art: ReactNode;
  actions: ReactNode;
  label: string;
}) {
  return (
    <section className="cn-hub" aria-label={label}>
      <div className="cn-focus">
        <div className="cn-summary">{children}</div>
        <div className="cn-illustration">{art}</div>
      </div>
      <nav className="cn-links" aria-label="常用功能">
        {actions}
      </nav>
    </section>
  );
}
export function BackHome({ onClick }: { onClick: () => void }) {
  return (
    <button
      className="cn-back"
      data-testid="back-home"
      type="button"
      onClick={onClick}
    >
      <ArrowLeft aria-hidden="true" />
      返回首页
    </button>
  );
}
export function SwitchRow<K extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly (readonly [K, string])[];
  value: K;
  onChange: (key: K) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="cn-switch" aria-label={label}>
      {options.map(([key, title]) => (
        <button
          key={key}
          type="button"
          disabled={disabled}
          aria-pressed={key === value}
          onClick={() => onChange(key)}
        >
          {title}
        </button>
      ))}
    </fieldset>
  );
}
