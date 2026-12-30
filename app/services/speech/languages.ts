/** What the translator knows, with the names people there use */
export const LANGUAGES: { value: string; label: string }[] = [
  ['en', 'English'],
  ['nb', 'Norsk bokmål'],
  ['sv', 'Svenska'],
  ['da', 'Dansk'],
  ['fi', 'Suomi'],
  ['is', 'Íslenska'],
  ['de', 'Deutsch'],
  ['nl', 'Nederlands'],
  ['fr', 'Français'],
  ['es', 'Español'],
  ['pt', 'Português'],
  ['it', 'Italiano'],
  ['pl', 'Polski'],
  ['cs', 'Čeština'],
  ['sk', 'Slovenčina'],
  ['hu', 'Magyar'],
  ['ro', 'Română'],
  ['bg', 'Български'],
  ['el', 'Ελληνικά'],
  ['tr', 'Türkçe'],
  ['uk', 'Українська'],
  ['ar', 'العربية'],
  ['fa', 'فارسی'],
  ['hi', 'हिन्दी'],
  ['id', 'Indonesia'],
  ['vi', 'Tiếng Việt'],
  ['th', 'ไทย'],
  ['ja', '日本語'],
  ['zh-Hans', '简体中文'],
  ['zh-Hant', '繁體中文'],
].map(([value, label]) => ({ value, label }));

/** The recognition uses other codes for a few */
export const recognitionCode = (language: string) =>
  (({ nb: 'no', 'zh-Hans': 'zh', 'zh-Hant': 'zh' } as Record<string, string>)[language] ??
  language);

/** What the recognition heard, which it says with the English name of the language */
export function studioCode(name: string) {
  const codes: Record<string, string> = {
    english: 'en',
    norwegian: 'nb',
    nynorsk: 'nb',
    swedish: 'sv',
    danish: 'da',
    finnish: 'fi',
    icelandic: 'is',
    german: 'de',
    dutch: 'nl',
    french: 'fr',
    spanish: 'es',
    portuguese: 'pt',
    italian: 'it',
    polish: 'pl',
    czech: 'cs',
    slovak: 'sk',
    hungarian: 'hu',
    romanian: 'ro',
    bulgarian: 'bg',
    greek: 'el',
    turkish: 'tr',
    russian: 'ru',
    ukrainian: 'uk',
    arabic: 'ar',
    persian: 'fa',
    hindi: 'hi',
    indonesian: 'id',
    vietnamese: 'vi',
    thai: 'th',
    japanese: 'ja',
    korean: 'ko',
  };
  return codes[name.toLowerCase()] ?? '';
}

export interface IModelRecord {
  fromLang: string;
  toLang: string;
  version: string;
  fileType: string;
  filter_expression?: string;
  attachment: { hash: string; size: number; location: string };
}

/** The files of the newest finished version. Some are only for test versions of Firefox. */
export function newestModel(records: IModelRecord[], language: string): IModelRecord[] {
  const mine = records.filter(
    record =>
      record.fromLang === 'en' &&
      record.toLang === language &&
      !record.filter_expression &&
      /^\d+\.\d+$/.test(record.version),
  );
  const versions = [...new Set(mine.map(record => record.version))].sort(
    (a, b) =>
      Number(b.split('.')[0]) - Number(a.split('.')[0]) ||
      Number(b.split('.')[1]) - Number(a.split('.')[1]),
  );
  for (const version of versions) {
    const files = mine.filter(record => record.version === version);
    const has = (type: string) => files.some(record => record.fileType === type);
    if (has('model') && has('lex') && (has('vocab') || (has('srcvocab') && has('trgvocab')))) {
      const known = ['model', 'lex', 'vocab', 'srcvocab', 'trgvocab'];
      return files.filter(record => known.includes(record.fileType));
    }
  }
  throw new Error(`There is no translation to ${language}`);
}

/** What can be spoken but not translated into */
export const SPOKEN_ONLY = [
  { value: 'ru', label: 'Русский' },
  { value: 'ko', label: '한국어' },
];
