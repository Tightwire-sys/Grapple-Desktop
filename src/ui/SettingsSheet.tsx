import Settings from "./Settings";
import SettingsDialog from "./primitives/SettingsDialog";
import type { WallpaperName } from "./prefs";

/**
 * Settings belongs to this Mac, not to a project: the sheet drops over the
 * window. Escape, Close or the dimmed area closes it, and focus returns to
 * the profile button.
 */
export default function SettingsSheet({
  open,
  startPage,
  version,
  wallpaper,
  onWallpaperChange,
  onClose,
  profileName,
  profileAvatar,
  onEditProfile,
  onRestartUpdate,
}: {
  open: boolean;
  startPage?: "general" | "models";
  version: string | null;
  wallpaper: WallpaperName;
  onWallpaperChange: (name: WallpaperName) => void;
  onClose: () => void;
  profileName?: string;
  profileAvatar?: string;
  onEditProfile?: () => void;
  onRestartUpdate?: () => void;
}) {
  return (
    <SettingsDialog open={open} onClose={onClose}>
      {({ title, close }) => (
        <Settings
          version={version}
          wallpaper={wallpaper}
          onWallpaperChange={onWallpaperChange}
          open={open}
          startPage={startPage}
          navTitle={title}
          closeButton={close}
          profileName={profileName}
          profileAvatar={profileAvatar}
          onEditProfile={onEditProfile}
          onRestartUpdate={onRestartUpdate}
        />
      )}
    </SettingsDialog>
  );
}
