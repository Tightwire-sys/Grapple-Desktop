import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import {
  buildSkills,
  skillListTokens,
  uniqueSkillFolder,
} from "../../core/skills";
import type { RawSkillEntry, SkillInfo } from "../../core/skills";
import {
  skillsCopy,
  skillsFindClaude,
  skillsList,
  skillsPickFolder,
  skillsShowInFinder,
  skillsTrash,
} from "../../ipc/skills";
import type { FoundSkills, SkillEntry } from "../../ipc/skills";
import Confirm from "../primitives/Confirm";
import MenuSurface from "../primitives/Menu";
import { loadSkillsOff, saveSkillsOff } from "../prefs";
import { bumpSkills, useSkillsRevision } from "../skills-live";

function problemText(skill: SkillInfo): string | null {
  if (skill.problem === "icloud") return "In iCloud, not on this Mac yet";
  if (skill.problem === "duplicate") return "Same name as another skill";
  if (skill.problem === "no-description") return "SKILL.md has no description";
  return null;
}

type View = "list" | "detail" | "add";

interface AddFound {
  root: string;
  raw: RawSkillEntry[];
  entries: SkillInfo[];
}

export default function SkillsPage() {
  const revision = useSkillsRevision();
  const [entries, setEntries] = useState<SkillEntry[]>([]);
  const [off, setOff] = useState<string[]>(() => loadSkillsOff());
  const [view, setView] = useState<View>("list");
  const [openFolder, setOpenFolder] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<SkillInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [claudeFound, setClaudeFound] = useState<FoundSkills | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [addFound, setAddFound] = useState<AddFound | null>(null);
  const [picks, setPicks] = useState<Set<number>>(new Set());
  const [addErrors, setAddErrors] = useState<Array<{ name: string; error: string }>>([]);
  const [adding, setAdding] = useState(false);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    setOff(loadSkillsOff());
    void skillsList().then(
      (list) => {
        if (!active.current) return;
        setEntries(Array.isArray(list) ? list : []);
      },
      () => {
        if (active.current) setEntries([]);
      },
    );
    return () => {
      active.current = false;
    };
  }, [revision]);

  useEffect(() => {
    let cancelled = false;
    void skillsFindClaude().then(
      (found) => {
        if (!cancelled) setClaudeFound(found);
      },
      () => {
        if (!cancelled) setClaudeFound(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [revision]);

  const skills = useMemo(() => buildSkills(entries, off), [entries, off]);

  function updateOff(change: (current: string[]) => string[]): void {
    const next = change(loadSkillsOff());
    setOff(next);
    saveSkillsOff(next);
  }

  function toggleSkill(skill: SkillInfo): void {
    if (skill.problem !== undefined) return;
    updateOff((current) =>
      current.includes(skill.folder)
        ? current.filter((folder) => folder !== skill.folder)
        : [...current, skill.folder],
    );
  }

  async function startAdd(source: "claude" | "pick"): Promise<void> {
    setMenuAnchor(null);
    setError(null);
    setAddErrors([]);
    let found: FoundSkills | null = null;
    if (source === "claude") {
      try {
        found = await skillsFindClaude();
      } catch {
        found = null;
      }
    } else {
      try {
        found = await skillsPickFolder();
      } catch {
        found = null;
      }
      if (found === null) return;
    }
    if (found === null) return;
    const raw = Array.isArray(found.skills) ? found.skills : [];
    const parsed = buildSkills(raw, []);
    const byFolder = new Map(parsed.map((skill) => [skill.folder, skill]));
    const ordered = raw.flatMap((entry) => {
      const skill = byFolder.get(entry.folder);
      return skill === undefined ? [] : [skill];
    });
    const existingNames = new Set(skills.map((skill) => skill.name));
    const initialPicks = new Set<number>();
    ordered.forEach((skill, index) => {
      if (skill.problem === undefined && !existingNames.has(skill.name)) {
        initialPicks.add(index);
      }
    });
    setAddFound({ root: found.root, raw, entries: ordered });
    setPicks(initialPicks);
    setView("add");
  }

  function togglePick(index: number, entry: SkillInfo): void {
    if (entry.problem !== undefined) return;
    setPicks((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  async function addSelected(): Promise<void> {
    if (addFound === null || picks.size === 0 || adding) return;
    setAdding(true);
    setAddErrors([]);
    const indices = [...picks].sort((left, right) => left - right);
    const taken = new Set(skills.map((skill) => skill.folder));
    const requests = indices.flatMap((index) => {
      const entry = addFound.entries[index];
      if (entry === undefined) return [];
      const existing = skills.find((skill) => skill.name === entry.name);
      if (existing !== undefined) {
        return [{ source: entry.folder, dest: existing.folder }];
      }
      const dest = uniqueSkillFolder(entry.name, taken);
      taken.add(dest);
      return [{ source: entry.folder, dest }];
    });
    let results: Awaited<ReturnType<typeof skillsCopy>>;
    try {
      results = await skillsCopy(requests);
    } catch {
      setAdding(false);
      setAddErrors([{ name: "", error: "Couldn't add these skills." }]);
      return;
    }
    setAdding(false);
    const failed = results.filter((result) => !result.ok);
    const succeededDest = new Set(
      results.filter((result) => result.ok).map((result) => result.dest),
    );
    if (succeededDest.size > 0) {
      updateOff((current) => current.filter((folder) => !succeededDest.has(folder)));
      setEntries((current) =>
        current.filter((entry) => !succeededDest.has(entry.folder)),
      );
      bumpSkills();
    }
    if (failed.length === 0 && results.length === requests.length) {
      setAddFound(null);
      setPicks(new Set());
      setView("list");
      return;
    }
    const failedSources = new Set(failed.map((result) => result.folder));
    if (failedSources.size > 0) {
      const remaining = addFound.raw.filter((entry) => failedSources.has(entry.folder));
      setAddFound({
        ...addFound,
        raw: remaining,
        entries: buildSkills(remaining, []),
      });
      setPicks(new Set());
    }
    setAddErrors(
      failed.map((result) => ({
        name: result.folder,
        error: result.error ?? "Couldn't copy it.",
      })),
    );
  }

  async function removeSkill(skill: SkillInfo): Promise<void> {
    setRemoveTarget(null);
    setError(null);
    try {
      await skillsTrash(skill.folder);
      setEntries((current) => current.filter((entry) => entry.folder !== skill.folder));
      setView("list");
      setOpenFolder(null);
      bumpSkills();
    } catch {
      setError("That skill couldn't be removed.");
    }
  }

  function backToList(): void {
    setView("list");
    setOpenFolder(null);
    setAddFound(null);
    setPicks(new Set());
    setAddErrors([]);
  }

  function openDetail(event: ReactMouseEvent<HTMLButtonElement>, folder: string): void {
    void event;
    setOpenFolder(folder);
    setView("detail");
  }

  const onCount = skills.filter((skill) => skill.on).length;
  const selectedSkill =
    openFolder === null ? undefined : skills.find((skill) => skill.folder === openFolder);

  if (view === "detail" && selectedSkill !== undefined) {
    const reason = problemText(selectedSkill);
    return (
      <>
        <button type="button" className="rd-skill-back" onClick={backToList}>
          ‹ Skills
        </button>
        <h2>{selectedSkill.name}</h2>
        <p className="rd-lede">{selectedSkill.description || reason || ""}</p>
        <div className="rd-group">
          <pre className="rd-skill-text">{selectedSkill.body}</pre>
        </div>
        {selectedSkill.files.length > 0 ? (
          <>
            <h3 className="rd-group-label">Other files</h3>
            <div className="rd-group">
              <ul className="rd-skill-files">
                {selectedSkill.files.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            </div>
          </>
        ) : null}
        {selectedSkill.scripts ? (
          <p className="rd-lede">
            <span className="rd-skill-note">
              This skill has scripts. The model can read them, but Grapple can't run them.
            </span>
          </p>
        ) : null}
        <div className="rd-skill-bar">
          <button
            type="button"
            className="rd-btn2"
            onClick={() => {
              void skillsShowInFinder(selectedSkill.folder).catch(() =>
                setError("Couldn't show it in Finder."),
              );
            }}
          >
            Show in Finder
          </button>
          <button
            type="button"
            className="rd-btn2 rd-btn2--danger"
            onClick={() => setRemoveTarget(selectedSkill)}
          >
            Remove
          </button>
        </div>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
        {removeTarget !== null ? (
          <Confirm
            title={`Remove ${removeTarget.name}?`}
            detail="It moves to Grapple's Trash."
            note={null}
            confirmLabel="Remove"
            onCancel={() => setRemoveTarget(null)}
            onConfirm={() => void removeSkill(removeTarget)}
          />
        ) : null}
      </>
    );
  }

  if (view === "add") {
    if (addFound === null || addFound.entries.length === 0) {
      return (
        <>
          <button type="button" className="rd-skill-back" onClick={backToList}>
            ‹ Skills
          </button>
          <h2>Add skills</h2>
          <p className="rd-lede">No skills there. A skill is a folder with a SKILL.md file.</p>
          <div className="rd-skill-bar">
            <button type="button" className="rd-btn2" onClick={backToList}>
              Cancel
            </button>
          </div>
          {addErrors.map((item, index) => (
            <p className="error-text" role="alert" key={`${item.name}-${index}`}>
              {item.name.length > 0 ? `${item.name}: ${item.error}` : item.error}
            </p>
          ))}
        </>
      );
    }
    const existingNames = new Set(skills.map((skill) => skill.name));
    return (
      <>
        <button type="button" className="rd-skill-back" onClick={backToList}>
          ‹ Skills
        </button>
        <h2>Add skills</h2>
        <p className="rd-lede">
          {`Found ${addFound.raw.length} in ${addFound.root}. Grapple copies the ones you pick.`}
        </p>
        <div className="rd-group">
          {addFound.entries.map((entry, index) => {
            const existing = existingNames.has(entry.name);
            const reason = problemText(entry);
            const selectable = entry.problem === undefined;
            return (
              <label className="rd-set" key={`${entry.folder}-${index}`}>
                <input
                  type="checkbox"
                  className="rd-skill-pick"
                  checked={picks.has(index)}
                  disabled={!selectable}
                  onChange={() => togglePick(index, entry)}
                />
                <span className="rd-skill-main">
                  <b>{entry.name}</b>
                  <span>{entry.description || reason || ""}</span>
                  {existing ? (
                    <em className="rd-skill-note" style={{ fontStyle: "normal" }}>
                      Replaces the one you have
                    </em>
                  ) : null}
                  {entry.scripts ? (
                    <em className="rd-skill-note" style={{ fontStyle: "normal" }}>
                      Has scripts, which Grapple can't run
                    </em>
                  ) : null}
                  {entry.problem === "no-description" ? (
                    <em className="rd-skill-note" style={{ fontStyle: "normal" }}>
                      SKILL.md has no description
                    </em>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
        {addErrors.map((item, index) => (
          <p className="error-text" role="alert" key={`${item.name}-${index}`}>
            {item.name.length > 0
              ? `Couldn't add ${item.name}: ${item.error}`
              : item.error}
          </p>
        ))}
        <div className="rd-skill-bar">
          <p>A skill tells the model what to do. It still asks before it changes a file.</p>
          <button type="button" className="rd-btn2" onClick={backToList}>
            Cancel
          </button>
          <button
            type="button"
            className="rd-btn2 rd-btn2--primary"
            disabled={picks.size === 0 || adding}
            onClick={() => void addSelected()}
          >
            {picks.size === 1 ? "Add 1 skill" : `Add ${picks.size} skills`}
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <h2>Skills</h2>
      <p className="rd-lede">
        {skills.length === 0
          ? "Instructions the model reads when a request fits."
          : "Instructions the model reads when a request fits. Add only ones you trust."}
      </p>
      {skills.length === 0 ? (
        <div className="rd-group">
          <div className="rd-skill-empty">
            <p>
              A skill is a folder with a SKILL.md file. Skills made for Claude Code and other
              tools work here too. You can also ask for one in a chat with Tools on.
            </p>
            <button
              type="button"
              className="rd-btn2 rd-btn2--primary"
              onClick={(event) => setMenuAnchor(event.currentTarget)}
            >
              Add skills
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="rd-skill-bar">
            <p>
              {onCount > 0
                ? `${onCount} on. Their names and descriptions add about ${skillListTokens(skills)} tokens to each message in chats with Tools on.`
                : "All off, so nothing is added to your messages."}
            </p>
            <button
              type="button"
              className="rd-btn2"
              onClick={(event) => setMenuAnchor(event.currentTarget)}
            >
              Add skills
            </button>
          </div>
          <div className="rd-group">
            {skills.map((skill) => {
              const reason = problemText(skill);
              return (
                <div className="rd-set" key={skill.folder}>
                  <button
                    type="button"
                    className="rd-skill-main"
                    data-off={skill.on ? undefined : ""}
                    onClick={(event) => openDetail(event, skill.folder)}
                  >
                    <b>{skill.name}</b>
                    <span>{reason ?? skill.description}</span>
                  </button>
                  <button
                    type="button"
                    className="rd-tog"
                    role="switch"
                    aria-checked={skill.on}
                    aria-label={`Use ${skill.name}`}
                    disabled={skill.problem !== undefined}
                    onClick={() => toggleSkill(skill)}
                  />
                </div>
              );
            })}
          </div>
          <p className="rd-skill-tip">
            Or ask for one in a chat with Tools on: “Make a skill from how we just did this.”
          </p>
        </>
      )}
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      <MenuSurface
        items={[
          ...(claudeFound !== null && claudeFound.skills.length > 0
            ? [
                {
                  label: "From Claude Code…",
                  onSelect: () => void startAdd("claude"),
                },
              ]
            : []),
          { label: "Choose a folder…", onSelect: () => void startAdd("pick") },
        ]}
        label="Add skills"
        open={menuAnchor !== null}
        onOpenChange={(open) => {
          if (!open) setMenuAnchor(null);
        }}
        anchor={menuAnchor}
      />
    </>
  );
}
