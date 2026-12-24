/**
 * A chart's tooltip and legend say what a series is: every plotted series has
 * a name in the panel's language, or its page draws the tooltip itself. The
 * key of the data ("value", "avgPosition") is no word for anybody.
 *
 * @vitest-environment node
 */
import { globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('every series of a chart has its name', () => {
  const files = globSync('src/{pages,components,features}/**/*.tsx').filter((f) => /from 'recharts'/.test(readFileSync(f, 'utf8')));
  expect(files.length).toBeGreaterThan(5);
  const nameless = files.flatMap((file) => {
    const source = readFileSync(file, 'utf8');
    if (/<\w*Tooltip content=\{</.test(source)) return [];
    return [...source.matchAll(/<(?:Area|Bar|Line)\s[\s\S]*?\/?>/g)]
      .filter(([tag]) => /dataKey=/.test(tag) && !/\bname=/.test(tag))
      .map(([tag]) => `${file}: ${tag.slice(0, 80)}`);
  });
  expect(nameless).toEqual([]);
});
