import { useEffect, useMemo, useState } from "react";
import type { ClipboardEvent as ReactClipboardEvent } from "react";
import {
  formatMcpCommand,
  mcpAddressDisplay,
  mcpErrorHint,
  mcpHeaderNameProblem,
  mcpHeaderValueProblem,
  mcpServerCountSummary,
  mcpServerHost,
  mcpServerNeedsAuth,
  mcpToolProblem,
  mcpToolTokens,
  parseMcpAddress,
  parseMcpPaste,
  sameMcpOrigin,
  splitCommand,
  validateMcpName,
} from "../../core/mcp";
import type {
  McpImportCandidate,
  McpListResponse,
  McpServerView,
  McpValueInput,
} from "../../core/mcp";
import {
  mcpCancelSignIn,
  mcpCheckServer,
  mcpImportCandidates,
  mcpImportServers,
  mcpList,
  mcpRemoveServer,
  mcpSaveServer,
  mcpSignIn,
  mcpSignOut,
  mcpToggleServer,
  mcpToggleTool,
} from "../../ipc/mcp";
import Confirm from "../primitives/Confirm";
import MenuSurface from "../primitives/Menu";

type View = "list" | "detail" | "form" | "import";

interface ValueRow {
  name: string;
  /** null means an existing saved value stays unless the person types. */
  value: string | null;
}

function errorKind(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown };
    if (typeof value.kind === "string") return value.kind;
  }
  return undefined;
}

function errorText(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const value = error as { message?: unknown };
    if (typeof value.message === "string" && value.message.length > 0) return value.message;
  }
  return error instanceof Error ? error.message : "MCP servers couldn't be updated.";
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function isAddressText(text: string): boolean {
  return /^https?:\/\//i.test(text.trim());
}

function reasonHint(isWeb: boolean): string {
  return isWeb
    ? "If the server gave you a key, add it here. Name it Authorization unless its page says otherwise, and type just the key. It's kept in your Keychain. If the server uses an account, leave this empty and sign in after adding it."
    : "Keys and other values the server asks for. They're kept in your Keychain.";
}

function bottomNote(isWeb: boolean): string {
  return isWeb
    ? "Grapple connects to this address when you add it, and when you allow a tool."
    : "Your Mac shows the full command and asks once before Grapple runs it.";
}

function serverTarget(server: McpServerView): string {
  const online =
    server.online === true || server.address !== undefined || server.displayAddress !== undefined;
  return online
    ? (server.displayAddress ?? mcpAddressDisplay(server.address ?? ""))
    : formatMcpCommand(server.program, server.args);
}

