import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useOverlayOpen } from "../overlays";
import { windowContainer } from "./window-container";

/** The Settings sheet frame on Base UI's Dialog: Viewport, Popup, Title and Close. */
export default function SettingsDialog({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: (parts: { title: ReactNode; close: ReactNode }) => ReactNode;
}) {
  const popup = useRef<HTMLDivElement>(null);
  useOverlayOpen(open);
  useLayoutEffect(() => {
    if (!open) return;
    const element = popup.current;
    if (element !== null && !element.contains(document.activeElement)) element.focus();
  }, [open]);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal keepMounted container={windowContainer()}>
        <Dialog.Viewport className="rd-sheet-scrim">
          <Dialog.Popup ref={popup} initialFocus={popup} className="rd-sheet rd-sheet--settings">
            {children({
              title: <Dialog.Title className="rd-snav-title">Settings</Dialog.Title>,
              close: (
                <Dialog.Close className="rd-sx" aria-label="Close settings">
                  ×
                </Dialog.Close>
              ),
            })}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
