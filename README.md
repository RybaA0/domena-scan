# Domena Scan

Pomiar ościeżnicy / drzwi w centymetrach, na dwóch ekranach:

- **Sensor:** iPhone 17 Pro (SwiftUI + ARKit + LiDAR). Trzyma kamerę, liczy długość z mapy głębi.
- **HUD / sterowanie:** Huawei MatePad 11 (web app w przeglądarce, ciemny minimalistyczny UI, bez GMS, bez gradientów). Pokazuje obraz z iPhone'a i wysyła komendy.
- **Serwer:** Node.js (TypeScript + ws). Paruje oba urządzenia w pokoju i przekazuje wiadomości. Hostuje też HUD.

## Założenie upraszczające (bo urządzenia są obok siebie, w jednej sieci WiFi)

MatePad **tylko wyświetla** klatki z iPhone'a (lekki strumień JPEG po WebSocket) i odsyła kliknięcia.
Przeglądarka MatePada nie korzysta z kamery, więc **nie trzeba HTTPS ani certyfikatów** i nie ma zależności od Google. WebRTC jest opisany niżej jako opcjonalne ulepszenie, ale do działającego MVP nie jest potrzebny.

Cały pomiar liczy iPhone w przestrzeni kamery (odrzutowanie dwóch pikseli głębi do 3D i dystans euklidesowy), więc wynik jest odporny na orientację urządzenia.

## Struktura katalogów

```
domena-scan/
├── README.md
├── .gitignore
├── server/                     # Node.js (TypeScript + ws), hostuje też HUD
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts            # HTTP (pliki statyczne) + WebSocket (pokoje, przekaźnik)
│   │   └── protocol.ts         # wspólne typy wiadomości
│   └── public/                 # HUD MatePada (serwowany pod http://<ip>:8080)
│       ├── index.html
│       ├── styles.css
│       ├── app.js
│       └── app.webmanifest
└── ios/
    └── DomenaScan/             # klient iOS (SwiftUI + ARKit + LiDAR)
        ├── DomenaScanApp.swift
        ├── ContentView.swift
        ├── AppModel.swift      # połączenie, status, routing wiadomości
        ├── ARMeasureView.swift # AR, strumień klatek, FREEZE/MEASURE/CLEAR/CALIBRATE
        ├── Measurement.swift   # odrzutowanie głębi LiDAR -> 3D, długość
        ├── WSClient.swift      # klient WebSocket
        ├── Protocol.swift      # budowanie wiadomości wychodzących
        └── Info.plist          # uprawnienia kamera + sieć lokalna + wyjątek ATS dla LAN
```

## Protokół WebSocket (JSON)

Parowanie: każdy klient po połączeniu wysyła `{"type":"HELLO","role":"sensor"|"hud","room":"default"}`.
Serwer trzyma po jednym sensorze i jednym HUD na pokój i przekazuje między nimi resztę wiadomości.

HUD → iPhone:
- `{"type":"MEASURE","side":"left"|"right"|"top","requestId":"...","points":[{"x":0..1,"y":0..1},{"x":0..1,"y":0..1}]}`
- `{"type":"FREEZE","enabled":true|false}`
- `{"type":"CLEAR_POINTS","side":"left"|"right"|"top"|"all"}`
- `{"type":"CALIBRATE_OFFSET","offsetCm":0.0}`

iPhone → HUD:
- `{"type":"MEASURE_RESULT","requestId":"...","side":"left","ok":true,"lengthCm":204.3,"confidence":0.92,"points":[{x,y,z},{x,y,z}]}`
- `{"type":"FRAME","w":900,"h":675,"frozen":false,"jpeg":"<base64>","ts":123}`
- `{"type":"SENSOR_STATUS","lidar":true,"tracking":"normal","offsetCm":0.0}`

Pomiar latencji: HUD wysyła `{"type":"PING","t":...}`, serwer odbija `PONG` od razu.

## Uruchomienie krok po kroku

### 1. Serwer (dowolny komputer/laptop w tej samej sieci WiFi, albo sam MatePad przez termux — najprościej laptop)

```bash
cd domena-scan/server
npm install
npm run dev          # tryb developerski (tsx)
# lub produkcyjnie:
# npm run build && npm start
```

W logu zobaczysz `http://0.0.0.0:8080`. Sprawdź adres IP maszyny w sieci WiFi, np. `ip addr` (Linux/macOS) lub `ipconfig` (Windows). Załóżmy `192.168.0.100`.

### 2. HUD na MatePadzie

Otwórz w przeglądarce (Chrome/Huawei Browser): `http://192.168.0.100:8080`
Pole „pokój" zostaw `default` (musi być takie samo jak w iPhonie).
Możesz dodać stronę do ekranu głównego (PWA, działa na pełnym ekranie).

### 3. iPhone (wymaga Maca z Xcode do zbudowania)

