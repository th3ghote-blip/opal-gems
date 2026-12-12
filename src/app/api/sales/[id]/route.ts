import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getCurrentProfile } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { logActivity } from "@/lib/activity";
import { notifyOwner } from "@/lib/notifications";
import { signApprovalToken } from "@/lib/approval-tokens";
import { recorderEditBlock, isMissingColumn } from "@/lib/sale-edit";

const body = z.object({
  staff_id: z.string().uuid().optional(),
  sale_date: z.string().optional(),
  net_price: z.number().positive().optional(),
  discount_pct: z.number().min(0).max(100).optional(),
  shop_id: z.string().uuid().optional(),
  payment_method: z.string().nullable().optional(),
  customer_id: z.string().uuid().nullable().optional(),
  notes: z.string().nullable().optional(),
});

type Change = { field: string; from: unknown; to: unknown };

// Edit a sale.
//  - Owner: always, every field (as before).
//  - Whoever recorded the sale: for 24 h (see src/lib/sale-edit.ts), every
//    field except shop. A discount raised above the no-approval threshold
//    becomes a discount request to the owner instead of applying.
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const profile = await getCurrentProfile();
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = body.safeParse(await req.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Bad request" }, { status: 400 });
  const input = parsed.data;
  const isOwner = profile.role === "owner";

  const admin = createAdminClient();
  // "*" so recorded_by comes through once the migration has run (absent before -> owner-only).
  const { data: sale } = await admin
    .from("sales")
    .select("*, pieces!piece_id(sku, type)")
    .eq("id", params.id)
    .single();
  if (!sale) return NextResponse.json({ error: "Sale not found" }, { status: 404 });

  const block = recorderEditBlock(profile, sale);
  if (block) return NextResponse.json({ error: block }, { status: 403 });
  if (!isOwner && input.shop_id && input.shop_id !== sale.shop_id) {
    return NextResponse.json({ error: "Only the owner can change the shop." }, { status: 403 });
  }

  const update: Record<string, unknown> = {};
  const changes: Change[] = [];
  const set = (field: string, to: unknown) => {
    const from = (sale as Record<string, unknown>)[field] ?? null;
    if (String(from ?? "") === String(to ?? "")) return;
    update[field] = to;
    changes.push({ field, from, to });
  };

  if (input.sale_date && input.sale_date !== String(sale.sale_date).slice(0, 10)) set("sale_date", input.sale_date);
  if (input.shop_id) set("shop_id", input.shop_id);
  if (input.payment_method !== undefined) set("payment_method", input.payment_method || null);
  if (input.customer_id !== undefined) set("customer_id", input.customer_id);
  if (input.notes !== undefined) set("notes", input.notes?.trim() || null);

  // ---- Discount / price ----
  const gross = Number(sale.gross_price);
  const oldPct = Number(sale.discount_pct ?? 0);
  let newPct: number | null = null;
  let newNet: number | null = null;
  if (input.net_price !== undefined && input.net_price !== Number(sale.net_price)) {
    newNet = input.net_price;
    newPct = gross > 0 ? +((1 - newNet / gross) * 100).toFixed(2) : 0;
  } else if (input.discount_pct !== undefined && input.discount_pct !== oldPct) {
    newPct = input.discount_pct;
    newNet = +(gross * (1 - newPct / 100)).toFixed(2);
  }

  let pendingDiscount: { id: string; pct: number } | null = null;
  if (newPct !== null && newNet !== null) {
    const { data: setting } = await admin.from("settings").select("value").eq("key", "max_no_approval_discount_pct").maybeSingle();
    const threshold = Number(setting?.value ?? 10);
    if (!isOwner && newPct > threshold && newPct > oldPct) {
      // Same rule as the till: above-threshold discounts need the owner.
      const { data: dr, error: drErr } = await admin
        .from("discount_requests")
        .insert({
          piece_id: sale.piece_id,
          customer_id: (update.customer_id as string | null | undefined) ?? sale.customer_id ?? null,
          staff_id: (input.staff_id ?? sale.staff_id) as string,
          shop_id: sale.shop_id,
          requested_pct: newPct,
          reason: `Edit of an existing sale by ${profile.full_name ?? "staff"}`,
          requested_by: profile.id,
          edit_sale_id: sale.id,
        })
        .select("id")
        .single();
      if (isMissingColumn(drErr)) {
        return NextResponse.json({ error: `Discounts over ${threshold}% can't be requested from an edit until the database update is run — ask the owner.` }, { status: 409 });
      }
      if (!dr) return NextResponse.json({ error: drErr?.message ?? "Could not create discount request" }, { status: 500 });
      const token = signApprovalToken("discount", dr.id);
      await admin.from("discount_requests").update({ approval_token: token }).eq("id", dr.id);
      const base = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
      const piece = sale.pieces as unknown as { sku: string; type: string } | null;
      try {
        await notifyOwner("discount_request", {
          staff: profile.full_name ?? "staff",
          piece: piece?.type ?? "piece",
          sku: piece?.sku ?? "",
          requestedPct: newPct,
          approveUrl: `${base}/approve/${token}?d=approved`,
          denyUrl: `${base}/approve/${token}?d=denied`,
        });
      } catch (e) {
        console.error("discount request notify failed", e);
      }
      pendingDiscount = { id: dr.id, pct: newPct };
    } else {
      set("net_price", newNet);
      set("discount_pct", newPct);
    }
  }

  // ---- Seller + commission ----
  let commPct = Number(sale.staff_commission_pct ?? 2);
  if (input.staff_id && input.staff_id !== sale.staff_id) {
    const { data: staff } = await admin.from("profiles").select("commission_pct").eq("id", input.staff_id).single();
    if (!staff) return NextResponse.json({ error: "Seller not found" }, { status: 400 });
    commPct = Number(staff.commission_pct ?? 2);
    set("staff_id", input.staff_id);
    set("staff_commission_pct", commPct);
  }
  if ("staff_id" in update || "net_price" in update) {
    const net = Number(update.net_price ?? sale.net_price);
    set("staff_commission_amount", +(net * commPct / 100).toFixed(2));
  }

  if (Object.keys(update).length === 0 && !pendingDiscount) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  if (Object.keys(update).length > 0) {
    const { error } = await admin.from("sales").update(update).eq("id", params.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  logActivity({
    profile_id: profile.id,
    action: "sale_edited",
    entity_type: "sale",
    entity_id: params.id,
    shop_id: sale.shop_id,
    details: {
      changes,
      ...(pendingDiscount ? { discount_requested_pct: pendingDiscount.pct, discount_request_id: pendingDiscount.id } : {}),
      by_owner: isOwner,
    },
  });

  // Owner gets a message for every edit made by someone else.
  if (!isOwner && changes.length > 0) {
    try {
      const lines = await describeChanges(admin, changes);
      const piece = sale.pieces as unknown as { sku: string; type: string } | null;
      await notifyOwner("sale_edited", {
        editor: profile.full_name ?? "staff",
        piece: piece?.type ?? "piece",
        sku: piece?.sku ?? "",
        changes: lines,
      });
    } catch (e) {
      console.error("sale edit notify failed", e);
    }
  }

  return NextResponse.json({ ok: true, pendingDiscount });
}

/** Human lines for the owner alert: names instead of ids, money formatted. */
async function describeChanges(admin: ReturnType<typeof createAdminClient>, changes: Change[]): Promise<string[]> {
  const profileIds = changes.filter((c) => c.field === "staff_id").flatMap((c) => [c.from, c.to]).filter(Boolean) as string[];
  const customerIds = changes.filter((c) => c.field === "customer_id").flatMap((c) => [c.from, c.to]).filter(Boolean) as string[];
  const shopIds = changes.filter((c) => c.field === "shop_id").flatMap((c) => [c.from, c.to]).filter(Boolean) as string[];
  const [p, c, s] = await Promise.all([
    profileIds.length ? admin.from("profiles").select("id, full_name").in("id", profileIds) : Promise.resolve({ data: [] }),
    customerIds.length ? admin.from("customers").select("id, full_name").in("id", customerIds) : Promise.resolve({ data: [] }),
    shopIds.length ? admin.from("shops").select("id, name").in("id", shopIds) : Promise.resolve({ data: [] }),
  ]);
  const name = new Map<string, string>();
  for (const r of (p.data ?? []) as { id: string; full_name: string }[]) name.set(r.id, r.full_name);
  for (const r of (c.data ?? []) as { id: string; full_name: string }[]) name.set(r.id, r.full_name);
  for (const r of (s.data ?? []) as { id: string; name: string }[]) name.set(r.id, r.name);
  const money = (v: unknown) => `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  const show = (field: string, v: unknown) => {
    if (v === null || v === undefined || v === "") return "—";
    if (["staff_id", "customer_id", "shop_id"].includes(field)) return name.get(String(v)) ?? String(v);
    if (["net_price", "staff_commission_amount"].includes(field)) return money(v);
    if (["discount_pct", "staff_commission_pct"].includes(field)) return `${Number(v)}%`;
    if (field === "sale_date") return String(v).slice(0, 10);
    return String(v);
  };
  const label: Record<string, string> = {
    staff_id: "Seller", customer_id: "Customer", shop_id: "Shop", net_price: "Price paid",
    discount_pct: "Discount", staff_commission_pct: "Commission rate", staff_commission_amount: "Commission",
    payment_method: "Payment", notes: "Notes", sale_date: "Date",
  };
  return changes.map((ch) => `${label[ch.field] ?? ch.field}: ${show(ch.field, ch.from)} → ${show(ch.field, ch.to)}`);
}
