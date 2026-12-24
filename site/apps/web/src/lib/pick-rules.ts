/** What a form that sets up a match has to know about who picks and bans in it. */
export const PICK_RULES = { modAllowed: true, taModeDefault: true, organisersPickDefault: true } as const;
export type PickRules = { [K in keyof typeof PICK_RULES]: boolean };

/** Only these three, so a page can hand them to a form in the browser. */
export const pickRules = ({ modAllowed, taModeDefault, organisersPickDefault }: PickRules): PickRules => ({ modAllowed, taModeDefault, organisersPickDefault });

/** "Only organisers pick and ban", from a form: null where it did not ask, for the tournament's default. */
export function parseOrganisersPick(formData: FormData): boolean | null {
  return formData.has('organisersPickShown') ? formData.get('organisersPick') === 'on' : null;
}
