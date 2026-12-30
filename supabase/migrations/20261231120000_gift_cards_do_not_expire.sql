-- Gift cards were sold as "Never expires" but set_gift_card_code() stamped a
-- one-year expiry on every card, and the balance check, checkout and
-- reserve_gift_cards() all enforced it. Federal law (12 CFR 1005.20(e)) requires
-- at least five years. Keep the promise on the page: no expiry.
create or replace function public.set_gift_card_code()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
begin
  if new.code is null or new.code = '' then
    new.code := generate_gift_card_code();
  end if;
  new.balance := new.amount; -- Set initial balance to amount
  new.expires_at := null;    -- Gift cards do not expire
  return new;
end;
$function$;

update public.gift_cards
   set expires_at = null, updated_at = now()
 where status = 'active' and expires_at is not null;

-- The asterisk pointed to no footnote.
update public.products
   set features = array_replace(features, 'Never expires*', 'Never expires')
 where slug = 'egift-card';

-- Nothing bills the card again, so there is nothing to cancel.
update public.products
   set features = array_replace(features, 'Cancel anytime', 'One payment, does not renew by itself')
 where slug in ('3-pack-subscription', 'wellness-shot-subscription');

update public.categories
   set description = 'Weekly and monthly pickup plans, one payment each'
 where slug = 'subscriptions'
   and description = 'Save with recurring pickup plans';

-- Undo: restore the one-year line below in set_gift_card_code(), and swap the
-- two array_replace() arguments and the two category descriptions.
--   new.expires_at := now() + interval '1 year';
