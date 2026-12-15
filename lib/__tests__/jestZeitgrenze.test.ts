/**
 * OFFEN Nr. 151: die Zeitgrenze je Test aus jest.config.js gilt.
 *
 * Jests Vorgabe von 5 s griff nur, wenn die Ereignisschleife frei wurde. Ein
 * Test, der laenger als 5 s ohne Pause rechnet, bestand; wartete er danach
 * auf einen Timer, feuerte dort Jests Zeitgeber, und er scheiterte. Dieser
 * Test rechnet 5,5 s (nach der Uhr, also unabhaengig von der Last) und wartet
 * dann auf einen Timer. Mit der Vorgabe von 5 s scheitert er, mit der
 * Grenze aus jest.config.js besteht er.
 */
import jestKonfig from '../../jest.config';

test('Nr. 151: die Zeitgrenze steht in jest.config.js', () => {
  expect(jestKonfig.testTimeout).toBe(120_000);
});

test('Nr. 151: über 5 s rechnen und danach auf einen Timer warten scheitert nicht an der Zeitgrenze', async () => {
  const bis = Date.now() + 5_500;
  let runden = 0;
  while (Date.now() < bis) runden++;
  await new Promise((fertig) => setTimeout(fertig, 10));
  expect(runden).toBeGreaterThan(0);
});
