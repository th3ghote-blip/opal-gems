import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getCurrentProfile } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { logActivity } from "@/lib/activity";

const body = z.object({
  sku: z.string().min(1),
  type: z.string().min(1),
  metal: z.string().nullable().optional(),
  karat: z.string().nullable().optional(),
  main_stone: z.string().nullable().optional(),
  stone_cut: z.string().nullable().optional(),
  clarity: z.string().nullable().optional(),
  color_grade: z.string().nullable().optional(),
  ctw: z.number().nullable().optional(),
  gram_weight: z.number().nullable().optional(),
  length_in: z.number().nullable().optional(),
  width_mm: z.number().nullable().optional(),
  ring_size: z.number().nullable().optional(),
  description: z.string().nullable().optional(),
  original_price: z.number(),
  sale_price: z.number().optional(),
  quantity: z.number().int().min(0).default(1),
  cost: z.number().nullable().optional(),
  current_shop_id: z.string().uuid().nullable().optional(),
  status: z.enum(["in_stock", "reserved", "sold", "in_transit", "written_off"]),
  tags: z.array(z.string()).default([]),
  new_photo_paths: z.array(z.string()).default([]),
  kept_photo_ids: z.array(z.string().uuid()).default([]),
});

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (profile.role === "staff") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const parsed = body.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  }
  const data = parsed.data;

  const admin = createAdminClient();

  // Build update payload. Don't touch cost unless owner.
  const update: Record<string, unknown> = {
    sku: data.sku,
    type: data.type,
    metal: data.metal ?? null,
    karat: data.karat ?? null,
    main_stone: data.main_stone ?? null,
    stone_cut: data.stone_cut ?? null,
    clarity: data.clarity ?? null,
    color_grade: data.color_grade ?? null,
    ctw: data.ctw ?? null,
    gram_weight: data.gram_weight ?? null,
    length_in: data.length_in ?? null,
    width_mm: data.width_mm ?? null,
    ring_size: data.ring_size ?? null,
    description: data.description ?? null,
    original_price: data.original_price,
    sale_price: data.sale_price ?? data.original_price,
    quantity: data.quantity,
    current_shop_id: data.current_shop_id ?? null,
    status: data.status,
  };
  if (profile.role === "owner") update.cost = data.cost ?? null;

  const { error: upErr } = await admin.from("pieces").update(update).eq("id", params.id);
  if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

  // Tags: simple replace.
  await admin.from("piece_tags").delete().eq("piece_id", params.id);
  if (data.tags.length) {
    await admin.from("piece_tags").insert(data.tags.map((tag) => ({ piece_id: params.id, tag })));
  }

  // Photos: delete removed, append new.
  const { data: existing } = await admin
    .from("piece_photos")
    .select("id, storage_path")
    .eq("piece_id", params.id);
  const toRemove = (existing ?? []).filter((p) => !data.kept_photo_ids.includes(p.id));
  if (toRemove.length) {
    await admin.storage.from("piece-photos").remove(toRemove.map((p) => p.storage_path));
    await admin.from("piece_photos").delete().in("id", toRemove.map((p) => p.id));
  }
  if (data.new_photo_paths.length) {
    const baseOrder = (data.kept_photo_ids.length ?? 0);
    await admin.from("piece_photos").insert(
      data.new_photo_paths.map((storage_path, idx) => ({
        piece_id: params.id,
        storage_path,
        sort_order: baseOrder + idx,
      }))
    );
  }

  logActivity({
    profile_id: profile.id,
    action: "piece_edited",
    entity_type: "piece",
    entity_id: params.id,
    shop_id: data.current_shop_id ?? null,
    details: { sku: data.sku, type: data.type, price: data.sale_price },
  });

  return NextResponse.json({ id: params.id });
}

