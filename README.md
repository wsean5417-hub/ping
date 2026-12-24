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
| `js/app.js` | Starts Ping and picks the first screen |
| **Screens** | **What each one shows, and what happens on each tap** |
| `js/screens/start.js` | The main screen |
| `js/screens/save.js` | Remembering a spot |
| `js/screens/find.js` | Finding the way back: arrow, distance and map |
| `js/screens/note.js` | Notes, and reading a friend's message |
| `js/screens/send.js` | Sending where you are, once |
| `js/screens/receive.js` | Opening a friend's link or code |
| `js/screens/live.js` | Sharing live |
| `js/screens/meet.js` | Choosing a meeting point |
| `js/screens/settings.js` | The switches in Help |
| **Shared by screens** | |
| `js/screens.js` | Switching between screens |
| `js/messages.js` | Message boxes and the banner |
| `js/aloud.js` | Directions for people who aren't looking |
| `js/background.js` | Keeping the phone awake, signal, keeping maps, updates |
| `js/wording.js` | "Live now", "2 hours 5 min" and so on |
| `js/dom.js` | Small helpers for changing the page |
| **Everything else** | |
| `js/location.js` | GPS |
| `js/compass.js` | Compass, including iPhone permission and true north |
| `js/arrowcheck.js` | Warns when the compass disagrees with the way you walk |
| `js/geo.js` | Distance, direction and wording |
| `js/storage.js` | Remembering your spot and a friend's |
| `js/share.js` | Making and reading links and codes |
| `js/live.js` | Live sharing: scrambling positions and the connection |
| `js/meetup.js` | Live sharing: who is sharing, where to meet, when to send, when it ends |
| `js/stops.js` | Makes sure "stop sharing" always gets through |
| `js/map.js` | The map, its pins and what it follows |
| `js/mapstyle.js` | The map's colours and lettering, day and night |
| `js/tiles.js` | Fetching map data and keeping it for use without signal |
| `js/places.js`, `places/` | Famous places shown behind the start screen |
| `tools/` | Makes those 3D pictures; only needed to add or change one |
| `js/net.js` | Checking whether the internet really works |
| `js/help.js` | Help window |
| `js/checkphone.js` | Check my phone: tests location, compass, sound and so on |
| `js/settings.js` | Easier to use: text size, contrast, feet and miles |
| `js/guide.js` | When to say a direction, or signal facing the right way |
| `js/voice.js` | Speaking, buzzing and beeping |
| `sw.js` | Opening without signal |

## Sharing

`js/share.js` turns a spot into a link or a 6-digit code. There is no server:
the link holds the spot after its `#`, which browsers never send anywhere, and
the code says which 10 m square someone is in, so it only makes sense to a
phone within about 4 km. A friend's spot is stored apart from your own.

### Live sharing

`js/live.js` and `js/meetup.js` talk to a small service in `server/`, whose
address is `LIVE_SERVICE` in `js/live.js`. The same address must be listed after
`connect-src` at the top of `index.html`. Empty `LIVE_SERVICE` to turn live
sharing off. A live link is `#live=1,<room>,<key>`. The key is never sent to the
service, so it can't read positions. It only works while Ping is open on screen.

Anyone sharing can choose a meeting point. It travels scrambled with positions,
and the newest choice wins; everyone's arrow then points there. Only one tab takes part at a time.

## Tests

`npm test` (needs Node 20+ and Playwright), and `node tests/live.cjs` for live
sharing (`REAL=1` tests the online service). GitHub runs everything after each push, and
`tests/safari.cjs` in Safari's engine: see the Actions tab. A real phone outdoors is still the
only true test of GPS and compass.

## Credits

Map data © OpenStreetMap contributors. The pictures in `places/` are made from
Overture Maps data (overturemaps.org), under the Open Database License. MapLibre GL JS
5.24.2 (BSD-3-Clause) and magvar (MIT) are in `vendor/`. The map data comes from
OpenFreeMap (openfreemap.org), which is free with no key or limits but makes no
promises about staying up. To switch provider, change `HOST` in `js/tiles.js`
and the Content-Security-Policy line in `index.html`.
