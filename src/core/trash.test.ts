import { describe, expect, it } from "vitest";
import { trashDeleted, trashDisplayName, trashFrom, trashGoesIn } from "./trash";

const NOW = new Date(2026, 11, 2, 12, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;

describe("the Trash view's text", () => {
  it("shows a chat's title and a folder's name", () => {
    expect(trashDisplayName("Plan.grapple.json", "chat")).toBe("Plan");
    expect(trashDisplayName("Ember & Oak", "folder")).toBe("Ember & Oak");
  });

  it("names the original folder, the root, or an unknown origin", () => {
    expect(trashFrom("Ember & Oak/Plan.grapple.json")).toBe("Ember & Oak");
    expect(trashFrom("Plan.grapple.json")).toBe("Grapple");
    expect(trashFrom(null)).toBe("Unknown");
  });

  it("says how many days are left before the item goes", () => {
    expect(trashGoesIn(NOW, NOW, 30)).toBe("30 days");
    expect(trashGoesIn(NOW, NOW + 29 * DAY, 30)).toBe("1 day");
    expect(trashGoesIn(NOW, NOW + 30 * DAY, 30)).toBe("today");
  });

  it("shows the deleted date as month and day", () => {
    expect(trashDeleted(NOW)).toMatch(/^Dec \d{1,2}$/);
  });
});
