import OverflowText from "../primitives/OverflowText";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { TrashItem } from "../../ipc/library";
import {
  trashDeleted,
  trashDisplayName,
  trashFrom,
  trashGoesIn,
} from "../../core/trash";
import { ChatGlyph, FolderSmallIcon, NoteGlyph } from "../icons/FileIcons";
import PixelArt from "../pixels/PixelArt";
import { DESKTOP_SPRITE_SCALE } from "../../core/config";

interface TrashViewProps {
  items: TrashItem[];
  retentionDays: number;
  nowMs: number;
  selected: string[];
  note: string | null;
  errorLine: string | null;
  onSelect: (trashName: string, additive: boolean) => void;
  onRestore: (trashNames: string[]) => void;
  onAskDelete: (trashNames: string[]) => void;
  onAskEmpty: () => void;
  onContextMenu: (trashName: string, x: number, y: number) => void;
  onNavigate: (dir: string) => void;
}

function KindIcon({ kind }: { kind: TrashItem["kind"] }) {
  if (kind === "folder") return <FolderSmallIcon />;
  if (kind === "about") return <NoteGlyph />;
  return <ChatGlyph />;
}

export default function TrashView(props: TrashViewProps) {
  function rowMenu(event: ReactMouseEvent, trashName: string): void {
    event.preventDefault();
    props.onContextMenu(trashName, event.clientX, event.clientY);
  }

  return (
    <section className="rd-files rd-files--trash" aria-label="Trash">
      <nav className="rd-path" aria-label="Path">
        <button
          type="button"
          className="rd-path-seg"
          onClick={() => props.onNavigate("")}
        >
          Library
        </button>
        <span className="rd-path-sep">/</span>
        <button type="button" className="rd-path-seg" aria-current="page">
          Trash
        </button>
        <span className="rd-path-tail">{`${props.items.length} ${props.items.length === 1 ? "item" : "items"}`}</span>
      </nav>

      <div className="trash-toolbar">
        <span className="t-sec">
          Items in the Trash are deleted forever after {props.retentionDays} days.
        </span>
        <button
          type="button"
          className="t-btn"
          disabled={props.items.length === 0}
          onClick={props.onAskEmpty}
        >
          Empty Trash…
        </button>
      </div>

      {props.errorLine ? <p className="trash-note error-text">{props.errorLine}</p> : null}
      {props.note ? <p className="trash-note t-sec">{props.note}</p> : null}

      {props.items.length === 0 ? (
        <div className="trash-empty">
          <PixelArt sprite="deskTrash" scale={DESKTOP_SPRITE_SCALE} />
          <p className="t-sec">The Trash is empty.</p>
        </div>
      ) : (
        <>
          <div className="rd-cols" role="row">
            <span />
            <span className="rd-col">name</span>
            <span className="rd-col rd-col--num">from</span>
            <span className="rd-col rd-col--num">deleted</span>
            <span className="rd-col rd-col--num">goes in</span>
          </div>
          <div className="rd-list">
            {props.items.map((item) => {
              const name = trashDisplayName(item.name, item.kind);
              const selected = props.selected.includes(item.trashName);
              return (
                <div
                  key={item.trashName}
                  role="row"
                  tabIndex={0}
                  aria-selected={selected}
                  className="rd-frow"
                  data-trash={item.trashName}
                  onClick={(event) =>
                    props.onSelect(item.trashName, event.shiftKey || event.metaKey || event.ctrlKey)
                  }
                  onContextMenu={(event) => rowMenu(event, item.trashName)}
                >
                  <span className="rd-frow-ico" aria-hidden="true">
                    <KindIcon kind={item.kind} />
                  </span>
                  <span className="rd-frow-name">
                    <span className="rd-frow-twist" aria-hidden="true" />
                    <OverflowText text={name} />
                    <span className="trash-actions">
                      <button
                        type="button"
                        className="t-btn t-btn--quiet"
                        aria-label={`Restore ${name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onRestore([item.trashName]);
                        }}
                      >
                        Restore
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn--quiet"
                        aria-label={`Delete forever ${name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onAskDelete([item.trashName]);
                        }}
                      >
                        Delete forever…
                      </button>
                    </span>
                  </span>
                  <span className="rd-frow-num">{trashFrom(item.originalPath)}</span>
                  <span className="rd-frow-num">{trashDeleted(item.trashedAt)}</span>
                  <span className="rd-frow-num">
                    {trashGoesIn(item.trashedAt, props.nowMs, props.retentionDays)}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
