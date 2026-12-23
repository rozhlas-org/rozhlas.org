import { config, isSubtitleCredit } from "@rozhlas/core";
import { enqueue } from "@rozhlas/jobs";
import { chunkSegments, type Transcription } from "@rozhlas/media";
import { saveTranscript } from "./repo.ts";

/** Persist a transcription (local whisper or Groq) → chunks + FTS (by trigger), then queue the
 *  embedding. Throws when whisper heard no speech, so the file isn't marked as transcribed. */
export async function storeTranscription(audioFileId: number, showId: number, t: Transcription) {
  const segments = t.segments.filter((s) => s.text && !isSubtitleCredit(s.text));
  if (!segments.length) throw new Error("no speech recognised");
  const chunks = chunkSegments(segments, config.TRANSCRIPT_CHUNK_CHARS);
  const transcriptId = saveTranscript(audioFileId, showId, {
    lang: t.lang,
    model: t.model,
    text: segments.map((s) => s.text).join(" "),
    segmentsJson: JSON.stringify(segments),
    durationSec: t.durationSec,
    chunks,
  });
  await enqueue("embed-transcript", { transcriptId }, { jobId: `emb-${transcriptId}`, removeOnComplete: true });
  return { transcriptId, segments: segments.length, chunks: chunks.length };
}
