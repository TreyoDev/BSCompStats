import { Response_ResponseType, type TAClient } from 'moons-ta-client';
import { log } from '../log.js';

/**
 * Talking to games that run the patched TournamentAssistant build.
 *
 * The patched plugin (PC) and mod (Quest) name themselves in the game's mod list ("TA-MSU/<build>", see
 * `taPatchedBuild`). To those games, and only those, the worker sends short text commands inside TA's own
 * "show a prompt" request, titled `CTL_TITLE`: the patched game answers it without showing anything, the TA
 * server passes it along like any prompt. A stock game would show it as a prompt, so nothing here may be
 * sent to a game that has not named the build.
 *
 *   hello               -> its build. From then on that game sends a result again until it is confirmed
 *   ack <level> <score> -> ok. Confirms a result (sent only once the worker has recorded it)
 *   ready? <level>      -> ready, or wait:<why>. Whether a song started now would start at once
 */
export const CTL_TITLE = 'msu:ctl';

type Requester = { sendRequest(request: unknown, to: string[], timeout: number): Promise<{ userId: string; response: { type: number; details: { oneofKind?: string; showPrompt?: { value: string } } } }[]> };

/** Sends one command to patched games; the answers by connection (none for a game that did not answer in time). */
export async function ctl(ta: TAClient, tournament: string, guids: readonly string[], text: string, timeoutMs = 3_000): Promise<Map<string, string>> {
  const answers = new Map<string, string>();
  if (!tournament || !guids.length || !ta.isConnected) return answers;
  try {
    const got = await (ta as unknown as Requester).sendRequest(
      {
        type: {
          oneofKind: 'showPrompt',
          showPrompt: { tournamentId: tournament, forwardTo: [...guids], promptId: crypto.randomUUID(), messageTitle: CTL_TITLE, messageText: text, showTimer: false, timeout: 0, canClose: true, options: [] },
        },
      },
      [...guids],
      timeoutMs,
    );
    for (const a of got) {
      if (a.response.type === Response_ResponseType.Success && a.response.details.oneofKind === 'showPrompt') answers.set(a.userId, a.response.details.showPrompt?.value ?? '');
    }
  } catch (err) {
    log.warn(`ta: control message "${text}" failed`, err);
  }
  return answers;
}
