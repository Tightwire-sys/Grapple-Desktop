import {
  useEffect,
  useState,
} from "react";
import { errorText } from "../../core/errors";
import type { Entry } from "../../ipc/library";
import { linkList } from "../../ipc/links";
import {
  FolderSmallIcon,
  NoteGlyph,
} from "../icons/FileIcons";
import FileKindIcon from "../pixels/FileKindIcon";
import { CloudMark } from "../files/cloud";
import OverflowText from "../primitives/OverflowText";

export default function LinkedFilesView({
  project,
  name,
  path,
  libraryRev,
  onPathChange,
  onOpenFile,
}: {
  project: string;
  name: string;
  path: string;
  libraryRev: number;
  onPathChange: (next: string) => void;
  onOpenFile: (path: string) => void;
}) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prefix = `@${name}`;
  const rest = path.startsWith(prefix) ? path.slice(prefix.length).replace(/^\//, "") : "";
  const crumbs = rest.split("/").filter((part) => part.length > 0);

  useEffect(() => {
    let cancelled = false;
    void linkList(project, path).then(
      (list) => {
        if (cancelled) return;
        setEntries(
          [...list].sort((left, right) => {
            const leftFolder = left.kind === "folder" ? 0 : 1;
            const rightFolder = right.kind === "folder" ? 0 : 1;
            return leftFolder - rightFolder || left.name.localeCompare(right.name);
          }),
        );
        setError(null);
      },
      (caught: unknown) => {
        if (cancelled) return;
        setEntries([]);
        setError(errorText(caught, "This linked folder is not available."));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [project, path, libraryRev]);

  const count = entries?.length ?? 0;
  return (
    <section className="rd-files" aria-label={`Linked folder ${name}`}>
      <nav className="rd-path" aria-label="Path">
        <button
          type="button"
          className="rd-path-seg"
          aria-current={crumbs.length === 0 ? "page" : undefined}
          onClick={() => onPathChange(prefix)}
        >
          {name}
        </button>
        {crumbs.map((part, index) => {
          const crumbPath = `${prefix}/${crumbs.slice(0, index + 1).join("/")}`;
          return (
            <span key={crumbPath} style={{ display: "contents" }}>
              <span className="rd-path-sep">/</span>
              <button
                type="button"
                className="rd-path-seg"
                aria-current={index === crumbs.length - 1 ? "page" : undefined}
                onClick={() => onPathChange(crumbPath)}
              >
                {part}
              </button>
            </span>
          );
        })}
        <span className="rd-path-tail">
          {`${count} ${count === 1 ? "item" : "items"}`}
        </span>
      </nav>
      {error !== null ? (
        <div className="rd-doc-empty">
          <p>{error}</p>
        </div>
      ) : (
        <div
          role="grid"
          aria-label={`Linked folder ${name}`}
          style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}
        >
          <div className="rd-cols" role="row">
            <span />
            <span className="rd-col">name</span>
            <span className="rd-col rd-col--num">modified</span>
            <span className="rd-col rd-col--num">tokens</span>
          </div>
          <div className="rd-list">
            {(entries ?? []).map((entry) => {
              const childPath = `${path}/${entry.name}`;
              const folder = entry.kind === "folder";
              return (
                <div
                  key={entry.name}
                  role="row"
                  tabIndex={0}
                  className="rd-frow"
                  data-path={childPath}
                  style={{ cursor: "pointer" }}
                  onClick={() => {
                    if (folder) onPathChange(childPath);
                    else onOpenFile(childPath);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    if (folder) onPathChange(childPath);
                    else onOpenFile(childPath);
                  }}
                >
                  <span className="rd-frow-ico" aria-hidden="true">
                    {folder ? (
                      <FolderSmallIcon />
                    ) : entry.kind === "about" ? (
                      <NoteGlyph />
                    ) : (
                      <FileKindIcon name={entry.name} />
                    )}
                  </span>
                  <span className="rd-frow-name">
                    <span className="rd-frow-twist" aria-hidden="true" />
                    <OverflowText text={folder ? `${entry.name}/` : entry.name} />
                    <CloudMark path={childPath} cloud={entry.cloud} />
                  </span>
                  <span className="rd-frow-num">—</span>
                  <span className="rd-frow-num">—</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

