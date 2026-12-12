// Format detection + loading for GEDCOM and Gramps files (browser and Node).
import { parseGedcom, decodeGedcom } from './gedcom.js';
import { parseGrampsXml, looksLikeGrampsXml, isGzip, isTar, untarFind } from './gramps.js';
import { toGedcom } from './edit.js';

export const ACCEPT = '.ged,.gedcom,.gramps,.gpkg,.xml,text/plain,application/xml,application/gzip,application/x-gzip';

/** Browser gunzip via DecompressionStream. */
export async function browserGunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Load any supported family file.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {{ gunzip: (u8: Uint8Array) => Promise<Uint8Array>|Uint8Array }} opts
 * @returns {Promise<{ model, format: 'gedcom'|'gramps'|'gpkg', gedcom: string, original?: string }>}
 *   `gedcom` is the text to store (Gramps files are converted).
 */
export async function loadFamilyFile(buffer, { gunzip = browserGunzip } = {}) {
  let bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let format = null;
  if (isGzip(bytes)) {
    bytes = await gunzip(bytes);
    format = 'gramps';
  }
  if (isTar(bytes)) {
    // Gramps package: tar containing data.gramps (itself usually gzipped) + media files
    let inner = untarFind(bytes, (n) => /(^|\/)data\.gramps$/i.test(n)) || untarFind(bytes, (n) => /\.gramps$/i.test(n));
    if (!inner) throw new Error('This Gramps package does not contain a data.gramps file.');
    if (isGzip(inner)) inner = await gunzip(inner);
    bytes = inner;
    format = 'gpkg';
  }
  const text = decodeGedcom(bytes);
  if (looksLikeGrampsXml(text)) {
    const gramps = parseGrampsXml(text);
    const gedcom = toGedcom(gramps);
    // re-read the converted GEDCOM so the in-memory tree matches exactly what gets stored
    const model = parseGedcom(gedcom);
    model.headerInfo = gramps.headerInfo;
    model.brokenRefs = gramps.brokenRefs;
    return { model, format: format || 'gramps', gedcom };
  }
  if (format) throw new Error('Compressed file is not a Gramps database.');
  const model = parseGedcom(text);
  return { model, format: 'gedcom', gedcom: text };
}

/** Rename e.g. "family.gramps" → "family.ged". */
export function gedName(name) {
  return (name || 'family-tree').replace(/\.(gramps|gpkg|xml|gedcom|ged)$/i, '') + '.ged';
}
