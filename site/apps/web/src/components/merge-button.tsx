import { ConfirmButton } from './confirm-button';
import { mergePeople } from '@/server/people-actions';

/** Makes one person of two, after asking. */
export function MergeButton({ keep, gone }: { keep: { id: string; name: string }; gone: { id: string; name: string } }) {
  return (
    <form action={mergePeople}>
      <input type="hidden" name="keep" value={keep.id} />
      <input type="hidden" name="gone" value={gone.id} />
      <ConfirmButton
        question={`Make ${gone.name} and ${keep.name} one person?\n\nTheir teams, matches, scores and sign-ins go together. This cannot be undone.`}
        className="inline-flex h-9 items-center rounded-lg border border-edge bg-raised/60 px-3 text-sm font-medium hover:border-faint hover:bg-raised"
      >
        Merge
      </ConfirmButton>
    </form>
  );
}
