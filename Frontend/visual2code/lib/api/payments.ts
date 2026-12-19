import { apiFetch } from "./client";
import type { Job } from "./projects";

type Data<T> = { data: T };

/** Something a site sells: a product or service ("buy"), or a booking deposit. */
export type PaymentProduct = {
  id: string;
  name: string;
  description: string;
  /** In the currency's smallest unit (cents). */
  amount: number;
  currency: string;
  kind: "buy" | "deposit";
  /** Visitors pick how many. */
  quantity: boolean;
  active: boolean;
  priceLabel: string;
};

export type Payments = {
  /** Payments are set up on this server (Stripe). */
  available: boolean;
  /** A Stripe account is linked. */
  connected: boolean;
  /** …and Stripe has finished checking it, so it can take payments. */
  ready: boolean;
  /** The project's creator or a team admin: may connect or remove Stripe. */
  canConnect: boolean;
  feePercent: number;
  currencies: string[];
  products: PaymentProduct[];
};

export type PaymentOrder = {
  id: string;
  productName: string;
  kind: "buy" | "deposit";
  status: "pending" | "paid" | "expired" | "failed" | "refunded";
  quantity: number;
  amount: number;
  currency: string;
  amountLabel: string;
  customerEmail: string | null;
  customerName: string | null;
  createdAt: string;
  paidAt: string | null;
};

export type ProductInput = { name: string; price: string; currency: string; kind: "buy" | "deposit"; description?: string; quantity?: boolean };

const base = (projectId: string) => `/projects/${projectId}/payments`;

export const getPayments = async (projectId: string) => (await apiFetch<Data<Payments>>(base(projectId))).data;
export const refreshPayments = async (projectId: string) => (await apiFetch<Data<Payments>>(`${base(projectId)}/refresh`, { method: "POST" })).data;
/** Stripe's sign-up page for the owner's account (they come back with ?payments=done). */
export const connectStripe = async (projectId: string) => (await apiFetch<Data<{ url: string }>>(`${base(projectId)}/connect`, { method: "POST" })).data;
export const disconnectStripe = async (projectId: string) => (await apiFetch<Data<Payments>>(`${base(projectId)}/connect`, { method: "DELETE" })).data;
export const addProduct = async (projectId: string, input: ProductInput) =>
  (await apiFetch<Data<PaymentProduct>>(`${base(projectId)}/products`, { method: "POST", body: JSON.stringify(input) })).data;
export const updateProduct = async (projectId: string, productId: string, input: Partial<ProductInput> & { active?: boolean }) =>
  (await apiFetch<Data<PaymentProduct>>(`${base(projectId)}/products/${productId}`, { method: "PATCH", body: JSON.stringify(input) })).data;
export const removeProduct = async (projectId: string, productId: string) => {
  await apiFetch<void>(`${base(projectId)}/products/${productId}`, { method: "DELETE" });
};
/** Has the AI add a Pay button for it (an AI change, followed like any build). */
export const addPayButton = async (projectId: string, productId: string, where?: string) =>
  (await apiFetch<Data<{ job: Job }>>(`${base(projectId)}/products/${productId}/button`, { method: "POST", body: JSON.stringify(where ? { where } : {}) })).data;
export const listOrders = async (projectId: string) =>
  (await apiFetch<Data<{ orders: PaymentOrder[]; totals: { currency: string; amount: number; label: string }[] }>>(`${base(projectId)}/orders`)).data;