// ---------------------------------------------------------------------------
// DELETE — permanently remove a piece. Owner only.
//
// Intended for data-entry mistakes (duplicate rows, bad imports) — NOT for
// pieces that have left the building. A piece with any trading history is
// refused; write it off instead (status = "written_off"), which keeps the
// record and the audit trail intact.
//
// The DB enforces this too (sales / movements / discount_requests are
// `on delete restrict`, wishlist.fulfilled_with_piece_id and
// stock_count_entries are `no action`), but we check first so the user gets a
// sentence instead of a Postgres foreign-key error.
//
// piece_tags, piece_photos and reservations cascade. Cascade drops the photo
// ROWS but not the stored FILES, so we remove those from the bucket by hand.
// ---------------------------------------------------------------------------

/** Tables that block deletion, in the order they are reported to the user. */
const BLOCKERS = [
  { table: "sales",              column: "piece_id",                noun: "sale" },
  { table: "movements",          column: "piece_id",                noun: "transfer" },
  { table: "discount_requests",  column: "piece_id",                noun: "discount request" },
  { table: "wishlist",           column: "fulfilled_with_piece_id", noun: "fulfilled wishlist entry" },
  { table: "stock_count_entries",column: "piece_id",                noun: "stock-count entry" },
] as const;

function plural(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (profile.role !== "owner") {
    return NextResponse.json({ error: "Only the owner can delete a piece." }, { status: 403 });
  }

  const admin = createAdminClient();

  // Snapshot the row before it goes, so the activity log is enough to rebuild it.
  const { data: piece, error: readErr } = await admin
    .from("pieces")
    .select("*")
    .eq("id", params.id)
    .single();
  if (readErr || !piece) {
    return NextResponse.json({ error: "Piece not found" }, { status: 404 });
  }

  // Refuse if anything references it.
  const counts = await Promise.all(
    BLOCKERS.map(({ table, column }) =>
      // Select the referencing column itself: stock_count_entries has no `id`
      // (its key is count_id + piece_id), so selecting "id" 400s there.
      admin.from(table).select(column, { count: "exact", head: true }).eq(column, params.id)
    )
  );

  const held: string[] = [];
  for (let i = 0; i < BLOCKERS.length; i++) {
    const { error, count } = counts[i];
    // A query that failed is not proof of zero — refuse rather than delete blind.
    if (error) {
      return NextResponse.json(
        // HEAD responses carry no body, so error.message can be empty — fall back to the code.
        { error: `Could not verify ${BLOCKERS[i].table} before deleting: ${error.message || error.code || "query failed"}` },
        { status: 500 }
      );
    }
    if ((count ?? 0) > 0) held.push(plural(count ?? 0, BLOCKERS[i].noun));
  }

  if (held.length) {
    return NextResponse.json(
      {
        error:
          `${piece.sku} has ${held.join(", ")} against it and cannot be deleted. ` +
          `Set its status to "Written off" instead — that keeps the history.`,
        blocked_by: held,
      },
      { status: 409 }
    );
  }

  // Remove the stored photo files (the rows cascade, the objects do not).
  const { data: photos } = await admin
    .from("piece_photos")
    .select("storage_path")
    .eq("piece_id", params.id);
  const paths = (photos ?? []).map((p) => p.storage_path).filter(Boolean);
  if (paths.length) {
    const { error: rmErr } = await admin.storage.from("piece-photos").remove(paths);
    // An orphaned file is untidy, not dangerous — log it and carry on.
    if (rmErr) console.error("[piece delete] storage cleanup failed", params.id, rmErr.message);
  }

  const { error: delErr } = await admin.from("pieces").delete().eq("id", params.id);
  if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });

  logActivity({
    profile_id: profile.id,
    action: "piece_deleted",
    entity_type: "piece",
    entity_id: params.id,
    shop_id: piece.current_shop_id ?? null,
    details: { sku: piece.sku, type: piece.type, deleted_row: piece, photo_paths: paths },
  });

  return NextResponse.json({ deleted: params.id, sku: piece.sku });
}
