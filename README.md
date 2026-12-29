# Kalkulator ROI automatyzacji paletyzacji (Silnik B — pilotaż)

Lokalna aplikacja webowa do oceny opłacalności i finansowania automatyzacji paletyzacji w polskich zakładach produkcyjnych. Interfejs i dokumentacja w języku polskim; formatowanie liczb zgodne z `pl-PL`.

![Zrzut ekranu kalkulatora](docs/screenshot-demo.png)

## Uruchomienie

```bash
python3 server.py --port 8792
```

Następnie otwórz w przeglądarce: [http://127.0.0.1:8792](http://127.0.0.1:8792)

Aplikacja jest też zwykłą stroną statyczną: `index.html` w katalogu głównym oraz pliki `web/`, `engine/` i `config.json` mogą być serwowane bez Pythona.

Wymagania: Python 3 (biblioteka standardowa) oraz Node.js do testów logiki (`node --test`).

## Struktura katalogów

| Ścieżka | Opis |
|--------|------|
| `engine/calculator.js` | Moduł obliczeniowy (UMD: `RoiEngine` w przeglądarce, `require` w Node), bez DOM |
| `config.json` | Domyślne założenia, scenariusze, teksty stopki |
| `web/` | `index.html`, `styles.css`, `app.js` — interfejs użytkownika |
| `server.py` | Serwer plików statycznych (bez listowania katalogów, ochrona przed `..`) |
| `tests/` | Testy Node i Pythona |
| `docs/` | Materiały dokumentacyjne (np. zrzut ekranu) |
| `LICENSE` | Licencja MIT |

## Wejścia modelu

- **Organizacja pracy:** liczba zmian (1–3), operatorzy na zmianę, pełny miesięczny koszt etatu (koszt pracodawcy), dni robocze w roku.
- **Inwestycja:** CAPEX netto, roczny koszt serwisu i energii.
- **Finansowanie:** gotówka lub leasing finansowy (wpłata własna %, okres **1–60 miesięcy** — zgodnie z pięcioletnim horyzontem analizy, roczny koszt finansowania %, wykup %).
- **Korzyści:** opcjonalne ukryte koszty pracy; suwak dodatkowego zysku rocznego (wydajność i braki).
- **Podatek:** stawka CIT, udział kosztu kwalifikowanego, amortyzacja liniowa rocznie oraz opcjonalna ulga na robotyzację (50% KUP orientacyjnie) — patrz sekcja „Ulga na robotyzację”.
- **Limity wejść:** CAPEX, serwis i energia oraz dodatkowy zysk — do 1 000 000 000 zł; koszt etatu do 1 000 000 zł/mies.; operatorzy na zmianę do 1000; koszt finansowania do 100%. Chronią przed przepełnieniem i utratą precyzji.

## Ulga na robotyzację

- Domyślnie **wyłączona** (ostrożny wariant bazowy); włączasz ją przełącznikiem „Ulga na robotyzację”.
- Po włączeniu pojawiają się pola **Miesiąc rozpoczęcia inwestycji** (`investmentStartMonth`, 1–12) i **Rok rozpoczęcia inwestycji** (`investmentStartYear`, domyślnie styczeń 2027, wartości z `config.json`).
- Ulga jest naliczana miesięcznie od miesiąca startu **tylko do grudnia 2036 r. włącznie**. Ustawa z 22 października 2026 r. (Dz.U. 2026 poz. 1541) przedłużyła ulgę na koszty poniesione do końca 2036 r. (w CIT — do końca roku podatkowego rozpoczętego w 2036 r.); model to upraszcza do granicy miesięcznej.
- Liczba miesięcy, za które naliczono ulgę (0–60), jest widoczna w interfejsie, w podsumowaniu założeń na wydruku i w eksporcie CSV.
- **Wyniki są orientacyjne.** Możliwość skorzystania z ulgi, termin i kwalifikację kosztów zawsze potwierdź z księgowością lub doradcą podatkowym; kalkulator nie jest doradztwem podatkowym.
- Przepływ pieniężny (wpływy i wypływy, w tym całe raty leasingu) to co innego niż wynik księgowy (amortyzacja i odsetki jako koszt, bez spłaty kapitału); ulga wpływa na oba, ale w praktyce jest rozliczana w zeznaniu rocznym, a model rozkłada ją miesięcznie.

## Precyzja obliczeń

Wszystkie sumy skumulowane i roczne używają sumowania kompensowanego (Neumaier). Szum zmiennoprzecinkowy jest zerowany tolerancją zależną od skali przepływów (`suma |przepływów| × Number.EPSILON × 64`), z twardym limitem 0,001 zł — wartości rzeczywistego niedoboru (np. 0,01 zł lub 1 zł) nie są maskowane. Jedna wspólna seria skumulowana zasila KPI, wykres, tabele, CSV i okres zwrotu. Składniki wyniku księgowego są agregowane w pełnej precyzji i zaokrąglane dopiero w wyniku rocznym.

## Wzory (skrót)

**Stanowiska:** `zmiany × operatorzy_na_zmianę`

**Korzyść roczna przed podatkiem (S_rok):**

- `ANN = koszt_etatu_mies × 12`
- Oszczędność podstawowa = `stanowiska × ANN`
- Ukryte koszty na stanowisko (gdy włączone):
  - zastępstwa = `ANN / dni_robocze × 1,5 × 36`
  - rotacja = `0,20 × 12 000 × (koszt_etatu_mies / 8 000)`
  - nadgodziny = `120 × 1,5 × (koszt_etatu_mies / 168)`
- `S_rok = (oszczędność_podstawowa + ukryte + suwak) × mnożnik_scenariusza − serwis_i_energia` (serwis i energia bez mnożnika)
- `S = S_rok / 12`

**Amortyzacja:** miesięczny plan `DEP_M = CAPEX × stawka / 12`, w miesiącu k: `max(0, min(DEP_M, CAPEX − DEP_M×(k−1)))`.

**Ulga (miesiąc k):** `0,5 × udział_kwalifikowany × odpis_k × CIT` (gdy włączona i miesiąc k przypada nie później niż grudzień 2036).

**Gotówka:** `cf[0] = −CAPEX`, `cf[m] = S − CIT×(S − odpis_m) + ulga_m`.

**Leasing (rata annuitetowa z wykupem):**  
`r = roczny_koszt / 12`,  
`rata = (kwota_finansowana − wykup/(1+r)^n) × r / (1 − (1+r)^(−n))` (dla `r = 0`: `(kwota_finansowana − wykup) / n`).  
`cf[0] = −wpłata`, `cf[m] = S − płatność_m − CIT×(S − odpis_m − odsetki_m) + ulga_m`.

**Przepływ pieniężny vs wynik księgowy:** przepływ uwzględnia całe raty (kapitał + odsetki). Wynik księgowy: `S_rok − amortyzacja − odsetki − podatek + ulga` (kapitał raty nie jest kosztem podatkowym; amortyzacja jest kosztem, ale nie wypływem).

**Okres zwrotu (trwały):** pierwszy miesiąc `m` (0–60), w którym skumulowany przepływ gotówkowy jest ≥ 0 **i pozostaje ≥ 0 do końca** horyzontu 60 miesięcy. Przy wysokiej wartości wykupu na końcu leasingu saldo może po przejściowym „wyjściu na zero” znów spaść poniżej zera — wtedy nie uznajemy zwrotu. Gdy CAPEX = 0 i korzyść miesięczna jest dodatnia → zwrot w miesiącu 0. Gdy korzyść ≤ 0 przy nakładzie &gt; 0 → brak zwrotu z uzasadnieniem. Jeśli żaden miesiąc `m` nie spełnia warunku trwałości → komunikat „Brak zwrotu w horyzoncie 5 lat”.

## Scenariusze

| Klucz | Mnożnik korzyści |
|-------|-------------------|
| Ostrożny | 0,7 |
| Bazowy | 1,0 |
| Optymistyczny | 1,15 |

Mnożnik dotyczy wyłącznie dodatnich składników korzyści (oszczędność pracy podstawowa, ukryte koszty, suwak dodatkowego zysku). Koszt serwisu i energii jest odejmowany po zastosowaniu mnożnika, dzięki czemu przy ujemnej korzyści netto scenariusz ostrożny nie wygląda na korzystniejszy od optymistycznego.

## Zgodność z modelem referencyjnym

Po uruchomieniu kalkulatora z domyślnymi ustawieniami z `config.json` (2 zmiany, ukryte koszty włączone) suwak **dodatkowego zysku rocznego** startuje na **65 750 zł/rok** — wtedy korzyść miesięczna przed CIT wynosi ok. **24 597 zł** (zgodnie z przykładem modelowym). Możesz przesunąć suwak, aby sprawdzić własne założenia; testy Node weryfikują te same liczby programowo.

Dla **1 zmiany** analogiczna korzyść ok. **11 757 zł/mies.** wymaga suwaka ok. **32 875 zł/rok** (suwak ma krok 25 zł, więc tę wartość można ustawić) przy serwisie 19 500 zł (zmień liczbę zmian i koszt serwisu w formularzu).

## Eksport CSV

Moduł `buildCsv` generuje plik UTF-8 z BOM, separatorem `;` i przecinkiem dziesiętnym (polski Excel). Zawiera założenia, KPI, tabelę roczną i scenariusze. Komórki podatne na CSV injection są neutralizowane.

## Druk

Przycisk „Drukuj kartę decyzyjną” wywołuje `window.print()`. Arkusz `@media print` ukrywa formularz i pokazuje KPI, scenariusze, wykres i tabelę roczną na jednej stronie A4 wraz z datą i stopką. Przy nieaktualnych lub błędnych danych (walidacja nie przechodzi) na wydruku **nie** pojawiają się stare wyniki — widoczny jest komunikat o konieczności poprawy danych. Zdarzenia `beforeprint` / `afterprint` ponawiają walidację i ustawiają datę wygenerowania także przy druku systemowym (np. Ctrl+P).

## Testy

```bash
node --test tests/calculator.test.js
python3 -m unittest discover -s tests -p 'test_*.py'
```

Testy obejmują zgodność liczbową z modelem referencyjnym (tolerancja ±2 zł), leasing, ulgę, scenariusze, CSV oraz serwer HTTP (404, MIME, path traversal).

## Licencja

MIT — Copyright (c) 2026 Autorzy projektu roi-automatyzacji. Zobacz plik `LICENSE`.