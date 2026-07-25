/**
 * What a Panel queue says when an act did not go through cleanly — the amber
 * strip above the Fotos and Reportes lists (issues #59, #60).
 *
 * Shared because it is the same object in both places: same words' worth of
 * space, same `role="alert"`, same colours. The two queues' MESSAGES differ and
 * stay with their own pages, where the outcomes that produce them are; only the
 * thing they are printed on lives here, so a styling change can't reach one
 * moderation surface and miss the other.
 *
 * `testId` rather than one shared value: a spec asserting "the photo act was
 * refused" should not be satisfiable by a report notice on screen.
 */
export function QueueNotice({
  message,
  testId,
}: {
  message: string | undefined;
  testId: string;
}) {
  if (!message) return null;

  return (
    <p
      data-testid={testId}
      role="alert"
      className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
    >
      {message}
    </p>
  );
}
