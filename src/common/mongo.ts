/** True when MongoDB refused a write because a unique value already exists. */
export function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: number } | null)?.code === 11000;
}
