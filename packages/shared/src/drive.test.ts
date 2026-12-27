import { courseFolderName, lectureDocName, lectureToHtml } from './drive';

const tz = 'Africa/Kigali';
const at = Date.UTC(2026, 8, 15, 7, 0); // Tue 15 Sep 2026, 09:00 Kigali

describe('drive notes', () => {
  test('folder and doc names', () => {
    expect(courseFolderName({ shortName: 'PL/SQL', code: 'INSY 8311' })).toBe('PL/SQL (INSY 8311)');
    expect(courseFolderName({ shortName: 'Networks', code: '' })).toBe('Networks');
    expect(lectureDocName({ title: '  Cursors ', at }, tz)).toMatch(/Cursors$/);
    expect(lectureDocName({ title: '', at }, tz)).toMatch(/Lecture$/);
  });

  test('lecture as HTML: headings, lists, checks, files, escaping', () => {
    const html = lectureToHtml(
      {
        title: 'Cursors <intro>',
        at,
        topics: ['Explicit cursors', 'REF cursors'],
        blocks: [
          { id: '1', type: 'h1', text: 'Explicit' },
          { id: '2', type: 'bullet', text: 'OPEN' },
          { id: '3', type: 'bullet', text: 'FETCH & CLOSE' },
          { id: '4', type: 'number', text: 'first' },
          { id: '5', type: 'check', text: 'Lab', done: true },
          { id: '6', type: 'image', text: '', fileId: 'f1' },
          { id: '7', type: 'file', text: '', fileId: 'f2' },
          { id: '8', type: 'p', text: '' },
        ],
      },
      {
        courseName: 'PL/SQL',
        tz,
        files: [
          { id: 'f1', name: 'board.jpg', provider: 'gdrive', remoteId: 'abc' },
          { id: 'f2', name: 'slides.pdf', provider: 'cloudinary', remoteId: 'x' },
        ],
      },
    );
    expect(html).toContain('<h1>Cursors &lt;intro&gt;</h1>');
    expect(html).toContain('<b>Topics:</b> Explicit cursors, REF cursors');
    expect(html).toContain('<h2>Explicit</h2><ul><li>OPEN</li><li>FETCH &amp; CLOSE</li></ul><ol><li>first</li></ol>');
    expect(html).toContain('☑ Lab');
    expect(html).toContain('Photo: <a href="https://drive.google.com/file/d/abc/view">board.jpg</a>');
    expect(html).toContain('File: slides.pdf');
    expect(html).not.toContain('<p></p>');
  });
});
