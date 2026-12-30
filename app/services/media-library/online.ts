/** Places on the internet with media that everybody can use */

export type TOnlineKind = 'picture' | 'gif' | 'sound' | 'video';

export interface IOnlineItem {
  name: string;
  kind: 'meme' | TOnlineKind;
  /** The file itself, and a small picture of it. Sounds have none. */
  url: string;
  preview: string;
  /** Who made it and under which license, empty when nobody says */
  credit: string;
  /** Seconds, 0 for a picture */
  duration: number;
}

const HOSTS = ['i.imgflip.com', 'upload.wikimedia.org'];
export const EXTENSIONS = [
  ...['.jpg', '.jpeg', '.png', '.gif', '.webp'],
  ...['.mp3', '.ogg', '.oga', '.wav', '.flac', '.opus'],
  ...['.webm', '.ogv', '.mp4'],
];
export const MAX_SIZE = 80 * 1024 * 1024;

/** Only files from the places below, so a changed list can not send Studio somewhere else */
export function isAllowed(url: string) {
  try {
    const { protocol, hostname, pathname } = new URL(url);
    const extension = (/\.\w+$/.exec(pathname)?.[0] ?? '').toLowerCase();
    return protocol === 'https:' && HOSTS.includes(hostname) && EXTENSIONS.includes(extension);
  } catch (e: unknown) {
    return false;
  }
}

/** As a page, because these places want to know which program asks */
async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Got ${response.status}`);
  return (await response.json()) as T;
}

interface IMemes {
  success: boolean;
  data?: { memes: { name: string; url: string }[] };
}

let memes: Promise<IOnlineItem[]> | null = null;

/** The hundred pictures that are used the most for memes now */
export function getMemes(): Promise<IOnlineItem[]> {
  memes = memes ?? loadMemes();
  memes.catch(() => (memes = null));
  return memes;
}

async function loadMemes() {
  const { data } = await getJson<IMemes>('https://api.imgflip.com/get_memes');
  return readMemes(data?.memes ?? []);
}

export const readMemes = (found: { name: string; url: string }[]): IOnlineItem[] =>
  found
    .filter(({ url }) => isAllowed(url))
    .map(({ name, url }) => ({
      name,
      url,
      kind: 'meme',
      // The same picture, but small
      preview: url.replace(/^(https:\/\/i\.imgflip\.com)\/(\w+\.\w+)$/, '$1/4/$2'),
      credit: '',
      duration: 0,
    }));

const WANTED: Record<TOnlineKind, string> = {
  picture: 'filetype:bitmap -filemime:image/gif',
  gif: 'filemime:image/gif',
  sound: 'filetype:audio',
  video: 'filetype:video',
};

interface IPage {
  title: string;
  index: number;
  imageinfo?: {
    url: string;
    thumburl?: string;
    size: number;
    duration?: number;
    extmetadata?: Record<string, { value: string }>;
  }[];
}

interface IAnswer {
  /** Missing when nothing was found */
  query?: { pages: Record<string, IPage> };
  error?: { info: string };
}

/** Searches Wikimedia Commons, where everything has a free license */
export async function searchFree(words: string, kind: TOnlineKind): Promise<IOnlineItem[]> {
  const query = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'search',
    gsrnamespace: '6',
    gsrlimit: '40',
    gsrsearch: `${words} ${WANTED[kind]}`,
    prop: 'imageinfo',
    iiprop: 'url|size|extmetadata',
    iiurlwidth: '240',
    iiextmetadatafilter: 'LicenseShortName|Artist',
  });
  const url = `https://commons.wikimedia.org/w/api.php?${query}`;
  // The search is too busy now and then, and answers with an error for a moment
  for (let tries = 1; ; tries++) {
    const { query: found, error } = await getJson<IAnswer>(url);
    if (!error) return readPages(Object.values(found?.pages ?? {}), kind);
    if (tries === 3) throw new Error(error.info);
    await new Promise(resolve => setTimeout(resolve, tries * 1500));
  }
}

const plain = (html = '') =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&(lt|gt|nbsp);/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export function readPages(pages: IPage[], kind: TOnlineKind): IOnlineItem[] {
  return [...pages]
    .sort((a, b) => a.index - b.index)
    .flatMap(({ title, imageinfo }) => {
      const [info] = imageinfo ?? [];
      if (!info || info.size > MAX_SIZE) return [];
      const url = info.url.split('?')[0];
      if (!isAllowed(url)) return [];
      const { Artist, LicenseShortName } = info.extmetadata ?? {};
      const parts = [plain(Artist?.value).slice(0, 80), plain(LicenseShortName?.value)];
      return [
        {
          kind,
          url,
          name: title.replace(/^File:/, '').replace(/\.\w+$/, ''),
          preview: kind === 'sound' ? '' : info.thumburl ?? '',
          credit: [...parts.filter(Boolean), 'Wikimedia Commons'].join(', '),
          duration: Math.round((info.duration ?? 0) * 10) / 10,
        },
      ];
    });
}
