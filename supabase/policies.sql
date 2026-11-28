-- MSWAZI Hardened Row Level Security (RLS) Policies (Idempotent)

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendor_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trusted_riders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deliveries ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT is_admin FROM public.profiles WHERE id = auth.uid()), FALSE);
$$;

-- PROFILES: users read/insert own profile; admins read/manage all; non-admins cannot self-promote is_admin
DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_own_or_admin" ON public.profiles
  FOR SELECT USING (auth.uid() = id OR public.is_admin());

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own" ON public.profiles
  FOR INSERT WITH CHECK (auth.uid() = id AND COALESCE(is_admin, FALSE) = FALSE);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE
  USING (auth.uid() = id OR public.is_admin())
  WITH CHECK (
    public.is_admin()
    OR (
      auth.uid() = id
      AND is_admin = (SELECT p.is_admin FROM public.profiles p WHERE p.id = auth.uid())
    )
  );

-- ADDRESSES: owner only (or admin)
DROP POLICY IF EXISTS "addresses_owner_all" ON public.addresses;
CREATE POLICY "addresses_owner_all" ON public.addresses
  FOR ALL
  USING (auth.uid() = user_id OR public.is_admin())
  WITH CHECK (auth.uid() = user_id OR public.is_admin());

-- SERVICE AREAS: public can view active areas (or all for admin); only admin can mutate
DROP POLICY IF EXISTS "service_areas_select_active_or_admin" ON public.service_areas;
CREATE POLICY "service_areas_select_active_or_admin" ON public.service_areas
  FOR SELECT USING (is_active = TRUE OR public.is_admin());

DROP POLICY IF EXISTS "service_areas_admin_write" ON public.service_areas;
CREATE POLICY "service_areas_admin_write" ON public.service_areas
  FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- VENDORS: public sees APPROVED vendors in ACTIVE areas; owners & admins manage; owners cannot self-approve
DROP POLICY IF EXISTS "vendors_select_public_approved_active" ON public.vendors;
CREATE POLICY "vendors_select_public_approved_active" ON public.vendors
  FOR SELECT USING (
    (
      approval_status = 'APPROVED'
      AND EXISTS (
        SELECT 1 FROM public.service_areas sa
        WHERE sa.slug = vendors.area_slug AND sa.is_active = TRUE
      )
    )
    OR auth.uid() = owner_id
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "vendors_insert_owner" ON public.vendors;
CREATE POLICY "vendors_insert_owner" ON public.vendors
  FOR INSERT WITH CHECK (
    auth.uid() = owner_id
    AND approval_status = 'PENDING'
  );

DROP POLICY IF EXISTS "vendors_update_owner_or_admin" ON public.vendors;
CREATE POLICY "vendors_update_owner_or_admin" ON public.vendors
  FOR UPDATE
  USING (auth.uid() = owner_id OR public.is_admin())
  WITH CHECK (
    public.is_admin()
    OR (
      auth.uid() = owner_id
      AND approval_status = (SELECT v.approval_status FROM public.vendors v WHERE v.id = vendors.id)
    )
  );

DROP POLICY IF EXISTS "vendors_delete_owner_or_admin" ON public.vendors;
CREATE POLICY "vendors_delete_owner_or_admin" ON public.vendors
  FOR DELETE USING (auth.uid() = owner_id OR public.is_admin());

-- PRODUCTS: visible if parent vendor is publicly visible; owner & admin manage own products
DROP POLICY IF EXISTS "products_select_visible_vendor_or_owner" ON public.products;
CREATE POLICY "products_select_visible_vendor_or_owner" ON public.products
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.vendors v
      JOIN public.service_areas sa ON sa.slug = v.area_slug
      WHERE v.id = products.vendor_id
        AND ((v.approval_status = 'APPROVED' AND sa.is_active = TRUE) OR v.owner_id = auth.uid() OR public.is_admin())
    )
  );

DROP POLICY IF EXISTS "products_owner_insert" ON public.products;
CREATE POLICY "products_owner_insert" ON public.products
  FOR INSERT WITH CHECK (
    public.is_admin()
    OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = products.vendor_id AND v.owner_id = auth.uid())
  );

DROP POLICY IF EXISTS "products_owner_update" ON public.products;
CREATE POLICY "products_owner_update" ON public.products
  FOR UPDATE
  USING (
    public.is_admin()
    OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = products.vendor_id AND v.owner_id = auth.uid())
  )
  WITH CHECK (
    public.is_admin()
    OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = products.vendor_id AND v.owner_id = auth.uid())
  );

DROP POLICY IF EXISTS "products_owner_delete" ON public.products;
CREATE POLICY "products_owner_delete" ON public.products
  FOR DELETE USING (
    public.is_admin()
    OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = products.vendor_id AND v.owner_id = auth.uid())
  );

-- CART ITEMS: owner only
DROP POLICY IF EXISTS "cart_items_owner_all" ON public.cart_items;
CREATE POLICY "cart_items_owner_all" ON public.cart_items
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- PARENT ORDERS: customer or admin
DROP POLICY IF EXISTS "orders_select_customer_or_admin" ON public.orders;
CREATE POLICY "orders_select_customer_or_admin" ON public.orders
  FOR SELECT USING (auth.uid() = customer_id OR public.is_admin());

