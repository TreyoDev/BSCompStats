/** A score field and its "Failed" box as one value, to tell whether someone changed them since the form was drawn. */
export const scoreField = (score: number | string, failed = false): string => (score === '' ? '' : `${score}${failed ? ' failed' : ''}`);
