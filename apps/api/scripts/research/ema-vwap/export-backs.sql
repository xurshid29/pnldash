-- The real BACK alerts as TradingView sent them (tier_events, stage 'back'; the script sends them
-- since v48, 2026-11-26): when the server received each, its price and stop, whether its POP had
-- failed the volume test (weak: the BACK of a gray POP), how many candles after its POP it came,
-- and its POP's readings as the message carried them. For pop_live_study.py --backs. Read-only and
-- small; it stops itself after 20 seconds so that it can be run in market hours.
SET statement_timeout = '20s';
COPY (
  select ticker, extract(epoch from at)::bigint as ts,
         coalesce((meta->>'weak')::boolean, false) as weak,
         (meta->>'price')::float8 as price, (meta->>'stop')::float8 as stop,
         (meta->>'since_n')::int as since_n, (meta->>'back_n')::int as back_n,
         (meta->>'ran_pct')::float8 as ran_pct, (meta->>'vol_x')::float8 as vol_x,
         (meta->>'bb_w')::float8 as bb_w, (meta->>'bb_over')::float8 as bb_over,
         coalesce((meta->>'on_screen')::boolean, false) as on_screen, (meta->>'rv1')::float8 as rv1
  from tier_events
  where tier = 'alert' and event = 'tv_setup' and meta->>'stage' = 'back' and at >= '2026-11-26'
  order by at
) TO STDOUT WITH CSV HEADER;
