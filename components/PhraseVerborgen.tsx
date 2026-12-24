// Steht neben jeder Phrase und jedem Wiederherstellungscode, den eine Seite zeigt
// oder annimmt. Solange eines davon zu sehen ist, bleibt der Bildschirm
// vertraulich (modules/phrasen-schutz).
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { verbergen } from 'phrasen-schutz';

let offen = 0;

// Gelingt es nicht, zeigt die Seite das Geheimnis trotzdem: Ohne es zu sehen,
// kann die Person es nicht aufschreiben.
const stelle = (an: boolean) => {
  if (Platform.OS !== 'web') verbergen(an).catch(() => {});
};

export default function PhraseVerborgen() {
  useEffect(() => {
    if (++offen === 1) stelle(true);
    return () => {
      if (--offen === 0) stelle(false);
    };
  }, []);
  return null;
}
