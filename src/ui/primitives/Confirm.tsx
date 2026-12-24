import { useEffect, useRef } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useOverlayOpen } from "../overlays";
import { windowContainer } from "./window-container";

interface ConfirmProps {
  title: string;
  detail?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Pass null to leave out the default "This can't be undone." line. */
  note?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** A blocking confirm on Base UI's AlertDialog, with the existing Readout buttons. */
export default function Confirm(props: ConfirmProps) {
  useOverlayOpen(true);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);
  return (
    <AlertDialog.Root
      open
      onOpenChange={(next) => {
        if (!next) props.onCancel();
      }}
    >
      <AlertDialog.Portal container={windowContainer()}>
        <AlertDialog.Viewport className="confirm-backdrop">
          <AlertDialog.Popup className="confirm-card">
            <AlertDialog.Title className="confirm-title">{props.title}</AlertDialog.Title>
            {props.detail ? (
              <AlertDialog.Description className="confirm-detail">
                {props.detail}
              </AlertDialog.Description>
            ) : null}
            {props.note === null ? null : (
              <p className="confirm-detail">{props.note ?? "This can't be undone."}</p>
            )}
            <div className="confirm-actions">
              <button
                ref={cancelRef}
                type="button"
                className="t-btn"
                onClick={props.onCancel}
              >
                {props.cancelLabel ?? "Cancel"}
              </button>
              <button type="button" className="t-btn t-btn--primary" onClick={props.onConfirm}>
                {props.confirmLabel}
              </button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
