import { useOverlayOpen } from "./overlays";

/** A simple in-app view of one image, shared by sent-message thumbnails. */
export default function ImageViewer({
  name,
  mediaType,
  base64,
  onClose,
}: {
  name: string;
  mediaType: string;
  base64: string;
  onClose: () => void;
}) {
  useOverlayOpen(true);
  return (
    <div
      className="rd-image-view"
      role="dialog"
      aria-modal="true"
      aria-label="Image viewer"
      onClick={onClose}
    >
      <div className="rd-image-view-box" onClick={(event) => event.stopPropagation()}>
        <img src={`data:${mediaType};base64,${base64}`} alt={name} />
        <button
          type="button"
          className="rd-sheet-close"
          aria-label="Close image viewer"
          onClick={onClose}
        >
          ×
        </button>
      </div>
    </div>
  );
}
