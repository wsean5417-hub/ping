# Ping live sharing service

Passes scrambled positions between phones in the same share. It can't read
them, keeps only each person's latest one, and deletes everything when sharing
stops or its time is up (4 hours at most). The app doesn't use it yet.

## Put it online (Cloudflare, free plan)

1. Create a free account at dash.cloudflare.com.
2. Go to **Workers & Pages**, create an application, and choose to import a
   GitHub repository. Allow access to **ping** only.
3. Set the project name to `ping-live` and the root directory to `server`.
   Leave the deploy command as `npx wrangler deploy`.
4. Deploy. Opening the address it gives you should show "Ping live sharing is
   running."

Changes to `main` are then published automatically.

`ALLOWED_ORIGINS` in `wrangler.jsonc` lists the websites that may use it.

## Tests

`npm install`, then `npm test` (takes about a minute: one test waits for a
share to run out of time).