1. Otwórz Xcode → **File → New → Project → iOS App**, Interface **SwiftUI**, nazwa `DomenaScan`.
2. Usuń domyślne `ContentView.swift` i `*App.swift`, a do targetu **przeciągnij wszystkie pliki z `ios/DomenaScan/`** (zaznacz „Copy items if needed").
3. Ustaw `Info.plist`: albo podmień wygenerowany plik na ten z repo (Build Settings → `INFOPLIST_FILE` = `DomenaScan/Info.plist`), albo w **Target → Info** dodaj ręcznie klucze:
   - `NSCameraUsageDescription`
   - `NSLocalNetworkUsageDescription`
   - `App Transport Security Settings → Allow Local Networking = YES`
4. Podłącz iPhone 17 Pro kablem, wybierz go jako urządzenie docelowe, ustaw swój **Team** (Signing & Capabilities) i **Run**.
5. W aplikacji wpisz **IP serwera** (`192.168.0.100`), **port** (`8080`), **pokój** (`default`), naciśnij **Połącz**. Przy pierwszym razie iOS zapyta o dostęp do kamery i do sieci lokalnej — zezwól.

### 4. Pomiar

1. Na MatePadzie zobaczysz na żywo obraz z iPhone'a. Skieruj iPhone na ościeżnicę.
2. Na MatePadzie naciśnij **Zamroź** (żeby obraz nie drgał), kliknij **dwa punkty A i B** na obrazie (np. górny i dolny róg lewego boku).
3. Naciśnij **Zmierz lewy bok** (albo prawy / góra). Wynik w cm pojawi się na karcie i w historii, a na iPhonie narysuje się odcinek w AR.
4. **Reset punktów** czyści zaznaczenie. **Kalibracja offsetu** dodaje stałą poprawkę w cm (np. gdy krawędź ościeżnicy jest systematycznie zaniżana/zawyżana).

## Wskazówki dokładności

- Mierz na matowych, nie-odblaskowych powierzchniach; na szkle/lustrze/bardzo gładkim metalu LiDAR potrafi nie zwrócić głębi (dostaniesz „brak trafienia").
- Trzymaj iPhone 40–120 cm od ościeżnicy; za blisko lub za daleko głębia jest słabsza (widać to w „pewności" wyniku).
- Daj ARKit chwilę na rozruch (porusz lekko telefonem), żeby tracking był `normal`.
- Jeśli oś Y wydaje się odwrócona (A/B zamienione w pionie), w `ARMeasureView.jpeg(...)` lub w mapowaniu `ny` odwróć `y` (`1 - y`) — zależy od wersji iOS/kamery.

## Wersja webowa (bez aplikacji, oba urządzenia w przeglądarce)

Dla przypadku bez instalacji iOS. iPhone w przeglądarce nie ma dostępu do LiDAR, więc zamiast głębi używamy **wzorca o znanym rozmiarze** (np. kartka A4 21×29,7 cm) przyłożonego do ościeżnicy, a przeliczenie piksele→cm robi homografia z 4 rogów wzorca (korekcja perspektywy). Mierzony odcinek musi leżeć w tej samej płaszczyźnie co wzorzec.

Strony serwowane przez ten sam serwer:
- `/` — wybór roli,
- `/cam.html` — **iPhone**: kamera w przeglądarce, strumień klatek (wymaga HTTPS, więc wystaw serwer po HTTPS, np. przez tunel),
- `/web.html` — **MatePad / dowolny telefon**: podgląd + ustaw wzorzec (4 rogi) + klik 2 punktów + „Zmierz lewy/prawy bok/góra",
- `/lidar.html` — HUD dla natywnej aplikacji iOS z LiDAR.

Działa pod adresem (przez Cloudflare tunnel, HTTPS): **https://domena.kingops.eu** (iPhone → `/cam.html`, MatePad → `/web.html`, ten sam „pokój").

Dokładność wersji webowej na płaskiej ościeżnicy: rzędu ±1–2% przy dobrym kącie i wzorcu widocznym w kadrze. Wersja natywna z LiDAR jest dokładniejsza (kilka mm).

## Build iOS w chmurze (GitHub Actions, bez Maca)

Repozytorium ma `ios/project.yml` (XcodeGen) i `.github/workflows/ios.yml`. Po pushu na `main` GitHub Actions na runnerze macOS:
1. generuje projekt Xcode,
2. **weryfikuje kompilację** (symulator, bez podpisu),
3. buduje **niepodpisany `.ipa`** (SDK urządzenia) i wrzuca jako artefakt.

Niepodpisany `.ipa` nie zainstaluje się bezpośrednio — trzeba go podpisać swoim kontem Apple (np. przez AltStore/Sideloadly, które re-podpisują przy instalacji) albo zbudować z podpisem w Xcode na Macu. Pełnego, gotowego do App Store/instalacji buildu nie da się zrobić bez Twojego konta Apple Developer (certyfikat + provisioning to Twoje sekrety).

## Opcjonalnie: WebRTC zamiast strumienia klatek

Strumień klatek JPEG wystarcza, gdy urządzenia są obok siebie (opóźnienie rzędu kilkudziesięciu ms). Jeśli chcesz płynniejszy podgląd:
- iPhone publikuje strumień kamery przez `RTCPeerConnection`, serwer dokłada sygnalizację (oferta/odpowiedź/ICE po tym samym WebSocket), MatePad odbiera w `<video>`.
- Wtedy **HUD musi iść po HTTPS** (`getUserMedia`/WebRTC wymaga bezpiecznego kontekstu). Wygeneruj lokalny certyfikat (np. `mkcheck`/`mkcert`), podaj go serwerowi (`https.createServer`), i wejdź na `https://<ip>:8443`. W sieci lokalnej i tak najprościej zostać przy strumieniu klatek.
```