function serverHost(server: McpServerView): string {
  return (
    mcpServerHost(server) ??
    mcpAddressDisplay(server.address ?? "") ??
    server.program
  ).replace(/^https?:\/\//, "").replace(/\/.*$/, "");
}

function authListText(server: McpServerView): string {
  if (server.authState === "needs_client_id") return "Needs a client ID";
  if (server.authState === "sign_in_again") return "Signed out. Its tools aren't available.";
  return "Not signed in. Its tools aren't available.";
}

function sourceText(candidates: readonly McpImportCandidate[]): string {
  const sources: string[] = [];
  for (const candidate of candidates) {
    if (!sources.includes(candidate.from)) sources.push(candidate.from);
  }
  if (sources.length === 0) return "other apps";
  if (sources.length === 1) return sources[0]!;
  return `${sources.slice(0, -1).join(", ")} and ${sources[sources.length - 1]}`;
}

export default function McpPage() {
  const [servers, setServers] = useState<McpServerView[]>([]);
  const [configError, setConfigError] = useState<string | null>(null);
  const [view, setView] = useState<View>("list");
  const [openId, setOpenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [togglingTools, setTogglingTools] = useState<Set<string>>(new Set());
  const [removeTarget, setRemoveTarget] = useState<McpServerView | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [candidates, setCandidates] = useState<McpImportCandidate[]>([]);
  const [picks, setPicks] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const [signingId, setSigningId] = useState<string | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  const [name, setName] = useState("");
  const [commandText, setCommandText] = useState("");
  const [valueRows, setValueRows] = useState<ValueRow[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [formNotice, setFormNotice] = useState<string | null>(null);

  function applyList(response: McpListResponse): void {
    setServers(Array.isArray(response.servers) ? response.servers : []);
    setConfigError(response.configError ?? null);
  }

  useEffect(() => {
    let active = true;
    void mcpList().then(
      (response) => {
        if (active) applyList(response);
      },
      () => {
        if (active) setConfigError("MCP servers couldn't be read.");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const openServer = useMemo(
    () => (openId === null ? undefined : servers.find((server) => server.id === openId)),
    [servers, openId],
  );

  async function refreshList(response: Promise<McpListResponse>): Promise<void> {
    setError(null);
    try {
      applyList(await response);
    } catch (caught: unknown) {
      setError(errorText(caught));
    }
  }

  function cancelSigningIf(serverId?: string): void {
    if (signingId === null) return;
    if (serverId !== undefined && signingId !== serverId) return;
    void mcpCancelSignIn(signingId).catch(() => {});
  }

  async function toggleServer(server: McpServerView): Promise<void> {
    if (toggling.has(server.id)) return;
    setToggling((current) => new Set(current).add(server.id));
    try {
      await refreshList(mcpToggleServer(server.id, !server.on));
    } finally {
      setToggling((current) => {
        const next = new Set(current);
        next.delete(server.id);
        return next;
      });
    }
  }

  async function toggleTool(server: McpServerView, tool: McpServerView["tools"][number]): Promise<void> {
    const key = `${server.id}:${tool.name}`;
    if (togglingTools.has(key)) return;
    setTogglingTools((current) => new Set(current).add(key));
    try {
      await refreshList(mcpToggleTool(server.id, tool.name, !tool.on));
    } finally {
      setTogglingTools((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }

  async function checkServer(server: McpServerView): Promise<void> {
    setChecking(server.id);
    setError(null);
    try {
      applyList(await mcpCheckServer(server.id));
    } catch (caught: unknown) {
      setError(errorText(caught));
    }
    setChecking(null);
  }

  async function removeServer(server: McpServerView): Promise<void> {
    cancelSigningIf(server.id);
    setRemoveTarget(null);
    setError(null);
    try {
      applyList(await mcpRemoveServer(server.id));
      setView("list");
      setOpenId(null);
    } catch (caught: unknown) {
      setError(errorText(caught));
    }
  }

  async function signIn(server: McpServerView, typedId?: string, typedSecret?: string): Promise<void> {
    if (signingId !== null) return;
    if (server.authState === "needs_client_id" && (typedId ?? "").trim().length === 0) {
      setError("Type the client ID its page gave you.");
      return;
    }
    setSigningId(server.id);
    setError(null);
    try {
      applyList(await mcpSignIn(server.id, typedId, typedSecret));
    } catch (caught: unknown) {
      if (errorKind(caught) !== "sign_in_cancelled") setError(errorText(caught));
    } finally {
      setSigningId((current) => (current === server.id ? null : current));
    }
  }

  async function cancelSignIn(server: McpServerView): Promise<void> {
    try {
      await mcpCancelSignIn(server.id);
    } catch (caught: unknown) {
      setError(errorText(caught));
    } finally {
      setSigningId((current) => (current === server.id ? null : current));
    }
  }

  async function signOut(server: McpServerView): Promise<void> {
    setError(null);
    try {
      applyList(await mcpSignOut(server.id));
    } catch (caught: unknown) {
      setError(errorText(caught));
    }
  }

  async function openAddMenu(anchor: HTMLElement): Promise<void> {
    setMenuAnchor(anchor);
    try {
      const found = await mcpImportCandidates();
      setCandidates(Array.isArray(found.candidates) ? found.candidates : []);
    } catch {
      setCandidates([]);
    }
  }

  function startAdd(): void {
    setEditingId(null);
    setName("");
    setCommandText("");
    setValueRows([]);
    setFormError(null);
    setFormNotice(null);
    setPasteNote(null);
    setView("form");
  }

  function startEdit(server: McpServerView): void {
    cancelSigningIf(server.id);
    setSigningId(null);
    setEditingId(server.id);
    setName(server.name);
    const online =
      server.online === true || server.address !== undefined || server.displayAddress !== undefined;
    setCommandText(online ? (server.address ?? "") : formatMcpCommand(server.program, server.args));
    setValueRows(server.values.map((value) => ({ name: value, value: null })));
    setFormError(null);
    setFormNotice(null);
    setPasteNote(null);
    setView("form");
  }

  function startImport(): void {
    const existingNames = new Set(servers.map((server) => server.name));
    const initial = new Set<string>();
    for (const candidate of candidates) {
      if (candidate.problem === undefined && !existingNames.has(candidate.name)) {
        initial.add(candidate.importId);
      }
    }
    setPicks(initial);
    setError(null);
    setView("import");
  }

  function applyPaste(text: string): boolean {
    const parsed = parseMcpPaste(text);
    if (!parsed.ok) {
      let validJson = false;
      try {
        JSON.parse(text.trim());
        validJson = true;
      } catch {
        validJson = false;
      }
      if (validJson) {
        setFormError(parsed.error);
        setFormNotice(null);
        return true;
      }
      return false;
    }
    if (parsed.name.length > 0) setName(parsed.name);
    setCommandText(parsed.command);
    setValueRows(parsed.values.map((value) => ({ name: value.name, value: value.value ?? "" })));
    setPasteNote(parsed.message ?? null);
    setFormError(null);
    setFormNotice(null);
    return true;
  }

  function changeCommand(next: string): void {
    if (next.trim().startsWith("{") && applyPaste(next)) return;
    setCommandText(next);
    setFormError(null);
    setFormNotice(null);
  }

  function pasteCommand(event: ReactClipboardEvent<HTMLTextAreaElement>): void {
    const text = event.clipboardData.getData("text");
    if (applyPaste(text)) event.preventDefault();
  }

  function updateValueRow(index: number, change: (row: ValueRow) => ValueRow): void {
    setValueRows((current) =>
      current.map((row, at) => (at === index ? change(row) : row)),
    );
    setFormError(null);
  }

  async function saveForm(): Promise<void> {
    if (saving) return;
    setFormError(null);
    setFormNotice(null);
    const existing =
      editingId === null ? undefined : servers.find((server) => server.id === editingId);
    const existingNames = servers.map((server) => server.name);
    const currentName = existing?.name;
    const nameProblem = validateMcpName(name, existingNames, currentName);
    if (nameProblem !== null) {
      setFormError(nameProblem);
      return;
    }
    const existingOnline =
      existing !== undefined &&
      (existing.online === true || existing.address !== undefined || existing.displayAddress !== undefined);
    const online = isAddressText(commandText);
    if (existing !== undefined && existingOnline !== online) {
      setFormError("Add a new server for that.");
      return;
    }
    let address: string | undefined;
    if (online) {
      const parsed = parseMcpAddress(commandText);
      if (!parsed.ok) {
        setFormError(parsed.error);
        return;
      }
      address = parsed.address;
    }
    const originChanged =
      existing !== undefined &&
      existingOnline &&
      online &&
      !sameMcpOrigin(existing.address ?? "", address ?? "");
    let program = "";
    let args: string[] = [];
    if (!online) {
      const split = splitCommand(commandText);
      if (!split.ok) {
        setFormError(split.error);
        return;
      }
      if (split.words.length === 0) {
        setFormError("Add the program to run.");
        return;
      }
      program = split.words[0]!;
      args = split.words.slice(1);
    }
    const trimmedNames = valueRows.map((row) => row.name.trim());
    const counts = new Map<string, number>();
    for (const key of trimmedNames) {
      if (key.length === 0) continue;
      const seenKey = online ? key.toLowerCase() : key;
      const count = (counts.get(seenKey) ?? 0) + 1;
      if (count === 2) {
        setFormError(`There are two values named ${key}.`);
        return;
      }
      counts.set(seenKey, count);
    }
    const savedNames = new Set(
      editingId === null || originChanged || existing === undefined ? [] : existing.values,
    );
    for (let index = 0; index < valueRows.length; index += 1) {
      const key = trimmedNames[index]!;
      if (online) {
        if (key.length === 0) {
          if (valueRows[index]!.value !== null && valueRows[index]!.value !== "") {
            setFormError("Add a name for each value.");
            return;
          }
          continue;
        }
        const nameProblemForHeader = mcpHeaderNameProblem(key);
        if (nameProblemForHeader !== null) {
          setFormError(nameProblemForHeader);
          return;
        }
      } else if (key.length === 0) {
        continue;
      }
      if (valueRows[index]!.value === null && savedNames.has(key)) continue;
      const value = valueRows[index]!.value;
      if (value === null || value === "") {
        setFormError(`Type a value for ${key}.`);
        return;
      }
      if (online) {
        const valueProblem = mcpHeaderValueProblem(value);
        if (valueProblem !== null) {
          setFormError(valueProblem);
          return;
        }
      }
    }
    const values: McpValueInput[] = [];
    for (let index = 0; index < valueRows.length; index += 1) {
      const key = trimmedNames[index]!;
      if (key.length === 0) continue;
      const row = valueRows[index]!;
      if (row.value === null && savedNames.has(key)) {
        values.push({ name: key });
      } else {
        values.push({ name: key, value: row.value ?? "" });
      }
    }
    const trimmedName = name.trim();
    setSaving(true);
    try {
      const response = await mcpSaveServer({
        ...(editingId === null ? {} : { id: editingId }),
        name: trimmedName,
        ...(online ? { address: address ?? "" } : { program, args }),
        values,
      });
      if (response.declined === true) {
        setFormNotice("Canceled. Nothing was saved.");
        return;
      }
      applyList(response);
      if (editingId !== null) {
        setOpenId(editingId);
        setView("detail");
      } else {
        const added = response.servers.find((item) => item.name === trimmedName);
        setOpenId(added?.id ?? null);
        setView(added === undefined ? "list" : "detail");
      }
    } catch (caught: unknown) {
      setFormError(errorText(caught));
    } finally {
      setSaving(false);
    }
  }

  async function importSelected(): Promise<void> {
    if (picks.size === 0 || importing) return;
    setImporting(true);
    setError(null);
    try {
      const result = await mcpImportServers(
        candidates
          .filter((candidate) => picks.has(candidate.importId))
          .map((candidate) => candidate.importId),
      );
      applyList(result.list);
      setView("list");
    } catch (caught: unknown) {
      setError(errorText(caught));
    }
    setImporting(false);
  }

  function backToList(): void {
    cancelSigningIf();
    setSigningId(null);
    setView("list");
    setOpenId(null);
    setEditingId(null);
    setClientId("");
    setClientSecret("");
    setError(null);
    setFormError(null);
    setFormNotice(null);
    setPasteNote(null);
  }

  function openDetail(server: McpServerView): void {
    if (signingId !== null && signingId !== server.id) cancelSigningIf();
    setOpenId(server.id);
    setClientId("");
    setClientSecret("");
    setError(null);
    setView("detail");
  }

  if (view === "form") {
    const existing =
      editingId === null ? null : (servers.find((server) => server.id === editingId) ?? null);
    const existingOnline =
      existing !== null &&
      (existing.online === true || existing.address !== undefined || existing.displayAddress !== undefined);
    const online = isAddressText(commandText);
    const parsedEdit = online ? parseMcpAddress(commandText) : null;
    const originChanged =
      existing !== null &&
      existingOnline &&
      online &&
      !sameMcpOrigin(existing.address ?? "", parsedEdit?.ok === true ? parsedEdit.address : "");
    const savedNames = new Set(existing !== null && !originChanged ? existing.values : []);
    return (
      <>
        <button
          type="button"
          className="rd-skill-back"
          disabled={saving}
          onClick={() => {
            if (editingId !== null) {
              setOpenId(editingId);
              setView("detail");
            } else {
              backToList();
            }
          }}
        >
          {editingId === null ? "‹ MCP servers" : `‹ ${existing?.name ?? name}`}
        </button>
        <h2>{editingId === null ? "Add a server" : `Edit ${existing?.name ?? name}`}</h2>
        <p className="rd-lede">Copy the command or the address from the server's own page.</p>
        <div className="rd-group">
          <div className="rd-mcp-form">
            <label>
              Name
              <input
                className="rd-field"
                style={{ textOverflow: "ellipsis" }}
                value={name}
                placeholder="files"
                onChange={(event) => {
                  setName(event.target.value);
                  setFormError(null);
                  setFormNotice(null);
                }}
              />
            </label>
            <label>
              Command or address
              <textarea
                className="rd-field"
                spellCheck={false}
                placeholder="npx -y @modelcontextprotocol/server-filesystem ~/Desktop"
                value={commandText}
                onChange={(event) => changeCommand(event.target.value)}
                onPaste={pasteCommand}
              />
            </label>
            <p className="rd-mcp-hint">
              You can also paste the JSON block many servers show, and Grapple fills in the rest.
            </p>
            {pasteNote !== null ? <p className="rd-mcp-hint">{pasteNote}</p> : null}
            <div>
              <p className="rd-mcp-hint" style={{ marginBottom: "8px" }}>
                {reasonHint(online)}
              </p>
              {originChanged ? (
                <p className="rd-mcp-hint" style={{ marginBottom: "8px" }}>
                  Type it again for the new address
                </p>
              ) : null}
              {valueRows.map((row, index) => {
                const isSaved =
                  row.value === null && savedNames.has(row.name.trim()) && row.name.trim().length > 0;
                return (
                  <div className="rd-mcp-val" key={index}>
                    <input
                      className="rd-field rd-mcp-cmd"
                      style={{ textOverflow: "ellipsis" }}
                      aria-label="Value name"
                      placeholder="API_KEY"
                      value={row.name}
                      onChange={(event) =>
                        updateValueRow(index, (current) => ({
                          ...current,
                          name: event.target.value,
                        }))
                      }
                    />
                    <input
                      className="rd-field"
                      type="password"
                      aria-label="Value"
                      placeholder={isSaved ? "Saved. Type to replace it" : "Value"}
                      value={row.value ?? ""}
                      onChange={(event) =>
                        updateValueRow(index, (current) => ({
                          ...current,
                          value: event.target.value,
                        }))
                      }
                    />
                    <button
                      type="button"
                      className="rd-btn2"
                      onClick={() =>
                        setValueRows((current) => current.filter((_, at) => at !== index))
                      }
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
              <button
                type="button"
                className="rd-btn2"
                style={{ marginTop: valueRows.length > 0 ? "8px" : "0" }}
                onClick={() => setValueRows((current) => [...current, { name: "", value: "" }])}
              >
                Add a value
              </button>
            </div>
            {formError !== null ? (
              <p className="error-text" role="alert">
                {formError}
              </p>
            ) : null}
            {formNotice !== null ? (
              <p className="rd-mcp-hint" role="status">
                {formNotice}
              </p>
            ) : null}
          </div>
        </div>
        <div className="rd-skill-bar">
          <p>{bottomNote(online)}</p>
          <button
            type="button"
            className="rd-btn2"
            disabled={saving}
            onClick={() => {
              if (editingId !== null) {
                setOpenId(editingId);
                setView("detail");
              } else {
                backToList();
              }
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="rd-btn2 rd-btn2--primary"
            disabled={saving}
            onClick={() => void saveForm()}
          >
            {saving ? "Starting…" : editingId === null ? "Add server" : "Save"}
          </button>
        </div>
      </>
    );
  }

  if (view === "import") {
    const existingNames = new Set(servers.map((server) => server.name));
    return (
      <>
        <button
          type="button"
          className="rd-skill-back"
          disabled={importing}
          onClick={backToList}
        >
          ‹ MCP servers
        </button>
        <h2>Add from other apps</h2>
        <p className="rd-lede">
          {candidates.length === 0
            ? "No servers found in Claude Desktop or Claude Code."
            : `Found ${candidates.length} in ${sourceText(candidates)}. Grapple copies the ones you pick. Their keys go straight to your Keychain and are never shown.`}
        </p>
        {candidates.length > 0 ? (
          <div className="rd-group">
            {candidates.map((candidate) => {
              const replaces = existingNames.has(candidate.name);
              const selectable = candidate.problem === undefined;
              const online = candidate.online === true || candidate.address !== undefined;
              const shown = online
                ? (candidate.displayAddress ?? mcpAddressDisplay(candidate.address ?? ""))
                : formatMcpCommand(candidate.program, candidate.args);
              return (
                <label className="rd-set" key={candidate.importId}>
                  <input
                    type="checkbox"
                    className="rd-skill-pick"
                    checked={picks.has(candidate.importId)}
                    disabled={!selectable}
                    onChange={() =>
                      setPicks((current) => {
                        const next = new Set(current);
                        if (next.has(candidate.importId)) next.delete(candidate.importId);
                        else next.add(candidate.importId);
                        return next;
                      })
                    }
                  />
                  <span className="rd-skill-main">
                    <b>{candidate.name}</b>
                    <span className="rd-mcp-cmd">{shown}</span>
                    {candidate.problem !== undefined ? (
                      <em className="rd-skill-note" style={{ fontStyle: "normal" }}>
                        {candidate.problem}
                      </em>
                    ) : replaces ? (
                      <em className="rd-skill-note" style={{ fontStyle: "normal" }}>
                        Replaces the one you have
                      </em>
                    ) : null}
                  </span>
                  <span className="rd-mcp-hint">{candidate.from}</span>
                </label>
              );
            })}
          </div>
        ) : null}
        {error !== null ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="rd-skill-bar">
          <p>Your Mac shows each command and asks before Grapple runs it. Sign-ins aren't copied.</p>
          <button type="button" className="rd-btn2" disabled={importing} onClick={backToList}>
            Cancel
          </button>
          <button
            type="button"
            className="rd-btn2 rd-btn2--primary"
            disabled={picks.size === 0 || importing}
            onClick={() => void importSelected()}
          >
            {importing ? "Starting…" : `Add ${plural(picks.size, "server")}`}
          </button>
        </div>
      </>
    );
  }

  if (view === "detail" && openServer !== undefined) {
    const isChecking = checking === openServer.id;
    const online =
      openServer.online === true ||
      openServer.address !== undefined ||
      openServer.displayAddress !== undefined;
    const auth = openServer.authState;
    const wantsAuth =
      online &&
      (auth === "sign_in" || auth === "sign_in_again" || auth === "needs_client_id");
    const signing = signingId === openServer.id;
    const target = serverTarget(openServer);
    const site = openServer.authSite ?? serverHost(openServer);
    const host = serverHost(openServer);
    const busy = isChecking || signing;
    return (
      <>
        <button type="button" className="rd-skill-back" onClick={backToList}>
          ‹ MCP servers
        </button>
        <h2>{openServer.name}</h2>
        <p className="rd-lede rd-mcp-cmd">{target}</p>
        {isChecking ? <p className="rd-mcp-note">Starting…</p> : null}
        {wantsAuth ? (
          signing ? (
            <div className="rd-skill-bar">
              <p>
                {`Finish signing in to ${site} in your browser. This page changes when you're done.`}
              </p>
              <button
                type="button"
                className="rd-btn2"
                onClick={() => void cancelSignIn(openServer)}
              >
                Cancel
              </button>
            </div>
          ) : auth === "needs_client_id" ? (
            <>
              <p className="rd-mcp-note">
                {`${host} doesn't let apps register by themselves. If its page gives you a client ID for your own app, type it here. Many of these servers also take a key: press Edit and add it there.`}
              </p>
              <div className="rd-group">
                <div className="rd-mcp-form">
                  <label>
                    Client ID
                    <input
                      className="rd-field"
                      value={clientId}
                      onChange={(event) => {
                        setClientId(event.target.value);
                        setError(null);
                      }}
                    />
                  </label>
                  <label>
                    Client secret, if you were given one
                    <input
                      className="rd-field"
                      type="password"
                      value={clientSecret}
                      onChange={(event) => setClientSecret(event.target.value)}
                    />
                  </label>
                  <p className="rd-mcp-hint">
                    Its page may ask for a redirect address. Give it http://127.0.0.1:47615/callback
                  </p>
                </div>
              </div>
              <div className="rd-skill-bar">
                <p>{`Grapple opens ${site} in your browser.`}</p>
                <button
                  type="button"
                  className="rd-btn2 rd-btn2--primary"
                  disabled={busy}
                  onClick={() => void signIn(openServer, clientId, clientSecret)}
                >
                  Sign in
                </button>
              </div>
            </>
          ) : (
            <div className="rd-skill-bar">
              <p>
                {`This server wants you to sign in. Grapple opens ${site} in your browser and never sees your password.`}
              </p>
              <button
                type="button"
                className="rd-btn2 rd-btn2--primary"
                disabled={busy}
                onClick={() => void signIn(openServer)}
              >
                Sign in
              </button>
            </div>
          )
        ) : openServer.error !== undefined ? (
          <p className="rd-mcp-note">
            <span className="rd-mcp-bad" style={{ margin: 0 }}>
              {openServer.error}
            </span>
            {mcpErrorHint(openServer.error, online)}
          </p>
        ) : (
          <>
            {openServer.tools.length > 0 ? (
              <>
                <h3 className="rd-group-label">Tools</h3>
                <div className="rd-group">
                  {openServer.tools.map((tool) => {
                    const why = mcpToolProblem(tool);
                    return (
                      <div className="rd-set" key={tool.name}>
                        <span className="rd-skill-main">
                          <b>{tool.name}</b>
                          <span>{tool.description}</span>
                          {why !== null ? (
                            <em className="rd-skill-note" style={{ fontStyle: "normal" }}>
                              {why}
                            </em>
                          ) : null}
                        </span>
                        {why === null ? (
                          <span className="rd-mcp-hint">{`≈${mcpToolTokens(tool)} tok`}</span>
                        ) : null}
                        <button
                          type="button"
                          className="rd-tog"
                          role="switch"
                          aria-checked={tool.on}
                          aria-label={`Use ${tool.name}`}
                          disabled={why !== null || togglingTools.has(`${openServer.id}:${tool.name}`)}
                          onClick={() => void toggleTool(openServer, tool)}
                        />
                      </div>
                    );
                  })}
                </div>
              </>
            ) : null}
          </>
        )}
        {online && auth === "signed_in" ? (
          <>
            <h3 className="rd-group-label">Account</h3>
            <div className="rd-group">
              <div className="rd-set">
                <span className="rd-skill-main">
                  <b>Signed in</b>
                  <span>{`Through ${site}. Kept in your Keychain.`}</span>
                </span>
                <button
                  type="button"
                  className="rd-btn2"
                  onClick={() => void signOut(openServer)}
                >
                  Sign out
                </button>
              </div>
            </div>
          </>
        ) : null}
        {openServer.values.length > 0 ? (
          <>
            <h3 className="rd-group-label">Saved values</h3>
            <div className="rd-group">
              {openServer.values.map((value) => (
                <div className="rd-set" key={value}>
                  <span className="rd-skill-main">
                    <b className="rd-mcp-cmd">{value}</b>
                    <span>
                      {online
                        ? `In your Keychain. Only ${host} gets it.`
                        : "In your Keychain. Only this server gets it."}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </>
        ) : null}
        {!online && openServer.log !== undefined && openServer.log.length > 0 ? (
          <>
            <h3 className="rd-group-label">What the server printed</h3>
            <div className="rd-group">
              <pre className="rd-mcp-log">{openServer.log}</pre>
            </div>
          </>
        ) : null}
        {error !== null ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        <div className="rd-skill-bar">
          <button
            type="button"
            className="rd-btn2"
            disabled={busy}
            onClick={() => void checkServer(openServer)}
          >
            Check again
          </button>
          <button
            type="button"
            className="rd-btn2"
            disabled={busy}
            onClick={() => startEdit(openServer)}
          >
            Edit
          </button>
          <button
            type="button"
            className="rd-btn2 rd-btn2--danger"
            disabled={busy}
            onClick={() => setRemoveTarget(openServer)}
          >
            Remove
          </button>
        </div>
        {removeTarget !== null ? (
          <Confirm
            title={`Remove ${removeTarget.name}?`}
            detail="Its saved values are deleted from your Keychain."
            note={null}
            confirmLabel="Remove"
            onCancel={() => setRemoveTarget(null)}
            onConfirm={() => void removeServer(removeTarget)}
          />
        ) : null}
      </>
    );
  }

  const summary = mcpServerCountSummary(servers);
  const menuItems = [
    { label: "With a command or address…", onSelect: startAdd },
    ...(candidates.length > 0
      ? [{ label: "From other apps…", onSelect: startImport }]
      : []),
  ];

  return (
    <>
      <h2>MCP servers</h2>
      <p className="rd-lede">
        Tools from programs on this Mac and from online servers. A program has the same access you
        have, and an online server gets everything its tools are sent. Add only ones you trust.
      </p>
      {configError !== null ? (
        <p className="rd-mcp-note">
          <span className="rd-mcp-bad" style={{ margin: 0 }}>
            {configError}
          </span>
        </p>
      ) : null}
      {servers.length === 0 ? (
        <div className="rd-group">
          <div className="rd-skill-empty">
            <p>
              Servers made for Claude Desktop, Claude Code and other apps work here too, on this Mac
              or online. Grapple asks you before each tool runs.
            </p>
            <button
              type="button"
              className="rd-btn2 rd-btn2--primary"
              onClick={(event) => void openAddMenu(event.currentTarget)}
            >
              Add a server
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="rd-skill-bar">
            <p>
              {summary.tools > 0
                ? `${plural(summary.tools, "tool")} on. They add about ${summary.tokens} tokens to each message in chats with Tools on.`
                : "No tools on, so nothing is added to your messages."}
            </p>
            <button
              type="button"
              className="rd-btn2"
              onClick={(event) => void openAddMenu(event.currentTarget)}
            >
              Add a server
            </button>
          </div>
          <div className="rd-group">
            {servers.map((server) => {
              const sent = server.tools.filter((tool) => tool.on).length;
              const wants = mcpServerNeedsAuth(server);
              return (
                <div className="rd-set" key={server.id}>
                  <button
                    type="button"
                    className="rd-skill-main"
                    data-off={server.on ? undefined : ""}
                    onClick={() => openDetail(server)}
                  >
                    <b>{server.name}</b>
                    {wants ? (
                      <em className="rd-skill-note" style={{ fontStyle: "normal" }}>
                        {authListText(server)}
                      </em>
                    ) : server.error === undefined ? (
                      <span>{`${sent} of ${plural(server.tools.length, "tool")} on`}</span>
                    ) : null}
                    {server.error !== undefined ? (
                      <em className="rd-mcp-bad" style={{ fontStyle: "normal" }}>
                        {server.error}
                      </em>
                    ) : null}
                  </button>
                  {server.on && (wants || server.error !== undefined) ? (
                    <button
                      type="button"
                      className={wants ? "rd-btn2 rd-btn2--primary" : "rd-btn2"}
                      onClick={() => {
                        openDetail(server);
                        if (!wants) void checkServer(server);
                        else if (server.authState !== "needs_client_id") void signIn(server);
                      }}
                    >
                      {!wants
                        ? "Try again"
                        : server.authState === "needs_client_id"
                          ? "Add client ID"
                          : server.authState === "sign_in_again"
                            ? "Sign in again"
                            : "Sign in"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="rd-tog"
                    role="switch"
                    data-idle={server.on && (wants || server.error !== undefined) ? "" : undefined}
                    aria-checked={server.on}
                    aria-label={`Use ${server.name}`}
                    disabled={toggling.has(server.id)}
                    onClick={() => void toggleServer(server)}
                  />
                </div>
              );
            })}
          </div>
        </>
      )}
      {error !== null ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <MenuSurface
        items={menuItems}
        label="Add a server"
        open={menuAnchor !== null}
        onOpenChange={(open) => {
          if (!open) setMenuAnchor(null);
        }}
        anchor={menuAnchor}
      />
    </>
  );
}
