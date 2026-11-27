"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Owner-only hard delete for a piece. Rendered only for data-entry mistakes —
 * the API refuses any piece with trading history and tells the user to write it
 * off instead.
 *
 * The confirm step asks for the SKU to be typed out. A piece is a real object
 * worth thousands; a one-click "are you sure?" is too easy to fire by accident
 * when two rows look identical, which is exactly when this button gets used.
 */
export function DeletePieceButton({
  pieceId,
  sku,
  shopName,
  salePrice,
}: {
  pieceId: string;
  sku: string;
  shopName: string | null;
  salePrice: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const armed = typed.trim() === sku;

  async function destroy() {
    if (!armed || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/pieces/${pieceId}`, { method: "DELETE" });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(payload.error || `HTTP ${res.status}`);
        setBusy(false);
        return;
      }
      router.push("/pieces?deleted=" + encodeURIComponent(payload.sku ?? sku));
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error");
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => { setOpen(true); setTyped(""); setErr(null); }}
        className="text-xs px-2 py-1 rounded border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400"
      >
        Delete
      </button>
    );
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
      <div className="w-full max-w-sm rounded-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold">Delete this piece?</h2>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            This permanently removes the record and its photos. It cannot be undone.
            Only use it for something entered by mistake — a real piece that has gone
            should be written off, not deleted.
          </p>
        </div>

        <dl className="rounded border border-neutral-200 dark:border-neutral-800 p-3 text-sm grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt className="text-neutral-500 text-xs self-center">SKU</dt>
          <dd className="font-mono">{sku}</dd>
          <dt className="text-neutral-500 text-xs self-center">Shop</dt>
          <dd>{shopName ?? "—"}</dd>
          <dt className="text-neutral-500 text-xs self-center">Price</dt>
          <dd>{salePrice}</dd>
        </dl>

        <label className="block text-sm">
          <span className="text-neutral-600 dark:text-neutral-400">
            Type <span className="font-mono font-medium">{sku}</span> to confirm
          </span>
          <input
            autoFocus
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && armed) destroy(); }}
            className="mt-1 w-full rounded border border-neutral-300 dark:border-neutral-700 bg-transparent px-2 py-1.5 font-mono text-sm"
          />
        </label>

        {err && (
          <p className="text-sm text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 rounded p-2">
            {err}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            onClick={() => setOpen(false)}
            disabled={busy}
            className="text-sm px-3 py-1.5 rounded border border-neutral-300 dark:border-neutral-700 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={destroy}
            disabled={!armed || busy}
            className="text-sm px-3 py-1.5 rounded bg-red-600 text-white font-medium disabled:opacity-40"
          >
            {busy ? "Deleting…" : "Delete permanently"}
          </button>
        </div>
      </div>
    </div>
  );
}
