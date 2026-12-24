import { RECALL_BM25_B, RECALL_BM25_K1 } from "./config";

/** One BM25 term, shared by recall and file search. */
export function bm25Term(
  frequency: number,
  docLength: number,
  averageLength: number,
  docCount: number,
  docFrequency: number,
): number {
  if (frequency <= 0 || docCount <= 0 || docFrequency <= 0) return 0;
  const idf = Math.log(1 + (docCount - docFrequency + 0.5) / (docFrequency + 0.5));
  const norm =
    frequency +
    RECALL_BM25_K1 * (1 - RECALL_BM25_B + RECALL_BM25_B * (docLength / averageLength));
  return idf * ((frequency * (RECALL_BM25_K1 + 1)) / norm);
}
