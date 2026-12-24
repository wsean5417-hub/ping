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
keep the old copy. Ping switches to the new version a few seconds after it is
opened, or next time the main screen shows, but never while guiding someone.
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
| `js/storage.js` | Remembering your spot and a friend's |
| `js/share.js` | Making and reading links and codes |
| `js/map.js` | The map, its pins and what it follows |
| `js/mapstyle.js` | The map's colours and lettering, day and night |
| `js/tiles.js` | Fetching map data and keeping it for use without signal |
| `js/places.js`, `places/` | Famous places shown behind the start screen |
| `tools/` | Makes those 3D pictures; only needed to add or change one |
| `js/net.js` | Checking whether the internet really works |
| `js/help.js` | Help window |
| `sw.js` | Opening without signal |

## Sharing

`js/share.js` turns a spot into a link or a 6-digit code. There is no server:
the link holds the spot after its `#`, which browsers never send anywhere, and
the code says which 10 m square someone is in, so it only makes sense to a
phone within about 4 km. A friend's spot is stored apart from your own.

### Adding live sharing later

It needs a small online service to pass positions between phones. The app is
ready for it: give live links their own word (`#live=...`) in `readLink()`,
call `startFinding(spot, 'friend')`, then replace `finding.spot` as positions
arrive and call `requestDraw()`. In `js/map.js`, `show()` re-centres whenever
it gets a new spot object, so that needs relaxing for a moving one.

## Tests

`npm test` (needs Node 20+ and Playwright). A real phone outdoors is still the
only true test of GPS and compass.

## Credits

Map data © OpenStreetMap contributors. The pictures in `places/` are made from
Overture Maps data (overturemaps.org), under the Open Database License. MapLibre GL JS
5.24.2 (BSD-3-Clause) and magvar (MIT) are in `vendor/`. The map data comes from
OpenFreeMap (openfreemap.org), which is free with no key or limits but makes no
promises about staying up. To switch provider, change `HOST` in `js/tiles.js`
and the Content-Security-Policy line in `index.html`.
