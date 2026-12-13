<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/drive/1baB43pTn925YKlggB9PxQEenb6VKruiN

## Run Locally

**Prerequisites:** Node.js

1. Install dependencies:
   `npm install`
2. Run the app:
   `npm run dev`

The current chat widget uses local QA and does not require a Gemini API key.
If you add a Gemini integration, keep the key on a server-side service and never
place it in a `VITE_*` variable, browser bundle, or committed file. Use a
server-side secret manager/environment variable and an authenticated backend
endpoint.
