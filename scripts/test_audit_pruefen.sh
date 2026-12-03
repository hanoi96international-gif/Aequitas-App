#!/usr/bin/env bash
# Tests fuer audit_pruefen.sh: die Gutfaelle und jeder Weg, das Tor fuer
# hohe und kritische Meldungen zu umgehen oder mit einem kaputten Bericht
# durchzukommen.
set -euo pipefail
cd "$(dirname "$0")"
t="$(mktemp -d)"
trap 'rm -rf "$t"' EXIT
ok=0; schlecht=0
HEUTE=2026-12-03
TAR1="GHSA-25mm-r35j-6hgm"; TAR2="GHSA-3wwj-8j6r-q339"; WS="GHSA-37g9-w4hg-h9qr"
GRUND="Nur beim Bauen, nicht in der App. Abhilfe: Expo SDK heben."

# Eine Meldung, wie npm audit --json sie unter "via" fuehrt.
m() { printf '{"name":"%s","url":"https://github.com/advisories/%s","severity":"%s"}' "$1" "$2" "$3"; }

# Bericht aus einer JSON-Liste von Meldungen, gebaut wie von npm: je Paket
# die hoechste bekannte Stufe seiner Meldungen (sonst info), und metadata
# zaehlt die Pakete je Stufe.
bericht() {
  jq -n --argjson m "$1" '
    def rang: {info: 0, low: 1, moderate: 2, high: 3, critical: 4}[.] // -1;
    ($m | group_by(.name) | map({key: .[0].name, value: {name: .[0].name,
       severity: (map(.severity) | max_by(rang) | if rang < 0 then "info" else . end),
       via: .}}) | from_entries) as $v
    | {auditReportVersion: 2, vulnerabilities: $v,
       metadata: {vulnerabilities: ({info: 0, low: 0, moderate: 0, high: 0, critical: 0}
         + ([$v[] | .severity] | group_by(.) | map({key: .[0], value: length}) | from_entries)
         + {total: ($v | length)})}}
  ' > "$t/bericht.json"
}
# Aendert den zuletzt gebauten Bericht mit einem jq-Ausdruck.
aendere() { jq "$1" "$t/bericht.json" > "$t/b2"; mv "$t/b2" "$t/bericht.json"; }
ausnahmen() { printf '%s' "$1" > "$t/ausnahmen.json"; }
aus() { # paket bis kennung...
  local p="$1" b="$2"; shift 2
  jq -n --arg p "$p" --arg b "$b" --arg g "$GRUND" '{($p): {bis: $b, grund: $g, ghsa: $ARGS.positional}}' --args "$@" > "$t/ausnahmen.json"
}

soll() { # erwartung beschreibung [heute]
  if bash ./audit_pruefen.sh "$t/bericht.json" "$t/ausnahmen.json" "${3:-$HEUTE}" >/dev/null 2>&1; then ist=an; else ist=ab; fi
  if [ "$ist" = "$1" ]; then ok=$((ok + 1)); else echo "FALSCH: $2 (erwartet $1, war $ist)"; schlecht=$((schlecht + 1)); fi
}

# Gutfaelle
bericht '[]'; ausnahmen '{}'; soll an "keine Meldung"
bericht "[$(m fflate GHSA-px8p-9vwx-vf98 moderate),$(m node-forge GHSA-w73w-hhm4-q25p low)]"; ausnahmen '{}'; soll an "nur mittel und niedrig"
bericht "[$(m tar $TAR1 high)]"; aus tar 2027-03-01 "$TAR1"; soll an "hoch mit Ausnahme"
bericht "[$(m tar $TAR1 high),$(m tar $TAR2 high)]"; aus tar 2027-03-01 "$TAR1" "$TAR2"; soll an "zwei Meldungen, beide mit Ausnahme"
bericht "[$(m tar $TAR1 high)]"; aus tar "$HEUTE" "$TAR1"; soll an "Ausnahme am letzten Tag"
bericht "[$(m tar $TAR1 high)]"; aus tar 2027-06-04 "$TAR1"; soll an "Ausnahme genau 183 Tage"
bericht '[]'; aus tar 2027-03-01 "$TAR1"; soll an "Ausnahme ohne Meldung (nur Hinweis)"
bericht "[$(m @expo/cli $TAR1 high)]"; aus @expo/cli 2027-03-01 "$TAR1"; soll an "Paket mit Scope und Ausnahme"
bericht "[$(m tar $TAR1 high),$(m tar $TAR2 moderate)]"; aus tar 2027-03-01 "$TAR1"; soll an "mittlere Meldung im selben Paket braucht keine Ausnahme"

