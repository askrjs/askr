import type { JSX } from "@askrjs/askr/jsx-runtime";
import { Link } from "@askrjs/askr/router";
import { defineScope, readScope, state } from "@askrjs/askr";
import { controllableState } from "@askrjs/askr/foundations/state";
import { composeHandlers, composeRefs, type Ref } from "@askrjs/askr/foundations/utilities";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
} from "@askrjs/ui";
import { Command } from "../catalog";
import { classes } from "../_internal/classes";
import type {
  CommandPaletteContentProps,
  CommandPaletteLinkProps,
  CommandPaletteListProps,
  CommandPaletteProps,
  CommandPaletteTriggerAsChildProps,
  CommandPaletteTriggerProps,
} from "./command-palette.types";

type CommandPaletteContextValue = {
  close: () => void;
};

const CommandPaletteContext = defineScope<CommandPaletteContextValue | null>(null);

function readCommandPaletteContext(): CommandPaletteContextValue {
  const context = readScope(CommandPaletteContext);
  if (!context) {
    throw new Error("CommandPalette components must be used within <CommandPalette>");
  }
  return context;
}

/**
 * Root dialog wrapper for a searchable command palette. Manages open state
 * (controlled or uncontrolled) and delegates focus restoration to the dialog.
 */
export function CommandPalette(props: CommandPaletteProps): JSX.Element {
  const { children, defaultOpen = false, onOpenChange, open, ...rest } = props;
  const openState = controllableState({
    defaultValue: defaultOpen,
    onChange: onOpenChange,
    value: open,
  });
  const isOpen = openState();

  return (
    <CommandPaletteContext value={{ close: () => openState.set(false) }}>
      <Dialog {...rest} open={isOpen} onOpenChange={openState.set}>
        {children}
      </Dialog>
    </CommandPaletteContext>
  );
}

/** Trigger that opens the {@link CommandPalette}, registering itself so focus returns here on close. */
export function CommandPaletteTrigger(props: CommandPaletteTriggerProps): JSX.Element;
export function CommandPaletteTrigger(props: CommandPaletteTriggerAsChildProps): JSX.Element;
export function CommandPaletteTrigger(
  props: CommandPaletteTriggerProps | CommandPaletteTriggerAsChildProps,
): JSX.Element {
  readCommandPaletteContext();
  // Narrow the slotted and native overloads before forwarding their different ref types.
  if (props.asChild) return <DialogTrigger {...props} />;
  return <DialogTrigger {...props} />;
}

function preventDismiss(event: Event, shouldDismiss: boolean): void {
  if (!shouldDismiss) {
    event.preventDefault();
  }
}

/**
 * Dialog content for a {@link CommandPalette}: renders the overlay, an
 * accessible (visually hidden) title/description, and a `Command` list,
 * moving initial focus to `initialFocus` (defaults to the search input) once
 * mounted, and optionally suppressing dismiss-on-escape/backdrop.
 */
export function CommandPaletteContent(props: CommandPaletteContentProps): JSX.Element {
  readCommandPaletteContext();
  const {
    children,
    class: className,
    closeOnBackdrop = true,
    closeOnEscape = true,
    description,
    initialFocus = '[data-slot="command-input"]',
    onEscapeKeyDown,
    onInteractOutside,
    onPointerDownOutside,
    overlayProps,
    ref,
    title,
    ...rest
  } = props;
  // Portal refs can be rebound during dismissal. Check the committed dialog
  // state before moving focus so a closing palette leaves restored focus alone.
  const focus = state({ node: null as HTMLDivElement | null })();
  const focusInitialTarget = (node: HTMLDivElement | null) => {
    if (!node) return;
    queueMicrotask(() => {
      if (!node.isConnected) return;
      if (node.dataset.state !== "open") {
        focus.node = null;
        return;
      }
      if (focus.node === node) return;
      focus.node = node;
      if (initialFocus === false) return;
      const target =
        typeof initialFocus === "function"
          ? initialFocus()
          : node.querySelector<HTMLElement>(initialFocus);
      target?.focus();
    });
  };
  const contentRef = ref
    ? composeRefs(ref as Ref<HTMLDivElement>, focusInitialTarget)
    : focusInitialTarget;

  return (
    <DialogPortal>
      <DialogOverlay {...overlayProps} data-command-palette-overlay="" />
      <DialogContent
        {...rest}
        class={className}
        data-command-palette-content=""
        ref={contentRef}
        onEscapeKeyDown={(event) => {
          onEscapeKeyDown?.(event);
          preventDismiss(event, closeOnEscape);
        }}
        onInteractOutside={(event) => {
          onInteractOutside?.(event);
          preventDismiss(event, closeOnBackdrop);
        }}
        onPointerDownOutside={(event) => {
          onPointerDownOutside?.(event);
          preventDismiss(event, closeOnBackdrop);
        }}
      >
        <DialogTitle class="sr-only">{title}</DialogTitle>
        {description ? <DialogDescription class="sr-only">{description}</DialogDescription> : null}
        <Command>{children}</Command>
      </DialogContent>
    </DialogPortal>
  );
}

function noop(): void {}

function composeBeforeNavigate(
  close: () => void,
  closeOnSelect: boolean,
  beforeNavigate: CommandPaletteLinkProps["onBeforeNavigate"],
  onPress: CommandPaletteLinkProps["onPress"],
): (event: Event) => void {
  // Each step is skipped once the default is prevented. Composing keeps the
  // timer of a debounced or throttled `onPress` across renders. The no-ops keep
  // the check when a step is missing.
  return composeHandlers<[Event]>(
    beforeNavigate ?? noop,
    composeHandlers<[Event]>(onPress ?? noop, closeOnSelect ? () => close() : noop),
  );
}

/** A navigable result row that closes the palette on selection (unless `closeOnSelect` is `false`) and supports cancelling navigation via `onBeforeNavigate`. */
export function CommandPaletteLink(props: CommandPaletteLinkProps): JSX.Element {
  const {
    children,
    class: className,
    closeOnSelect = true,
    onBeforeNavigate,
    onPress,
    ...rest
  } = props;
  const palette = readCommandPaletteContext();
  return (
    <li data-command-palette-result="">
      <Link
        {...rest}
        class={className}
        data-slot="command-item"
        onPress={composeBeforeNavigate(palette.close, closeOnSelect, onBeforeNavigate, onPress)}
      >
        {children}
      </Link>
    </li>
  );
}

/** Renders the `<ul>` list wrapper for {@link CommandPalette} results. */
export function CommandPaletteList(props: CommandPaletteListProps): JSX.Element {
  const { children, class: className, ...rest } = props;
  return (
    <ul {...rest} class={classes(className)} data-slot="command-list">
      {children}
    </ul>
  );
}
