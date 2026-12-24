# Ping

Save where you are, then follow an arrow back to it. Works without signal once
it has been opened online.

## Put it online (GitHub Pages, free)

1. The repository must be **Public** and contain these files at the top level.
2. On github.com open the repository, then **Settings** > **Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**.
4. Pick branch **main** and folder **/ (root)**, then **Save**.
5. Wait a minute or two and refresh. The page shows your https address.

## Changing the app

After changing any file, increase `VERSION` in `sw.js` by one, or phones will
keep the old copy. The new version appears the *second* time Ping is opened.
A new file must also be added to the list in `sw.js` (not the pictures in
`places/`: phones keep those once seen. If you change one, increase the number
in `ping-places-v1` in both `sw.js` and `js/places.js`).

| File | Job |
| --- | --- |
| `index.html`, `style.css` | What the screens say and look like |
| `js/app.js` | Which screen shows and what happens on each tap |
| `js/location.js` | GPS |
| `js/compass.js` | Compass, including iPhone permission |
| `js/arrowcheck.js` | Warns when the compass disagrees with the way you walk |
| `js/geo.js` | Distance, direction and wording |
| `js/storage.js` | Remembering the spot |
| `js/map.js` | Backup map |
| `js/places.js`, `places/` | Famous places shown behind the start screen |
| `tools/` | Makes those 3D pictures; only needed to add or change one |
| `js/net.js` | Checking whether the internet really works |
| `js/help.js` | Help window |
| `sw.js` | Opening without signal, and keeping viewed map pictures |

## Adding "send my location" later

A spot is just `{ lat, lng, accuracy, savedAt, note }`. `startFinding(spot)` in
`js/app.js` works with any spot, so one read from a link or fetched with a code
can use the same screen. Pass it through `validSpot()` from `js/storage.js`
first, because links can contain anything. Notes may hold access codes, so
leave `note` out of anything shared unless the person chooses to include it.

## Tests

`npm test` (needs Node 20+ and Playwright). A real phone outdoors is still the
only true test of GPS and compass.

## Credits

Map data © OpenStreetMap contributors. The pictures in `places/` are made from
Overture Maps data (overturemaps.org), under the Open Database License. Leaflet (BSD-2-Clause) and magvar (MIT)
are in `vendor/`. OpenStreetMap's free map pictures are for light use; a
popular app needs its own map provider (change `tileUrl` in `js/map.js` and
`TILE_HOST` in `sw.js`).
