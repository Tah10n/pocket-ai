import { extractReadmeData } from '../../src/services/ModelReadmeParser';

describe('model card summaries', () => {
  const image = '<img width="640" alt="A > B" src="https://example.org/' + 'x'.repeat(400) + '.png" />';
  const prose = 'A compact text model for on-device chat. It supports the Q4_K_M variant.';

  it.each([image, '![Screenshot](https://example.org/preview.png)'])(
    'skips a caption with an embedded image and uses the next paragraph (case %#)',
    (media) => {
      const result = extractReadmeData([
        '---', 'license: mit', '---', '# Guide', '',
        'An example of the desktop interface:', media, '',
        '## Model', '', prose,
      ].join('\n'));
      expect(result.description).toBe(prose);
      expect(result.cardData?.license).toBe('mit');
    },
  );

  it('removes a long HTML element before truncating without losing the following text', () => {
    expect(extractReadmeData(`Model-2.1 runs on phones. ${image} **Four-bit** weights are included.`).description)
      .toBe('Model-2.1 runs on phones. Four-bit weights are included.');
  });

  it('keeps ordinary comparisons, identifiers and link labels inside prose', () => {
    const source = 'Try [Model-2.1](https://example.org/model) in `Q4_K_M` with < 4 GB. Speed > baseline.';
    expect(extractReadmeData(source).description).toBe('Try Model-2.1 in Q4_K_M with < 4 GB. Speed > baseline.');
  });

  it('does not surface image-only captions in place of a missing summary', () => {
    expect(extractReadmeData('Пример работы модели в приложении：\n' + image).description).toBeUndefined();
  });

  it('keeps the preceding paragraph when an illustration has its own caption', () => {
    expect(extractReadmeData(`<p>${prose}</p>\nPreview:\n${image}`).description).toBe(prose);
  });

  it.each([
    '<p align="center">GitHub | Documentation | Community</p>',
    '<p><a href="/start">Quick start</a> | <a href="/help">Documentation</a></p>',
  ])('skips a model card navigation paragraph (case %#)', (navigation) => {
    expect(extractReadmeData(navigation + '\n\n' + prose).description).toBe(prose);
  });

  it('keeps a link label when its destination includes parentheses', () => {
    expect(extractReadmeData('For chat, use the [compact version](https://example.org/models_(new)).').description)
      .toBe('For chat, use the compact version.');
  });

  it('collapses extended whitespace before handling punctuation', () => {
    const gap = ' '.repeat(50_000);
    expect(extractReadmeData('A compact' + gap + 'model for offline chat' + gap + '.').description)
      .toBe('A compact model for offline chat.');
  });

  it('shortens a long paragraph at a word boundary without cutting a surrogate pair', () => {
    expect(extractReadmeData('a'.repeat(318) + ' 🏔️ More words follow here.').description)
      .toBe('a'.repeat(318) + '...');
  });
});
