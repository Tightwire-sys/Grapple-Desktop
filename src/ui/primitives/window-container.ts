export function windowContainer(): HTMLElement | undefined {
  return document.querySelector<HTMLElement>(".t-window") ?? undefined;
}
