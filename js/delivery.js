// mswazi1/js/delivery.js — Invite-only trusted riders & delivery dispatch tracking
import { supabase } from "./supabase.js";
import { getCurrentUserContext } from "./app.js";

const DELIVERY_TIMEOUT_MS = 7000;

function withTimeout(promiseLike, timeoutMs = DELIVERY_TIMEOUT_MS) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error("Delivery request timed out."));
    }, timeoutMs);
  });

  return Promise.race([Promise.resolve(promiseLike), timeoutPromise]).finally(() => {
    if (timerId !== null) clearTimeout(timerId);
  });
}

export async function inviteTrustedRider({ riderLabel, vehicleType, routeScope = "LOCAL", riderUserId = null }) {
  const { user } = await getCurrentUserContext();
  if (!user) {
    throw new Error("Sign in required to invite a trusted rider.");
  }

  const { data, error } = await withTimeout(
    supabase
      .from("trusted_riders")
      .insert({
        invited_by_user_id: user.id,
        rider_user_id: riderUserId || null,
        rider_label: String(riderLabel || "").trim(),
        vehicle_type: String(vehicleType || "").trim(),
        route_scope: routeScope,
        is_active: true
      })
      .select("*")
      .single()
  );

  if (error) {
    throw new Error(error.message || "Could not add trusted rider.");
  }
  return data;
}

export async function fetchTrustedRiders() {
  try {
    const { data, error } = await withTimeout(
      supabase
        .from("trusted_riders")
        .select("*")
        .order("created_at", { ascending: false })
    );

    if (error || !Array.isArray(data)) return [];
    return data;
  } catch (err) {
    console.warn("fetchTrustedRiders fallback:", err?.message || err);
    return [];
  }
}

export async function fetchDeliveriesWithSubOrders() {
  try {
    const { data, error } = await withTimeout(
      supabase
        .from("deliveries")
        .select(`
          *,
          trusted_riders ( rider_label, vehicle_type ),
          vendor_orders (
            id,
            subtotal_kes,
            status,
            vendors ( business_name, area_slug ),
            orders ( delivery_address, area_slug, payment_method, running_late, hold_note )
          )
        `)
        .order("updated_at", { ascending: false })
    );

    if (error || !Array.isArray(data)) return [];
    return data;
  } catch (err) {
    console.warn("fetchDeliveriesWithSubOrders fallback:", err?.message || err);
    return [];
  }
}

export async function updateDeliveryLeg(deliveryId, { trustedRiderId, status }) {
  const payload = {
    status,
    updated_at: new Date().toISOString()
  };
  if (trustedRiderId !== undefined) {
    payload.trusted_rider_id = trustedRiderId || null;
  }

  const { error } = await withTimeout(
    supabase
      .from("deliveries")
      .update(payload)
      .eq("id", deliveryId)
  );

  if (error) {
    throw new Error(error.message || "Failed updating delivery status.");
  }
}

export function subscribeToDeliveries(onChange) {
  const channel = supabase
    .channel("mswazi-deliveries-realtime")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "deliveries" },
      (payload) => {
        if (typeof onChange === "function") {
          onChange(payload);
        }
      }
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}