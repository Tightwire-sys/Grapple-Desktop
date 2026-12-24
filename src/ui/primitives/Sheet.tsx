import type { ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useOverlayOpen } from "../overlays";
import { windowContainer } from "./window-container";

interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  ariaLabel: string;
  closeLabel: string;
  children: ReactNode;
  footer?: ReactNode;
  popupClassName?: string;
  bodyClassName?: string;
}

/** The Readout sheet on Base UI's Dialog: Viewport, Popup, Title and Close. */
export default function Sheet(props: SheetProps) {
  useOverlayOpen(props.open);
  return (
    <Dialog.Root
      open={props.open}
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
    >
      <Dialog.Portal keepMounted container={windowContainer()}>
        <Dialog.Viewport className="rd-sheet-scrim">
          <Dialog.Popup
            className={
              props.popupClassName === undefined
                ? "rd-sheet"
                : `rd-sheet ${props.popupClassName}`
            }
            aria-label={props.ariaLabel}
            aria-labelledby={undefined}
          >
            <div className="rd-sheet-head">
              <Dialog.Title className="rd-sheet-title" aria-label={props.ariaLabel}>
                {props.title}
              </Dialog.Title>
              <span className="rd-spacer" />
              <Dialog.Close className="rd-sheet-close" aria-label={props.closeLabel}>
                ×
              </Dialog.Close>
            </div>
            <div className={props.bodyClassName ?? "rd-sheet-body"}>{props.children}</div>
            {props.footer ? <div className="rd-form-foot">{props.footer}</div> : null}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
