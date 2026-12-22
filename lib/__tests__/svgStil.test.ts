// react-native-svg/css waehlt mit css-select, und das laedt domutils. Das steht
// ueber overrides in package.json auf einer Fassung mit behobenen Meldungen
// (GHSA-42h4-gpjh-8xhf), die css-select selbst so nicht verlangt. Der QR-Code
// zum Verbinden einer Wallet laedt diese Datei mit.
import { inlineStyles } from 'react-native-svg/css';
import { parse } from 'react-native-svg';

test('ein Stil im SVG erreicht die Elemente, die seine Regel nennt', () => {
  const svg = parse(
    '<svg><style>.a{fill:red} g > rect{stroke:blue} g{opacity:0.5}</style><g><rect class="a"/><circle/></g><rect/></svg>',
    inlineStyles,
  ) as any;
  const stile = (knoten: any): unknown[] => [knoten.props.style ?? null, ...(knoten.props.children ?? []).filter((k: any) => k?.props).flatMap(stile)];
  expect(svg.children.filter((k: any) => k?.props).flatMap(stile)).toEqual([
    null, // <style>
    { opacity: '0.5' },
    { fill: 'red', stroke: 'blue' },
    null,
    null,
  ]);
});
