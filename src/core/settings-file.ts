/** `<root>/.grapple/settings.json`: this profile's appearance, tabs, panes and model. */

interface SettingsFile {
  version: 1;
  values: Record<string, string>;
}

export function parseSettingsFile(text: string): SettingsFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { version: 1, values: {} };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { version: 1, values: {} };
  }
  const record = value as { version?: unknown; values?: unknown };
  if (record.version !== 1) return { version: 1, values: {} };
  const values: Record<string, string> = {};
  if (typeof record.values === "object" && record.values !== null && !Array.isArray(record.values)) {
    for (const [key, item] of Object.entries(record.values)) {
      if (typeof item === "string") values[key] = item;
    }
  }
  return { version: 1, values };
}

export function serializeSettingsFile(file: SettingsFile): string {
  const values = Object.fromEntries(
    Object.entries(file.values).sort(([left], [right]) => left.localeCompare(right)),
  );
  return `${JSON.stringify({ version: 1, values }, null, 2)}\n`;
}
