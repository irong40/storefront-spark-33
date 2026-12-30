-- Logged-in customers could not check out: process-payment finds the cart by the
-- browser's session_id and requires it to belong to the signed-in user, but a cart
-- started before signing in has no user_id, and a returning customer's cart was saved
-- under an older session_id. RLS stops the browser from fixing either one itself.
--
-- claim_user_cart returns the signed-in user's cart, folding in the guest cart from
-- this browser session. The caller must pay with the session_id returned here.
--
-- Undo: drop function public.claim_user_cart(text);

create or replace function public.claim_user_cart(p_session_id text)
returns table (id uuid, session_id text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_user_cart uuid;
  v_guest_cart uuid;
  v_last_activity timestamptz;
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if coalesce(p_session_id, '') = '' then
    raise exception 'Missing session id' using errcode = '22023';
  end if;

  -- Two tabs loading at once must not create or merge twice.
  perform pg_advisory_xact_lock(hashtextextended('claim_user_cart:' || v_uid::text, 0));

  select c.id into v_user_cart
    from carts c where c.user_id = v_uid
   order by c.created_at desc limit 1;

  -- Holding the session_id is the proof of ownership for a guest cart, the same rule
  -- process-payment uses. A cart that belongs to any account is never taken over.
  select c.id into v_guest_cart
    from carts c where c.session_id = p_session_id and c.user_id is null
     for update;

  if v_user_cart is not null then
    -- process-payment refuses a cart with no activity for 24 hours, and
    -- unique (cart_id, product_id) then blocks re-adding the same product. Empty it here.
    select max(ci.created_at) into v_last_activity
      from cart_items ci where ci.cart_id = v_user_cart;
    if v_last_activity < now() - interval '24 hours' then
      delete from cart_items ci where ci.cart_id = v_user_cart;
    end if;
  end if;

  if v_guest_cart is not null then
    if v_user_cart is null then
      update carts c set user_id = v_uid, updated_at = now() where c.id = v_guest_cart;
      v_user_cart := v_guest_cart;
    else
      -- Same product in both carts: keep what was just chosen as a guest.
      delete from cart_items ci
       where ci.cart_id = v_user_cart
         and ci.product_id in (select g.product_id from cart_items g where g.cart_id = v_guest_cart);
      update cart_items ci set cart_id = v_user_cart where ci.cart_id = v_guest_cart;
      delete from carts c where c.id = v_guest_cart;
    end if;
  end if;

  if v_user_cart is null then
    insert into carts (session_id, user_id) values (p_session_id, v_uid)
    on conflict (session_id) do nothing
    returning carts.id into v_user_cart;
    if v_user_cart is null then
      -- This browser's session id is already used by another account's cart.
      insert into carts (session_id, user_id) values (gen_random_uuid()::text, v_uid)
      returning carts.id into v_user_cart;
    end if;
  end if;

  return query select c.id, c.session_id from carts c where c.id = v_user_cart;
end;
$$;

revoke execute on function public.claim_user_cart(text) from public, anon;
grant execute on function public.claim_user_cart(text) to authenticated;
