/** Small bridge to the poll command, tolerant of older test mocks. */
import * as library from "../../ipc/library";
import type { PollResult } from "../../ipc/library";

export async function pollChanges(paths: string[]): Promise<PollResult[]> {
  let poll: unknown;
  try {
    poll = (library as unknown as Record<string, unknown>).libraryPoll;
  } catch {
    return [];
  }
  if (typeof poll !== "function") return [];
  try {
    return (await poll(paths)) as PollResult[];
  } catch {
    return [];
  }
}
