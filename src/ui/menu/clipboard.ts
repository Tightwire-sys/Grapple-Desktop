import { useState } from "react";

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Copies with the inline note every copy control shows. */
export function useCopyFeedback() {
  const [note, setNote] = useState<string | null>(null);

  function copy(text: string, done = "Copied."): void {
    setNote(null);
    void copyText(text).then((ok) => setNote(ok ? done : "Couldn't copy."));
  }

  return { note, copy };
}
