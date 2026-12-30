import { useEffect, useRef } from 'react';
import { App } from 'antd';
import type { CyclePayload, OpportunityKind } from '../../api/types';
import { useSelection } from '../../context/SelectionContext';
import { useAlertsArmed } from '../../hooks/useAlertsArmed';
import { useHiddenTickers } from '../../hooks/useHiddenTickers';
import { getAlertKinds } from '../../hooks/useAlertKinds';
import { mutedByMomoOnly } from '../../hooks/useTvMomoOnly';
import { mutedByQuickFilters } from '../../hooks/useMomentumQuickFilters';
import { opportunityBody, opportunityTitle, tvFullPriority } from '../../hooks/useScreenerAlerts';
import { isWeakSetup } from '../common/TvStageTag';

const KIND_COLOR: Record<OpportunityKind, string> = {
  grade_aplus: '#52c41a',
  fast_move: '#faad14',
  news: '#1890ff',
  tv_setup: '#13c2c2',
};

// In-page toast for every new opportunity alert (2026-10-02) — the same events
// as the sound + browser notification, but drawn by the dashboard itself, so
// it shows even when the OS swallows browser notifications (macOS Focus,
// notification settings). Follows the same switches: Alerts ON/OFF and the
// per-type menu. Click a toast to load its ticker into the charts and Quote.
export function AlertToasts({ payload }: { payload: CyclePayload | null }) {
  const { notification } = App.useApp();
  const { setSelected } = useSelection();
  const armed = useAlertsArmed();
  // A ticker hidden from Momentum is hidden from the alerts too (2026-10-07).
  const { hidden } = useHiddenTickers();
  const hiddenRef = useRef(hidden);
  // Declared before the payload effect, so it runs first in the same commit.
  useEffect(() => { hiddenRef.current = hidden; });
  const seen = useRef<Set<string>>(new Set());
  const seeded = useRef(false);

  useEffect(() => {
    if (!payload) return;
    const alerts = payload.alerts ?? [];
    // The first payload is a snapshot of the last hour — don't replay it.
    if (!seeded.current) {
      seeded.current = true;
      alerts.forEach((a) => seen.current.add(a.id));
      return;
    }
    const kindsOn = getAlertKinds();
    // payload.alerts is newest first; open oldest first so the newest ends on top.
    for (const a of [...alerts].reverse()) {
      if (seen.current.has(a.id)) continue;
      seen.current.add(a.id);
      if (!armed || hiddenRef.current.has(a.ticker)) continue;
      // 11-03: a 📐 setup off Momentum stays quiet while the sidebar shows only ⭐ names
      // (11-27: except a POP or a BACK that alerts on any name — mutedByMomoOnly lets it through).
      // v49: a weak setup (a filtered EMA / band cross or its BOUNCE, a POP under the script's
      // volume minimum, the BACK after one) gets no toast, like its sound (useScreenerAlerts).
      const kinds = a.kinds.filter((k) => kindsOn[k] && !(k === 'tv_setup' && (mutedByMomoOnly(a, payload) || mutedByQuickFilters(a, payload) || (a.setup != null && isWeakSetup(a.setup)))));
      if (kinds.length === 0) continue;
      const shown = { ...a, kinds };
      // 📐 priority: a setup on a ticker that was on our Momentum list gets a gold
      // edge and stays longer; an off-list setup is a short plain toast.
      const setupOnly = kinds.length === 1 && kinds[0] === 'tv_setup';
      // A pullback's outcome (BROKEN / HELD) is a short plain toast either way.
      const outcome = a.setup?.stage === 'broken' || a.setup?.stage === 'held';
      // 11-27: a POP or a BACK that alerts on any name is an off-list setup here too: the short
      // plain toast, with "off Momentum" in its text (tvFullPriority, the sound's own test).
      const priority = setupOnly && tvFullPriority(a) && !outcome;
      notification.open({
        key: a.id,
        title: opportunityTitle(shown),
        description: <span style={{ whiteSpace: 'pre-line' }}>{opportunityBody(shown)}</span>,
        placement: 'topRight',
        duration: setupOnly ? (priority ? 20 : 8) : 12,
        showProgress: true,
        pauseOnHover: true,
        onClick: () => setSelected(a.ticker),
        style: { cursor: 'pointer', borderLeft: `4px solid ${priority ? '#fadb14' : KIND_COLOR[kinds[0]]}` },
      });
    }
  }, [payload, armed, notification, setSelected]);

  return null;
}
