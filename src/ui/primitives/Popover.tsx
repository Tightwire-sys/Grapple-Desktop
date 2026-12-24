import type { ReactElement, ReactNode, Ref } from "react";
import { Popover as BasePopover } from "@base-ui/react/popover";
import { useOverlayOpen } from "../overlays";

export type PopoverAnchor = Element | { getBoundingClientRect(): DOMRect };

interface PopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactElement;
  anchor?: PopoverAnchor | null;
  popupRef?: Ref<HTMLDivElement>;
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  collisionPadding?: number;
  collisionAvoidance?: {
    side?: "flip" | "none";
    align?: "flip" | "shift" | "none";
    fallbackAxisSide?: "start" | "end" | "none";
  };
  maxWidth?: string;
  initialFocus?: boolean;
}

/** The app's one anchored popover on Base UI, styled by its children's Readout classes. */
export default function Popover(props: PopoverProps) {
  useOverlayOpen(props.open);
  return (
    <BasePopover.Root
      open={props.open}
      onOpenChange={(next) => props.onOpenChange(next)}
      modal={false}
    >
      {props.trigger === undefined ? null : <BasePopover.Trigger render={props.trigger} />}
      <BasePopover.Portal>
        <BasePopover.Positioner
          className="t-popover-positioner"
          {...(props.anchor === undefined || props.anchor === null
            ? {}
            : { anchor: props.anchor as never })}
          side={props.side ?? "top"}
          align={props.align ?? "start"}
          sideOffset={props.sideOffset ?? 8}
          collisionPadding={props.collisionPadding ?? 8}
          {...(props.collisionAvoidance === undefined
            ? {}
            : { collisionAvoidance: props.collisionAvoidance })}
        >
          <BasePopover.Popup
            ref={props.popupRef}
            className={props.className}
            aria-label={props.ariaLabel}
            tabIndex={-1}
            style={props.maxWidth === undefined ? undefined : { maxWidth: props.maxWidth }}
            initialFocus={props.initialFocus}
          >
            {props.children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
