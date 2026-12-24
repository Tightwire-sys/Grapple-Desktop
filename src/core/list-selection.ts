/** Row selection shared by the sidebar lists and Home's list and grid. Pure. */

export interface ListSelection {
  selected: readonly string[];
  anchor: string | null;
}

interface Mods {
  shift: boolean;
  /** Cmd on macOS, Ctrl elsewhere. */
  toggle: boolean;
}

export function clickSelect(
  state: ListSelection,
  path: string,
  mods: Mods,
  order: readonly string[],
): ListSelection {
  if (mods.shift) {
    const anchorIndex = state.anchor === null ? -1 : order.indexOf(state.anchor);
    const clickedIndex = order.indexOf(path);
    if (anchorIndex !== -1 && clickedIndex !== -1) {
      const start = Math.min(anchorIndex, clickedIndex);
      const end = Math.max(anchorIndex, clickedIndex);
      return { selected: order.slice(start, end + 1), anchor: state.anchor };
    }
    return { selected: [path], anchor: path };
  }
  if (mods.toggle) {
    return {
      selected: state.selected.includes(path)
        ? state.selected.filter((item) => item !== path)
        : [...state.selected, path],
      anchor: path,
    };
  }
  return { selected: [path], anchor: path };
}

interface BoxRow {
  path: string;
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export function boxSelect(
  base: readonly string[],
  rows: readonly BoxRow[],
  box: { left: number; top: number; right: number; bottom: number },
  additive: boolean,
): string[] {
  const left = Math.min(box.left, box.right);
  const right = Math.max(box.left, box.right);
  const top = Math.min(box.top, box.bottom);
  const bottom = Math.max(box.top, box.bottom);
  const hit = rows
    .filter(
      (row) =>
        row.left <= right && row.right >= left && row.top <= bottom && row.bottom >= top,
    )
    .map((row) => row.path);
  if (!additive) return hit;
  const out = [...base];
  for (const path of hit) {
    if (!out.includes(path)) out.push(path);
  }
  return out;
}

export function selectAll(order: readonly string[]): ListSelection {
  return { selected: [...order], anchor: order[0] ?? null };
}
