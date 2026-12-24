/** A small stable hash (32 lowercase hex characters) shared by undo ids and prefix hashes. */
export function stableHash(raw: string): string {
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  const hashes = seeds.map((seed) => seed >>> 0);
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index);
    for (let which = 0; which < hashes.length; which += 1) {
      let value = hashes[which]! ^ (code + which * 31 + index * 17);
      value = Math.imul(value, 16777619) >>> 0;
      hashes[which] = (value ^ (value >>> 13)) >>> 0;
    }
  }
  return hashes.map((value) => value.toString(16).padStart(8, "0")).join("");
}
