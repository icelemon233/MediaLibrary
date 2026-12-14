import { forwardRef } from "react";
import {
  Button as CinnaButton,
  Input,
  Select as CinnaSelect,
  Modal as CinnaModal,
  ConfigProvider,
  Checkbox,
  Switch,
} from "@cinna-design/react";
import type { ButtonProps, ModalProps, SelectProps } from "@cinna-design/react";
export function Button(props: ButtonProps) {
  return (
    <CinnaButton
      variant="secondary"
      size="small"
      shape="default"
      radius={8}
      shadow="none"
      activeShadow="none"
      ripple={false}
      {...props}
    />
  );
}
export const Modal = forwardRef<HTMLDivElement, ModalProps>((props, ref) => (
  <CinnaModal okText="确定" cancelText="取消" {...props} ref={ref} />
));
Modal.displayName = "Modal";
export const Select = forwardRef<HTMLDivElement, SelectProps>((props, ref) => (
  <CinnaSelect
    placeholder="请选择"
    notFoundContent="没有匹配项"
    {...props}
    ref={ref}
  />
));
Select.displayName = "Select";
export { Input, ConfigProvider, Checkbox, Switch };
export function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
export function ErrorNotice({
  message,
  onClose,
}: {
  message: string | null;
  onClose?: () => void;
}) {
  return message ? (
    <div className="error-notice" role="alert">
      <span>{message}</span>
      {onClose && (
        <button aria-label="关闭提示" onClick={onClose}>
          ×
        </button>
      )}
    </div>
  ) : null;
}
export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="empty-state">{children}</div>;
}
