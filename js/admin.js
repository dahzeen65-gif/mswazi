// mswazi1/js/admin.js — Admin service area activation & vendor stall approval controls
import { supabase } from "./supabase.js";

const QUERY_TIMEOUT_MS = 7000;

function runWithTimeout(promiseLike, timeoutMs = QUERY_TIMEOUT_MS) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error("Admin query timed out."));
    }, timeoutMs);
  });

  return Promise.race([Promise.resolve(promiseLike), timeoutPromise]).finally(() => {
    if (timerId !== null) clearTimeout(timerId);
  });
}

export async function fetchAllServiceAreasAdmin() {
  try {
    const { data, error } = await runWithTimeout(
      supabase
        .from("service_areas")
        .select("*")
        .order("name", { ascending: true })
    );

    if (error || !Array.isArray(data)) return [];
    return data;
  } catch (err) {
    console.warn("fetchAllServiceAreasAdmin fallback:", err?.message || err);
    return [];
  }
}

export async function setServiceAreaActive(slug, isActive) {
  const { error } = await runWithTimeout(
    supabase
      .from("service_areas")
      .update({ is_active: Boolean(isActive) })
      .eq("slug", slug)
  );

  if (error) {
    throw new Error(error.message || "Could not update service area status.");
  }
}

export async function fetchAllVendorsAdmin() {
  try {
    const { data, error } = await runWithTimeout(
      supabase
        .from("vendors")
        .select("*")
        .order("created_at", { ascending: false })
    );

    if (error || !Array.isArray(data)) return [];
    return data;
  } catch (err) {
    console.warn("fetchAllVendorsAdmin fallback:", err?.message || err);
    return [];
  }
}

export async function setVendorApprovalStatus(vendorId, approvalStatus) {
  const allowed = ["DRAFT", "PENDING", "APPROVED", "REJECTED", "SUSPENDED"];
  if (!allowed.includes(approvalStatus)) {
    throw new Error("Invalid approval status.");
  }

  const { error } = await runWithTimeout(
    supabase
      .from("vendors")
      .update({ approval_status: approvalStatus })
      .eq("id", vendorId)
  );

  if (error) {
    throw new Error(error.message || "Could not update vendor status.");
  }
}