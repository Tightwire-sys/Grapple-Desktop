use std::sync::OnceLock;

use tauri::ipc::Response;
use typst::diag::{FileError, FileResult};
use typst::foundations::{Bytes, Datetime, Duration};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World};
use typst_kit::fonts::FontStore;
use typst_layout::PagedDocument;
use typst_pdf::PdfOptions;

use crate::error::AppError;

const PDF_SOURCE_MAX_BYTES: usize = 4 * 1024 * 1024;

struct OneSource {
    library: LazyHash<Library>,
    fonts: &'static FontStore,
    main: Source,
}

impl World for OneSource {
    fn library(&self) -> &LazyHash<Library> {
        &self.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        self.fonts.book()
    }

    fn main(&self) -> FileId {
        self.main.id()
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main.id() {
            Ok(self.main.clone())
        } else {
            Err(FileError::AccessDenied)
        }
    }

    fn file(&self, _id: FileId) -> FileResult<Bytes> {
        Err(FileError::AccessDenied)
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.font(index)
    }

    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        None
    }
}

fn fonts() -> &'static FontStore {
    static FONTS: OnceLock<FontStore> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut store = FontStore::new();
        store.extend(typst_kit::fonts::system());
        store
    })
}

fn build_error() -> AppError {
    AppError::Internal("Couldn't build that PDF.".to_string())
}

fn compile_document(source: &str) -> Result<PagedDocument, AppError> {
    if source.len() > PDF_SOURCE_MAX_BYTES {
        return Err(AppError::Internal(
            "That document is too long to build.".to_string(),
        ));
    }
    let path = VirtualPath::new("main.typ").map_err(|_| build_error())?;
    let id = RootedPath::new(VirtualRoot::Project, path).intern();
    let main = Source::new(id, source.to_string());
    let world = OneSource {
        library: LazyHash::new(Library::default()),
        fonts: fonts(),
        main,
    };
    typst::compile::<PagedDocument>(&world)
        .output
        .map_err(|_| build_error())
}

fn build_pdf(source: &str) -> Result<Vec<u8>, AppError> {
    let document = compile_document(source)?;
    typst_pdf::pdf(&document, &PdfOptions::default()).map_err(|_| build_error())
}

