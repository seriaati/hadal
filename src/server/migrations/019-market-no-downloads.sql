-- Marketplace packs are never downloaded: a pack's file shows its answers to anyone playing it.
alter table market_packs drop column downloadable;
