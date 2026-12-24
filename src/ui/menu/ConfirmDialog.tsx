import Confirm from "../primitives/Confirm";

interface ConfirmDialogProps {
  title: string;
  detail?: string;
  confirmLabel: string;
  cancelLabel?: string;
  note?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** The app's one confirm dialog, now on Base UI's AlertDialog. */
export default function ConfirmDialog(props: ConfirmDialogProps) {
  return <Confirm {...props} />;
}
