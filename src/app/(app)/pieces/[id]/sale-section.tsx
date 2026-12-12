"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { money } from "@/lib/format";
import { createClient } from "@/lib/supabase/client";
import { recorderEditBlock, editWindowEndsAt } from "@/lib/sale-edit";

interface SaleRow {
  id: string;
  sale_date: string;
  created_at?: string | null;
  recorded_by?: string | null;
  net_price: number | string;
  gross_price: number | string;
  discount_pct: number | string;
  staff_commission_amount: number | string;
  payment_method: string | null;
  notes: string | null;
  staff_id: string;
  shop_id: string | null;
  customer_id?: string | null;
  profiles: { full_name: string } | null;
  customers?: { full_name: string } | null;
}

interface StaffOption {
  id: string;
  full_name: string;
}

interface ShopOption {
  id: string;
  name: string;
}

interface CustomerHit {
  id: string;
  full_name: string;
  phone: string | null;
}

export function SaleSection({
  sales,
  staffOptions,
  shopOptions,
  paymentMethods,
  isOwner,
  currentUserId,
}: {
  sales: SaleRow[];
  staffOptions: StaffOption[];
  shopOptions: ShopOption[];
  paymentMethods: string[];
  isOwner: boolean;
  currentUserId: string;
}) {
  if (sales.length === 0) return null;

  return (
    <section className="rounded-lg border border-neutral-200 dark:border-neutral-800 overflow-hidden">
      <div className="px-4 py-2 bg-neutral-50 dark:bg-neutral-900 text-xs font-medium text-neutral-500">
        Sale{sales.length > 1 ? "s" : ""}
      </div>
      <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
        {sales.map((s) => (
          <SaleRow
            key={`${s.id}-${s.net_price}-${s.sale_date}-${s.staff_id}-${s.shop_id}-${s.payment_method}-${s.customer_id}-${s.notes}`}
            sale={s}
            staffOptions={staffOptions}
            shopOptions={shopOptions}
            paymentMethods={paymentMethods}
            isOwner={isOwner}
            currentUserId={currentUserId}
          />
        ))}
      </div>
    </section>
  );
}

