/** Plain titles for each tool row in the chat and the trajectory. */
const TOOL_LABELS: Record<string, (input: Record<string, unknown>) => string> = {
  list_files: () => "Listed files",
  read_file: () => "Read a file",
  create_file: () => "Created a file",
  create_document: () => "Made a document",
  edit_file: () => "Edited a file",
  update_about: () => "Updated the folder instructions",
  remember: () => "Saved a memory",
  recall: () => "Looked up notes",
  save_note: () => "Saved a note",
  create_theme: () => "Made a theme",
  save_skill: () => "Made a skill",
  load_skill: (input) => {
    const name = typeof input.name === "string" && input.name.length > 0 ? input.name : "";
    const file = typeof input.file === "string" && input.file.length > 0 ? input.file : "";
    if (name.length === 0) return "Read a skill";
    if (file.length === 0) return `Read the skill ${name}`;
    return `Read ${file} from ${name}`;
  },
  search_files: () => "Searched files",
  replace_file: () => "Replaced a file",
  render_page: (input) => {
    const path = typeof input.path === "string" && input.path.length > 0 ? input.path : null;
    if (path === null) return "Looked at a page";
    const page =
      typeof input.page === "number" && Number.isInteger(input.page) && input.page > 0
        ? input.page
        : 1;
    return `Looked at page ${page} of ${path}`;
  },
  delegate: () => "Sent a helper",
  fetch_page: (input) => {
    const url = typeof input.url === "string" && input.url.length > 0 ? input.url : null;
    return url === null ? "Read a link" : `Read ${url}`;
  },
  web_search: (input) => {
    const query = typeof input.query === "string" && input.query.length > 0 ? input.query : null;
    return query === null ? "Searched the web" : `Searched the web for ${query}`;
  },
};

export function toolLabel(name: string, input: Record<string, unknown>): string {
  return TOOL_LABELS[name]?.(input) ?? name;
}
