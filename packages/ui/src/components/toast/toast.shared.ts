import { defineScope, readScope } from '@askrjs/askr';
import type { ToastVariant, ToastProps } from './toast.types';

/** What stays with one `Toast` for as long as it is mounted. */
export type ToastDeclaration = {
  /** A later mount is higher. */
  order: number;
  controlled: boolean;
  dismissed: boolean;
  /** Set for the update that answers a request to close. */
  closing?: ToastRegistration[];
};

/** What the `Toast`s of one id share. */
export type ToastSlot = {
  declarations: ToastRegistration[];
  /** The one the row was last given. */
  shown?: ToastDeclaration;
  /** The highest `order` seen. */
  latest: number;
  row: number;
  closed: boolean;
};

/** Toast Registration. */
export type ToastRegistration = {
  motion?: string;
  toastId: string;
  content: () => ToastProps;
  declaration: ToastDeclaration;
  slot: ToastSlot;
  rowKey: string;
};

/** Shape of the Toast Host Context Value. */
export type ToastHostContextValue = {
  hostId: string;
  duration: number;
  getToasts: () => ToastRegistration[];
  registerToast: (registration: ToastRegistration) => void;
  unregisterToast: (toastId: string, registration: ToastRegistration) => void;
};

/** Shape of the Toast Root Context Value. */
export type ToastRootContextValue = {
  hostId: string;
  toastId: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  titleId: string;
  descriptionId: string;
  variant?: ToastVariant;
  hasTitle: boolean;
  hasDescription: boolean;
  setNode: (node: HTMLElement | null) => void;
};

export const ToastHostContext = defineScope<ToastHostContextValue | null>(null);
export const ToastRootContext = defineScope<ToastRootContextValue | null>(null);

/**
 * Reads the Toast Host Context; throws if called outside its provider.
 */
export function readToastHostContext(): ToastHostContextValue {
  const context = readScope(ToastHostContext);

  if (!context) {
    throw new Error('Toast components must be used within <ToastHost>');
  }

  return context;
}

/**
 * Reads the Toast Root Context; throws if called outside its provider.
 */
export function readToastRootContext(): ToastRootContextValue {
  const context = readScope(ToastRootContext);

  if (!context) {
    throw new Error('Toast parts must be used within <Toast>');
  }

  return context;
}
