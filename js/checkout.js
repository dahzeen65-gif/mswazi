// mswazi1/js/checkout.js — Creates parent order + vendor sub-orders + order_items + initial deliveries
import { supabase } from "./supabase.js";
import { getCurrentUserContext } from "./app.js";
import { groupCartByVendor, writeLocalCart } from "./cart.js";
import { buildPaymentPayload } from "./payments.js";

const CHECKOUT_TIMEOUT_MS = 8000;

function withTimeout(promiseLike, timeoutMs = CHECKOUT_TIMEOUT_MS) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error("Checkout request timed out. Please try again."));
    }, timeoutMs);
  });

  return Promise.race([Promise.resolve(promiseLike), timeoutPromise]).finally(() => {
    if (timerId !== null) clearTimeout(timerId);
  });
}

export async function placeCombinedOrder({ items, areaSlug, deliveryAddress, paymentMethod, phoneNumber }) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Your cart is empty.");
  }
  if (!deliveryAddress || !deliveryAddress.trim()) {
    throw new Error("Please enter a delivery address or landmark.");
  }

  const { user } = await getCurrentUserContext();
  if (!user) {
    throw new Error("Please sign in to place a combined multi-vendor order.");
  }

  const { groups, grandTotalKes } = groupCartByVendor(items);
  const paymentMeta = buildPaymentPayload({
    method: paymentMethod,
    amountKes: grandTotalKes,
    phoneNumber
  });

  // 1. Insert parent order
  const { data: parentOrder, error: orderError } = await withTimeout(
    supabase
      .from("orders")
      .insert({
        customer_id: user.id,
        area_slug: areaSlug,
        delivery_address: deliveryAddress.trim(),
        payment_method: paymentMethod,
        payment_status: paymentMeta.payment_status,
        total_kes: grandTotalKes
      })
      .select("*")
      .single()
  );

  if (orderError || !parentOrder) {
    throw new Error(orderError?.message || "Failed to create order.");
  }

  // 2. Create one vendor_order sub-order per vendor stall + line items + delivery record
  for (const grp of groups) {
    const { data: subOrder, error: subError } = await withTimeout(
      supabase
        .from("vendor_orders")
        .insert({
          parent_order_id: parentOrder.id,
          vendor_id: grp.vendor_id,
          subtotal_kes: grp.subtotal_kes,
          status: "CONFIRMED"
        })
        .select("*")
        .single()
    );

    if (subError || !subOrder) {
      throw new Error(subError?.message || `Failed creating sub-order for ${grp.vendor_name}.`);
    }

    const lineRows = grp.items.map((it) => ({
      vendor_order_id: subOrder.id,
      product_id: it.product_id,
      product_name_snapshot: it.product_name,
      unit_price_snapshot: it.price_kes,
      quantity: it.quantity
    }));

    const { error: itemsError } = await withTimeout(
      supabase.from("order_items").insert(lineRows)
    );
    if (itemsError) {
      throw new Error(itemsError.message || "Failed saving order items.");
    }

    const { error: deliveryError } = await withTimeout(
      supabase.from("deliveries").insert({
        vendor_order_id: subOrder.id,
        status: "AWAITING_ASSIGNMENT",
        updated_at: new Date().toISOString()
      })
    );

    if (deliveryError) {
      throw new Error(deliveryError.message || `Failed creating delivery leg for ${grp.vendor_name}.`);
    }
  }

  // 3. Clear user's cart
  try {
    await withTimeout(supabase.from("cart_items").delete().eq("user_id", user.id), 5000);
  } catch {
    // Local cart is cleared regardless so checkout completes cleanly
  }
  writeLocalCart([]);

  return {
    parentOrder,
    subOrderCount: groups.length,
    paymentMeta: buildPaymentPayload({
      method: paymentMethod,
      amountKes: grandTotalKes,
      phoneNumber,
      orderId: parentOrder.id
    })
  };
}