import { describe, expect, it } from "vitest";
import { receiptImagesFor } from "./images";
import { UNKNOWN_VISION_REASON, canSeeImages, countBranchImages, imagesAsNotes } from "./vision";
import type { LoadedImage, Message } from "./types";

const IMAGE: LoadedImage = {
  sha256: "1".repeat(64),
  ext: "png",
  mediaType: "image/png",
  bytes: 8,
  name: "pixel.png",
  width: 1,
  height: 1,
  base64: "iVBORw0KGgo=",
};

const OTHER: LoadedImage = {
  ...IMAGE,
  sha256: "2".repeat(64),
  name: "second.png",
};

function user(text: string, extra: Partial<Message> = {}): Message {
  return { id: "m1", role: "user", text, createdAt: "2026-12-16T10:00:00.000Z", ...extra };
}

describe("imagesAsNotes", () => {
  it("replaces an image with the exact note line before the old text", () => {
    const out = imagesAsNotes(
      [user("What is this?", { images: [IMAGE] })],
      "DeepSeek V4 Pro",
    );
    expect(out[0]?.text).toBe(
      "[Image not sent: pixel.png. DeepSeek V4 Pro has no image vision.]\nWhat is this?",
    );
    expect(out[0]?.images).toBeUndefined();
  });

  it("is just the note when there is no old text", () => {
    const out = imagesAsNotes([user("", { images: [IMAGE] })], "DeepSeek V4 Pro");
    expect(out[0]?.text).toBe(
      "[Image not sent: pixel.png. DeepSeek V4 Pro has no image vision.]",
    );
  });

  it("puts one note line per image and leaves files untouched", () => {
    const files = [
      {
        sha256: "f".repeat(64),
        ext: "txt" as const,
        name: "notes.txt",
        bytes: 3,
        kind: "text" as const,
      },
    ];
    const out = imagesAsNotes(
      [user("Look", { images: [IMAGE, OTHER], files })],
      "DeepSeek V4 Pro",
    );
    expect(out[0]?.text).toBe(
      [
        "[Image not sent: pixel.png. DeepSeek V4 Pro has no image vision.]",
        "[Image not sent: second.png. DeepSeek V4 Pro has no image vision.]",
        "Look",
      ].join("\n"),
    );
    expect(out[0]?.images).toBeUndefined();
    expect(out[0]?.files).toBe(files);
  });

  it("replaces a render_page result with a page note and removes both image lists", () => {
    const messages: Message[] = [
      user("Read it"),
      {
        id: "m2",
        role: "assistant",
        text: "",
        createdAt: "2026-12-16T10:00:01.000Z",
        rounds: [
          {
            text: "",
            calls: [
              {
                id: "c1",
                name: "render_page",
                input: { path: "report.pdf", page: 3 },
                state: "done",
                result: {
                  content: "status: ok\nmeta: path=report.pdf page=3\n---\nPage 3.",
                  isError: false,
                  images: [{ mediaType: "image/png", base64: "iVBORw0KGgo=" }],
                },
                images: [{ mediaType: "image/png", bytes: 8 }],
              },
            ],
          },
        ],
      },
    ];
    const out = imagesAsNotes(messages, "DeepSeek V4 Pro");
    const toolCall = out[1]?.rounds?.[0]?.calls[0];
    expect(toolCall?.result.content).toBe(
      [
        "status: ok\nmeta: path=report.pdf page=3\n---\nPage 3.",
        "[Image not sent: page 3 of report.pdf. DeepSeek V4 Pro has no image vision.]",
      ].join("\n"),
    );
    expect(toolCall?.result.images).toBeUndefined();
    expect(toolCall?.images).toBeUndefined();
  });

  it("defaults a render_page note to page 1 and handles stored image metadata only", () => {
    const out = imagesAsNotes(
      [
        user("Read it"),
        {
          id: "m2",
          role: "assistant",
          text: "",
          createdAt: "2026-12-16T10:00:01.000Z",
          rounds: [
            {
              text: "",
              calls: [
                {
                  id: "c1",
                  name: "render_page",
                  input: { path: "report.pdf" },
                  state: "done",
                  result: { content: "status: ok\n---\nPage 1.", isError: false },
                  images: [{ mediaType: "image/png", bytes: 8 }],
                },
              ],
            },
          ],
        },
      ],
      "DeepSeek V4 Pro",
    );
    expect(out[1]?.rounds?.[0]?.calls[0]?.result.content).toContain(
      "page 1 of report.pdf. DeepSeek V4 Pro has no image vision.",
    );
    expect(out[1]?.rounds?.[0]?.calls[0]?.images).toBeUndefined();
  });

  it("leaves no images for the receipt's image list", () => {
    const messages = [user("Look", { images: [IMAGE, OTHER] })];
    expect(receiptImagesFor(messages)).toHaveLength(2);
    expect(receiptImagesFor(imagesAsNotes(messages, "DeepSeek V4 Pro"))).toHaveLength(0);
  });

  it("never mutates its input", () => {
    const messages: Message[] = [
      user("Look", { images: [IMAGE, OTHER] }),
      {
        id: "m2",
        role: "assistant",
        text: "",
        createdAt: "2026-12-16T10:00:01.000Z",
        rounds: [
          {
            text: "",
            calls: [
              {
                id: "c1",
                name: "render_page",
                input: { path: "report.pdf", page: 2 },
                state: "done",
                result: {
                  content: "done",
                  isError: false,
                  images: [{ mediaType: "image/png", base64: "iVBORw0KGgo=" }],
                },
                images: [{ mediaType: "image/png", bytes: 8 }],
              },
            ],
          },
        ],
      },
    ];
    const before = JSON.stringify(messages);
    const out = imagesAsNotes(messages, "DeepSeek V4 Pro");
    expect(out).not.toBe(messages);
    expect(JSON.stringify(messages)).toBe(before);
    expect(messages[0]?.text).toBe("Look");
    expect(messages[0]?.images).toHaveLength(2);
    expect(messages[1]?.rounds?.[0]?.calls[0]?.result.images).toHaveLength(1);
  });
});

describe("branch image count", () => {
  it("counts images in messages and tool results", () => {
    const messages: Message[] = [
      user("Look", { images: [IMAGE, OTHER] }),
      {
        id: "m2",
        role: "assistant",
        text: "Done",
        createdAt: "2026-12-16T10:00:01.000Z",
        rounds: [
          {
            text: "",
            calls: [
              {
                id: "c1",
                name: "render_page",
                input: { path: "a.pdf", page: 1 },
                state: "done",
                result: {
                  content: "ok",
                  isError: false,
                  images: [{ mediaType: "image/png", base64: "iVBORw0KGgo=" }],
                },
                images: [{ mediaType: "image/png", bytes: 8 }],
              },
              {
                id: "c2",
                name: "render_page",
                input: { path: "b.pdf", page: 1 },
                state: "done",
                result: { content: "ok", isError: false },
                images: [{ mediaType: "image/png", bytes: 8 }],
              },
            ],
          },
        ],
      },
    ];
    expect(countBranchImages(messages)).toBe(4);
  });
});

describe("unknown vision", () => {
  it("is not treated as definitely no vision", () => {
    const unknown = canSeeImages({ provider: "openrouter", id: "missing/model" }, {});
    expect(unknown.reason).toBe(UNKNOWN_VISION_REASON);
    expect(unknown.canSee).toBe(false);
    const known = canSeeImages({ provider: "deepseek", id: "deepseek-v4-pro" }, {});
    expect(known.canSee).toBe(false);
    expect(known.reason).not.toBe(UNKNOWN_VISION_REASON);
  });
});
