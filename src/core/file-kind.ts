export type FileKind =
  | "md"
  | "text"
  | "code"
  | "data"
  | "doc"
  | "pdf"
  | "image"
  | "audio"
  | "web"
  | "archive"
  | "other";

const KIND_BY_EXTENSION: Record<string, FileKind> = {
  md: "md",
  markdown: "md",
  mdx: "md",
  txt: "text",
  text: "text",
  log: "text",
  json: "data",
  jsonc: "data",
  csv: "data",
  tsv: "data",
  yaml: "data",
  yml: "data",
  toml: "data",
  ini: "data",
  cfg: "data",
  conf: "data",
  js: "code",
  jsx: "code",
  mjs: "code",
  cjs: "code",
  ts: "code",
  tsx: "code",
  css: "code",
  scss: "code",
  less: "code",
  html: "web",
  htm: "web",
  xml: "code",
  svg: "code",
  py: "code",
  rb: "code",
  go: "code",
  rs: "code",
  java: "code",
  kt: "code",
  kts: "code",
  c: "code",
  h: "code",
  cc: "code",
  cpp: "code",
  hpp: "code",
  cs: "code",
  php: "code",
  swift: "code",
  sh: "code",
  bash: "code",
  zsh: "code",
  fish: "code",
  ps1: "code",
  sql: "code",
  graphql: "code",
  gql: "code",
  proto: "code",
  tex: "code",
  diff: "code",
  patch: "code",
  doc: "doc",
  docx: "doc",
  odt: "doc",
  rtf: "doc",
  pdf: "pdf",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  heic: "image",
  m4a: "audio",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  flac: "audio",
  zip: "archive",
  tar: "archive",
  gz: "archive",
  tgz: "archive",
  "7z": "archive",
  rar: "archive",
};

/** The one mapping from a file name to its file-kind icon. */
export function fileKind(name: string): FileKind {
  const base = name.slice(name.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "other";
  const extension = base.slice(dot + 1).toLowerCase();
  return KIND_BY_EXTENSION[extension] ?? "other";
}
