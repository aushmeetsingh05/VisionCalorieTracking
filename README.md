# Vision Calorie Tracking

Take a photo of a meal, add details by typing or talking, and get calories and macros. It works out a daily target from your weight, goal and workouts, and keeps your history.

It's a web app that runs on Cloudflare's free plan and installs on an iPhone from Safari. Run every command below from this folder.

## Run it on this computer

1. Get a free Gemini key at https://aistudio.google.com/apikey and paste it into `.dev.vars`. If that file is missing, copy `.dev.vars.example` to `.dev.vars` first.
2. Set up the database and make yourself a login code (once only):

       npm install
       npm run db:local
       node scripts/add-user.js "Your name"

3. Start the app, then open http://localhost:8787:

       npm run dev

## Host it

1. Make a free account at https://dash.cloudflare.com/sign-up, then log in from here:

       npx wrangler login

2. Create the online database. If it offers to add it to your config, say no. Copy the `database_id` it prints into `wrangler.jsonc`, replacing the zeros.

       npx wrangler d1 create calories

3. Set up the database and put the app online. This prints your app's address.

       npm run db:remote
       npm run deploy

4. Add your Gemini key (paste it when asked) and make your login code for the hosted app:

       npx wrangler secret put GEMINI_API_KEY
       node scripts/add-user.js "Your name" --remote

5. On your iPhone, open the address in Safari, tap Share, then Add to Home Screen. Open it from there and log in.

After changing the code, run `npm run deploy` again.

## Who can use it

Only people with a login code. Run `add-user.js` with someone's name to let them in; their history is separate from yours. Running it again with the same name replaces their code and logs them out everywhere, so use that if a code is lost or shared.

## Changing the AI model

Set `GEMINI_MODEL` in `wrangler.jsonc`. `gemini-3.5-flash-lite` is the cheapest; `gemini-3.8-flash` is a bigger model.

## Tests

    npm test
