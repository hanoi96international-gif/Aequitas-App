#!/usr/bin/env bash
# Tor fuer npm audit (ci.yml). Bricht ab, wenn eine Laufzeit-Abhaengigkeit
# eine hohe oder kritische Meldung hat, die nicht als befristete Ausnahme in
# der Ausnahmedatei steht. Es schliesst ab (fail-closed):
#
#   - Eine kritische Meldung bricht immer ab, auch mit Ausnahme.
#   - Eine Ausnahme gilt nur fuer genau dieses Paket und diese GHSA-Kennung,
#     bis einschliesslich ihres Datums. Das Datum liegt hoechstens 183 Tage
#     nach heute.
#   - Ein Bericht, der nicht wie ein Bericht von `npm audit --json` aussieht
#     (Fehler, leer, kein JSON, Felder fehlen, unbekannte Stufe, Meldung ohne
#     gueltigen Paketnamen), bricht ab. Die Zahl hoher und kritischer Pakete
#     in metadata muss genau zur Paketliste passen; so zaehlt npm sie.
#   - Eine abgelaufene oder falsch geformte Ausnahme bricht ab. Ihr Schluessel
#     muss ein gueltiger npm-Paketname sein.
#
# Eine Ausnahme, die keine Meldung mehr trifft, nennt das Skript als Hinweis.
# Sie gehoert dann aus der Datei.
#
# Form der Ausnahmedatei, je Paket genau diese drei Felder:
#   { "tar": { "bis": "JJJJ-MM-TT", "grund": "...", "ghsa": ["GHSA-..."] } }
#
# Aufruf: audit_pruefen.sh BERICHT.json AUSNAHMEN.json [HEUTE]
#   BERICHT.json = Ausgabe von npm audit --omit=dev --json
#   HEUTE        = Datum JJJJ-MM-TT, nur fuer Tests; sonst das Datum in UTC
set -euo pipefail

fehler() { echo "::error title=npm audit::$1"; exit 1; }

[ "$#" -eq 2 ] || [ "$#" -eq 3 ] || fehler "Aufruf: BERICHT.json AUSNAHMEN.json [HEUTE]"
bericht="$1"; ausnahmen="$2"; heute="${3:-$(date -u +%F)}"

