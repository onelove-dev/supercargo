"use server";

import { updateTag } from "next/cache";
import { LEDGER } from "./tag";

/** Read the ledger again, so people see their own transaction at once. */
export async function refreshLedger(): Promise<void> {
  updateTag(LEDGER);
}
