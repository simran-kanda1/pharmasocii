/** Max length for job summaries. */
export const LISTING_DESCRIPTION_MAX = 2000;

/** Max length for event profiles. */
export const EVENT_PROFILE_MAX = 500;

/**
 * Keeps text within `max` characters. If it has to cut (e.g. a long paste),
 * it cuts at the last space so a word is never chopped in half.
 */
export function clampAtWord(value: string, max: number = LISTING_DESCRIPTION_MAX): string {
    if (value.length <= max) return value;
    const cut = value.slice(0, max);
    const lastSpace = cut.search(/\s\S*$/);
    return (lastSpace > max * 0.8 ? cut.slice(0, lastSpace) : cut).trimEnd();
}

/** Counter text + style for a limited textarea. */
export function limitCounterClass(length: number, max: number = LISTING_DESCRIPTION_MAX): string {
    if (length >= max) return "text-red-600 font-semibold";
    if (length >= max * 0.9) return "text-amber-600";
    return "text-muted-foreground";
}