# Ein Datum gilt nur, wenn date es genau so zurueckgibt (kein 2027-02-30).
datum_ok() {
  [[ "$1" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] && [ "$(date -u -d "$1" +%F 2>/dev/null)" = "$1" ]
}
datum_ok "$heute" || fehler "Datum $heute ist kein gueltiges JJJJ-MM-TT"
grenze="$(date -u -d "$heute + 183 days" +%F)"

for f in "$bericht" "$ausnahmen"; do
  [ -f "$f" ] || fehler "$f fehlt"
  [ "$(wc -c < "$f")" -le 20000000 ] || fehler "$f ist groesser als 20 MB"
  [ "$(jq -s length "$f" 2>/dev/null)" = 1 ] || fehler "$f ist nicht genau ein JSON-Wert"
done

# Paketname wie bei npm: optional @scope/, dann Buchstaben, Ziffern und
# . _ ~ -, nicht mit . oder _ am Anfang, hoechstens 214 Zeichen.
NAME='^(@[A-Za-z0-9~-][A-Za-z0-9._~-]*/)?[A-Za-z0-9~-][A-Za-z0-9._~-]*$'
PAKETNAME='def paketname: type == "string" and length <= 214 and test($name);'

# Jedes Paket hat eine bekannte Stufe und eine Liste "via". Darin steht ein
# anderes Paket (Zeichenkette) oder eine Meldung (Objekt) mit gueltigem
# Paketnamen. npm zaehlt je Paket seine Stufe; die Zahlen fuer hoch und
# kritisch muessen also genau stimmen.
jq -e --arg name "$NAME" "$PAKETNAME"'
  def gezaehlt($s): [.vulnerabilities[] | select(.severity == $s)] | length;
  type == "object"
  and (has("error") | not)
  and .auditReportVersion == 2
  and (.vulnerabilities | type == "object")
  and all(.vulnerabilities[];
    type == "object"
    and (.severity | IN("info", "low", "moderate", "high", "critical"))
    and (.via | type == "array")
    and all(.via[]; type == "string" or (type == "object" and (.name | paketname))))
  and (.metadata.vulnerabilities | type == "object")
  and .metadata.vulnerabilities.high == gezaehlt("high")
  and .metadata.vulnerabilities.critical == gezaehlt("critical")
' "$bericht" >/dev/null || fehler "$bericht ist kein Bericht von npm audit --json (Version 2)"

GHSA='^GHSA(-[0-9a-z]{4}){3}$'
jq -e --arg re "$GHSA" --arg name "$NAME" "$PAKETNAME"'
  type == "object"
  and all(keys[]; paketname)
  and all(.[];
    type == "object"
    and (keys == ["bis", "ghsa", "grund"])
    and (.bis | type == "string")
    and (.grund | type == "string" and length >= 20)
    and (.ghsa | type == "array" and length > 0 and all(.[]; type == "string" and test($re))))
' "$ausnahmen" >/dev/null || fehler "$ausnahmen ist falsch geformt (je npm-Paketname genau bis, ghsa, grund)"

while IFS=$'\t' read -r paket bis; do
  if ! datum_ok "$bis"; then fehler "Ausnahme $paket: $bis ist kein gueltiges JJJJ-MM-TT"; fi
  if [[ "$bis" < "$heute" ]]; then fehler "Ausnahme $paket ist am $bis abgelaufen"; fi
  if [[ "$bis" > "$grenze" ]]; then fehler "Ausnahme $paket gilt bis $bis, laenger als 183 Tage"; fi
done < <(jq -r 'to_entries[] | [.key, .value.bis] | @tsv' "$ausnahmen")

# Jede Meldung einmal: Paket, GHSA-Kennung ("?" ohne GHSA-Adresse), Stufe.
# Ein "?" trifft nie eine Ausnahme: Kennungen dort muessen GHSA-Form haben.
funde="$(jq -r --arg re "$GHSA" '
  [.vulnerabilities[].via[] | select(type == "object")
   | [ .name,
       ((.url // "" | tostring | ltrimstr("https://github.com/advisories/") | select(test($re))) // "?"),
       (.severity // "?" | tostring) ]]
  | unique[] | @tsv' "$bericht")"

# Zaehlt npm ein Paket als hoch oder kritisch, muss auch eine Meldung so
# eingestuft sein. Sonst ist der Bericht anders gebaut als erwartet.
hoch_gezaehlt="$(jq '.metadata.vulnerabilities.high + .metadata.vulnerabilities.critical' "$bericht")"
if [ "$hoch_gezaehlt" != 0 ] && ! grep -qE $'\t(high|critical)$' <<< "$funde"; then
  fehler "Bericht zaehlt $hoch_gezaehlt hohe oder kritische Pakete, nennt aber keine solche Meldung"
fi

schlecht=0
getroffen=""
while IFS=$'\t' read -r paket id stufe; do
  [ -n "$paket$id$stufe" ] || continue
  case "$stufe" in
    info|low|moderate) continue ;;
    high) ;;
    critical)
      echo "::error title=npm audit::$paket $id ist kritisch (keine Ausnahme moeglich)"
      schlecht=1; continue ;;
    *)
      echo "::error title=npm audit::$paket $id hat die unbekannte Stufe $stufe"
      schlecht=1; continue ;;
  esac
  if jq -e --arg p "$paket" --arg id "$id" '(.[$p].ghsa // []) | any(.[]; . == $id)' "$ausnahmen" >/dev/null; then
    echo "Ausnahme bis $(jq -r --arg p "$paket" '.[$p].bis' "$ausnahmen"): $paket $id (hoch)"
    getroffen+="$paket $id"$'\n'
  else
    echo "::error title=npm audit::$paket $id ist hoch und steht nicht in $ausnahmen"
    schlecht=1
  fi
done <<< "$funde"

while read -r paket id; do
  if ! grep -qxF "$paket $id" <<< "$getroffen"; then
    echo "::notice title=npm audit::Ausnahme $paket $id trifft keine Meldung mehr; bitte aus $ausnahmen entfernen"
  fi
done < <(jq -r 'to_entries[] | .key as $p | .value.ghsa[] | "\($p) \(.)"' "$ausnahmen")

[ "$schlecht" = 0 ] || exit 1
echo "npm audit: keine hohe oder kritische Meldung ohne gueltige Ausnahme"
