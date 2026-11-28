# Local testing (emulator)

Runs the whole backend on this Mac so the emulator can sign in with a test account
without touching the live Supabase project.

1. Install Docker Desktop and start it.
2. `npx supabase start` — starts the local stack, applies `supabase/migrations`, and loads
   `supabase/seed.sql` (test user `tester@talkwave.test`; the password is in that file).
3. `LOCAL_SUPABASE_KEY=<publishable key from npx supabase status> npm run build:local`
4. `cd android && ./gradlew assembleDebug`, then install `app/build/outputs/apk/debug/app-debug.apk`.
5. `adb reverse tcp:54321 tcp:54321` so the emulator's localhost reaches the Mac.
6. Sign in with email on the emulator.

Debug builds allow plain HTTP to localhost only (`android/app/src/debug`). Release and Play
builds keep the live project; run `npm run build` (not `build:local`) before a release.
Google sign-in and Play features still need a real phone.
