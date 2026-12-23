import type { QueueName } from "@rozhlas/jobs";

/** What each stage of the pipeline does, for people. */
export const QUEUE_LABELS: Record<QueueName, string> = {
  discover: "Hledání novinek",
  "fetch-metadata": "Podrobnosti pořadu",
  "acquire-audio": "Stažení nahrávky",
  "acquire-artwork": "Obálky",
  "extract-tags": "Štítky v nahrávce",
  "ipfs-add": "Uložení do IPFS",
  "ipfs-verify": "Ověření přehrávání",
  index: "Zařazení do vyhledávání",
  "embed-transcript": "Vyhledávání v přepisech",
  "groq-backfill": "Přepisy starších pořadů",
};