# Hohe und kritische Meldungen
bericht "[$(m ws $WS high)]"; ausnahmen '{}'; soll ab "hoch ohne Ausnahme"
bericht "[$(m tar $TAR1 high),$(m ws $WS high)]"; aus tar 2027-03-01 "$TAR1"; soll ab "eine von zwei hohen ohne Ausnahme"
bericht "[$(m tar $TAR1 critical)]"; aus tar 2027-03-01 "$TAR1"; soll ab "kritisch trotz Ausnahme"
bericht "[$(m tar $TAR1 high)]"; aus tar 2026-12-02 "$TAR1"; soll ab "Ausnahme abgelaufen"
bericht "[$(m ws $TAR1 high)]"; aus tar 2027-03-01 "$TAR1"; soll ab "Kennung passt, Paket nicht"
bericht "[$(m tar $TAR2 high)]"; aus tar 2027-03-01 "$TAR1"; soll ab "Paket passt, Kennung nicht"
bericht "[$(m tar $TAR1 severe)]"; aus tar 2027-03-01 "$TAR1"; soll ab "unbekannte Stufe"
bericht '[{"name":"tar","url":"https://example.org/x","severity":"high"}]'; aus tar 2027-03-01 "$TAR1"; soll ab "hoch ohne GHSA-Adresse"
bericht "[{\"name\":\"tar\",\"url\":\"https://evil.example/$TAR1\",\"severity\":\"high\"}]"; aus tar 2027-03-01 "$TAR1"; soll ab "Kennung hinter fremder Adresse"
bericht "[{\"name\":\"evil\\ntar\",\"url\":\"https://github.com/advisories/$TAR1\",\"severity\":\"high\"}]"; aus tar 2027-03-01 "$TAR1"; soll ab "Paketname mit Zeilenumbruch"
bericht "[$(m tar $TAR1 high)]"; aendere '.vulnerabilities.tar.via[0] |= del(.name)'
aus tar 2027-03-01 "$TAR1"; soll ab "Meldung ohne Paketname"
ausnahmen "{\"?\":{\"bis\":\"2027-03-01\",\"grund\":\"$GRUND\",\"ghsa\":[\"$TAR1\"]}}"; soll ab "Meldung ohne Paketname, Ausnahme fuer ?"
ausnahmen '{}'
bericht "[$(m tar $TAR1 moderate)]"; aendere '.vulnerabilities.tar.via[0] |= del(.name)'; soll ab "Meldung ohne Paketname (mittel)"
bericht "[$(m tar $TAR1 moderate)]"; aendere '.vulnerabilities.tar.via[0].name = "../tar"'; soll ab "Meldung mit ungueltigem Paketnamen (mittel)"
bericht "[$(m tar $TAR1 high)]"; aendere '.vulnerabilities.tar.severity = "severe" | .metadata.vulnerabilities.high = 0'
aus tar 2027-03-01 "$TAR1"; soll ab "Paket mit unbekannter Stufe"

# Ausnahmedatei
bericht "[$(m tar $TAR1 high)]"
aus tar 2027-06-05 "$TAR1"; soll ab "Ausnahme laenger als 183 Tage"
aus tar 2027-02-30 "$TAR1"; soll ab "Datum gibt es nicht"
aus tar 01.03.2027 "$TAR1"; soll ab "Datum falsch geformt"
ausnahmen "{\"tar\":{\"bis\":\"2027-03-01\",\"ghsa\":[\"$TAR1\"]}}"; soll ab "Grund fehlt"
ausnahmen "{\"tar\":{\"bis\":\"2027-03-01\",\"grund\":\"kurz\",\"ghsa\":[\"$TAR1\"]}}"; soll ab "Grund zu kurz"
ausnahmen "{\"tar\":{\"bis\":\"2027-03-01\",\"grund\":\"$GRUND\",\"ghsa\":[\"$TAR1\"],\"stufe\":\"kritisch\"}}"; soll ab "zusaetzliches Feld"
ausnahmen "{\"tar\":{\"bis\":\"2027-03-01\",\"grund\":\"$GRUND\",\"ghsa\":[]}}"; soll ab "leere Kennungsliste"
ausnahmen "{\"tar\":{\"bis\":\"2027-03-01\",\"grund\":\"$GRUND\",\"ghsa\":[\"*\"]}}"; soll ab "Platzhalter statt Kennung"
ausnahmen '[]'; soll ab "Ausnahmen keine Tabelle"
ausnahmen ''; soll ab "Ausnahmen leer"
# Schluessel, die kein npm-Paketname sind (ohne Meldung, damit nur der
# Schluessel abbricht)
bericht '[]'
ausnahmen "{\"?\":{\"bis\":\"2027-03-01\",\"grund\":\"$GRUND\",\"ghsa\":[\"$TAR1\"]}}"; soll ab "Platzhalter ? statt Paketname"
ausnahmen "{\"*\":{\"bis\":\"2027-03-01\",\"grund\":\"$GRUND\",\"ghsa\":[\"$TAR1\"]}}"; soll ab "Platzhalter * statt Paketname"
ausnahmen "{\".tar\":{\"bis\":\"2027-03-01\",\"grund\":\"$GRUND\",\"ghsa\":[\"$TAR1\"]}}"; soll ab "Paketname mit Punkt am Anfang"
aus "$(printf 'a%.0s' $(seq 214))" 2027-03-01 "$TAR1"; soll an "Paketname mit 214 Zeichen"
aus "$(printf 'a%.0s' $(seq 215))" 2027-03-01 "$TAR1"; soll ab "Paketname mit 215 Zeichen"

