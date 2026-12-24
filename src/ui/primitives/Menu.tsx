import { useCallback, useEffect, useMemo, useRef } from "react";
import { Menu } from "@base-ui/react/menu";
import { useOverlayOpen } from "../overlays";

export type MenuItem =
  | { separator: true }
  | { hint: string }
  | { note: string }
  | {
      label: string;
      onSelect?: () => void;
      submenu?: MenuItem[];
      disabled?: boolean;
      /** Show an accent check at the right, for a mode toggle. */
      checked?: boolean;
      /** A CSS colour for the little swatch before the label. */
      swatch?: string;
      /** A shortcut hint shown at the right of the row. */
      shortcut?: string;
    };

interface PointAnchor {
  getBoundingClientRect: () => DOMRect;
}

function pointAnchor(x: number, y: number): PointAnchor {
  const rect = {
    x,
    y,
    width: 0,
    height: 0,
    top: y,
    left: x,
    right: x,
    bottom: y,
    toJSON: () => ({}),
  } as DOMRect;
  return { getBoundingClientRect: () => rect };
}

function MenuRows({ items, label }: { items: MenuItem[]; label: string }) {
  return (
    <>
      {items.map((item, index) => {
        if ("separator" in item) {
          return <Menu.Separator key={`sep-${index}`} render={<hr />} />;
        }
        if ("hint" in item) {
          return (
            <div className="rd-plus-hint" role="note" key={`hint-${index}`}>
              {item.hint}
            </div>
          );
        }
        if ("note" in item) {
          return (
            <div className="rd-menu-note" role="note" key={`note-${index}`}>
              {item.note}
            </div>
          );
        }
        if (item.submenu !== undefined) {
          return (
            <div className="context-menu-row" key={`${item.label}-${index}`}>
              <Menu.SubmenuRoot disabled={item.disabled}>
                <Menu.SubmenuTrigger nativeButton render={<button type="button" />}>
                  {item.swatch ? (
                    <span
                      className="context-menu-swatch"
                      style={{ background: item.swatch }}
                      aria-hidden="true"
                    />
                  ) : null}
                  {item.label}
                  <span className="context-menu-arrow" aria-hidden="true">
                    ›
                  </span>
                </Menu.SubmenuTrigger>
                <Menu.Portal>
                  <Menu.Positioner className="context-menu-positioner" side="bottom" align="start" sideOffset={0}>
                    <Menu.Popup className="context-menu context-submenu" aria-label={`${label} submenu`}>
                      <MenuRows items={item.submenu ?? []} label={`${label} submenu`} />
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.SubmenuRoot>
            </div>
          );
        }
        return (
          <div className="context-menu-row" key={`${item.label}-${index}`}>
            <Menu.Item
              disabled={item.disabled}
              nativeButton
              render={<button type="button" />}
              onClick={() => item.onSelect?.()}
            >
              {item.swatch ? (
                <span
                  className="context-menu-swatch"
                  style={{ background: item.swatch }}
                  aria-hidden="true"
                />
              ) : null}
              {item.label}
              {item.checked === true ? (
                <span className="rd-menu-check" aria-hidden="true">
                  ✓
                </span>
              ) : null}
              {item.shortcut === undefined ? null : (
                <span className="context-menu-shortcut">{item.shortcut}</span>
              )}
            </Menu.Item>
          </div>
        );
      })}
    </>
  );
}

interface MenuSurfaceProps {
  items: MenuItem[];
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  x?: number;
  y?: number;
  anchor?: Element | null;
  returnFocusTo?: Element | null;
}

/** The one menu surface: Base UI's Menu rendered with the Readout context-menu classes. */
export default function MenuSurface(props: MenuSurfaceProps) {
  const { anchor, x, y, open, onOpenChange, items, label, returnFocusTo } = props;
  useOverlayOpen(open);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const openerRef = useRef<HTMLElement | null>(null);
  if (openerRef.current === null) {
    openerRef.current =
      returnFocusTo instanceof HTMLElement
        ? returnFocusTo
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
  }

  useEffect(
    () => () => {
      const opener = openerRef.current;
      if (opener && opener.isConnected) opener.focus();
    },
    [],
  );

  useEffect(() => {
    if (!open || !(anchor instanceof Element)) return;
    const ancestors: Element[] = [];
    let node = anchor.parentElement;
    while (node && node !== document.documentElement) {
      ancestors.push(node);
      node = node.parentElement;
    }
    const onScroll = (): void => onOpenChangeRef.current(false);
    for (const element of ancestors) element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      for (const element of ancestors) element.removeEventListener("scroll", onScroll);
    };
  }, [anchor, open]);

  const virtualAnchor = useMemo<PointAnchor | undefined>(
    () => (x !== undefined && y !== undefined ? pointAnchor(x, y) : undefined),
    [x, y],
  );
  const popupRef = useRef<HTMLDivElement | null>(null);
  const focusFirstItem = useCallback((node: HTMLDivElement | null) => {
    popupRef.current = node;
    if (!node) return;
    const first = node.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])');
    first?.focus();
  }, []);

  if (!open) return null;
  return (
    <Menu.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <Menu.Portal>
        <Menu.Positioner
          className="context-menu-positioner"
          anchor={anchor ?? virtualAnchor ?? null}
          side="bottom"
          align="start"
          sideOffset={0}
          collisionPadding={4}
        >
          <Menu.Popup
            ref={focusFirstItem}
            className="context-menu"
            aria-label={label}
            finalFocus={false}
            onKeyDownCapture={(event) => {
              const popup = popupRef.current;
              if (!popup) return;
              const target = event.target as HTMLElement;
              if (target.closest('[role="menu"]') !== popup) return;
              if (event.key === "Enter" || event.key === " ") {
                const item = target.closest<HTMLElement>('[role="menuitem"]');
                if (!item || item.getAttribute("aria-disabled") === "true") return;
                event.preventDefault();
                event.stopPropagation();
                item.click();
                return;
              }
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              const items = [
                ...popup.querySelectorAll<HTMLElement>(
                  '[role="menuitem"]:not([aria-disabled="true"])',
                ),
              ];
              const current = items.indexOf(document.activeElement as HTMLElement);
              if (current === -1 || items.length === 0) return;
              event.preventDefault();
              event.stopPropagation();
              const next =
                event.key === "ArrowDown"
                  ? (current + 1) % items.length
                  : (current - 1 + items.length) % items.length;
              items[next]?.focus();
            }}
          >
            <MenuRows items={items} label={label} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
