import fs from 'fs';
import * as i18next from 'i18next';
import path from 'path';
import enLocale from '../../src/i18n/locales/en.json';
import ruLocale from '../../src/i18n/locales/ru.json';

const pluralCategories = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;
type PluralCategory = typeof pluralCategories[number];

const requiredPluralCategoriesByLocale: Record<string, readonly PluralCategory[]> = {
  en: ['one', 'other'],
  ru: ['one', 'few', 'many', 'other'],
};

function loadJson(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function flattenKeys(value: unknown, prefix = ''): string[] {
  if (!isPlainObject(value)) {
    return prefix ? [prefix] : [];
  }

  const keys: string[] = [];

  for (const [key, child] of Object.entries(value)) {
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    if (isPlainObject(child)) {
      keys.push(...flattenKeys(child, nextPrefix));
    } else {
      keys.push(nextPrefix);
    }
  }

  return keys;
}

function splitPluralKey(key: string): { baseKey: string; pluralCategory: PluralCategory | null } {
  const parts = key.split('.');
  const last = parts[parts.length - 1] ?? '';

  const match = last.match(new RegExp(`^(.*)_(${pluralCategories.join('|')})$`));
  if (!match) {
    return { baseKey: key, pluralCategory: null };
  }

  parts[parts.length - 1] = match[1];
  return { baseKey: parts.join('.'), pluralCategory: match[2] as PluralCategory };
}

function analyzeLocale(value: unknown): { baseKeys: Set<string>; pluralFormsByBaseKey: Map<string, Set<PluralCategory>> } {
  const baseKeys = new Set<string>();
  const pluralFormsByBaseKey = new Map<string, Set<PluralCategory>>();

  for (const leafKey of flattenKeys(value)) {
    const { baseKey, pluralCategory } = splitPluralKey(leafKey);
    baseKeys.add(baseKey);

    if (pluralCategory) {
      const existing = pluralFormsByBaseKey.get(baseKey) ?? new Set<PluralCategory>();
      existing.add(pluralCategory);
      pluralFormsByBaseKey.set(baseKey, existing);
    }
  }

  return { baseKeys, pluralFormsByBaseKey };
}

function getNestedValue(value: unknown, keyPath: string): unknown {
  return keyPath.split('.').reduce<unknown>((current, key) => {
    if (!isPlainObject(current)) {
      return undefined;
    }

    return current[key];
  }, value);
}

async function createI18n(language: 'en' | 'ru'): Promise<i18next.i18n> {
  const instance = i18next.createInstance();
  await instance.init({
    resources: {
      en: { translation: enLocale },
      ru: { translation: ruLocale },
    },
    lng: language,
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false,
    },
    compatibilityJSON: 'v4',
  });
  return instance;
}

