import { invoke } from "@tauri-apps/api/core";

/** Compile Typst source to PDF bytes in Rust. */
export function pdfBuild(source: string): Promise<Uint8Array> {
  return invoke<ArrayBuffer>("pdf_build", { source }).then(
    (buffer) => new Uint8Array(buffer),
  );
}
