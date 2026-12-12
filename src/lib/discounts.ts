import { createAdminClient } from "@/lib/supabase/admin";
import { isMissingColumn } from "@/lib/sale-edit";

/** Apply approve/deny to a discount_request. On approve, completes the sale at
 * the requested discount; on deny, just marks denied. Idempotent. */
export async function applyDiscountDecision(
  requestId: string,
  decision: "approved" | "denied" | "cancelled",
  actorId: string,
  approvedPctOverride?: number
) {
  const admin = createAdminClient();
  const { data: dr } = await admin
    .from("discount_requests")
    // "*" so the edit-window columns (requested_by, edit_sale_id) come through
    // when the migration has run, and are simply absent when it hasn't.
    .select("*")
    .eq("id", requestId)
    .single();
  if (!dr) throw new Error("Discount request not found");
  if (dr.status !== "pending") return;

  // Discount raised while editing an existing sale: update that sale, don't create one.
  if (dr.edit_sale_id) {
    if (decision === "approved") {
      const { data: sale } = await admin
        .from("sales")
        .select("gross_price, staff_commission_pct")
        .eq("id", dr.edit_sale_id)
        .single();
      if (!sale) throw new Error("Sale being edited no longer exists");
      const pct = approvedPctOverride ?? Number(dr.requested_pct);
      const gross = Number(sale.gross_price);
      const net = +(gross * (1 - pct / 100)).toFixed(2);
      const commPct = Number(sale.staff_commission_pct ?? 2);
      const { error } = await admin
        .from("sales")
        .update({ discount_pct: pct, net_price: net, staff_commission_amount: +(net * commPct / 100).toFixed(2) })
        .eq("id", dr.edit_sale_id);
      if (error) throw error;
    }
    await admin
      .from("discount_requests")
      .update({
        status: decision,
        approved_by: actorId,
        approved_at: new Date().toISOString(),
        ...(decision === "approved"
          ? { approved_pct: approvedPctOverride ?? dr.requested_pct, resulting_sale_id: dr.edit_sale_id }
          : {}),
      })
      .eq("id", requestId);
    return;
  }

  // Parse the stashed sale-draft JSON the sale flow saved into `reason` (best-effort).
  let payment_method: string | null = null;
  let notes: string | null = null;
  let reasonOriginal: string | null = null;
  try {
    const parsed = dr.reason ? JSON.parse(dr.reason) : {};
    payment_method = parsed.payment_method ?? null;
    notes = parsed.notes ?? null;
    reasonOriginal = parsed.reason ?? null;
  } catch {
    reasonOriginal = dr.reason;
  }

  if (decision !== "approved") {
    await admin
      .from("discount_requests")
      .update({ status: decision, approved_by: actorId, approved_at: new Date().toISOString() })
      .eq("id", requestId);
    return;
  }

  // Approve: complete the sale at the approved discount.
  const [pieceRes, settingsRes, staffRes] = await Promise.all([
    admin.from("pieces").select("sale_price, status").eq("id", dr.piece_id).single(),
    admin.from("settings").select("value").eq("key", "staff_commission_pct").single(),
    admin.from("profiles").select("commission_pct").eq("id", dr.staff_id).single(),
  ]);
  if (!pieceRes.data) throw new Error("Piece not found");
  if (pieceRes.data.status === "sold") throw new Error("Piece already sold");

  const approvedPct = approvedPctOverride ?? dr.requested_pct;
  const grossPrice = Number(pieceRes.data.sale_price ?? 0);
  const netPrice = +(grossPrice * (1 - approvedPct / 100)).toFixed(2);
  const commissionPct = Number(staffRes.data?.commission_pct ?? settingsRes.data?.value ?? 2);
  const commissionAmount = +(netPrice * (commissionPct / 100)).toFixed(2);

  const saleRow = {
      piece_id: dr.piece_id,
      customer_id: dr.customer_id,
      staff_id: dr.staff_id,
      shop_id: dr.shop_id,
      gross_price: grossPrice,
      discount_pct: approvedPct,
      net_price: netPrice,
      staff_commission_pct: commissionPct,
      staff_commission_amount: commissionAmount,
      payment_method,
      notes: notes ? `${notes}${reasonOriginal ? ` · approved discount reason: ${reasonOriginal}` : ""}` : reasonOriginal,
  };
  // The person who asked for the discount is the sale's recorder (edit window).
  let { data: sale, error: saleErr } = await admin
    .from("sales")
    .insert({ ...saleRow, recorded_by: dr.requested_by ?? null })
    .select("id")
    .single();
  if (isMissingColumn(saleErr)) {
    ({ data: sale, error: saleErr } = await admin.from("sales").insert(saleRow).select("id").single());
  }
  if (saleErr) throw saleErr;
  if (!sale) throw new Error("Sale insert returned no row");

  await Promise.all([
    admin.from("pieces").update({ status: "sold" }).eq("id", dr.piece_id),
    admin
      .from("discount_requests")
      .update({
        status: "approved",
        approved_by: actorId,
        approved_at: new Date().toISOString(),
        approved_pct: approvedPct,
        resulting_sale_id: sale.id,
      })
      .eq("id", requestId),
  ]);
}
