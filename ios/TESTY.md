# Domena Scan — test kontrolny silnika 3D

Logi diagnostyczne lecą do konsoli Xcode/urządzenia z prefiksem `[MEASURE]` (pozycje punktów,
`z`, `conf`, `src`, `spread`) oraz `[CALIBRATE_SCALE]`. W wyniku `MEASURE_RESULT` są pola
`geometryMode`, `deltaZ`, `sources`, `warning` — do podglądu na MatePadzie/HUD.

## Scenariusze

1. Płaska deska / ściana, odcinek 40 cm
   - Oczekiwane: `geometryMode: planar`, `deltaZ < 0.05 m`, wynik 40 ±1 cm, `sources: [depth, depth]`.

2. Uchylone drzwiczki (ten sam odcinek 40 cm po skosie)
   - Oczekiwane: `non_planar` lub `hinged_edge`, `deltaZ` zauważalny (kilka–kilkanaście cm),
     wynik dalej ~40 cm (pełny euklides 3D). Jeśli ostrzeżenie `hinged_edge` — klikaj minimalnie
     bardziej na lico drzwiczek niż na samą krawędź (unikasz wycieku głębi na tło).

3. Narożnik 90° (łamana)
   - Wyślij 3 punkty (A, róg, B). Oczekiwane: długość = suma dwóch odcinków 3D; `geometryMode`
     wg największego skoku głębi.

4. Brak trafienia w `sceneDepth` (szyba/odblysk/cień)
   - Oczekiwane: fallback → `sources` zawiera `raycast`, `geometryMode: fallback_mesh`,
     `warning` o fallbacku. Jeśli i raycast nie trafi: `ok=false` z komunikatem.

## Kalibracja skali (opcjonalna)

Klient może wysłać `CALIBRATE_SCALE` z `points` (2+) i `knownCm` (np. 40). Aplikacja liczy
`factor = knownCm / zmierzone` i stosuje go do kolejnych pomiarów (osobno od `offsetCm`).
Potwierdzenie wraca w `SENSOR_STATUS.scaleFactor`.

## Na co patrzeć gdy wynik zaniżony

- `spread` duży przy punkcie A lub B => klik złapał krawędź + tło. Celuj w lico powierzchni.
- `conf` niski (<0.4) => słaba głębia (odblysk/daleko). Podejdź bliżej, lepsze światło.
- `deltaZ` ~0 przy uchylonych drzwiczkach => głębia się „skleiła" (podejrzenie wycieku) — zgłoś.
