/** `asked`: yes, by the API's `taMode: true`. The only way to a TA match where our own mod is on. */
export type TaModeChoice = boolean | 'asked' | null;

/**
 * Whether a new match runs through TournamentAssistant, from a form: the
 * checkbox's answer where the form showed one (TaModeToggle marks that it
 * did), else null for "use the tournament's default".
 */
export function parseTaMode(formData: FormData): TaModeChoice {
  const shown = formData.get('taModeShown');
  if (shown !== '1' && shown !== 'api') return null;
  if (formData.get('taMode') !== 'on') return false;
  return shown === 'api' ? 'asked' : true;
}