describe('i18n locale parity', () => {
  it('uses Russian count forms after app startup on runtimes without Intl.PluralRules', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Intl, 'PluralRules');
    try {
      Reflect.deleteProperty(Intl, 'PluralRules');
      await jest.isolateModulesAsync(async () => {
        const { default: app } = jest.requireActual<typeof import('../../src/i18n')>('../../src/i18n');
        await app.changeLanguage('ru');
        expect([0, 1, 2, 5, 6, 11, 12, 14, 21, 22, 25, 101, 111].map(
          count => app.t('chat.messageCount', { count }),
        )).toEqual([
          '0 сообщений', '1 сообщение', '2 сообщения', '5 сообщений', '6 сообщений',
          '11 сообщений', '12 сообщений', '14 сообщений', '21 сообщение', '22 сообщения',
          '25 сообщений', '101 сообщение', '111 сообщений',
        ]);
        expect(app.t('storageManager.clearQuarantineMeta', { count: 0, size: '0 МБ' })).toBe('0 файлов | 0 МБ');
        expect(app.t('conversations.updated.days', { count: 23 })).toBe('23 дня назад');
        await app.changeLanguage('en');
        expect(app.t('chat.messageCount', { count: 1 })).toBe('1 message');
        expect(app.t('chat.messageCount', { count: 2 })).toBe('2 messages');
        await app.changeLanguage('ru');
        expect(app.t('home.activeModelDownloadedCount', { count: 5 })).toBe('5 загруженных моделей');
      });
    } finally {
      if (descriptor) Object.defineProperty(Intl, 'PluralRules', descriptor);
      else Reflect.deleteProperty(Intl, 'PluralRules');
    }
  });

  it('keeps en and ru locales in sync', () => {
    const enPath = path.resolve(__dirname, '../../src/i18n/locales/en.json');
    const ruPath = path.resolve(__dirname, '../../src/i18n/locales/ru.json');

    const en = loadJson(enPath);
    const ru = loadJson(ruPath);

    const enAnalysis = analyzeLocale(en);
    const ruAnalysis = analyzeLocale(ru);

    const missingInRu = [...enAnalysis.baseKeys].filter((key) => !ruAnalysis.baseKeys.has(key)).sort();
    const missingInEn = [...ruAnalysis.baseKeys].filter((key) => !enAnalysis.baseKeys.has(key)).sort();

    const missingPluralFormsInRu = [...enAnalysis.pluralFormsByBaseKey.keys()]
      .filter((key) => !ruAnalysis.pluralFormsByBaseKey.has(key))
      .sort();
    const missingPluralFormsInEn = [...ruAnalysis.pluralFormsByBaseKey.keys()]
      .filter((key) => !enAnalysis.pluralFormsByBaseKey.has(key))
      .sort();

    const pluralBaseKeys = new Set<string>([
      ...enAnalysis.pluralFormsByBaseKey.keys(),
      ...ruAnalysis.pluralFormsByBaseKey.keys(),
    ]);

    const missingPluralCategoriesInEn: string[] = [];
    const missingPluralCategoriesInRu: string[] = [];

    for (const baseKey of pluralBaseKeys) {
      const enPlural = enAnalysis.pluralFormsByBaseKey.get(baseKey);
      const ruPlural = ruAnalysis.pluralFormsByBaseKey.get(baseKey);

      if (!enPlural || !ruPlural) continue;

      for (const requiredCategory of requiredPluralCategoriesByLocale.en) {
        if (!enPlural.has(requiredCategory)) {
          missingPluralCategoriesInEn.push(`${baseKey}:${requiredCategory}`);
        }
      }
      for (const requiredCategory of requiredPluralCategoriesByLocale.ru) {
        if (!ruPlural.has(requiredCategory)) {
          missingPluralCategoriesInRu.push(`${baseKey}:${requiredCategory}`);
        }
      }
    }

    missingPluralCategoriesInEn.sort();
    missingPluralCategoriesInRu.sort();

    expect({
      missingInRu,
      missingInEn,
      missingPluralFormsInRu,
      missingPluralFormsInEn,
      missingPluralCategoriesInEn,
      missingPluralCategoriesInRu,
    }).toEqual({
      missingInRu: [],
      missingInEn: [],
      missingPluralFormsInRu: [],
      missingPluralFormsInEn: [],
      missingPluralCategoriesInEn: [],
      missingPluralCategoriesInRu: [],
    });
  });

  it('preserves interpolation fields across translations and Russian plural forms', () => {
    const fields = (value: unknown) => (
      [...String(value).matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map(match => match[1]).sort()
    );
    const mismatches = [];
    for (const key of flattenKeys(ruLocale)) {
      const { baseKey, pluralCategory } = splitPluralKey(key);
      const englishKey = pluralCategory === 'few' || pluralCategory === 'many' ? `${baseKey}_other` : key;
      const expected = fields(getNestedValue(enLocale, englishKey));
      const actual = fields(getNestedValue(ruLocale, key));
      if (expected.join('|') !== actual.join('|')) mismatches.push({ key, expected, actual });
    }
    expect(mismatches).toEqual([]);
  });

  it('shows Russian download, access and generation controls with real values', async () => {
    const i18n = await createI18n('ru');
    expect(i18n.t('settings.huggingFaceTokenInputLabel')).toBe('Токен доступа');
    expect(i18n.t('tts.openModels')).toContain('кодек');
    expect(i18n.t('tts.errors.codec_incompatible')).toMatch(/кодек/iu);
    expect(i18n.t('chat.modelControls.runtimeLoadedValue', { contextSize: 4096, gpuLayers: 8 }))
      .toMatch(/4096.*слоёв на GPU.*8/);
    expect(i18n.t('comparison.states.cancelling')).toMatch(/останавлив/iu);
  });

  it('places the download unit before the size, including unavailable sizes', async () => {
    for (const lng of ['ru', 'en'] as const) {
      const i18n = await createI18n(lng);
      for (const bytes of [0, 1, 2, 4, 1024, i18n.t('resources.unknownSize')]) {
        const message = i18n.t('resources.downloadBytes', { bytes });
        expect(message).toContain(lng === 'ru' ? 'байт' : 'bytes');
        expect(message.endsWith(String(bytes))).toBe(true);
      }
    }
  });

  it('uses the genitive after the Russian upper bound on draft token counts', async () => {
    const i18n = await createI18n('ru');
    for (const count of [1, 2, 5, 11, 21, 22]) {
      const ending = count === 1 || count === 21 ? 'чернового токена' : 'черновых токенов';
      expect(i18n.t('models.mtp.maxDraftTokens', { count })).toBe(`До ${count} ${ending}`);
    }
  });

  it('covers all multimodal readiness explanation keys in both locales', () => {
    const en = loadJson(path.resolve(__dirname, '../../src/i18n/locales/en.json'));
    const ru = loadJson(path.resolve(__dirname, '../../src/i18n/locales/ru.json'));
    const readinessKeys = [
      'chat.visionReadiness.ready',
      'chat.visionReadiness.textOnly',
      'chat.visionReadiness.missingProjector',
      'chat.visionReadiness.ambiguousProjector',
      'chat.visionReadiness.projectorDownloading',
      'chat.visionReadiness.initializing',
      'chat.visionReadiness.failed',
      'chat.visionReadiness.noModel',
      'chat.visionReadiness.editingMessage',
      'chat.visionReadiness.unsupported',
    ];

    for (const readinessKey of readinessKeys) {
      expect(typeof getNestedValue(en, readinessKey)).toBe('string');
      expect(typeof getNestedValue(ru, readinessKey)).toBe('string');
    }
  });

  it('resolves multimodal attachment and projector copy through real i18n lookups', async () => {
    for (const language of ['en', 'ru'] as const) {
      const i18n = await createI18n(language);
      const tooLargeReason = i18n.t('chat.attachments.tooLarge');
      const lookupCases = [
        {
          key: 'chat.attachments.attachImageAccessibilityLabel',
        },
        {
          key: 'chat.attachments.limitReached',
          options: { count: 4 },
          expectedFragments: ['4'],
        },
        {
          key: 'chat.attachments.preparingImage',
        },
        {
          key: 'chat.attachments.copyFailed',
        },
        {
          key: 'chat.attachments.mixedFailures',
        },
        {
          key: 'chat.attachments.mediaRuntimeUnavailable',
        },
        {
          key: 'chat.attachments.failedPreviewIndexedAccessibilityLabel',
          options: { index: 1, count: 2, reason: tooLargeReason },
          expectedFragments: ['1', '2', tooLargeReason],
        },
        {
          key: 'chat.visionReadiness.missingProjector',
        },
        {
          key: 'chat.visionReadiness.ambiguousProjector',
        },
        {
          key: 'chat.visionReadiness.projectorDownloading',
        },
        {
          key: 'chat.visionReadiness.failed',
        },
        {
          key: 'chat.visionReadiness.unsupported',
        },
        {
          key: 'models.multimodal.projectorChoiceTitle',
        },
        {
          key: 'models.multimodal.projectorChoiceRequiredMessage',
        },
        {
          key: 'models.multimodal.projectorChoiceItemAccessibilityLabel',
          options: { modelName: 'Model', title: 'Projector - 1 MB', fileName: 'mmproj.gguf' },
          expectedFragments: ['Model', 'Projector - 1 MB', 'mmproj.gguf'],
        },
        {
          key: 'models.multimodal.projectorStatusReadyDescription',
        },
        ...['Available', 'Missing', 'Ambiguous', 'Queued', 'Paused', 'Downloading', 'Failed', 'Ready'].map(status => ({
          key: `models.multimodal.projectorStatus${status}Title`,
          options: { media: 'TEST_MEDIA' },
          expectedFragments: ['TEST_MEDIA'],
        })),
      ];

      for (const { key, options, expectedFragments = [] } of lookupCases) {
        const value = i18n.t(key, options);

        expect(value).not.toBe(key);
        expect(value).not.toContain('{{');
        for (const expectedFragment of expectedFragments) {
          expect(value).toContain(expectedFragment);
        }
      }
    }
  });
});
