// One character a wildcard matches: any, line breaks too, as in the matcher of `@leyyo/search`.
const ANY = '[\\s\\S]';
// The end of the text; PCRE's `$` matches before a final line break too.
const TEXT_END = '(?![\\s\\S])';

/**
 * The regular expression of a `matches` pattern (`*` any run, `?` one character, the rest as it
 * is) for MongoDB's PCRE, which backtracks: `^.*a.*a.*a.*b$` of `*a*a*a*b` would try every way to
 * share the text out and hit the engine's match limit, failing the whole query. Here each `*` with
 * the text after it is an atomic group that takes the first place the text fits
 * (`(?>[\s\S]*?abc)`) and never gives it back; the text after the last `*` takes the last place
 * (`(?>[\s\S]*abc)`), and the end of the text follows. The first place is the best one for the
 * rest of the pattern, so it matches what the matcher matches, in time linear in the text for each
 * part of the pattern. A run of `*` is one.
 * @see PCRE
 */
export class MongoWildcard {
  /** The regular expression of a pattern, anchored to the whole text. */
  regexOf(pattern: string): string {
    const parts = pattern.replace(/\*+/g, '*').split('*');
    const first = this._escape(parts[0] ?? '');
    if (parts.length === 1) {
      return `^${first}${TEXT_END}`;
    }
    const middle = parts
      .slice(1, -1)
      .map((part) => `(?>${ANY}*?${this._escape(part)})`)
      .join('');
    const last = `(?>${ANY}*${this._escape(parts.at(-1) ?? '')})`;
    return `^${first}${middle}${last}${TEXT_END}`;
  }

  /** The text of a part as it is, `?` as one character. */
  private _escape(part: string): string {
    return part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\?/g, ANY);
  }
}

/** Builds the regular expressions of `matches` patterns for MongoDB. */
export const mongoWildcard: MongoWildcard = new MongoWildcard();
