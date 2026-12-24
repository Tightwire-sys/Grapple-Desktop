import {
  BOLD_STAR,
  CODE,
  HEADING,
  INLINE_CODE,
  ITALIC_STAR,
  ITALIC_UNDERSCORE,
  LINK,
  ORDERED_LIST,
  QUOTE,
  STRIKETHROUGH,
  UNORDERED_LIST,
} from "@lexical/markdown";
import type { Transformer } from "@lexical/markdown";

/** The one Markdown dialect the prompt reads and writes. */
export const PROMPT_TRANSFORMERS: Transformer[] = [
  HEADING,
  QUOTE,
  CODE,
  UNORDERED_LIST,
  ORDERED_LIST,
  INLINE_CODE,
  BOLD_STAR,
  ITALIC_UNDERSCORE,
  ITALIC_STAR,
  STRIKETHROUGH,
  LINK,
];
