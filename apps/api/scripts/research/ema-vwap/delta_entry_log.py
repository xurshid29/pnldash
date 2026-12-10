"""The delta entry watch's own lines: what it judged, what it would have bought, and its delta against the chart's.

The helper's delta entry watch (tools/tws-bridge, `auto.deltaEntryWatch`, 2026-12-11) writes an `auto_delta_entry` line
for every step it takes on a yellow 1-minute POP: the POP candle's net from TWS's 1-second candles, "would buy as now"
at 20% or more, the following of a thin one, each candle read while following, "would buy at its close", or why not.
This reads those lines back:

  the day's count      POPs judged, by what came of them, and the reasons of the ones not judged.
  the would-buys       each with its numbers, for a look on the chart (times in Tashkent).
  --targets            every POP candle the watch read, as `TARGET <ticker> <the candle's first millisecond>`: what to
                       ask pane_delta_probe.pine for (TradingView's MCP, 50 runs a day; pane_delta_read.py unpacks).
  against the pane     where a pane_delta_1m_*.json beside this script holds the same minute: TWS's share next to the
                       chart's, the median difference, and how many stand on the other side of the cut. TWS's delta is
                       another feed's than TradingView's, and the rule was measured on the chart's numbers
                       (pop_delta_entry_study.py): this is the check to make before either branch is trusted.

Usage: python3 -I -B delta_entry_log.py <the helper's logs folder> [--day 2026-12-11] [--cut 20] [--targets]
"""
import argparse
import collections
import datetime
import glob
import json
import os
import statistics

TASH = datetime.timezone(datetime.timedelta(hours=5))


def when(text):
    return datetime.datetime.fromisoformat(text.replace('Z', '+00:00'))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('logs')
    ap.add_argument('--day', default=None, help='one log file (its New York date); default: every day')
    ap.add_argument('--cut', type=float, default=20.0)
    ap.add_argument('--targets', action='store_true')
    args = ap.parse_args()
    lines = []
    for f in sorted(glob.glob(os.path.join(args.logs, f"{args.day or '2026-*'}.jsonl"))):
        for ln in open(f):
            if '"auto_delta_entry"' in ln:
                e = json.loads(ln)
                e['_day'] = os.path.basename(f)[:10]
                lines.append(e)
    if not lines:
        print('no auto_delta_entry lines')
        return
    pops = [e for e in lines if e.get('action') != 'candle' and e.get('candle_end')]
    read = [e for e in pops if e.get('share') is not None and e.get('action') in ('would_buy', 'following', 'skipped') and e.get('reason') != 'at_close']
    if args.targets:
        for e in sorted(read, key=lambda e: (e['ticker'], e['candle_end'])):
            print(f"TARGET {e['ticker']} {int(when(e['candle_end']).timestamp() - 60) * 1000}")
        return

    for day in sorted({e['_day'] for e in lines}):
        d = [e for e in lines if e['_day'] == day]
        c = collections.Counter((e.get('action'), e.get('reason')) for e in d)
        n = lambda a, r=None: sum(v for (aa, rr), v in c.items() if aa == a and (r is None or rr == r))
        looked = [e for e in d if e.get('action') == 'candle']
        print(f"{day}: would buy as now {n('would_buy', 'at_once')}, followed {n('following')} (would buy at a close {n('would_buy', 'at_close')}, "
              f"no breakout {n('no_breakout', 'no_breakout')}, ended with a candle unread {n('no_breakout', 'unread')}), "
              f"candles read while following {sum(1 for e in looked if e.get('share') is not None)}, not read {sum(1 for e in looked if e.get('share') is None)}, errors {n('error')}")
        skipped = sorted(((r, v) for (a, r), v in c.items() if a == 'skipped'), key=lambda x: -x[1])
        if skipped:
            print('   not judged or no buy: ' + ', '.join(f'{r} {v}' for r, v in skipped))
        errors = sorted(((r, v) for (a, r), v in c.items() if a == 'error'), key=lambda x: -x[1])
        if errors:
            print('   errors: ' + ', '.join(f'{r} {v}' for r, v in errors))
        for e in d:
            if e.get('action') != 'would_buy':
                continue
            at = when(e['candle_end']).astimezone(TASH)
            if e.get('reason') == 'at_once':
                print(f"   {at:%H:%M} {e['ticker']:<6} POP {e.get('price')}  net {e.get('share'):+}%  as now: if ≥ {e.get('trigger')} (spread {e.get('spread_pct')}%)")
            else:
                print(f"   {at:%H:%M} {e['ticker']:<6} POP {e.get('price')}  +{e.get('minutes_after')} min: net {e.get('share'):+}%, at its close {e.get('buy_price')} "
                      f"(limit {e.get('limit')}, ask {e.get('ask')}, {'inside' if e.get('ask_within_limit') else 'outside or unknown'})")

    # TWS's share against the pane's own, where a readings file holds the minute
    pane = {}
    for f in sorted(glob.glob(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pane_delta_1m_*.json'))):
        for key, v in json.load(open(f))['pops'].items():
            tk, ms = key.split('|')
            for k, s in enumerate(v['share']):
                if s is not None:
                    cross = v['share_without_biggest_slice'][k]
                    pane[(tk, int(ms) // 1000 + 60 * k)] = (s, cross)
    both = []
    for e in read:
        got = pane.get((e['ticker'], int(when(e['candle_end']).timestamp()) - 60))
        if got is not None:
            # the watch says whether it left the big second out: take the pane's number the same way
            both.append((e, got[1] if e.get('cross') and got[1] is not None else got[0]))
    if both:
        off = [abs(e['share'] - p) for e, p in both]
        other = sum((e['share'] >= args.cut) != (p >= args.cut) for e, p in both)
        print(f"\nTWS's share against the pane's on {len(both)} POP candles: median {statistics.median(off):.1f} points apart, {other} on the other side of {args.cut:g}%")
        for e, p in sorted(both, key=lambda x: -abs(x[0]['share'] - x[1]))[:12]:
            print(f"   {when(e['candle_end']).astimezone(TASH):%m-%d %H:%M} {e['ticker']:<6} TWS {e['share']:+6.1f}%  pane {p:+6.1f}%")
    else:
        print(f"\nno pane reading for these POP candles yet ({len(read)} read by the watch): --targets, then pane_delta_probe.pine")


if __name__ == '__main__':
    main()
