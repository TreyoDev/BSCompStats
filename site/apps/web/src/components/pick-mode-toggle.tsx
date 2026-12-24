import type { PickRules } from '@/lib/pick-rules';
import { TaModeToggle } from './ta-mode-toggle';

/**
 * Who picks and bans in this one match, starting at the tournament's default. Where our own mod is on, that is all there
 * is to choose; elsewhere it comes with running the match through TournamentAssistant.
 */
export function PickModeToggle({ picks, compact = false }: { picks: PickRules; compact?: boolean }) {
  if (!picks.modAllowed) return <TaModeToggle compact={compact} defaultOn={picks.taModeDefault} />;
  return (
    <label className={`flex items-start gap-2 ${compact ? '' : 'text-sm'}`}>
      {/* An unticked box is an answer too: the form says it showed one. */}
      <input type="hidden" name="organisersPickShown" value="1" />
      <input type="checkbox" name="organisersPick" defaultChecked={picks.organisersPickDefault} className={compact ? 'mt-0.5' : 'mt-1'} />
      <span>
        Only organisers pick and ban
        <span className="block text-xs text-faint">Captains still set their own lineups.</span>
      </span>
    </label>
  );
}
