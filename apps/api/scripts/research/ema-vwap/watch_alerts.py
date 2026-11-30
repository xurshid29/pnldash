"""Two alert files in the shape pop_live_study.py reads:
  today.csv    every yellow POP the helper decided on today (from its log; no secrets are read)
  periodA.csv  the replica's POPs of 11-02 → 11-27 whose buy stop +5% had filled, as pop_band_study.py --trades
               listed them on 2026-11-30 (the rows export they came from is gone from the scratchpad): the New York
               date, the POP candle's minute on the Tashkent clock, the alert's price, the pop %, and whether the two
               conditions held. All of them were on the Momentum list (the replica knows no other stock).
Usage: build_csvs.py <helper log> <out dir>"""
import csv, datetime, json, sys, zoneinfo

ET = zoneinfo.ZoneInfo('America/New_York')
HEAD = 'ticker,ts,weak,price,vol_x,ran_pct,pop_n,tv_rv1,tv_rv5,on_screen,rv1,grade,chg,tf'.split(',')
log, out = sys.argv[1], sys.argv[2]

rows = [json.loads(l) for l in open(log) if l.strip()]
D = [x for x in rows if x.get('type') == 'auto_decision']
seen = set()
with open(f'{out}/today.csv', 'w', newline='') as f:
    w = csv.writer(f)
    w.writerow(HEAD)
    for x in D:
        if x.get('alert_id') in seen or x.get('price') is None:
            continue
        seen.add(x.get('alert_id'))
        ts = int(datetime.datetime.fromisoformat(x['alert_at'].replace('Z', '+00:00')).timestamp())
        w.writerow([x['ticker'], ts, 'f', x['price'], x.get('vol_x') or '', x.get('ran_pct') or '', '', x.get('rvol1') or '', x.get('rvol5') or '',
                    't' if x.get('on_list') else 'f', x.get('list_rvol1') or '', '', '', '1'])
print('today.csv:', len(seen), 'yellow POPs')

A = """2026-11-12 ADXN 18:44 5.32 11.1 no
2026-11-12 AIMD 19:58 0.6483 11.5 no
2026-11-13 AKAN 19:41 0.8796 15.2 no
2026-11-16 AKAN 19:37 2.1 10.5 no
2026-11-24 AKAN 19:32 3.79 10.1 no
2026-11-04 ALIT 19:30 14.47 11.0 no
2026-11-21 AMCI 00:25 1.05 11.8 no
2026-11-05 AMTX 19:29 1.73 11.1 no
2026-11-03 ATHE 22:44 2.755 11.9 no
2026-11-10 BYAH 19:22 2.7 15.3 no
2026-11-03 CRIS 22:10 0.932 15.9 yes
2026-11-27 DCX 19:36 0.6759 21.8 yes
2026-11-05 ELPW 17:04 4.08 11.1 no
2026-11-17 FEDU 01:54 9.2 11.9 no
2026-11-20 FGI 03:52 6.65 11.5 no
2026-11-16 FGL 21:02 1.31 16.9 no
2026-11-11 GEVO 19:31 1.92 12.5 no
2026-11-16 GOVX 15:23 2 11.0 no
2026-11-17 GP 19:32 2.79 13.6 yes
2026-11-18 HIHO 18:44 1.562 10.1 no
2026-11-12 ICMB 04:30 0.9206 26.6 yes
2026-11-12 ICMB 17:08 1.06 23.0 yes
2026-11-19 LGHL 17:06 1.21 16.1 no
2026-11-25 LVWR 01:06 1.82 11.0 no
2026-11-20 MEDS 19:32 1.19 15.2 no
2026-11-11 NCT 20:10 0.71 41.2 no
2026-11-12 NCT 17:18 0.88 10.6 no
2026-11-05 NTCL 20:58 0.4987 12.3 yes
2026-11-09 NWGL 20:16 3.735 15.6 yes
2026-11-09 OMH 17:55 17 23.9 no
2026-11-11 OMH 19:48 28.28 21.9 no
2026-11-03 PARA 18:56 2.05 13.3 yes
2026-11-27 PDC 21:16 0.9021 19.5 yes
2026-11-12 POAS 18:30 2.102 13.4 yes
2026-11-27 POM 19:31 3.42 10.4 no
2026-11-13 RAIN 19:34 0.6386 16.4 yes
2026-11-19 RAYA 20:08 0.4921 14.0 yes
2026-11-27 RAYA 21:54 0.895 13.7 no
2026-11-27 RETO 21:20 5.89 12.6 yes
2026-11-23 SCAG 22:19 0.9902 10.1 no
2026-11-13 SLND 19:40 0.84 13.1 no
2026-11-13 SLSN 19:30 1.174 13.3 yes
2026-11-10 SMX 01:02 6.95 11.8 no
2026-11-10 SMX 17:01 12.43 13.6 yes
2026-11-04 STEM 20:07 3.01 11.8 no
2026-11-25 SVRE 15:20 1.74 13.8 no
2026-11-11 TANH 00:37 37.85 10.2 no
2026-11-10 TVRD 04:10 1.71 10.4 no
2026-11-27 UFG 17:50 2.35 16.3 yes
2026-11-19 VWAV 01:47 0.7725 13.2 yes
2026-11-09 WCT 22:00 3.11 14.4 no
2026-11-23 WETO 17:01 0.7105 10.7 no
2026-11-27 XCUR 19:23 1.2 11.2 no"""
n = 0
with open(f'{out}/periodA.csv', 'w', newline='') as f:
    w = csv.writer(f)
    w.writerow(HEAD)
    recs = []
    for line in A.splitlines():
        day, tk, hhmm, price, ran, cond = line.split()
        y, m, d = map(int, day.split('-'))
        h, mi = map(int, hhmm.split(':'))
        # the listing's date is New York's, its clock Tashkent's (ten hours ahead of New York in November)
        et_min = (h * 60 + mi - 600) % 1440
        start = datetime.datetime(y, m, d, et_min // 60, et_min % 60, tzinfo=ET)
        ts = int(start.timestamp()) + 63                       # the alert arrives 3 s after its candle closes
        # the two conditions: the pop 12%+ and the list's RVol 1m 12,000%+; the listing kept only their answer
        rv1 = 12000 if cond == 'yes' else (1 if float(ran) >= 12 else 12000)
        recs.append((ts, [tk, ts, 'f', price, '', ran, '', '', '', 't', rv1, '', '', '1']))
    for _, r in sorted(recs):
        w.writerow(r)
        n += 1
print('periodA.csv:', n, 'replica POPs')
