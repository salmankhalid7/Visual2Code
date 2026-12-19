"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  addPayButton, addProduct, connectStripe, disconnectStripe, getPayments, listOrders, refreshPayments, removeProduct, updateProduct,
  type Job, type PaymentOrder, type Payments,
} from "@/lib/api";

const primary = "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900";
const secondary = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800";
const field = "w-full rounded-md border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700";
const STATUS: Record<PaymentOrder["status"], string> = { paid: "Paid", refunded: "Refunded", pending: "Not finished", expired: "Not finished", failed: "Failed" };

/**
 * Payments on the site, through the owner's own Stripe account: connect
 * Stripe, add what's for sale (or a booking deposit), have the AI add a Pay
 * button, and see what's been paid. Card details only ever go to Stripe.
 */
export function PaymentsPanel({ projectId, canEdit, hasSite, aiBusyReason, justBack, onJobStarted, onClose }: {
  projectId: string;
  canEdit: boolean;
  /** The site has been built (a Pay button can be added). */
  hasSite: boolean;
  /** Why the AI can't add a button right now, if so. */
  aiBusyReason: string | null;
  /** Back from Stripe's sign-up ("done" or "retry"). */
  justBack: "done" | "retry" | null;
  onJobStarted: (job: Job) => void;
  onClose: () => void;
}) {
  const [payments, setPayments] = useState<Payments | null>(null);
  const [orders, setOrders] = useState<{ orders: PaymentOrder[]; totals: { currency: string; label: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", price: "", currency: "usd", kind: "buy" as "buy" | "deposit", description: "" });
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => dialogRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    // Back from Stripe: ask it whether the account is ready now.
    (justBack ? refreshPayments(projectId) : getPayments(projectId))
      .then(async (next) => {
        if (!active) return;
        setPayments(next);
        setForm((f) => ({ ...f, currency: next.products.at(-1)?.currency ?? f.currency }));
        if (next.connected) {
          const list = await listOrders(projectId);
          if (active) setOrders(list);
        }
      })
      .catch((err) => active && setError(err instanceof Error ? err.message : "Couldn't load payments"));
    return () => { active = false; };
  }, [projectId, justBack]);

  async function run(name: string, action: () => Promise<void>) {
    setBusy(name);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  const connect = () => run("connect", async () => {
    const { url } = await connectStripe(projectId);
    window.location.assign(url);
  });

  async function add(event: FormEvent) {
    event.preventDefault();
    await run("add", async () => {
      const product = await addProduct(projectId, { ...form, quantity: form.kind === "buy" });
      setPayments((p) => (p ? { ...p, products: [...p.products, product] } : p));
      setForm((f) => ({ ...f, name: "", price: "", description: "" }));
    });
  }

  const ready = payments?.ready ?? false;
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="payments-title"
        onClick={(e) => e.stopPropagation()}
        className="mt-6 w-full max-w-2xl rounded-xl bg-white p-5 shadow-xl outline-none dark:bg-zinc-900"
      >
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 id="payments-title" className="text-lg font-semibold">Payments</h2>
            <p className="mt-0.5 text-sm text-zinc-600 dark:text-zinc-400">
              Sell things or take booking deposits on your site. Visitors pay on Stripe&apos;s secure page, and the money goes straight to your own Stripe account.
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-md px-2 text-xl leading-none text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {error && <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}

        {!payments ? (
          !error && <p className="mt-4 text-sm text-zinc-500">Loading…</p>
        ) : !payments.available ? (
          <p className="mt-4 rounded-md bg-zinc-50 px-3 py-2 text-sm text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300">Payments aren&apos;t switched on for this server yet. (The server needs its Stripe keys.)</p>
        ) : (
          <>
            {/* 1. Stripe */}
            <section className="mt-4 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
              {!payments.connected ? (
                <>
                  <h3 className="font-medium">1. Connect Stripe</h3>
                  <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                    Stripe asks for your business and bank details once, so it can pay you. Already have Stripe? Just sign in.
                    {payments.feePercent > 0 && ` Adnah keeps ${payments.feePercent}% of each payment; Stripe's own fees apply too.`}
                  </p>
                  {payments.canConnect ? (
                    <button onClick={() => void connect()} disabled={busy !== null} className={`${primary} mt-2`}>{busy === "connect" ? "Opening Stripe…" : "Connect Stripe"}</button>
                  ) : (
                    <p className="mt-2 text-sm text-zinc-500">Ask the project&apos;s creator or a team admin to connect Stripe.</p>
                  )}
                </>
              ) : !ready ? (
                <>
                  <h3 className="font-medium">Stripe is still checking your details</h3>
                  <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                    {justBack === "retry" ? "That sign-up link ran out. Open it again to carry on." : "Finish Stripe's sign-up. It can take a few minutes after that before you can take payments."}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {payments.canConnect && <button onClick={() => void connect()} disabled={busy !== null} className={primary}>{busy === "connect" ? "Opening Stripe…" : "Finish Stripe sign-up"}</button>}
                    <button onClick={() => void run("refresh", async () => setPayments(await refreshPayments(projectId)))} disabled={busy !== null} className={secondary}>{busy === "refresh" ? "Checking…" : "Check again"}</button>
                  </div>
                </>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="flex-1 text-sm"><span className="font-medium text-emerald-700 dark:text-emerald-400">✓ Stripe connected.</span> Your site can take payments.</p>
                  {payments.canConnect && (
                    <button
                      onClick={() => { if (window.confirm("Disconnect Stripe? Pay buttons on the site stop working until you connect again. Your Stripe account itself isn't touched.")) void run("disconnect", async () => setPayments(await disconnectStripe(projectId))); }}
                      disabled={busy !== null}
                      className="text-xs text-zinc-500 underline"
                    >
                      Disconnect
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* 2. What's for sale */}
            <section className="mt-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
              <h3 className="font-medium">{payments.connected ? "What you sell" : "2. What you sell"}</h3>
              {payments.products.length === 0 && <p className="mt-1 text-sm text-zinc-500">Nothing yet. Add a product, a service, or a deposit for bookings.</p>}
              <ul className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800">
                {payments.products.map((product) => (
                  <li key={product.id} className="flex flex-wrap items-center gap-2 py-2">
                    <div className={`min-w-0 flex-1 ${product.active ? "" : "opacity-50"}`}>
                      <p className="truncate text-sm font-medium">{product.name} <span className="font-normal text-zinc-500">· {product.priceLabel}{product.kind === "deposit" ? " deposit" : ""}</span></p>
                      {product.description && <p className="truncate text-xs text-zinc-500">{product.description}</p>}
                    </div>
                    {canEdit && (
                      <>
                        <button
                          onClick={() => void run(`button:${product.id}`, async () => { const { job } = await addPayButton(projectId, product.id); onJobStarted(job); onClose(); })}
                          disabled={busy !== null || !hasSite || aiBusyReason !== null || !product.active}
                          title={!hasSite ? "Build the site first" : aiBusyReason ?? "The AI adds a Pay button for this to your site"}
                          className={secondary}
                        >
                          {busy === `button:${product.id}` ? "Adding…" : "✦ Add Pay button to site"}
                        </button>
                        <button
                          onClick={() => void run(`toggle:${product.id}`, async () => { const next = await updateProduct(projectId, product.id, { active: !product.active }); setPayments((p) => (p ? { ...p, products: p.products.map((x) => (x.id === next.id ? next : x)) } : p)); })}
                          disabled={busy !== null}
                          className="text-xs text-zinc-500 underline"
                          title={product.active ? "Visitors can't buy it until you turn it back on" : "Visitors can buy it again"}
                        >
                          {product.active ? "Pause" : "Resume"}
                        </button>
                        <button
                          onClick={() => { if (window.confirm(`Remove "${product.name}"? A Pay button for it on the site will then say it's no longer for sale.`)) void run(`remove:${product.id}`, async () => { await removeProduct(projectId, product.id); setPayments((p) => (p ? { ...p, products: p.products.filter((x) => x.id !== product.id) } : p)); }); }}
                          disabled={busy !== null}
                          className="text-xs text-red-600 underline"
                        >
                          Remove
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              {canEdit && (
                <form onSubmit={add} className="mt-2 grid gap-2 border-t border-zinc-100 pt-3 sm:grid-cols-[1fr_7rem_6rem] dark:border-zinc-800">
                  <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={form.kind === "deposit" ? "e.g. Booking deposit" : "e.g. Birthday cake"} className={field} aria-label="Name" maxLength={120} />
                  <input value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder="Price" inputMode="decimal" className={field} aria-label="Price" />
                  <select value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} className={field} aria-label="Currency">
                    {payments.currencies.map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}
                  </select>
                  <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Short description (optional)" className={`${field} sm:col-span-3`} aria-label="Description" maxLength={300} />
                  <div className="flex flex-wrap items-center gap-3 text-sm sm:col-span-3">
                    <label className="flex items-center gap-1.5"><input type="radio" checked={form.kind === "buy"} onChange={() => setForm({ ...form, kind: "buy" })} /> Product or service</label>
                    <label className="flex items-center gap-1.5"><input type="radio" checked={form.kind === "deposit"} onChange={() => setForm({ ...form, kind: "deposit" })} /> Booking deposit</label>
                    <button type="submit" disabled={busy !== null || !form.name.trim() || !form.price.trim()} className={`${primary} ml-auto`}>{busy === "add" ? "Adding…" : "Add"}</button>
                  </div>
                </form>
              )}
              {payments.products.length > 0 && !ready && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">Pay buttons work once Stripe is connected and ready.</p>}
            </section>

            {/* 3. Payments received */}
            {orders && (
              <section className="mt-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="flex items-baseline gap-2">
                  <h3 className="flex-1 font-medium">Payments received</h3>
                  {orders.totals.length > 0 && <p className="text-sm text-zinc-600 dark:text-zinc-400">Total: {orders.totals.map((t) => t.label).join(" + ")}</p>}
                </div>
                {orders.orders.length === 0 ? (
                  <p className="mt-1 text-sm text-zinc-500">None yet. Each payment also arrives in Messages (and by email, if set up).</p>
                ) : (
                  <ul className="mt-2 max-h-64 divide-y divide-zinc-100 overflow-auto text-sm dark:divide-zinc-800">
                    {orders.orders.map((order) => (
                      <li key={order.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
                        <span className="font-medium">{order.amountLabel}</span>
                        <span className="min-w-0 flex-1 truncate text-zinc-600 dark:text-zinc-400">
                          {order.productName}{order.quantity > 1 ? ` × ${order.quantity}` : ""} · {order.customerName ?? order.customerEmail ?? "Visitor"}
                        </span>
                        <span className={`text-xs ${order.status === "paid" ? "text-emerald-700 dark:text-emerald-400" : "text-zinc-500"}`}>{STATUS[order.status]}</span>
                        <span className="text-xs text-zinc-500">{new Date(order.paidAt ?? order.createdAt).toLocaleDateString()}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-xs text-zinc-500">Refunds and payouts are in your Stripe dashboard.</p>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
