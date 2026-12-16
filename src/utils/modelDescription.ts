const MARKDOWN_AUTOLINK = /<((?:https?:\/\/|mailto:)[^<>\s]+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})>/giu;
const HTML_TAG = /<\/?[a-z][\w-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/giu;
// Older cached summaries can end in the middle of an attribute, without a closing >.
const UNFINISHED_TAG = /<(?:img\b|[a-z][\w-]*\s+[\w:-]+\s*=)[\s\S]*$/iu;
const MARKDOWN_IMAGE = /!\[[^[\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/gu;
const MARKDOWN_LINK = /\[([^[\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/gu;

/** Convert a model card excerpt to text before it is shortened or displayed. */
export function stripModelDescriptionMarkup(source: string): string {
  const text = source
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, ' ')
    .replace(MARKDOWN_AUTOLINK, '$1')
    .replace(HTML_TAG, ' ')
    .replace(UNFINISHED_TAG, ' ')
    .replace(MARKDOWN_IMAGE, ' ')
    .replace(MARKDOWN_LINK, '$1');

  // Discard a caption for a hidden illustration, but keep earlier sentences.
  if (/[:：]\s*$/u.test(text) && /<img\b|!\[/iu.test(source)) {
    const caption = text.trimEnd();
    const split = Math.max(...['\n', '. ', '! ', '? '].map((end) => caption.lastIndexOf(end)));
    return caption.slice(0, split + 1).trimEnd();
  }
  return text;
}
