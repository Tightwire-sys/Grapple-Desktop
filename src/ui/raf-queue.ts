/** Coalesces repeated requests into one run on the next animation frame. */
interface FrameQueue {
  schedule(): void;
  cancel(): void;
}

export function createFrameQueue(run: () => void): FrameQueue {
  let frame: number | null = null;
  return {
    schedule() {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        run();
      });
    },
    cancel() {
      if (frame === null) return;
      cancelAnimationFrame(frame);
      frame = null;
    },
  };
}
