// Ein Datum (Sekunden seit 1970) in der Schreibweise der Sprache, Tag, Monat und Jahr.
export function datum(s: number, lang: string): string {
  return new Date(s * 1000).toLocaleDateString(lang, { day: '2-digit', month: '2-digit', year: 'numeric' });
}
