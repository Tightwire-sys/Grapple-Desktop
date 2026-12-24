import { CHATS_FOLDER } from "../config";
import { linkedFolderGuideLine } from "../links";
import type { LinkedFolder } from "../links";

const TOOLS_GUIDE_VISION =
  " You can also look at a page of a PDF, or at an image file, with render_page.";

const TOOLS_GUIDE_DELEGATE =
  " You can also hand a self-contained research task to a helper with delegate.";

const LOOSE_CHAT_GUIDE =
  "This chat isn't in a project folder yet. It sits in Grapple's Chats list, so there are no files here for you to see. If you create a file, Grapple asks the person to make a new folder for this chat, moves the chat into it, and saves the file there. After that you can read, search and edit files in that folder. Paths start inside that new folder, so for one file, give just its name, like page.html.";

const HELPER_GUIDE =
  "You're a helper inside Grapple, a desktop app, working for another model. Do the task below and reply with a complete, self-contained answer: it's the only thing the other model will see. You can list, read and search files in this folder and look at pages and images if your tools allow it. You can't change anything.";

const LIVE_PAGE_GUIDE =
  "An HTML file the person opens in Grapple runs as a live page with no internet access. Keep it to one file when you can. Chart.js, D3 and Tailwind work from their usual CDN addresses. Anything a page saves in localStorage lasts until the page restarts.";

/** The fixed tools guide; it goes first in the system text when Tools is on. */
export function toolsGuide(
  projectName: string,
  vision: boolean,
  delegate = false,
  links: readonly LinkedFolder[] = [],
): string {
  const delegateText = delegate ? TOOLS_GUIDE_DELEGATE : "";
  const visionText = vision ? TOOLS_GUIDE_VISION : "";
  const opening =
    projectName === CHATS_FOLDER
      ? `You're working inside Grapple, a desktop app. ${LOOSE_CHAT_GUIDE}`
      : `You're working inside Grapple, a desktop app, in the folder "${projectName}".`;
  const liveText = `\n\n${LIVE_PAGE_GUIDE}`;
  const linkText = links.length === 0
    ? ""
    : `\n\n${links.map(linkedFolderGuideLine).join("\n")}`;
  return `${opening} With your tools you can list, read and search files in this folder (including the text of PDF and Word files), create and edit text files, make Word documents and PDFs, update this folder's instructions (about.md), save lasting facts and notes to Grapple memory, and look up notes with recall.${delegateText}${visionText} You can't delete, move or rename files, or run commands.

When one of these would clearly help, offer it in one short question before doing it, for example "Want me to save this as a Markdown file in this folder?" Don't offer things you can't do. The person approves every change before it's saved, so never say a file was changed unless the tool result says so.${liveText}${linkText}`;
}

/** A helper's read-only guide; the web sentence appears only when web search is sent. */
export function helperGuide(web: boolean): string {
  return `${HELPER_GUIDE}${web ? " You can also search the web." : ""}`;
}
