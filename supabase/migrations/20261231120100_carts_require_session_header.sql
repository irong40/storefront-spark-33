-- A visitor who is not signed in could read, change and delete every cart in the
-- shop: the old policies only checked that the cart had some session id, not that
-- the visitor knew it. The website now sends its session id in the
-- x-cart-session header, and the database compares it.
--
-- Apply this only after the website version that sends the header is live, and
-- leave a day between them: a tab opened before that release does not send it
-- and would lose its cart until it is refreshed.
create or replace function public.request_cart_session()
 returns text
 language sql
 stable
 set search_path to ''
as $function$
  select nullif(current_setting('request.headers', true), '')::json ->> 'x-cart-session'
$function$;

revoke all on function public.request_cart_session() from public;
grant execute on function public.request_cart_session() to anon, authenticated, service_role;

drop policy if exists "Anon users can read cart by session" on public.carts;
drop policy if exists "Authenticated users can read own carts" on public.carts;
drop policy if exists "Anyone can insert carts" on public.carts;
drop policy if exists "Anyone can update own cart" on public.carts;
drop policy if exists "Anyone can delete own cart" on public.carts;
drop policy if exists "Users can manage their own cart items" on public.cart_items;

-- (select ...) makes Postgres work each value out once per query, not per row.
create policy "Signed-in customers manage their own cart" on public.carts
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Guests read the cart of their session" on public.carts
  for select to anon
  using (session_id = (select public.request_cart_session()));

create policy "Guests create a cart for their session" on public.carts
  for insert to anon
  with check (user_id is null and session_id = (select public.request_cart_session()));

-- cart_items follows carts: the subquery only sees carts the caller may open.
create policy "Customers manage items in a cart they can open" on public.cart_items
  for all to anon, authenticated
  using (exists (select 1 from public.carts c where c.id = cart_items.cart_id))
  with check (exists (select 1 from public.carts c where c.id = cart_items.cart_id));

revoke truncate, references, trigger on public.carts, public.cart_items from anon, authenticated;

-- Undo (puts back the open policies, as they were on 2026-12-30):
--   drop policy "Signed-in customers manage their own cart" on public.carts;
--   drop policy "Guests read the cart of their session" on public.carts;
--   drop policy "Guests create a cart for their session" on public.carts;
--   drop policy "Customers manage items in a cart they can open" on public.cart_items;
--   create policy "Anon users can read cart by session" on public.carts for select using (auth.uid() is null and session_id is not null);
--   create policy "Authenticated users can read own carts" on public.carts for select using (auth.uid() is not null and auth.uid() = user_id);
--   create policy "Anyone can insert carts" on public.carts for insert with check (true);
--   create policy "Anyone can update own cart" on public.carts for update using ((auth.uid() is not null and auth.uid() = user_id) or (auth.uid() is null and session_id is not null));
--   create policy "Anyone can delete own cart" on public.carts for delete using ((auth.uid() is not null and auth.uid() = user_id) or (auth.uid() is null and session_id is not null));
--   create policy "Users can manage their own cart items" on public.cart_items for all
--     using (exists (select 1 from carts where carts.id = cart_items.cart_id and ((auth.uid() is not null and carts.user_id = auth.uid()) or (auth.uid() is null and carts.session_id is not null))))
--     with check (exists (select 1 from carts where carts.id = cart_items.cart_id and ((auth.uid() is not null and carts.user_id = auth.uid()) or (auth.uid() is null and carts.session_id is not null))));
--   grant truncate, references, trigger on public.carts, public.cart_items to anon, authenticated;
--   drop function public.request_cart_session();
