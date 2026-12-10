-- Opérateurs Mobile Money du Togo : Mixx by Yas et Moov Money.
-- Les anciennes valeurs restent admises pour l'historique des ventes.
alter table public.payments drop constraint if exists payments_provider_check;
alter table public.payments add constraint payments_provider_check
  check (provider in ('mixx','moov','wave','orange_money','mtn'));
