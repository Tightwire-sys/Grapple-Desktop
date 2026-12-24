import { useEffect, useMemo, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { AVATAR_FAMILY_ORDER, avatarsByFamily } from "../core/pixels/avatars";
import { DEFAULT_AVATAR_ID, suggestRoot, shortPath } from "../core/profiles";
import type { Profile } from "../core/profiles";
import { profilePickFolder } from "../ipc/library";
import Avatar from "./pixels/Avatar";
import Sheet from "./primitives/Sheet";
import Confirm from "./primitives/Confirm";

interface ProfileSheetProps {
  open: boolean;
  mode: "new" | "edit";
  profile?: Profile;
  profiles: Profile[];
  activeId: string;
  documentsDir: string;
  onClose: () => void;
  onCreate: (input: { name: string; avatar: string; root: string }) => void;
  onSave: (id: string, input: { name: string; avatar: string; root: string }) => void;
  onDelete: (id: string) => void;
}

const NAME_MAX = 40;

export default function ProfileSheet(props: ProfileSheetProps) {
  const [editingId, setEditingId] = useState(props.profile?.id ?? "");
  const editing =
    props.mode === "edit"
      ? (props.profiles.find((item) => item.id === editingId) ?? props.profile)
      : undefined;
  const [name, setName] = useState(editing?.name ?? "");
  const [avatar, setAvatar] = useState(editing?.avatar ?? DEFAULT_AVATAR_ID);
  const [pickedRoot, setPickedRoot] = useState<string | null>(
    editing ? editing.root : null,
  );
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (props.mode !== "edit" || !editing) return;
    setName(editing.name);
    setAvatar(editing.avatar);
    setPickedRoot(editing.root);
  }, [editingId, props.mode]);

  const suggested = useMemo(
    () => suggestRoot(props.documentsDir, name.trim().length > 0 ? name.trim() : "Profile"),
    [props.documentsDir, name],
  );
  const root = pickedRoot ?? suggested;
  const trimmed = name.trim();
  const duplicate = props.profiles.some(
    (profile) =>
      profile.id !== editing?.id &&
      profile.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
  );
  const valid =
    trimmed.length > 0 && trimmed.length <= NAME_MAX && !duplicate && root.length > 0;
  const canDelete = editing !== undefined && editing.id !== props.activeId;

  async function chooseFolder(): Promise<void> {
    try {
      const result = await profilePickFolder(root);
      if (typeof result === "string" && result.length > 0) setPickedRoot(result);
    } catch {
      // Cancelling or a missing picker leaves the suggested folder in place.
    }
  }

  function submit(): void {
    if (!valid) return;
    const input = { name: trimmed, avatar, root };
    if (editing) props.onSave(editing.id, input);
    else props.onCreate(input);
  }

  function moveAvatarFocus(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (
      event.key !== "ArrowRight" &&
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp"
    ) {
      return;
    }
    const target = event.target as HTMLElement;
    if (!target.classList.contains("rd-avatar-pick")) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".rd-avatar-pick")];
    const at = buttons.indexOf(target as HTMLButtonElement);
    if (at === -1 || buttons.length === 0) return;
    event.preventDefault();
    const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
    const next = forward
      ? (at + 1) % buttons.length
      : (at - 1 + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  const allAvatars = useMemo(
    () => AVATAR_FAMILY_ORDER.flatMap((family) => avatarsByFamily(family)),
    [],
  );

  return (
    <>
      <Sheet
        open={props.open}
        onClose={props.onClose}
        title={props.mode === "new" ? "new profile" : "edit profile"}
        ariaLabel={props.mode === "new" ? "New profile" : "Edit profile"}
        closeLabel="Close"
        footer={
          <>
            {canDelete ? (
              <button
                type="button"
                className="t-btn t-btn--quiet"
                onClick={() => setConfirmDelete(true)}
              >
                Delete profile
              </button>
            ) : null}
            <span className="rd-spacer" />
            <button type="button" className="t-btn" onClick={props.onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="t-btn t-btn--primary"
              disabled={!valid}
              onClick={submit}
            >
              {props.mode === "new" ? "Create profile" : "Save"}
            </button>
          </>
        }
      >
        <div className="rd-form" onKeyDown={moveAvatarFocus}>
          {props.mode === "edit" && props.profiles.length > 1 ? (
            <div className="rd-field">
              <span className="rd-field-label">profile</span>
              <div className="rd-prof-chips" role="group" aria-label="Profile to edit">
                {props.profiles.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="rd-prof-chip"
                    aria-pressed={item.id === editingId}
                    onClick={() => setEditingId(item.id)}
                  >
                    <Avatar id={item.avatar} scale={1} />
                    <span>{item.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <label className="rd-field">
            <span className="rd-field-label">name</span>
            <input
              className="rd-input"
              aria-label="Profile name"
              value={name}
              maxLength={NAME_MAX}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="rd-field">
            <span className="rd-field-label">library folder</span>
            <div className="rd-folder">
              <span className="rd-folder-path">{shortPath(root)}</span>
              <button type="button" className="t-btn" onClick={() => void chooseFolder()}>
                Choose…
              </button>
            </div>
          </div>
          <div className="rd-field">
            <span className="rd-field-label">picture</span>
            <ul className="rd-avatars">
              {allAvatars.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="rd-avatar-pick"
                    aria-pressed={avatar === item.id}
                    aria-label={item.name}
                    title={item.name}
                    onClick={() => setAvatar(item.id)}
                  >
                    <Avatar id={item.id} scale={1} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Sheet>
      {confirmDelete && editing ? (
        <Confirm
          title={`Remove "${editing.name}" from Grapple? Its folder and chats stay on disk.`}
          note={null}
          confirmLabel="Delete profile"
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            props.onDelete(editing.id);
          }}
        />
      ) : null}
    </>
  );
}

