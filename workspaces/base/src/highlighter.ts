import type {
  SearchDocument,
  SearchHighlight,
  SearchHighlights,
  SearchIndexShape,
} from './base.ts';
import { searchMatcher } from './matcher.ts';

/**
 * Marks the words of a query in the text fields of documents, the same on every engine: a word
 * of the text that is a word of the query (the last one also as a prefix, as searches match),
 * compared in lower case. The typos and stems an engine also matches are not marked.
 */
export interface SearchHighlighter {
  /** The marked text fields of the documents, per id and field, only where a word matched. */
  mark(
    documents: readonly SearchDocument[],
    shape: SearchIndexShape,
    query: string,
    highlight: SearchHighlight,
  ): SearchHighlights;
}

/**
 * A tag of the text (`<b>`, `</b>`, `<a href="x">`, `<br/>`), or a word: letters and digits with
 * their combining marks, as `searchMatcher.words` splits them. A tag is kept whole, never a word,
 * so a snippet never ends inside one (search-15). A `<` with a space after it is no tag.
 */
const TOKEN = /(<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>)|[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu;
const HTML: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

class SearchHighlighterImpl implements SearchHighlighter {
  mark(
    documents: readonly SearchDocument[],
    shape: SearchIndexShape,
    query: string,
    highlight: SearchHighlight,
  ): SearchHighlights {
    const words = searchMatcher.words(query);
    const last = words.at(-1);
    const whole = new Set(words.slice(0, -1));
    const isMatch = (word: string): boolean => {
      const lower = searchMatcher.fold(word);
      return whole.has(lower) || (last !== undefined && lower.startsWith(last)) || lower === last;
    };
    const texts = Object.entries(shape.fields)
      .filter(([, f]) => f.type === 'text')
      .map(([name]) => name);
    const out: Record<string, Record<string, string>> = {};
    for (const document of documents) {
      const fields: Record<string, string> = {};
      for (const name of texts) {
        const value = document[name];
        const items = Array.isArray(value)
          ? value.map(String)
          : typeof value === 'string'
            ? [value]
            : [];
        const marked = items
          .map((t) => this._marked(t, isMatch, highlight))
          .filter((t): t is string => t !== undefined);
        if (marked.length > 0) {
          fields[name] = marked.join(' … ');
        }
      }
      if (Object.keys(fields).length > 0) {
        out[document.id] = fields;
      }
    }
    return out;
  }

  /** A text with its matched words marked, cut to a snippet; `undefined` without a match. */
  private _marked(
    text: string,
    isMatch: (word: string) => boolean,
    highlight: SearchHighlight,
  ): string | undefined {
    const pre = highlight.pre ?? '<em>';
    const post = highlight.post ?? '</em>';
    const escape = (part: string): string =>
      highlight.isHtmlEscaped === false ? part : part.replace(/[&<>"']/g, (c) => HTML[c] ?? c);
    // The text in parts: words, whole tags and what is between them.
    const parts: { readonly text: string; readonly isWord: boolean }[] = [];
    let at = 0;
    for (const found of text.matchAll(TOKEN)) {
      if (found.index > at) {
        parts.push({ text: text.slice(at, found.index), isWord: false });
      }
      parts.push({ text: found[0], isWord: found[1] === undefined });
      at = found.index + found[0].length;
    }
    if (at < text.length) {
      parts.push({ text: text.slice(at), isWord: false });
    }
    const first = parts.findIndex((p) => p.isWord && isMatch(p.text));
    if (first < 0) {
      return undefined;
    }
    let from = 0;
    let to = parts.length;
    const size = highlight.snippetWords;
    if (size !== undefined && size > 0) {
      // About half the words before the first match, the rest after it.
      let before = Math.floor((size - 1) / 2);
      from = first;
      while (from > 0 && before > 0) {
        from--;
        if (parts[from]?.isWord === true) {
          before--;
        }
      }
      let count = 0;
      to = from;
      while (to < parts.length && count < size) {
        if (parts[to]?.isWord === true) {
          count++;
        }
        to++;
      }
    }
    const body = parts
      .slice(from, to)
      .map((p) => (p.isWord && isMatch(p.text) ? `${pre}${escape(p.text)}${post}` : escape(p.text)))
      .join('')
      .trim();
    return `${from > 0 ? '… ' : ''}${body}${to < parts.length ? ' …' : ''}`;
  }
}

/** Marks the words of a query in the text fields of documents. */
export const searchHighlighter: SearchHighlighter = new SearchHighlighterImpl();
