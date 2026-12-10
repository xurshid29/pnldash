"""Unpack pane_delta_probe.pine's plots into the readings file pop_delta_entry_study.py reads.

The probe is run once a POP through TradingView's MCP (50 calls a day, two at a time): symbol = the ticker, timeframe 1m,
return_bars 1, inputs {"in_0": the POP candle's first millisecond} (pop_delta_entry_study.py --targets prints them). Put
each answer's last_values into a JSON file as
    {"TICKER|<ms>": {"h0": plot_0, "c0": plot_1, "a": [plot_2 .. plot_6], "b": [plot_7 .. plot_11]}, ...}
and run:  python3 -I -B pane_delta_read.py <that file> <pane_delta_1m_YYYY-MM-DD.json>   (an existing file is added to)
"""
import json
import os
import sys


def unpack(values):
    """Five packed numbers → twenty shares in %, None where the minute had no trade."""
    out = []
    for v in values:
        v, four = int(v), []
        for _ in range(4):
            four.append(v % 2048)
            v //= 2048
        out += four[::-1]
    return [None if c == 0 else round((c - 1) / 10 - 100, 1) for c in out]


def main():
    raw, target = json.load(open(sys.argv[1])), sys.argv[2]
    doc = json.load(open(target)) if os.path.exists(target) else dict(what="rvol-delta.pine's net share of volume (%, 1-second slices) of a 1-minute POP candle and the 19 minutes after it, with the POP candle's high and close, read on TradingView with pane_delta_probe.pine; null = no trade in the minute; share_without_biggest_slice only where one slice holds over half of the minute's volume. Keys: TICKER|the POP candle's first millisecond.", pops={})
    for key, r in raw.items():
        doc['pops'][key] = dict(high=r['h0'], close=r['c0'], share=unpack(r['a']), share_without_biggest_slice=unpack(r['b']))
    doc['pops'] = dict(sorted(doc['pops'].items()))
    json.dump(doc, open(target, 'w'), indent=1)
    print(len(doc['pops']), 'readings in', target)


if __name__ == '__main__':
    main()