# Kaputter Bericht
ausnahmen '{}'
printf '{"error":{"code":"ENOAUDIT","summary":"x"}}' > "$t/bericht.json"; soll ab "npm meldet Fehler"
bericht '[]'; jq '. + {error: {code: "ENOAUDIT"}}' "$t/bericht.json" > "$t/b2"; mv "$t/b2" "$t/bericht.json"; soll ab "Bericht mit Fehlerfeld"
: > "$t/bericht.json"; soll ab "Bericht leer"
echo 'kein json' > "$t/bericht.json"; soll ab "Bericht kein JSON"
echo '{"auditReportVersion":1,"advisories":{}}' > "$t/bericht.json"; soll ab "alte Berichtsform"
bericht '[]'; cat "$t/bericht.json" "$t/bericht.json" > "$t/b2"; mv "$t/b2" "$t/bericht.json"; soll ab "zwei JSON-Werte"
jq -n '{auditReportVersion: 2, vulnerabilities: {ethers: {name: "ethers", severity: "high", via: ["ws"]}}, metadata: {vulnerabilities: {high: 1, critical: 0}}}' > "$t/bericht.json"
soll ab "Zaehlung hoch ohne Meldung"
aus tar 2027-03-01 "$TAR1"
bericht "[$(m tar $TAR1 high)]"; aendere '.metadata.vulnerabilities.high = 2'; soll ab "Zaehlung hoeher als die Paketliste"
bericht "[$(m tar $TAR1 high)]"; aendere '.vulnerabilities.ws = {name: "ws", severity: "high", via: ["tar"]}'; soll ab "Zaehlung niedriger als die Paketliste"
bericht "[$(m tar $TAR1 high)]"; aendere '.metadata.vulnerabilities |= del(.critical)'; soll ab "Zaehlung kritisch fehlt"
bericht "[$(m tar $TAR1 high)]"; aendere '.metadata.vulnerabilities.critical = 1'; soll ab "Zaehlung kritisch hoeher als die Paketliste"
ausnahmen '{}'
jq -n '{auditReportVersion: 2, vulnerabilities: {x: {name: "x", severity: "moderate", via: "ws"}}, metadata: {vulnerabilities: {high: 0, critical: 0}}}' > "$t/bericht.json"
soll ab "via keine Liste"
jq -n '{auditReportVersion: 2, vulnerabilities: {}, metadata: {vulnerabilities: {high: "1", critical: 0}}}' > "$t/bericht.json"
soll ab "Zaehlung kein Zahlwert"
{ printf '{"auditReportVersion":2,"vulnerabilities":{},"metadata":{"vulnerabilities":{"high":0,"critical":0}},"x":"'
  head -c 20000000 /dev/zero | tr '\0' a; printf '"}'; } > "$t/bericht.json"
soll ab "gueltiger Bericht groesser als 20 MB"
rm -f "$t/bericht.json"; soll ab "Bericht fehlt"

# Aufruf
bericht '[]'; ausnahmen '{}'
soll ab "heute kein Datum" 2026-13-01
if bash ./audit_pruefen.sh "$t/bericht.json" >/dev/null 2>&1; then echo "FALSCH: zu wenige Argumente angenommen"; schlecht=$((schlecht + 1)); else ok=$((ok + 1)); fi

echo "audit_pruefen: $ok richtig, $schlecht falsch"
[ "$schlecht" = 0 ]
