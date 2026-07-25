/**
 * The Matches tab's standing-still states (issue #71): the exhausted Deck ("no
 * more athletes right now") and the photo gate ("you need an approved photo").
 *
 * One shape for both, deliberately. Neither is an error and neither is empty
 * space: each is a sentence saying what is happening and, where there is one, the
 * way out — which is the difference between a Deck that has run out and a Deck
 * that looks broken (spec #69 user story 12: emptiness should read as temporary).
 *
 * Presentational and framework-light: it takes resolved strings and an optional
 * action, so the Deck can draw it from the client and the page can draw it from
 * the server without either owning the copy.
 */
export function DeckNotice({
  testId,
  title,
  body,
  action,
}: {
  testId: string;
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      role="status"
      className="flex flex-col items-center gap-3 rounded-2xl border border-zinc-200 px-6 py-16 text-center dark:border-zinc-800"
    >
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      <p className="max-w-prose text-base text-zinc-500">{body}</p>
      {action}
    </div>
  );
}
