-- Every stored article with its ticker(s) and its classification, for the dates of the rows
-- export: when it was published, where it came from (finviz / yahoo / benzinga / sec / halt), and
-- the catalyst reading (impact 0..100, direction, type). pop_band_study.py --news reads it to ask
-- whether a POP with fresh news behind it runs further. Read-only and small. Edit the range first.
COPY (
  select l.ticker, extract(epoch from a.published_at)::bigint as pub_ts, a.source,
         nc.impact_score, nc.hype_score, nc.direction, nc.catalyst_type, nc.urgency
  from news_ticker_links l join news_articles a on a.id = l.article_id
  left join news_classifications nc on nc.article_id = a.id
  where a.published_at >= timestamp '2026-08-12' and a.published_at < timestamp '2026-11-28'
) TO STDOUT WITH CSV HEADER;
