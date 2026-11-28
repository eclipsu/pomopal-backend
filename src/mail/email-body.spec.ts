import { emailBodyText, formatEmailBody } from './email-body';

describe('formatEmailBody', () => {
  it('keeps a single short line unstructured (centered)', () => {
    const r = formatEmailBody('Your streak is on fire!');
    expect(r.structured).toBe(false);
    expect(r.html).toContain('Your streak is on fire!');
  });

  it('turns "- " lines and **bold** into a list', () => {
    const r = formatEmailBody('Intro\n- **Fast:** starts now\n- Works offline');
    expect(r.structured).toBe(true);
    expect(r.html).toMatch(
      /<ul[^>]*>.*<li[^>]*><strong[^>]*>Fast:<\/strong> starts now<\/li>/,
    );
    expect((r.html.match(/<li/g) ?? []).length).toBe(2);
  });

  it('keeps editor lists, bold and safe links; drops font/span and unsafe links', () => {
    const r = formatEmailBody(
      '<div><font face="pomopalFont">Hi <b>there</b></font></div><ul><li>One</li><li><a href="https://pomopal.lol">Two</a></li></ul><a href="javascript:alert(1)">bad</a>',
    );
    expect(r.html).not.toMatch(/<font|<span|javascript|<\/a><\/p>$/i);
    expect(r.html).toContain('<strong style="color:#3c3c3c;">there</strong>');
    expect(r.html).toContain('href="https://pomopal.lol"');
    expect(r.html).toContain('bad');
  });

  it('never passes through tags it does not allow', () => {
    expect(formatEmailBody('a <script>x</script> b').html).not.toContain(
      '<script',
    );
    expect(formatEmailBody('5 > 3 & 2 < 4').html).toContain(
      '5 &gt; 3 &amp; 2 &lt; 4',
    );
  });

  it('builds a readable text version', () => {
    expect(emailBodyText('Intro\n- One\n- Two')).toBe('Intro\n- One\n- Two');
  });
});
