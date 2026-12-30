# Embedding maps and apps

Since 0.21.0. Shows a public map or app inside another website. Related: [public home](public-home.md), [App Builder](app-builder.md), [Map Studio](map-studio.md), [access control](access-control.md).

## How it works

- **Pages**: `/embed/map/{id}` and `/embed/app/{id}` (`pages/public/EmbedPage.tsx`). They show the last saved version and nothing around it. `?legend=0` leaves out the legend of a map.
- **A map** is drawn by the Map widget of App Builder (`components/PublishedMap.tsx`), with a legend that turns layers on and off, the pop-ups of the map, and a link to its public page. The page scrolls past it: zooming takes Ctrl and the wheel, or two fingers.
- **Code**: *Sematkan* (Embed) on the page of a map or app in the Catalogue. For content that is public it gives an `<iframe>`, and names the datasets and maps in it that visitors cannot open. It finds that out by asking the API without a session.

### What visitors see

- Always what someone without an account sees. The page does not restore the session and never asks to renew one, also when the person looking is signed in to GeoHub in the same browser. Row and field policies apply as for any visitor.
- A layer that is not public is left out. Content that is not public or does not exist gives the same message.
- Inside a frame there is no way to another page of GeoHub: under `/embed/` only these two pages exist, and the sign-in page is not one of them.

### Which sites may embed

- The web server sends `frame-ancestors 'none'` and `X-Frame-Options: DENY` for every page except those under `/embed/` (`apps/web/Caddyfile`).
- `GEOHUB_EMBED_ORIGINS` in `.env` limits the sites, for example `https://www.example.com https://intranet.example.com`; `'none'` turns embedding off outside GeoHub itself. Empty means any site. It takes effect when the web container is recreated.
- The service worker leaves `/embed/` to the server, because the page it keeps carries the headers of the other pages.

## Decisions

- **Public content only.** Showing private content in a frame needs either the session of the reader, which lets another site steer clicks in their account (clickjacking), or a secret in the page source of that site.
- **Any site by default.** What can be embedded can be opened by anyone already, so a list protects no data; it only controls where it appears.

## Limits

- No embedding of datasets, forms or Field collections; put a dataset in a map or app.
- An `<iframe>` with `sandbox` does not work, because the page then has no origin to call the API from.
- The names and dataset ids of all layers are part of a saved map, and so readable for anyone who can open the map, also of layers that are not public.
- The dialog does not know about `GEOHUB_EMBED_ORIGINS`.

## Tests

- `apps/web/src/lib/embed.test.ts`: which data a map or app uses, the code, the rule in the Caddyfile, and pages without browser storage.

## Code

`apps/web/src/lib/embed.ts`, `apps/web/src/pages/public/EmbedPage.tsx`, `apps/web/src/components/PublishedMap.tsx`, `apps/web/src/components/EmbedDialog.tsx`, `apps/web/Caddyfile`
