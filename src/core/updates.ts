import { UPDATE_RELEASES_URL } from "./config";

export type UpdateState =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "downloading"; version: string }
  | { state: "ready"; version: string }
  | { state: "failed" }
  | { state: "cant_install"; version: string }
  | { state: "dev" };

export function isUpdateState(value: unknown): value is UpdateState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as { state?: unknown; version?: unknown };
  if (
    record.state === "idle" ||
    record.state === "checking" ||
    record.state === "failed" ||
    record.state === "dev"
  ) {
    return true;
  }
  return (
    (record.state === "downloading" ||
      record.state === "ready" ||
      record.state === "cant_install") &&
    typeof record.version === "string"
  );
}

export type UpdateButtonId = "check" | "whats_new" | "restart" | "download";

export interface UpdateButton {
  id: UpdateButtonId;
  label: string;
  primary: boolean;
}

export interface UpdateCardRow {
  title: string;
  line: string;
  buttons: UpdateButton[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function at(ms: number): Date {
  return Reflect.construct(Date, [ms]) as Date;
}

function timeText(date: Date): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours % 12 || 12}:${minutes} ${hours >= 12 ? "PM" : "AM"}`;
}

/** "Checked today at 9:14 AM", or the date when it was another day. */
export function checkedAtText(lastCheckedAt: number, now: number): string {
  const date = at(lastCheckedAt);
  const today = at(now);
  if (Number.isNaN(date.getTime()) || Number.isNaN(today.getTime())) return "Checked";
  if (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  ) {
    return `Checked today at ${timeText(date)}`;
  }
  const month = MONTHS[date.getMonth()] ?? "";
  const day = `${month} ${date.getDate()}`;
  return date.getFullYear() === today.getFullYear()
    ? `Checked ${day}`
    : `Checked ${day}, ${date.getFullYear()}`;
}

function button(id: UpdateButtonId, label: string, primary = false): UpdateButton {
  return { id, label, primary };
}

export function updateCardRow(input: {
  state: UpdateState;
  version: string;
  auto: boolean;
  lastCheckedAt: number | null;
  justChecked: boolean;
  now: number;
}): UpdateCardRow {
  const { state, version, auto, lastCheckedAt, justChecked, now } = input;
  switch (state.state) {
    case "dev":
      return {
        title: `Version ${version}`,
        line: "Updates work only in the released app",
        buttons: [],
      };
    case "checking":
      return { title: "Checking for updates", line: `Version ${version}`, buttons: [] };
    case "downloading":
      return {
        title: `Downloading Grapple ${state.version}`,
        line: "You can keep working",
        buttons: [],
      };
    case "ready":
      return {
        title: `Grapple ${state.version} is ready`,
        line: "It opens the next time you start Grapple",
        buttons: [button("whats_new", "What's new"), button("restart", "Restart to update", true)],
      };
    case "cant_install":
      return {
        title: `Grapple ${state.version} is available`,
        line: "Move Grapple to your Applications folder, or download it again",
        buttons: [button("download", "Open download page")],
      };
    case "failed":
      return {
        title: "Couldn't check for updates",
        line: auto ? "Grapple will try again later" : "Check your connection and try again",
        buttons: [button("check", "Check now")],
      };
    case "idle":
      if (lastCheckedAt !== null && (auto || justChecked)) {
        return {
          title: "Up to date",
          line: checkedAtText(lastCheckedAt, now),
          buttons: [button("check", "Check now")],
        };
      }
      if (!auto) {
        return {
          title: `Version ${version}`,
          line: "Automatic updates are off",
          buttons: [button("check", "Check now")],
        };
      }
      return {
        title: `Version ${version}`,
        line: "Not checked yet",
        buttons: [button("check", "Check now")],
      };
  }
}

export function whatsNewUrl(version: string): string {
  return `${UPDATE_RELEASES_URL}/tag/v${version}`;
}

export function downloadPageUrl(): string {
  return `${UPDATE_RELEASES_URL}/latest`;
}
