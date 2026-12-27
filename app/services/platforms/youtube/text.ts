const MAX_TITLE = 100;
const MAX_DESCRIPTION_BYTES = 5000;

/** YouTube refuses these two characters in titles and descriptions */
const withoutBrackets = (text?: string) => (text ?? '').replace(/[<>]/g, '');

/**
 * A title YouTube accepts. It refuses the whole stream over an empty or invalid title, and a stream
 * can start without the Go Live form, for example with a hotkey.
 * @param suffix is kept whole when the title has to be cut
 */
export function youtubeTitle(title: string | undefined, fallback: string, suffix = '') {
  const clean = (text?: string) => withoutBrackets(text).replace(/\s+/g, ' ').trim();
  const text = clean(title) || clean(fallback) || 'Live';
  let result = '';
  // By character, so an emoji is never cut in half
  for (const character of text) {
    if (result.length + character.length + suffix.length > MAX_TITLE) break;
    result += character;
  }
  return result.trim() + suffix;
}

/** A description YouTube accepts */
export function youtubeDescription(description?: string) {
  let text = withoutBrackets(description);
  while (Buffer.byteLength(text) > MAX_DESCRIPTION_BYTES) {
    text = Array.from(text).slice(0, -50).join('');
  }
  return text;
}
