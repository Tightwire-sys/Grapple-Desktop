import { describe, expect, it } from "vitest";
import type { ChatFile, ChatMessage, ChatThread } from "./chat-file";
import {
  buildSearchChat,
  cloudSkippedText,
  findHighlightRanges,
  foldText,
  plainText,
  plainTextWithMap,
  resultCountText,
  searchChats,
  searchSnippet,
  titleOnlySearchChat,
  unreadableChatsText,
} from "./chat-search";
import { CHAT_SEARCH_MAX_CHATS } from "./config";

const NOW = "2026-12-22T10:00:00.000Z";

function msg(
  id: string,
  role: "user" | "assistant",
  text: string,
  parentId: string | null,
  extra: Partial<ChatMessage> = {},
): ChatMessage {
  return { id, role, text, createdAt: NOW, parentId, ...extra };
}

function chat(
  title: string,
  messages: ChatMessage[],
  options: {
    updatedAt?: string;
    threads?: ChatThread[];
    mainHead?: string;
  } = {},
): ChatFile {
  const main: ChatThread = {
    id: "main",
    name: "main",
    head: options.mainHead ?? messages[messages.length - 1]?.id ?? null,
    forkedFrom: null,
    model: { provider: "demo", id: "grapple-demo" },
    createdAt: NOW,
    updatedAt: options.updatedAt ?? NOW,
  };
  return {
    grapple: 2,
    id: `chat-${title}`,
    title,
    createdAt: NOW,
    updatedAt: options.updatedAt ?? NOW,
    threads: options.threads ?? [main],
    messages,
    receipts: {},
  };
}

function search(chatFile: ChatFile, updatedAt = 100, path = `${chatFile.title}.grapple.json`) {
  return buildSearchChat(chatFile, { path, folder: "Chats", updatedAt });
}

describe("stage 83: folding, Markdown and highlights", () => {
  it("folds case and accents without changing the letters", () => {
    expect(foldText("Apolónia  TRAIN")).toBe("apolonia train");
  });

  it("strips Markdown marks, heading marks, backticks and link addresses", () => {
    const text = "# Heading\n\nSome **bold** and `code` text, [site](https://example.com) here.";
    expect(plainText(text)).toBe("Heading Some bold and code text, site here.");
    expect(plainText("**Apolónia**")).toBe("Apolónia");
    expect(plainText("snake_case_name")).toBe("snake_case_name");
  });

  it("maps plain text back to the original Markdown offsets", () => {
    const source = "Say **hello** and [site](https://example.com)";
    const map = plainTextWithMap(source);
    expect(map.text).toBe("Say hello and site");
    const at = map.text.indexOf("hello");
    expect(source.slice(map.starts[at], map.ends[at + 4]!)).toBe("hello");
    const siteAt = map.text.indexOf("site");
    expect(source.slice(map.starts[siteAt], map.ends[siteAt + 3]!)).toBe("site");
  });

  it("stage 95: finds a star with a space on both sides, at its place in the original text", () => {
    const source = "**Note:** the area is 2 * 3 * 4";
    const map = plainTextWithMap(source);
    expect(map.text).toBe("Note: the area is 2 * 3 * 4");
    const [range, ...rest] = findHighlightRanges(map.text, "2 * 3");
    expect(rest).toEqual([]);
    expect(source.slice(map.starts[range!.start], map.ends[range!.end - 1]!)).toBe("2 * 3");
    expect(map.starts[range!.start]).toBe(source.indexOf("2 * 3"));
    const found = searchChats([search(chat("Areas", [msg("u1", "user", source, null)]))], "2 * 3");
    expect(found.chats[0]?.hits).toHaveLength(1);
  });

  it("stage 95: still drops the stars that are bullets or formatting", () => {
    expect(plainText("* one\n  * two\n    * three\n\t* four")).toBe("one two three four");
    expect(plainText("* * nested")).toBe("nested");
    expect(plainText("a **bold** and *slanted* word, 2*3")).toBe("a bold and slanted word, 23");
  });

  it("highlights the right letters after emoji and accented letters", () => {
    const text = "😀 Apolónia is a nice place";
    const accent = findHighlightRanges(text, "apolonia");
    expect(accent).toHaveLength(1);
    expect(text.slice(accent[0]!.start, accent[0]!.end)).toBe("Apolónia");
    const after = findHighlightRanges(text, "nice");
    expect(after).toHaveLength(1);
    expect(text.slice(after[0]!.start, after[0]!.end)).toBe("nice");
  });

  it("highlights the whole phrase when it appears, else each word", () => {
    const text = "The train is late; a late fee applies to the train";
    const phrase = findHighlightRanges(text, "late fee");
    expect(phrase.map((range) => text.slice(range.start, range.end))).toEqual(["late fee"]);
    const words = findHighlightRanges(text, "zebra train");
    expect(words.map((range) => text.slice(range.start, range.end))).toEqual(["train", "train"]);
  });

  it("cuts a long message shortly before its first match", () => {
    const text = `${"a very long introduction ".repeat(3)}zebra is here`;
    const snippet = searchSnippet(text, "zebra", true);
    expect(snippet.text.startsWith("…")).toBe(true);
    expect(snippet.text).toContain("zebra");
    expect(snippet.ranges).toHaveLength(1);
    expect(snippet.text.slice(snippet.ranges[0]!.start, snippet.ranges[0]!.end)).toBe("zebra");
  });
});

