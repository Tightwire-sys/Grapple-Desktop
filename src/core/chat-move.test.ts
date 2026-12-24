import { describe, expect, it } from "vitest";
import { chatMoveNotice, legacyFolderName, moveFolderName } from "./chat-move";

describe("chat moves on the first write", () => {
  it("names the new top-level folder from the chat title, unique among top-level names", () => {
    expect(moveFolderName(["Chats", "Project"], "My notes")).toBe("My notes");
    expect(moveFolderName(["Chats", "My notes"], "My notes")).toBe("My notes 2");
    expect(moveFolderName(["My notes", "My notes 2"], "My notes")).toBe("My notes 3");
  });

  it("names a migrated stage 43 folder from its filesDir, unique at the top level", () => {
    expect(legacyFolderName(["Chats", "Trip"], "Chats/Trip")).toBe("Trip 2");
    expect(legacyFolderName(["Chats"], "Chats/Trip")).toBe("Trip");
  });

  it("writes the card's extra line with the folder name and file", () => {
    expect(
      chatMoveNotice({ kind: "new", folder: "My notes" }, "notes.md"),
    ).toBe(
      "Grapple will make this folder in your library, move this chat into it, and save notes.md there. Files this chat makes from now on go in this folder too.",
    );
    expect(
      chatMoveNotice(
        { kind: "migrate", folder: "Trip 2", filesDir: "Chats/Trip", filesDirName: "Trip" },
        "notes.md",
      ),
    ).toBe(
      'Grapple will move this chat and its folder "Trip" to the top of your library, and save notes.md there.',
    );
  });
});
