// where a page's URLs lead natively: files beside the executable or under the working directory, and blob: URLs
import { basePath, readFile } from './native.js';

const blobs = new Map();
let nextBlob = 1;

export const createObjectURL = blob => {
  const url = `blob:porth/${nextBlob++}`;
  blobs.set(url, blob);
  return url;
};
export const revokeObjectURL = url => {
  blobs.delete(url);
};
export const blobOf = url => blobs.get(url) ?? null;

const stripQuery = url => {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
};

// a directory as the path of a file: url. A Windows one is /C:/dir, with forward slashes
export const fileUrlPath = dir => {
  const path = dir.replaceAll('\\', '/');
  return /^[A-Za-z]:/.test(path) ? `/${path}` : path;
};

// candidate file paths for a URL: a page's root is the executable's directory, like a site's is its origin
export const filePaths = url => {
  const path = decodeURIComponent(stripQuery(url.startsWith('file://') ? url.slice(7) : url)), base = basePath(), cwd = process.cwd();
  // a url resolved against document.baseURI (the working directory) is as relative as the page wrote it: found under
  // the working directory or beside the executable, like any relative one
  const here = `${fileUrlPath(cwd)}/`;
  if (path.startsWith(here)) {
    const relative = path.slice(here.length);
    return [ `${cwd}/${relative}`, base + relative ];
  }
  // a whole path on a Windows drive
  if (/^\/[A-Za-z]:\//.test(path)) return [ path.slice(1) ];
  // a file: url made from a root-relative one (file:///assets/x) is as root-relative as it was
  if (path.startsWith('/')) return [ base + path.slice(1), cwd + path, path ];
  const relative = path.startsWith('./') ? path.slice(2) : path;
  return [ `${cwd}/${relative}`, base + relative ];
};

export const isRemote = url => /^(https?|wss?):/i.test(url);

/** The bytes behind a local URL, or null: a Uint8Array for files, a Promise of one for blob: URLs. */
export const readUrl = url => {
  if (url.startsWith('blob:')) {
    const blob = blobOf(url);
    return blob === null ? null : blob.arrayBuffer().then(x => new Uint8Array(x));
  }
  if (url.startsWith('data:')) {
    const comma = url.indexOf(','), meta = url.slice(5, comma), body = url.slice(comma + 1);
    if (meta.endsWith(';base64')) {
      const text = atob(body), bytes = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
      return bytes;
    }
    return new TextEncoder().encode(decodeURIComponent(body));
  }
  if (isRemote(url)) return null;
  for (const path of filePaths(url)) {
    const bytes = readFile(path);
    if (bytes !== null) return bytes;
  }
  return null;
};