DROP POLICY IF EXISTS "orders_customer_insert" ON public.orders;
CREATE POLICY "orders_customer_insert" ON public.orders
  FOR INSERT WITH CHECK (auth.uid() = customer_id);

DROP POLICY IF EXISTS "orders_customer_update" ON public.orders;
CREATE POLICY "orders_customer_update" ON public.orders
  FOR UPDATE
  USING (auth.uid() = customer_id OR public.is_admin())
  WITH CHECK (auth.uid() = customer_id OR public.is_admin());

-- VENDOR SUB-ORDERS: customer of parent order, owning vendor, or admin
-- Note: align parent_order_id vs order_id with your vendor_orders schema column.
DROP POLICY IF EXISTS "vendor_orders_party_select" ON public.vendor_orders;
CREATE POLICY "vendor_orders_party_select" ON public.vendor_orders
  FOR SELECT USING (
    EXISTS (SELECT 1 FROM public.orders o WHERE o.id = vendor_orders.parent_order_id AND o.customer_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = vendor_orders.vendor_id AND v.owner_id = auth.uid())
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "vendor_orders_customer_insert" ON public.vendor_orders;
CREATE POLICY "vendor_orders_customer_insert" ON public.vendor_orders
  FOR INSERT WITH CHECK (
    public.is_admin()
    OR EXISTS (SELECT 1 FROM public.orders o WHERE o.id = vendor_orders.parent_order_id AND o.customer_id = auth.uid())
  );

DROP POLICY IF EXISTS "vendor_orders_vendor_update" ON public.vendor_orders;
CREATE POLICY "vendor_orders_vendor_update" ON public.vendor_orders
  FOR UPDATE
  USING (
    EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = vendor_orders.vendor_id AND v.owner_id = auth.uid())
    OR public.is_admin()
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = vendor_orders.vendor_id AND v.owner_id = auth.uid())
    OR public.is_admin()
  );

-- ORDER ITEMS: customer of parent order, owning vendor of sub-order, or admin
DROP POLICY IF EXISTS "order_items_party_select" ON public.order_items;
CREATE POLICY "order_items_party_select" ON public.order_items
  FOR SELECT USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.vendor_orders vo
      JOIN public.orders o ON o.id = vo.parent_order_id
      LEFT JOIN public.vendors v ON v.id = vo.vendor_id
      WHERE vo.id = order_items.vendor_order_id
        AND (o.customer_id = auth.uid() OR v.owner_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "order_items_customer_insert" ON public.order_items;
CREATE POLICY "order_items_customer_insert" ON public.order_items
  FOR INSERT WITH CHECK (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.vendor_orders vo
      JOIN public.orders o ON o.id = vo.parent_order_id
      WHERE vo.id = order_items.vendor_order_id
        AND o.customer_id = auth.uid()
    )
  );

-- TRUSTED RIDERS: inviter, invited rider, or admin
DROP POLICY IF EXISTS "trusted_riders_access" ON public.trusted_riders;
CREATE POLICY "trusted_riders_access" ON public.trusted_riders
  FOR ALL
  USING (
    auth.uid() = invited_by_user_id OR auth.uid() = rider_user_id OR public.is_admin()
  )
  WITH CHECK (auth.uid() = invited_by_user_id OR public.is_admin());

-- DELIVERIES: customer, owning vendor, assigned rider, or admin
DROP POLICY IF EXISTS "deliveries_party_select" ON public.deliveries;
CREATE POLICY "deliveries_party_select" ON public.deliveries
  FOR SELECT USING (
    public.is_admin()
    OR rider_user_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.vendor_orders vo
      JOIN public.orders o ON o.id = vo.parent_order_id
      LEFT JOIN public.vendors v ON v.id = vo.vendor_id
      WHERE vo.id = deliveries.vendor_order_id
        AND (o.customer_id = auth.uid() OR v.owner_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "deliveries_party_insert" ON public.deliveries;
CREATE POLICY "deliveries_party_insert" ON public.deliveries
  FOR INSERT WITH CHECK (
    public.is_admin()
    OR rider_user_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.vendor_orders vo
      JOIN public.orders o ON o.id = vo.parent_order_id
      LEFT JOIN public.vendors v ON v.id = vo.vendor_id
      WHERE vo.id = deliveries.vendor_order_id
        AND (o.customer_id = auth.uid() OR v.owner_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "deliveries_party_update" ON public.deliveries;
CREATE POLICY "deliveries_party_update" ON public.deliveries
  FOR UPDATE
  USING (
    public.is_admin()
    OR rider_user_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.vendor_orders vo
      LEFT JOIN public.vendors v ON v.id = vo.vendor_id
      WHERE vo.id = deliveries.vendor_order_id
        AND v.owner_id = auth.uid()
    )
  )
  WITH CHECK (
    public.is_admin()
    OR rider_user_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.vendor_orders vo
      LEFT JOIN public.vendors v ON v.id = vo.vendor_id
      WHERE vo.id = deliveries.vendor_order_id
        AND v.owner_id = auth.uid()
    )
  );