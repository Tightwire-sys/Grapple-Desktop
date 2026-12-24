import { useSyncExternalStore } from "react";
import {
  CLOUD_BUSY_LABEL,
  CLOUD_LABEL,
  CLOUD_SLOW_TEXT,
  cloudFailureText,
} from "../../core/cloud";
import * as libraryIpc from "../../ipc/library";
import * as linksIpc from "../../ipc/links";

const busyCounts = new Map<string, number>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Marks a path as downloading until the returned release function is called. */
export function beginCloudBusy(path: string): () => void {
  busyCounts.set(path, (busyCounts.get(path) ?? 0) + 1);
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (busyCounts.get(path) ?? 0) - 1;
    if (next <= 0) busyCounts.delete(path);
    else busyCounts.set(path, next);
    notify();
  };
}

export function useCloudBusy(path: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (busyCounts.get(path) ?? 0) > 0,
    () => false,
  );
}

export function CloudMark({
  path,
  cloud,
}: {
  path: string;
  cloud?: boolean;
}): React.ReactNode {
  const busy = useCloudBusy(path);
  if (cloud !== true) return null;
  const label = busy ? CLOUD_BUSY_LABEL : CLOUD_LABEL;
  return (
    <span
      className="rd-cloud"
      role="img"
      aria-label={label}
      title={label}
      data-busy={busy ? "" : undefined}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4.6 12.5h6.9a2.75 2.75 0 0 0 .4-5.47A4 4 0 0 0 4.2 6.6a3 3 0 0 0 .4 5.9z" />
      </svg>
    </span>
  );
}

export function CloudWait({
  kind,
  phase,
  onRetry,
}: {
  kind: "file" | "chat";
  phase: "waiting" | "slow" | "failed";
  onRetry: () => void;
}): React.ReactNode {
  return (
    <div className="rd-doc-empty" role="status">
      {phase === "failed" ? (
        <>
          <p>{cloudFailureText(kind)}</p>
          <button type="button" className="t-btn" onClick={onRetry}>
            Try again
          </button>
        </>
      ) : (
        <>
          <p className="rd-cloud-wait">
            <span className="rd-mic-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            Downloading from iCloud
          </p>
          {phase === "slow" ? <p>{CLOUD_SLOW_TEXT}</p> : null}
        </>
      )}
    </div>
  );
}

/** Metadata-only cloud check, tolerant of older test mocks. */
export async function cloudStateFor(path: string): Promise<boolean> {
  try {
    const fn = (libraryIpc as unknown as Record<string, unknown>).libraryCloud;
    if (typeof fn !== "function") return false;
    return (await (fn as (value: string) => Promise<boolean>)(path)) === true;
  } catch {
    return false;
  }
}

export async function linkCloudStateFor(project: string, path: string): Promise<boolean> {
  try {
    const fn = (linksIpc as unknown as Record<string, unknown>).linkCloud;
    if (typeof fn !== "function") return false;
    return (await (fn as (proj: string, value: string) => Promise<boolean>)(project, path)) === true;
  } catch {
    return false;
  }
}
