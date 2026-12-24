import { useEffect, useState } from "react";
import { EXPORT_MAX_BYTES } from "../core/config";
import type { ChatFile } from "../core/chat-file";
import { EXPORT_DEFAULT_SWITCHES } from "../core/export";
import type { ExportImageData, ExportSwitches } from "../core/export";
import { chatExport } from "../ipc/export";
import Sheet from "./primitives/Sheet";
import type * as ExportEngine from "./export/engine";

const BUILD_ERROR = "Grapple couldn't build this page.";
const TOO_LARGE = "Too large to save. Turn off Images.";

const TOGGLES: Array<{ key: keyof ExportSwitches; label: string; about: string }> = [
  { key: "receipts", label: "Receipts", about: "The model, tokens and cost of each reply" },
  { key: "images", label: "Images", about: "Pictures in the chat" },
  { key: "steps", label: "Steps", about: "The tools used and the files they opened" },
];

function exportSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ExportSheet({
  chat,
  threadId,
  loadError,
  onClose,
}: {
  chat: ChatFile | null;
  threadId?: string;
  loadError?: string | null;
  onClose: () => void;
}) {
  const [switches, setSwitches] = useState<ExportSwitches>(EXPORT_DEFAULT_SWITCHES);
  const [engine, setEngine] = useState<typeof ExportEngine | null>(null);
  const [images, setImages] = useState<Record<string, ExportImageData | null>>({});
  const [imagesReady, setImagesReady] = useState(false);
  const [html, setHtml] = useState("");
  const [title, setTitle] = useState(chat?.title ?? "");
  const [hiddenKeys, setHiddenKeys] = useState(0);
  const [bytes, setBytes] = useState<number | null>(null);
  const [phase, setPhase] = useState<"building" | "ready" | "error">("building");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void import("./export/engine").then(
      (module) => {
        if (!cancelled) setEngine(module);
      },
      () => {
        if (!cancelled) setPhase("error");
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (loadError !== undefined && loadError !== null) {
      setPhase("error");
      setBytes(null);
    }
  }, [loadError]);

  useEffect(() => {
    if (engine === null || chat === null) return;
    let cancelled = false;
    setImagesReady(false);
    setPhase("building");
    setBytes(null);
    void engine.loadExportImages(chat, threadId).then(
      (map) => {
        if (cancelled) return;
        setImages(map);
        setImagesReady(true);
      },
      () => {
        if (cancelled) return;
        setImages({});
        setImagesReady(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [engine, chat, threadId]);

  useEffect(() => {
    if (loadError !== undefined && loadError !== null) return;
    if (engine === null || chat === null || !imagesReady) {
      setPhase("building");
      setBytes(null);
      return;
    }
    try {
      const built = engine.buildExportPage({
        chat,
        ...(threadId === undefined ? {} : { threadId }),
        switches,
        images,
      });
      setTitle(built.title);
      setHtml(built.html);
      setHiddenKeys(built.hiddenKeys);
      setBytes(built.bytes);
      setPhase("ready");
    } catch {
      setPhase("error");
      setBytes(null);
    }
  }, [engine, chat, threadId, switches, images, imagesReady, loadError]);

  const overLimit = bytes !== null && bytes > EXPORT_MAX_BYTES;
  const canSave = phase === "ready" && bytes !== null && !overLimit && !saving;
  const sizeLine =
    phase !== "ready" || bytes === null
      ? ""
      : overLimit
        ? TOO_LARGE
        : exportSize(bytes);

  async function save(): Promise<void> {
    if (!canSave) return;
    setSaveError(null);
    setSaving(true);
    try {
      const saved = await chatExport(title, html);
      if (saved) onClose();
    } catch (caught: unknown) {
      setSaveError(caught instanceof Error ? caught.message : "That file could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title="Export this chat"
      ariaLabel="Export this chat"
      closeLabel="Close"
      popupClassName="rd-export"
      bodyClassName="rd-export-body"
    >
      <div className="rd-export-page">
        <iframe
          title="Preview of the exported chat"
          sandbox=""
          srcDoc={phase === "ready" ? html : ""}
        />
      </div>
      <div className="rd-export-side">
        <div className="rd-group">
          {TOGGLES.map((toggle) => (
            <div className="rd-set" key={toggle.key}>
              <div className="rd-tx">
                <b>{toggle.label}</b>
                <span>{toggle.about}</span>
              </div>
              <button
                type="button"
                className="rd-tog"
                role="switch"
                aria-label={toggle.label}
                aria-checked={switches[toggle.key]}
                onClick={() =>
                  setSwitches((current) => ({
                    ...current,
                    [toggle.key]: !current[toggle.key],
                  }))
                }
              />
            </div>
          ))}
        </div>
        <p className="rd-export-note">
          One web page that opens in any browser, even offline.
        </p>
        <p className="rd-export-note">
          Never included: your keys, memory, folder instructions, and what tools sent back.
        </p>
        {phase === "ready" && hiddenKeys > 0 ? (
          <p className="rd-export-note">
            {`${hiddenKeys} ${hiddenKeys === 1 ? "key" : "keys"} hidden.`}
          </p>
        ) : null}
        {phase === "error" ? (
          <p className="rd-export-note" role="alert">
            {BUILD_ERROR}
          </p>
        ) : null}
        {saveError !== null ? (
          <p className="rd-export-note" role="alert">
            {saveError}
          </p>
        ) : null}
        <div className="rd-export-foot">
          <span>{sizeLine}</span>
          <button type="button" className="rd-btn2" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="rd-btn2 rd-btn2--primary"
            disabled={!canSave}
            onClick={() => void save()}
          >
            Save…
          </button>
        </div>
      </div>
    </Sheet>
  );
}
