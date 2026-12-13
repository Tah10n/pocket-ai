import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const APP_ROOT = path.resolve(__dirname, '../..');
const SOURCE_ROOTS = ['app', 'src'].map((segment) => path.join(APP_ROOT, segment));

function collectSourceFiles(root: string): string[] {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      return collectSourceFiles(absolutePath);
    }

    return /\.(?:ts|tsx)$/.test(entry.name) ? [absolutePath] : [];
  });
}

function relativePath(filePath: string) {
  return path.relative(APP_ROOT, filePath).replaceAll('\\', '/');
}

function findMatches(
  files: readonly string[],
  pattern: RegExp,
) {
  return files.flatMap((filePath) => {
    const source = fs.readFileSync(filePath, 'utf8');
    return pattern.test(source) ? [relativePath(filePath)] : [];
  });
}

function missingTextForegrounds(filePath: string) {
  if (!filePath.endsWith('.tsx')) return [];
  const source = fs.readFileSync(filePath, 'utf8');
  if (!source.includes('<Text')) return [];

  const file = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest);
  const missing: string[] = [];
  function visit(node: ts.Node, nested = false) {
    const opening = ts.isJsxElement(node) ? node.openingElement
      : ts.isJsxSelfClosingElement(node) ? node : undefined;
    const isText = opening?.tagName.getText(file) === 'Text';
    if (isText) {
      const props = new Map(opening.attributes.properties.filter(ts.isJsxAttribute)
        .map(attr => [attr.name.getText(file), attr.initializer?.getText(file)]));
      const classes = props.get('className') ?? '';
      const hasRole = (key: string) => props.has(key) && !/\b(?:null|undefined)\b/.test(props.get(key) ?? '');
      const explicitColor = /\bcolor\s*:\s*(?!undefined\b|null\b)\S/.test(props.get('style') ?? '');
      // Visible standalone labels cannot inherit a color from a parent Text.
      const needsColor = !nested && !hasRole('textRole') && !explicitColor && !/\bsr-only\b/.test(classes);
      if (!hasRole('colorRole') && (needsColor || classes.includes('composeTextRole'))) {
        missing.push(`${relativePath(filePath)}:${file.getLineAndCharacterOfPosition(opening.getStart(file)).line + 1}`);
      }
    }
    ts.forEachChild(node, child => visit(child, nested || isText));
  }
  visit(file);
  return missing;
}

describe('theme and material architecture boundaries', () => {
  const sourceFiles = SOURCE_ROOTS.flatMap(collectSourceFiles);

  it('does not reintroduce the removed global appearance discriminator or glass helpers', () => {
    const forbidden = /\b(?:surfaceKind|ThemeAppearance|getThemeAppearance|getThemeActionContentClassName|GlassSpecular|TabBarGlassBackground|getGlassCornerRadiusStyle|getGlassSurfaceFrameStyle|forceNativeAndroidBlur)\b/;

    expect(findMatches(sourceFiles, forbidden)).toEqual([]);
  });

  it('keeps generic app UI free from theme-id branching', () => {
    const genericUiFiles = sourceFiles.filter((filePath) => (
      /[\\/](?:app|components|ui)[\\/]/.test(filePath)
    ));
    const themeIdBranch = /(?:themeId|resolvedTheme\.id)\s*(?:===|!==|==|!=)/;

    expect(findMatches(genericUiFiles, themeIdBranch)).toEqual([]);
  });

  it('keeps foreground paint behind semantic roles instead of palette-class parsing', () => {
    const rawForegroundClass = /(?:dark:)?text-(?:typography|primary|success|warning|error|info)-\d+/;
    expect(findMatches(sourceFiles, rawForegroundClass)).toEqual([]);
  });

  it('keeps visible text from falling back to the platform foreground in dark mode', () => {
    expect(sourceFiles.flatMap(missingTextForegrounds)).toEqual([]);
  });

  it('keeps raw live-effect imports inside the renderer and target-ownership boundary', () => {
    const effectFiles = sourceFiles.filter((filePath) => (
      /\b(?:BlurView|BlurTargetView|GlassView|expo-blur|expo-glass-effect)\b/.test(
        fs.readFileSync(filePath, 'utf8'),
      )
    ));

    expect(effectFiles.map(relativePath).sort()).toEqual([
      'src/components/ui/ScreenShell.tsx',
      'src/design-system/materials/EffectSurface.tsx',
      'src/design-system/materials/MaterialEnvironmentProvider.tsx',
    ]);
  });

  it('keeps representative content surfaces dense and free from live effects', () => {
    const denseContentFiles = [
      'src/components/ui/ChatMessageBubble.tsx',
      'src/components/ui/ProgressBar.tsx',
      'src/design-system/materials/Surface.tsx',
    ].map((filePath) => path.join(APP_ROOT, filePath));

    expect(findMatches(denseContentFiles, /\b(?:BlurView|BlurTargetView|GlassView)\b/)).toEqual([]);
  });
});
