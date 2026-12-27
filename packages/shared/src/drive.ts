import type { FileAttachment, Lecture } from './types';
import { formatHHMM, formatShortDate } from './time';

/**
 * Google Drive notes (pure): folder names Duely creates (Duely › semester › course) and a lecture's
 * notes as HTML, which Drive turns into a Google Doc.
 */

export interface DriveStatus {
  /** The user gave Duely the Drive permission (only files Duely makes or the user picks). */
  granted: boolean;
  rootUrl: string | null;
  /** courseId → folder link */
  courses: Record<string, string>;
  /** lectureId → the Google Doc with its notes */
  lectures: Record<string, { url: string; savedAt: number }>;
}

export const driveFolderUrl = (id: string) => `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`;
export const driveDocUrl = (id: string) => `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`;
export const driveFileUrl = (id: string) => `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;

/** Drive allows almost any name; keep it to one tidy line. */
export function driveName(s: string, fallback = 'Untitled'): string {
  // \s covers tabs and newlines; other control characters are dropped.
  const t = [...s]
    .filter((ch) => ch.charCodeAt(0) >= 32 || /\s/.test(ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return t || fallback;
}

export function courseFolderName(c: { shortName: string; code?: string | null }): string {
  const code = c.code?.trim();
  return driveName(code && code.toLowerCase() !== c.shortName.trim().toLowerCase() ? `${c.shortName} (${code})` : c.shortName, 'Course');
}

export function lectureDocName(l: Pick<Lecture, 'title' | 'at'>, tz: string): string {
  return driveName(`${formatShortDate(l.at, tz)} · ${l.title.trim() || 'Lecture'}`);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

type FileLite = Pick<FileAttachment, 'id' | 'name' | 'provider' | 'remoteId'>;

/** A lecture's notes as a small HTML document (headings, lists, checklist, quotes, attachments). */
export function lectureToHtml(
  l: Pick<Lecture, 'title' | 'at' | 'topics' | 'blocks'>,
  opts: { courseName: string; tz: string; files?: FileLite[] },
): string {
  const files = new Map((opts.files ?? []).map((f) => [f.id, f]));
  const out: string[] = [];
  out.push(`<h1>${esc(l.title.trim() || 'Lecture')}</h1>`);
  out.push(`<p><i>${esc(opts.courseName)} · ${esc(formatShortDate(l.at, opts.tz))} · ${esc(formatHHMM(l.at, opts.tz))}</i></p>`);
  if (l.topics.length) out.push(`<p><b>Topics:</b> ${esc(l.topics.join(', '))}</p>`);
  let list: 'ul' | 'ol' | null = null;
  const close = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const open = (t: 'ul' | 'ol') => {
    if (list !== t) {
      close();
      out.push(`<${t}>`);
      list = t;
    }
  };
  for (const b of l.blocks) {
    const text = esc(b.text);
    const pad = b.indent ? ` style="margin-left:${b.indent * 24}px"` : '';
    switch (b.type) {
      case 'bullet':
        open('ul');
        out.push(`<li${pad}>${text}</li>`);
        continue;
      case 'number':
        open('ol');
        out.push(`<li${pad}>${text}</li>`);
        continue;
    }
    close();
    switch (b.type) {
      case 'h1':
        out.push(`<h2>${text}</h2>`);
        break;
      case 'h2':
        out.push(`<h3>${text}</h3>`);
        break;
      case 'check':
        out.push(`<p${pad}>${b.done ? '☑' : '☐'} ${text}</p>`);
        break;
      case 'quote':
        out.push(`<blockquote>${text}</blockquote>`);
        break;
      case 'research':
        out.push(`<p${pad}><b>To look up:</b> ${text}${b.done ? ' (done)' : ''}</p>`);
        break;
      case 'image':
      case 'file':
      case 'audio': {
        const f = b.fileId ? files.get(b.fileId) : undefined;
        const label = b.type === 'image' ? 'Photo' : b.type === 'audio' ? 'Voice note' : 'File';
        const name = esc(f?.name ?? (b.text || label));
        const link = f?.provider === 'gdrive' && f.remoteId ? `<a href="${esc(driveFileUrl(String(f.remoteId)))}">${name}</a>` : name;
        out.push(`<p>${label}: ${link}</p>`);
        break;
      }
      default:
        if (b.text.trim()) out.push(`<p${pad}>${text}</p>`);
    }
  }
  close();
  out.push(`<p><i>Saved from Duely.</i></p>`);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(l.title || 'Lecture')}</title></head><body>${out.join('')}</body></html>`;
}