describe("stage 83: matching chats and messages", () => {
  it("matches case, accents, part of a word, several words, the phrase and a word in title plus one in a message", () => {
    const accented = search(
      chat("Trip", [
        msg("u1", "user", "We visit Apolónia and take a train", null),
      ]),
    );
    expect(searchChats([accented], "apolonia").chats).toHaveLength(1);
    expect(searchChats([accented], "TRAIN").chats).toHaveLength(1);
    expect(searchChats([accented], "train").chats[0]?.hits).toHaveLength(1);
    expect(searchChats([accented], "apolonia train").chats).toHaveLength(1);
    expect(searchChats([accented], "apolonia train").chats[0]?.hits).toHaveLength(1);
    expect(searchChats([accented], "visit train").chats).toHaveLength(1);

    const mixed = search(
      chat("Portugal trip", [
        msg("u1", "user", "Is the train better than flying?", null),
        msg("a1", "assistant", "Take the train.", "u1"),
      ]),
    );
    expect(searchChats([mixed], "portugal train").chats).toHaveLength(1);

    const missing = search(
      chat("Portugal trip", [msg("u1", "user", "Only a train", null)]),
    );
    expect(searchChats([missing], "portugal zebra").chats).toHaveLength(0);
  });

  it("shows only phrase messages when the phrase is in messages, else the messages with the most words", () => {
    const file = search(
      chat("Trip", [
        msg("u1", "user", "Is the train to Porto better?", null),
        msg("a1", "assistant", "Take the train, it is better.", "u1"),
        msg("u2", "user", "The train is late.", "a1"),
      ]),
    );
    const phrase = searchChats([file], "train is late").chats[0]!;
    expect(phrase.hits.map((hit) => hit.messageId)).toEqual(["u2"]);

    const words = searchChats([file], "train better").chats[0]!;
    expect(words.hits.map((hit) => hit.messageId)).toEqual(["u1", "a1"]);

    const titleOnly = search(
      chat("Budget notes", [msg("u1", "user", "Nothing matching here", null)]),
    );
    const result = searchChats([titleOnly], "budget").chats[0]!;
    expect(result.titleMatch).toBe(true);
    expect(result.hits).toEqual([]);
  });

  it("orders title matches first, then phrase matches, then the rest, newest first in each group", () => {
    const title = search(
      chat("Late fee rules", [msg("u1", "user", "Something else", null)]),
      10,
    );
    const phrase = search(
      chat("House", [msg("u1", "user", "Pay the late fee today", null)]),
      20,
    );
    const oldRest = search(
      chat("House old", [msg("u1", "user", "A late payment and a fee", null)]),
      30,
    );
    const newRest = search(
      chat("House new", [msg("u1", "user", "A fee can be late", null)]),
      40,
    );
    const results = searchChats([oldRest, phrase, newRest, title], "late fee");
    expect(results.chats.map((item) => item.title)).toEqual([
      "Late fee rules",
      "House",
      "House new",
      "House old",
    ]);

    const newestTitle = search(
      chat("Late fee newer", [msg("u1", "user", "Other", null)]),
      50,
    );
    expect(
      searchChats([title, newestTitle], "late fee").chats.map((item) => item.title),
    ).toEqual(["Late fee newer", "Late fee rules"]);
  });

  it("counts every matching message and caps at 50 chats", () => {
    const many = search(
      chat("Many", [
        msg("u1", "user", "match one", null),
        msg("a1", "assistant", "match two", "u1"),
        msg("u2", "user", "match three", "a1"),
        msg("a2", "assistant", "match four", "u2"),
      ]),
    );
    const results = searchChats([many], "match");
    expect(results.chats[0]?.hits).toHaveLength(4);
    expect(results.totalMessages).toBe(4);
    expect(resultCountText(4, 1)).toBe("4 messages in 1 chat");

    const chats = Array.from({ length: 52 }, (_, index) =>
      search(
        chat(`Chat ${index}`, [msg("u1", "user", "zebra", null)]),
        index,
        `Chats/Chat ${index}.grapple.json`,
      ),
    );
    const capped = searchChats(chats, "zebra");
    expect(capped.chats).toHaveLength(CHAT_SEARCH_MAX_CHATS);
    expect(capped.totalChats).toBe(52);
    expect(capped.limited).toBe(true);
  });

  it("counts a shared message once, under the main thread when it is there, and skips older versions", () => {
    const messages: ChatMessage[] = [
      msg("u1", "user", "Which databases for the naps section?", null),
      msg("a1", "assistant", "Use PubMed.", "u1"),
      msg("u2", "user", "What are the follow-up questions?", "a1"),
      msg("a2", "assistant", "How long did each nap last?", "u2"),
      msg("old", "assistant", "An older version about zebras.", "u1", {
        versionOf: "a1",
      }),
    ];
    const threads: ChatThread[] = [
      {
        id: "main",
        name: "main",
        head: "a1",
        forkedFrom: null,
        model: { provider: "demo", id: "grapple-demo" },
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: "side",
        name: "Follow-up questions",
        head: "a2",
        forkedFrom: "a1",
        model: { provider: "demo", id: "grapple-demo" },
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];
    const file = search(chat("Naps", messages, { threads }));
    const shared = searchChats([file], "databases").chats[0]!;
    expect(shared.hits).toHaveLength(1);
    expect(shared.hits[0]?.threadName).toBeUndefined();

    const side = searchChats([file], "follow-up").chats[0]!;
    expect(side.hits).toHaveLength(1);
    expect(side.hits[0]?.messageId).toBe("u2");
    expect(side.hits[0]?.threadId).toBe("side");
    expect(side.hits[0]?.threadName).toBe("Follow-up questions");

    expect(searchChats([file], "zebras").chats).toHaveLength(0);
  });

  it("searches only user and assistant text, not reasoning, tool steps or asides", () => {
    const file = search(
      chat("Trip", [
        {
          ...msg("a1", "assistant", "The visible reply.", null),
          reasoning: "hidden reasoning about zebras",
          rounds: [
            {
              text: "round text about zebras",
              calls: [
                {
                  id: "t1",
                  name: "read_file",
                  input: { path: "zebras.md" },
                  result: { content: "zebra tool result", isError: false },
                  state: "done",
                },
              ],
            },
          ],
        },
      ]),
    );
    expect(searchChats([file], "visible").chats).toHaveLength(1);
    expect(searchChats([file], "zebras").chats).toHaveLength(0);
  });

  it("searches a title-only iCloud chat and has the exact footer notes", () => {
    const secluded = titleOnlySearchChat("Portugal trip", {
      path: "Trip/Portugal trip.grapple.json",
      folder: "Trip",
      updatedAt: 10,
    });
    expect(searchChats([secluded], "portugal").chats).toHaveLength(1);
    expect(searchChats([secluded], "train").chats).toHaveLength(0);
    expect(cloudSkippedText(1)).toBe("1 chat is in iCloud and wasn't searched");
    expect(cloudSkippedText(3)).toBe("3 chats are in iCloud and weren't searched");
    expect(unreadableChatsText(1)).toBe("1 chat couldn't be read");
    expect(unreadableChatsText(2)).toBe("2 chats couldn't be read");
    expect(resultCountText(1, 1)).toBe("1 message in 1 chat");
    expect(resultCountText(0, 0)).toBe("");
  });
});