function SaleRow({
  sale,
  staffOptions,
  shopOptions,
  paymentMethods,
  isOwner,
  currentUserId,
}: {
  sale: SaleRow;
  staffOptions: StaffOption[];
  shopOptions: ShopOption[];
  paymentMethods: string[];
  isOwner: boolean;
  currentUserId: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [netPriceInput, setNetPriceInput] = useState(Number(sale.net_price));
  const [discountInput, setDiscountInput] = useState(Number(sale.discount_pct));
  const [dateInput, setDateInput] = useState(sale.sale_date.slice(0, 10));
  const [notesInput, setNotesInput] = useState(sale.notes ?? "");

  // Owner always; the person who recorded the sale for 24 h.
  const canEdit = isOwner || recorderEditBlock({ id: currentUserId, role: "staff" }, sale) === null;
  const windowEnds = !isOwner && canEdit ? editWindowEndsAt(sale) : null;

  function patch(body: Record<string, string | number | null>) {
    setErr(null);
    setInfo(null);
    start(async () => {
      const res = await fetch(`/api/sales/${sale.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(j.error ?? `HTTP ${res.status}`); return; }
      if (j.pendingDiscount) {
        setInfo(`${j.pendingDiscount.pct}% discount sent to the owner for approval — the price changes once approved.`);
        setDiscountInput(Number(sale.discount_pct));
        setNetPriceInput(Number(sale.net_price));
      }
      router.refresh();
    });
  }

  function changeStaff(newStaffId: string) {
    if (newStaffId === sale.staff_id) return;
    patch({ staff_id: newStaffId });
  }

  function saveDate(val: string) {
    if (!val || val === sale.sale_date.slice(0, 10)) return;
    patch({ sale_date: val });
  }

  function saveNetPrice(val: number) {
    if (!val || val === Number(sale.net_price)) return;
    patch({ net_price: val });
  }

  function saveDiscount(val: number) {
    if (Number.isNaN(val) || val < 0 || val > 100 || val === Number(sale.discount_pct)) return;
    patch({ discount_pct: val });
  }

  function saveNotes(val: string) {
    if (val.trim() === (sale.notes ?? "").trim()) return;
    patch({ notes: val.trim() || null });
  }

  const discount = Number(sale.discount_pct);
  const inputCls =
    "bg-transparent border border-neutral-300 dark:border-neutral-600 rounded px-1.5 py-0.5 focus:outline-none focus:ring-1 focus:ring-neutral-400 disabled:opacity-50";
  const selectCls =
    "rounded border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2 py-1 text-sm disabled:opacity-50";

  return (
    <div className="px-4 py-3 text-sm space-y-2">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            {canEdit ? (
              <span className="flex items-center gap-1">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={netPriceInput}
                  onChange={(e) => setNetPriceInput(Number(e.target.value) || 0)}
                  disabled={pending}
                  aria-label="Price paid"
                  className={`w-28 font-semibold tabular-nums ${inputCls}`}
                />
                {netPriceInput !== Number(sale.net_price) && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => saveNetPrice(netPriceInput)}
                    className="text-xs px-2 py-0.5 rounded bg-gold-600 hover:bg-gold-700 text-white disabled:opacity-50"
                  >
                    {pending ? "…" : "Save"}
                  </button>
                )}
              </span>
            ) : (
              <span className="font-semibold tabular-nums">{money(sale.net_price)}</span>
            )}
            <span className="text-xs text-neutral-500">
              tag {money(sale.gross_price)}
              {!canEdit && discount > 0 && ` · ${discount}% off`}
            </span>
            {canEdit && (
              <span className="flex items-center gap-1 text-xs text-neutral-500">
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  max="100"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(Number(e.target.value))}
                  disabled={pending}
                  aria-label="Discount percent"
                  className={`w-16 tabular-nums ${inputCls}`}
                />
                % off
                {discountInput !== Number(sale.discount_pct) && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => saveDiscount(discountInput)}
                    className="text-xs px-2 py-0.5 rounded bg-gold-600 hover:bg-gold-700 text-white disabled:opacity-50"
                  >
                    {pending ? "…" : "Save"}
                  </button>
                )}
              </span>
            )}
            {canEdit ? (
              <select
                value={sale.payment_method ?? ""}
                disabled={pending}
                onChange={(e) => patch({ payment_method: e.target.value || null })}
                aria-label="Payment method"
                className={`text-xs ${selectCls}`}
              >
                <option value="">Payment —</option>
                {Array.from(new Set([...(sale.payment_method ? [sale.payment_method] : []), ...paymentMethods])).map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            ) : (
              sale.payment_method && (
                <span className="text-xs px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800">
                  {sale.payment_method}
                </span>
              )
            )}
          </div>
          {canEdit ? (
            <input
              type="date"
              value={dateInput}
              max={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setDateInput(e.target.value)}
              onBlur={() => saveDate(dateInput)}
              disabled={pending}
              aria-label="Sale date"
              className="text-xs text-neutral-500 bg-transparent border-b border-dashed border-neutral-300 dark:border-neutral-600 focus:outline-none focus:border-neutral-500"
            />
          ) : (
            <div className="text-xs text-neutral-500">
              {new Date(sale.sale_date).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })}
            </div>
          )}
        </div>

        {/* Shop + Seller */}
        <div className="flex flex-wrap items-center gap-3">
          {isOwner && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-neutral-500">Shop</span>
              <select
                defaultValue={sale.shop_id ?? ""}
                disabled={pending}
                onChange={(e) => patch({ shop_id: e.target.value })}
                className={selectCls}
              >
                {shopOptions.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
          )}
          <div className="flex items-center gap-2">
            <span className="text-xs text-neutral-500">Sold by</span>
            {canEdit ? (
              <select
                defaultValue={sale.staff_id}
                disabled={pending}
                onChange={(e) => changeStaff(e.target.value)}
                className={selectCls}
              >
                {staffOptions.map((s) => (
                  <option key={s.id} value={s.id}>{s.full_name}</option>
                ))}
              </select>
            ) : (
              <span>{sale.profiles?.full_name ?? "—"}</span>
            )}
            {pending && <span className="text-xs text-neutral-400">Saving…</span>}
          </div>
        </div>
      </div>

      {/* Customer */}
      <div className="flex items-center gap-2 text-xs">
        <span className="text-neutral-500">Customer</span>
        {canEdit ? (
          <CustomerPicker
            current={sale.customers?.full_name ?? null}
            disabled={pending}
            onPick={(id) => patch({ customer_id: id })}
          />
        ) : (
          <span>{sale.customers?.full_name ?? "—"}</span>
        )}
      </div>

      {err && <p className="text-xs text-red-600">{err}</p>}
      {info && <p className="text-xs text-amber-700 dark:text-amber-400">{info}</p>}

      {canEdit ? (
        <input
          value={notesInput}
          onChange={(e) => setNotesInput(e.target.value)}
          onBlur={() => saveNotes(notesInput)}
          disabled={pending}
          placeholder="Notes"
          aria-label="Notes"
          className={`w-full text-xs italic ${inputCls}`}
        />
      ) : (
        sale.notes && <p className="text-xs text-neutral-500 italic">{sale.notes}</p>
      )}

      {windowEnds && (
        <p className="text-xs text-neutral-400">
          You can edit this sale until{" "}
          {windowEnds.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.
          Edits are logged and the owner is notified.
        </p>
      )}

      {isOwner && (
        <div className="text-xs text-neutral-400">
          Commission: {money(sale.staff_commission_amount)}
        </div>
      )}
    </div>
  );
}

function CustomerPicker({
  current,
  disabled,
  onPick,
}: {
  current: string | null;
  disabled: boolean;
  onPick: (id: string | null) => void;
}) {
  const sb = useMemo(() => createClient(), []);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<CustomerHit[]>([]);

  useEffect(() => {
    if (!open || q.trim().length < 2) { setHits([]); return; }
    const h = setTimeout(async () => {
      const term = q.trim().replace(/[%,()]/g, " ");
      const { data } = await sb
        .from("customers")
        .select("id, full_name, phone")
        .or(`full_name.ilike.%${term}%,phone.ilike.%${term}%`)
        .limit(8);
      setHits((data ?? []) as CustomerHit[]);
    }, 250);
    return () => clearTimeout(h);
  }, [q, open, sb]);

  if (!open) {
    return (
      <span className="flex items-center gap-2">
        <span>{current ?? "—"}</span>
        <button type="button" disabled={disabled} onClick={() => setOpen(true)} className="text-neutral-500 hover:underline disabled:opacity-50">
          change
        </button>
        {current && (
          <button type="button" disabled={disabled} onClick={() => onPick(null)} className="text-neutral-500 hover:underline disabled:opacity-50">
            remove
          </button>
        )}
      </span>
    );
  }

  return (
    <span className="relative flex items-center gap-2">
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search name or phone"
        className="w-48 bg-transparent border border-neutral-300 dark:border-neutral-600 rounded px-1.5 py-0.5"
      />
      <button type="button" onClick={() => { setOpen(false); setQ(""); }} className="text-neutral-500 hover:underline">
        cancel
      </button>
      {hits.length > 0 && (
        <span className="absolute left-0 top-full z-10 mt-1 w-64 rounded border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 shadow">
          {hits.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => { onPick(c.id); setOpen(false); setQ(""); }}
              className="block w-full text-left px-2 py-1 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              {c.full_name}
              {c.phone && <span className="text-neutral-500"> · {c.phone}</span>}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
