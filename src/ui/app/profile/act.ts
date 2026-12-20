/** Runs a change, then reloads the profile; errors show in the page's alert. */
export type Act = (fn: () => Promise<unknown>, after?: () => void) => Promise<void>;

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
