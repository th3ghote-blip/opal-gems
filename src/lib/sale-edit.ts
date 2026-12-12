/**
 * Sale edit window (agreed 2026-12-12).
 *
 * - The owner can always edit a sale.
 * - Whoever RECORDED the sale (sales.recorded_by, not necessarily the seller)
 *   can edit it for EDIT_WINDOW_HOURS after it was saved.
 * - Sales with no recorded_by (everything recorded before the column existed)
 *   are owner-only.
 * - Shop changes stay owner-only.
 * - A discount raised above the no-approval threshold while editing goes to
 *   the owner as a discount request, exactly like at the till.
 */
export const EDIT_WINDOW_HOURS = 24;

export interface EditableSale {
  recorded_by?: string | null;
  created_at?: string | null;
}

export function editWindowEndsAt(sale: EditableSale): Date | null {
  if (!sale.created_at) return null;
  return new Date(new Date(sale.created_at).getTime() + EDIT_WINDOW_HOURS * 3600_000);
}

/** Why a non-owner can't edit, or null if they can. */
export function recorderEditBlock(
  profile: { id: string; role: string },
  sale: EditableSale,
  now: Date = new Date()
): string | null {
  if (profile.role === "owner") return null;
  if (!sale.recorded_by) return "Only the owner can edit this sale (recorded before the edit window existed).";
  if (sale.recorded_by !== profile.id) return "Only the person who recorded this sale, or the owner, can edit it.";
  const ends = editWindowEndsAt(sale);
  if (!ends || now >= ends) return `The ${EDIT_WINDOW_HOURS}-hour edit window has closed — ask the owner.`;
  return null;
}

/** PostgREST error for a column/relation that isn't there yet (migration not run). */
export function isMissingColumn(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  const m = (err.message ?? "").toLowerCase();
  return err.code === "PGRST204" || err.code === "42703" || (m.includes("column") && (m.includes("does not exist") || m.includes("schema cache")));
}
