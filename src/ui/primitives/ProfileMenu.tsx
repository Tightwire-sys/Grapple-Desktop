import { useRef } from "react";
import { Menu } from "@base-ui/react/menu";
import type { Profile } from "../../core/profiles";
import { shortPath } from "../../core/profiles";
import Avatar from "../pixels/Avatar";
import { useOverlayOpen } from "../overlays";

interface ProfileMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: Element | null;
  profiles: Profile[];
  activeId: string;
  busy: boolean;
  onPick: (id: string) => void;
  onStopAndSwitch?: () => void;
  onNew: () => void;
  onEdit: () => void;
  onSettings: () => void;
}

/** The profile menu on Base UI's Menu primitive, with Readout classes. */
export default function ProfileMenu(props: ProfileMenuProps) {
  const popupRef = useRef<HTMLDivElement | null>(null);
  useOverlayOpen(props.open);
  if (!props.open) return null;
  return (
    <Menu.Root open={props.open} onOpenChange={props.onOpenChange} modal={false}>
      <Menu.Portal>
        <Menu.Positioner
          className="context-menu-positioner"
          anchor={props.anchor}
          side="bottom"
          align="end"
          sideOffset={2}
          collisionPadding={4}
        >
          <Menu.Popup ref={popupRef} className="context-menu" aria-label="Profile menu" finalFocus={false}>
            <Menu.RadioGroup value={props.activeId}>
              {props.profiles.map((profile) => (
                <div className="context-menu-row" key={profile.id}>
                  <Menu.RadioItem
                    value={profile.id}
                    nativeButton
                    className="rd-prof"
                    closeOnClick={false}
                    render={<button type="button" />}
                    onClick={() => props.onPick(profile.id)}
                  >
                    <span className="rd-avatar">
                      <Avatar id={profile.avatar} scale={1} />
                    </span>
                    <span className="rd-prof-text">
                      <span className="rd-prof-name">{profile.name}</span>
                      <span className="rd-prof-root">{shortPath(profile.root)}</span>
                    </span>
                    <span className="rd-prof-check">
                      {profile.id === props.activeId ? "✓" : ""}
                    </span>
                  </Menu.RadioItem>
                </div>
              ))}
            </Menu.RadioGroup>
            <Menu.Separator render={<hr />} />
            <div className="context-menu-row">
              <Menu.Item
                nativeButton
                render={<button type="button" />}
                onClick={props.onNew}
              >
                New profile…
              </Menu.Item>
            </div>
            <div className="context-menu-row">
              <Menu.Item
                nativeButton
                render={<button type="button" />}
                onClick={props.onEdit}
              >
                Edit profile…
              </Menu.Item>
            </div>
            {props.busy ? (
              <div className="context-menu-row">
                <Menu.Item
                  nativeButton
                  render={<button type="button" />}
                  onClick={props.onStopAndSwitch}
                >
                  Stop and switch
                </Menu.Item>
              </div>
            ) : null}
            <Menu.Separator render={<hr />} />
            <div className="context-menu-row">
              <Menu.Item
                nativeButton
                aria-label="Settings"
                render={<button type="button" />}
                onClick={props.onSettings}
              >
                Settings
                <span className="rd-menu-k">⌘,</span>
              </Menu.Item>
            </div>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
