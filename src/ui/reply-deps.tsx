import { createContext, useContext } from "react";
import type { ReactNode } from "react";
import type { ReplyDeps } from "../core/run-reply";
import { send } from "../ipc/send";

const realDeps: ReplyDeps = {
  now: () => new Date().toISOString(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  newId: () => crypto.randomUUID(),
  send,
};

const ReplyDepsContext = createContext<ReplyDeps>(realDeps);

export function ReplyDepsProvider({
  deps = realDeps,
  children,
}: {
  deps?: ReplyDeps;
  children: ReactNode;
}) {
  return <ReplyDepsContext.Provider value={deps}>{children}</ReplyDepsContext.Provider>;
}

export function useReplyDeps(): ReplyDeps {
  return useContext(ReplyDepsContext);
}
