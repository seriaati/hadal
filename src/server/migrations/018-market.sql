-- A pack on the marketplace: a copy of its author's own pack as it stood when they last published it, so that
-- uploading the own pack again changes nothing here until it is published again.
create table market_packs (
  id bigint generated always as identity primary key,
  account_id bigint not null references accounts on delete cascade,
  pack_id text not null,
  language text not null,
  data jsonb not null,
  downloadable boolean not null,
  published_at timestamptz not null default now(),
  unique (account_id, pack_id)
);
select add_timestamps('market_packs');

-- The marketplace packs each player added to their packs. A pack taken off the marketplace leaves every list with it.
create table market_adds (
  account_id bigint not null references accounts on delete cascade,
  market_id bigint not null references market_packs on delete cascade,
  primary key (account_id, market_id)
);
select add_timestamps('market_adds');