#[tauri::command]
pub async fn pdf_build(source: String) -> Result<Response, AppError> {
    if source.len() > PDF_SOURCE_MAX_BYTES {
        return Err(AppError::Internal(
            "That document is too long to build.".to_string(),
        ));
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || build_pdf(&source))
        .await
        .map_err(|_| build_error())??;
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pdf_source(title: &str, body: &str) -> String {
        format!(
            "#set document(title: \"{title}\")\n#set page(paper: \"us-letter\", margin: 1in)\n#set text(font: (\"Helvetica Neue\", \"Apple SD Gothic Neo\"), size: 11pt, lang: \"en\")\n\n{body}\n"
        )
    }

    #[test]
    fn builds_pdf_bytes() {
        let bytes = build_pdf(&pdf_source("short", "#\"Hello from Grapple.\""))
            .expect("short source builds");
        assert!(bytes.starts_with(b"%PDF-"));
    }

    #[test]
    fn compiles_the_core_constructs() {
        let source = pdf_source(
            "constructs",
            concat!(
                "#heading(level: 1)[#\"Title\"]\n",
                "#par[#\"Hello \"#strong[#\"bold\"]#\" \"#emph[#\"it\"]#\" \"#raw(\"code\")#\" \"#link(\"https://example.com\")[#\"site\"]]\n",
                "#list(tight: true, [#\"One\"#list(tight: true, [#\"Nested\"])], [#\"Two\"])\n",
                "#enum(tight: true, [#\"One\"], [#\"Two\"])\n",
                "#quote(block: true)[#\"Quoted\"]\n",
                "#raw(block: true, \"let x = 1;\")\n",
                "#line(length: 100%, stroke: 0.5pt + gray)\n",
                "#table(columns: 2, stroke: 0.5pt + gray, table.header([#\"Name\"], [#\"Value\"]), [#\"Alpha\"], [#\"1\"])"
            ),
        );
        assert!(build_pdf(&source).is_ok());
    }

    #[test]
    fn refuses_files_packages_and_the_clock() {
        for source in [
            r#"#read("/etc/passwd")"#,
            r#"#image("x.png")"#,
            r#"#import "@preview/cetz:0.3.0": *"#,
            "#datetime.today()",
        ] {
            let error = build_pdf(source).expect_err("must fail");
            assert_eq!(
                error.message(),
                "Couldn't build that PDF.",
                "source: {source}"
            );
        }
    }

    #[test]
    fn builds_the_same_bytes_twice() {
        let source = pdf_source("same", "#\"Sleep and memory\"\n\n#par[#\"One paragraph.\"]");
        let first = build_pdf(&source).expect("first build");
        let second = build_pdf(&source).expect("second build");
        assert_eq!(first, second);
    }

    #[test]
    fn embeds_the_grapple_source_attachment() {
        let source = pdf_source(
            "embedded",
            "#pdf.attach(\"grapple-source.md\", bytes(\"# One\\n\\nBody\\n\"), mime-type: \"text/markdown\", description: \"Grapple source\")\n#\"Hello\"",
        );
        let bytes = build_pdf(&source).expect("source with attachment builds");
        assert!(bytes.starts_with(b"%PDF-"));
        assert!(bytes.windows(13).any(|window| window == b"/EmbeddedFile"));
        assert!(
            bytes
                .windows(17)
                .any(|window| window == b"grapple-source.md")
        );
    }

    #[test]
    fn refuses_a_source_over_the_cap() {
        let source = "a".repeat(PDF_SOURCE_MAX_BYTES + 1);
        let error = build_pdf(&source).expect_err("over the cap");
        assert_eq!(error.message(), "That document is too long to build.");
        assert!(source.len() > PDF_SOURCE_MAX_BYTES);
    }

    #[test]
    fn builds_korean_text_with_a_gothic_or_sd_font() {
        let store = fonts();
        let has_korean_font = store
            .book()
            .families()
            .any(|(family, _)| family.to_lowercase().contains("apple sd gothic neo"));
        if !has_korean_font {
            return;
        }
        let source = pdf_source("korean", "#\"수면과 기억\"");
        let bytes = build_pdf(&source).expect("Korean source builds");
        let has_gothic = bytes.windows(6).any(|window| window == b"Gothic");
        let has_sd = bytes.windows(2).any(|window| window == b"SD");
        assert!(
            has_gothic || has_sd,
            "expected a Gothic or SD font name in the PDF"
        );
    }

    fn benchmark_source() -> String {
        let mut source = pdf_source("study-guide", "");
        let sentence = "Slow-wave sleep consolidates declarative memories, and a nap can support recall when it includes both light and deep stages. ";
        for section in 1..=10 {
            source.push_str(&format!(
                "#heading(level: 1)[#\"Section {section}: Sleep and memory\"]\n"
            ));
            for paragraph in 1..=4 {
                source.push_str("#par[#\"");
                for _ in 0..6 {
                    source.push_str(sentence);
                }
                source.push_str(&format!("Paragraph {paragraph} in section {section}.\"]\n"));
            }
            source.push_str(
                "#list(tight: true, [#\"Review sleep stages\"], [#\"Check recall after a nap\"], [#\"Compare spacing and timing\"])\n",
            );
        }
        source
    }

    #[test]
    fn builds_ten_pages_through_pdf_build() {
        let _ = fonts();
        let _ = build_pdf(&pdf_source("warm", "#\"warm\"")).expect("warm build");
        let source = benchmark_source();
        tauri::async_runtime::block_on(pdf_build(source.clone())).expect("benchmark builds");
        let pages = compile_document(&source)
            .expect("benchmark compiles")
            .pages()
            .len();
        assert!(
            (9..=12).contains(&pages),
            "benchmark source should be about 10 pages, got {pages}"
        );
    }
}
